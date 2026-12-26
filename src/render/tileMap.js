/**
 * TILE MAP ENGINE — a real slippy map, drawn on canvas, with no dependencies.
 *
 * Consumes standard XYZ raster tiles from OpenStreetMap-based providers, so the
 * basemap is genuine cartography: real roads, real rivers, real place names.
 *
 * Why hand-rolled instead of a mapping library:
 *  - The overlay (routes, vehicles, heatmaps) is already canvas work, and
 *    compositing it into the same context as the tiles avoids a second
 *    rendering stack and the DOM-marker cost that comes with it.
 *  - It keeps the application dependency-free and offline-installable.
 *
 * Tile handling:
 *  - LRU image cache keyed by z/x/y, capped, with in-flight de-duplication.
 *  - While a tile is loading, the equivalent region of an already-loaded parent
 *    tile is drawn scaled up, so zooming never flashes empty grey.
 *  - Failed tiles are remembered and not retried in a loop.
 *
 * Drawing happens in two layers, because almost nothing changes between frames:
 *  - The BASE (tiles, planned route lines, heatmap) is painted into an
 *    off-screen canvas only when the view or the data changes: invalidate().
 *  - A drag slides the base and paints only the strip that came into view. A
 *    zoom stretches the last base and repaints it a few times a second.
 *  - Everything that moves is drawn over a copy of it. When nothing moves,
 *    or the map is not on screen, no frame is drawn at all.
 */

import { EV, emit, on } from '../core/bus.js';
import { prefersReducedMotion } from '../util/dom.js';
import {
  TILE_SIZE, project, lonLatToWorld, worldToLonLat, metresPerPixel, boundsOf, haversineKm,
} from './mercator.js';

const MIN_ZOOM = 2;
const MAX_ZOOM = 19;
const MAX_SHARP_ZOOM = 17;  // deeper imagery is missing outside big cities
const FADE_MS = 180;        // a newly loaded tile fades in over its blurry parent
const AMBIENT_MS = 32;      // decorative motion runs at ~30fps; movement runs at full rate
const REPAINT_MS = 110;     // at most this often while the view is changing scale,
const REPAINT_MAX_MS = 600; // and less often on a computer where a repaint is slow
const SETTLE_MS = 140;      // after the last pan or zoom, repaint at full quality

export class TileMap {
  constructor(canvas, { provider }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.provider = provider;
    this.dpr = 1;
    this.base = document.createElement('canvas');
    this.baseCtx = this.base.getContext('2d', { alpha: false });

    // View state: centre in lon/lat plus a fractional zoom.
    this.centre = { lon: 0, lat: 20 };
    this.zoom = 3;

    this.tiles = new Map();      // "z/x/y" -> { img, loaded, failed }
    this.pending = new Set();
    this.maxTiles = 700;
    this.failedTiles = new Set();

    this.baseOverlays = [];      // draw(ctx, view), painted into the base layer
    this.overlays = [];          // draw(ctx, view) callbacks, in order, every drawn frame
    this.frameHooks = [];        // called every animation frame, drawn or not
    this.motion = () => null;    // 'full' | 'ambient' | null: what is moving right now
    this.visible = true;
    this.draws = 0;              // frames painted, for the performance check
    this.basePaints = 0;
    this.pickers = [];           // (screenX, screenY, view) => hit | null

    this.running = false;
    this.time = 0;
    this.lastFrame = 0;
    this.fps = 60;
    this.frameTimes = [];
    this.reducedMotion = prefersReducedMotion();
    this.needsRedraw = true;     // the base layer is stale
    this.needsFrame = true;      // only the moving layer is stale
    this.lastDraw = 0;
    this.lastRepaint = 0;
    this.repaintEvery = REPAINT_MS;
    this.baseView = null;        // the view the base layer was painted for
    this.tilesArrived = false;
    this.lastMove = -1e9;
    this.glide = null;           // momentum after a drag
    this.zoomGoal = null;        // where the wheel is heading

    this.pointer = { x: 0, y: 0, inside: false, down: false, dragged: false };
    this.hover = null;
    this.anim = null;

    this._bindEvents();
  }

  /* ---------------------------------------------------------------- */
  /* View helpers                                                      */
  /* ---------------------------------------------------------------- */

  get view() {
    return {
      centre: this.centre,
      zoom: this.zoom,
      width: this.canvas.width,
      height: this.canvas.height,
      dpr: this.dpr,
      ...this._projector(),
      toLonLat: (x, y) => this.toLonLat(x, y),
      time: this.time,
      reducedMotion: this.reducedMotion,
      theme: this.provider?.theme || 'light',
      isImagery: !!this.provider?.isImagery,
    };
  }

  /**
   * The view as one scale and offset. The expensive part of projecting a point
   * does not depend on the view, so a caller that keeps project(lon, lat) can
   * place it with x * k + ox, y * k + oy.
   */
  _projector() {
    const c = project(this.centre.lon, this.centre.lat);
    const k = TILE_SIZE * 2 ** this.zoom * this.dpr;
    // Whole pixels, so sliding the base layer during a drag is exact.
    const ox = Math.round(this.canvas.width / 2 - c.x * k);
    const oy = Math.round(this.canvas.height / 2 - c.y * k);
    return {
      k, ox, oy,
      toScreen: (lon, lat) => {
        const p = project(lon, lat);
        return { x: p.x * k + ox, y: p.y * k + oy };
      },
    };
  }

  /** lon/lat -> device pixels on this canvas. */
  toScreen(lon, lat) { return this._projector().toScreen(lon, lat); }

  /** device pixels -> lon/lat. */
  toLonLat(x, y) {
    const c = lonLatToWorld(this.centre.lon, this.centre.lat, this.zoom);
    return worldToLonLat(
      c.x + (x - this.canvas.width / 2) / this.dpr,
      c.y + (y - this.canvas.height / 2) / this.dpr,
      this.zoom,
    );
  }

  /** Kilometres per device pixel — used for hit-test tolerances. */
  kmPerPixel() {
    return (metresPerPixel(this.centre.lat, this.zoom) / 1000) / this.dpr;
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.round(rect.width * this.dpr);
    const h = Math.round(rect.height * this.dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
      this.base.width = w;
      this.base.height = h;
    }
    this.cssWidth = rect.width;
    this.cssHeight = rect.height;
    this.needsRedraw = true;
  }

  setProvider(provider) {
    this.provider = provider;
    this.tiles.clear();
    this.failedTiles.clear();
    this.needsRedraw = true;
  }

  /* ---------------------------------------------------------------- */
  /* Navigation                                                        */
  /* ---------------------------------------------------------------- */

  setView(lon, lat, zoom, { animate = true, duration = 620 } = {}) {
    const z = clamp(zoom ?? this.zoom, MIN_ZOOM, MAX_ZOOM);
    this.glide = null;
    this.zoomGoal = null;
    if (!animate || this.reducedMotion) {
      this.centre = { lon, lat };
      this.zoom = z;
      this.anim = null;
      this.needsFrame = true;
      return;
    }
    this.anim = {
      from: { ...this.centre, zoom: this.zoom },
      to: { lon, lat, zoom: z },
      start: performance.now(),
      duration,
    };
  }

  /** Fit a set of {lon, lat} points with pixel padding. */
  fit(points, { padding = 70, animate = true, maxZoom = 16 } = {}) {
    const b = boundsOf(points ?? [], 0.16);
    if (!b) return;
    // On a phone a desktop margin would leave no room for the network itself.
    padding = Math.min(padding, this.canvas.width / this.dpr * 0.1);
    const w = Math.max(this.canvas.width / this.dpr - padding * 2, 80);
    const h = Math.max(this.canvas.height / this.dpr - padding * 2, 80);
    // Find the largest integer-ish zoom at which the bounds still fit.
    let best = MIN_ZOOM;
    for (let z = MAX_ZOOM; z >= MIN_ZOOM; z -= 0.25) {
      const a = lonLatToWorld(b.minLon, b.maxLat, z);
      const c = lonLatToWorld(b.maxLon, b.minLat, z);
      if (Math.abs(c.x - a.x) <= w && Math.abs(c.y - a.y) <= h) { best = z; break; }
    }
    this.setView((b.minLon + b.maxLon) / 2, (b.minLat + b.maxLat) / 2, Math.min(best, maxZoom), { animate });
  }

  zoomBy(delta, anchorX, anchorY) {
    const ax = anchorX ?? this.canvas.width / 2;
    const ay = anchorY ?? this.canvas.height / 2;
    const before = this.toLonLat(ax, ay);
    this.zoom = clamp(this.zoom + delta, MIN_ZOOM, MAX_ZOOM);
    const after = this.toLonLat(ax, ay);
    this.centre = {
      lon: this.centre.lon + (before.lon - after.lon),
      lat: clamp(this.centre.lat + (before.lat - after.lat), -85, 85),
    };
    this.anim = null;
    this.needsFrame = true;
  }

  /** Ease towards a zoom instead of jumping, so a wheel notch reads as movement. */
  smoothZoomBy(delta, x, y) {
    if (this.reducedMotion) { this.zoomBy(delta, x, y); return; }
    const from = this.zoomGoal?.zoom ?? this.zoom;
    this.glide = null;
    this.anim = null;
    this.zoomGoal = {
      zoom: clamp(from + delta, MIN_ZOOM, MAX_ZOOM),
      x: x ?? this.canvas.width / 2,
      y: y ?? this.canvas.height / 2,
    };
  }

  panByPixels(dx, dy) {
    const c = lonLatToWorld(this.centre.lon, this.centre.lat, this.zoom);
    const next = worldToLonLat(c.x - dx / this.dpr, c.y - dy / this.dpr, this.zoom);
    this.centre = { lon: wrapLon(next.lon), lat: clamp(next.lat, -85, 85) };
    this.anim = null;
    this.needsFrame = true;
  }

  /* ---------------------------------------------------------------- */
  /* Input                                                             */
  /* ---------------------------------------------------------------- */

  _bindEvents() {
    const cv = this.canvas;
    let last = null;
    const pointers = new Map();
    let pinch = 0;
    let trail = [];            // recent drag positions, for momentum

    cv.addEventListener('pointerdown', (e) => {
      cv.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      // A finger arrives without moving first, so the tap itself says where it is.
      const rect = cv.getBoundingClientRect();
      this.pointer.x = (e.clientX - rect.left) * this.dpr;
      this.pointer.y = (e.clientY - rect.top) * this.dpr;
      this.pointer.down = true;
      this.pointer.dragged = false;
      this.glide = null;
      this.zoomGoal = null;
      trail = [{ t: performance.now(), x: e.clientX, y: e.clientY }];
      last = { x: e.clientX, y: e.clientY };
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        pinch = Math.hypot(a.x - b.x, a.y - b.y);
      }
    });

    cv.addEventListener('pointermove', (e) => {
      const rect = cv.getBoundingClientRect();
      this.pointer.x = (e.clientX - rect.left) * this.dpr;
      this.pointer.y = (e.clientY - rect.top) * this.dpr;
      this.pointer.inside = true;
      if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        if (pinch > 0 && d > 0) {
          const midX = ((a.x + b.x) / 2 - rect.left) * this.dpr;
          const midY = ((a.y + b.y) / 2 - rect.top) * this.dpr;
          this.zoomBy(Math.log2(d / pinch), midX, midY);
        }
        pinch = d;
        this.pointer.dragged = true;
        return;
      }

      if (this.pointer.down && last) {
        const dx = (e.clientX - last.x) * this.dpr;
        const dy = (e.clientY - last.y) * this.dpr;
        // Fingers wobble: a few pixels is still a tap.
        const first = trail[0];
        if (!first || Math.hypot(e.clientX - first.x, e.clientY - first.y) > (e.pointerType === 'touch' ? 7 : 2)) this.pointer.dragged = true;
        if (!this.pointer.dragged) return;
        this.panByPixels(dx, dy);
        const now = performance.now();
        trail.push({ t: now, x: e.clientX, y: e.clientY });
        while (trail.length > 2 && now - trail[0].t > 90) trail.shift();
        last = { x: e.clientX, y: e.clientY };
        cv.style.cursor = 'grabbing';
      } else {
        const hit = this.pick(this.pointer.x, this.pointer.y);
        const key = hit ? `${hit.kind}:${hit.id}` : null;
        if (key !== this._hoverKey) {
          this._hoverKey = key;
          this.hover = hit;
          cv.style.cursor = hit ? 'pointer' : 'grab';
          emit(EV.HOVER, hit || { kind: null, id: null });
          this.needsFrame = true;
        }
      }
    });

    const end = (e) => {
      pointers.delete(e.pointerId);
      if (pointers.size < 2) pinch = 0;
      if (pointers.size === 0) {
        this.pointer.down = false;
        last = null;
        this._startGlide(trail);
        trail = [];
        cv.style.cursor = this.hover ? 'pointer' : 'grab';
      }
    };
    cv.addEventListener('pointerup', (e) => {
      if (!this.pointer.dragged && pointers.size === 1) {
        const hit = this.pick(this.pointer.x, this.pointer.y);
        const ll = this.toLonLat(this.pointer.x, this.pointer.y);
        emit(EV.MAP_CLICK, { hit, lon: ll.lon, lat: ll.lat });
      }
      end(e);
    });
    cv.addEventListener('pointercancel', end);
    cv.addEventListener('pointerleave', () => {
      this.pointer.inside = false;
      this.hover = null;
      this._hoverKey = null;
      this.needsFrame = true;
      emit(EV.HOVER, { kind: null, id: null });
    });

    cv.addEventListener('wheel', (e) => {
      e.preventDefault();
      const rect = cv.getBoundingClientRect();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 100 : 1;
      this.smoothZoomBy(
        clamp(-e.deltaY * unit * 0.0022, -1.2, 1.2),
        (e.clientX - rect.left) * this.dpr,
        (e.clientY - rect.top) * this.dpr,
      );
    }, { passive: false });

    cv.addEventListener('dblclick', (e) => {
      const rect = cv.getBoundingClientRect();
      this.smoothZoomBy(1, (e.clientX - rect.left) * this.dpr, (e.clientY - rect.top) * this.dpr);
    });

    window.addEventListener('resize', () => this.resize());
    // Another tab is showing: keep the clock running, draw nothing.
    if ('IntersectionObserver' in window) {
      new IntersectionObserver((entries) => {
        this.visible = entries[entries.length - 1].isIntersecting;
        if (this.visible) this.needsRedraw = true;
      }).observe(cv);
    }
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    mq.addEventListener?.('change', () => { this.reducedMotion = mq.matches; });
  }

  _startGlide(trail) {
    if (this.reducedMotion || !this.pointer.dragged || trail.length < 2) return;
    const a = trail[0], b = trail[trail.length - 1];
    // A drag that stopped before letting go is meant to stay where it is.
    if (performance.now() - b.t > 60 || b.t - a.t < 8) return;
    const vx = ((b.x - a.x) / (b.t - a.t)) * this.dpr;
    const vy = ((b.y - a.y) / (b.t - a.t)) * this.dpr;
    if (Math.hypot(vx, vy) > 0.15 * this.dpr) this.glide = { vx, vy };
  }

  pick(x, y) {
    const view = this.view;
    for (let i = this.pickers.length - 1; i >= 0; i--) {
      const hit = this.pickers[i](x, y, view);
      if (hit) return hit;
    }
    return null;
  }

  /* ---------------------------------------------------------------- */
  /* Tiles                                                             */
  /* ---------------------------------------------------------------- */

  _tileKey(z, x, y, layerKey = 'base') { return `${layerKey}|${z}/${x}/${y}`; }

  /** Reading a tile also marks it as recently used, so eviction is truly LRU. */
  _cachedTile(z, x, y, layerKey) {
    const key = this._tileKey(z, x, y, layerKey);
    const tile = this.tiles.get(key);
    if (tile) { this.tiles.delete(key); this.tiles.set(key, tile); }
    return tile;
  }

  _getTile(z, x, y, layer = this.provider, layerKey = 'base') {
    const existing = this._cachedTile(z, x, y, layerKey);
    if (existing) return existing;
    const key = this._tileKey(z, x, y, layerKey);
    if (this.failedTiles.has(key) || this.pending.has(key)) return null;

    const n = 1 << z;
    if (y < 0 || y >= n) return null;
    const wrappedX = ((x % n) + n) % n;

    const entry = { img: new Image(), loaded: false, failed: false, z, x: wrappedX, y, layerKey };
    entry.img.crossOrigin = 'anonymous';
    entry.img.decoding = 'async';
    this.pending.add(key);
    entry.img.onload = () => {
      entry.loaded = true;
      entry.at = performance.now();
      this.pending.delete(key);
      this.tiles.set(key, entry);
      this._evictTiles();
      this.tilesArrived = true;
    };
    entry.img.onerror = () => {
      entry.failed = true;
      this.pending.delete(key);
      this.failedTiles.add(key);
      this.tilesFailing = (this.tilesFailing || 0) + 1;
      this.tilesArrived = true;
    };
    entry.img.src = layer.url(z, wrappedX, y);
    return null;
  }

  _evictTiles() {
    if (this.tiles.size <= this.maxTiles) return;
    // Map preserves insertion order, so the least recently used go first.
    let drop = this.tiles.size - this.maxTiles;
    for (const k of this.tiles.keys()) {
      this.tiles.delete(k);
      if (--drop <= 0) break;
    }
  }

  /**
   * Draw the basemap. Fractional zoom is handled by rendering the nearest
   * integer zoom level's tiles scaled to fit, which is what every slippy map
   * does and keeps label sizes stable while zooming.
   *
   * Imagery has no text in it, so on a sharp screen it is fetched one level
   * deeper and lands close to one tile pixel per screen pixel. Labels stay at
   * the normal level, or they would be half the size. The normal level loads
   * first, so a slow connection gets a complete map before a sharper one.
   */
  _drawTiles(ctx, view, area, settled) {
    ctx.globalAlpha = 1;
    ctx.fillStyle = this.provider.background || '#111a28';
    ctx.fillRect(area.x, area.y, area.w, area.h);
    ctx.imageSmoothingEnabled = true;
    // The best filter costs several times more. Nobody sees it mid-gesture.
    ctx.imageSmoothingQuality = settled ? 'high' : 'low';

    const top = Math.min(MAX_ZOOM, this.provider.maxZoom ?? MAX_ZOOM);
    const z = clamp(Math.round(this.zoom), MIN_ZOOM, top);
    const sharper = this.provider.isImagery ? Math.log2(this.dpr) : 0;
    const imageZ = Math.max(z, Math.min(Math.round(this.zoom + sharper), MAX_SHARP_ZOOM, top));

    if (imageZ > z) {
      this._drawLayer(null, z, this.provider, 'base', view, area);
      for (const o of this.provider.overlayLayers || []) this._drawLayer(null, z, o, o.key, view, area);
    }
    const mayFetch = imageZ === z || (settled && !this.pending.size) || this._sharpening;
    this._sharpening = imageZ > z && settled && mayFetch;
    this._drawLayer(ctx, imageZ, this.provider, 'base', view, area, { fetch: mayFetch, settled });

    if (this.provider.isImagery) {
      // A light wash of navy: routes and labels stand out from bright fields.
      ctx.fillStyle = 'rgba(8,26,38,.2)';
      ctx.fillRect(area.x, area.y, area.w, area.h);
    }

    // Hybrid: transparent reference layers (roads, boundaries, place names)
    // composited over imagery. Satellite without labels is beautiful and
    // useless for dispatch; this is what makes it operational.
    for (const overlay of this.provider.overlayLayers || []) {
      if (z > (overlay.maxZoom ?? z)) continue;
      this._drawLayer(ctx, z, overlay, overlay.key, view, area, { settled });
    }
    ctx.globalAlpha = 1;
  }

  /** With no context, only ask for the tiles. */
  _drawLayer(ctx, z, layer, layerKey, view, area, { fetch = true, settled = false } = {}) {
    const isBase = layerKey === 'base';
    const tilePx = view.k / 2 ** z;
    const originX = view.ox, originY = view.oy;
    const minX = Math.floor((area.x - originX) / tilePx);
    const maxX = Math.ceil((area.x + area.w - originX) / tilePx) - 1;
    const minY = Math.max(0, Math.floor((area.y - originY) / tilePx));
    const maxY = Math.min((1 << z) - 1, Math.ceil((area.y + area.h - originY) / tilePx) - 1);
    const now = performance.now();
    let drawn = 0, missing = 0;

    for (let x = minX; x <= maxX; x++) {
      for (let y = minY; y <= maxY; y++) {
        // Whole pixels, so neighbouring tiles meet without a seam.
        const dx = Math.round(originX + x * tilePx);
        const dy = Math.round(originY + y * tilePx);
        const w = Math.round(originX + (x + 1) * tilePx) - dx;
        const h = Math.round(originY + (y + 1) * tilePx) - dy;
        const tile = fetch ? this._getTile(z, x, y, layer, layerKey) : this._cachedTile(z, x, y, layerKey);
        if (!ctx) continue;
        const age = tile?.loaded ? (now - tile.at) / FADE_MS : 0;
        const fade = this.reducedMotion || !settled ? 1 : clamp(age, 0, 1);
        if (!tile?.loaded || (isBase && fade < 1)) this._drawParentTile(ctx, z, x, y, dx, dy, w, h, layerKey);
        if (!tile?.loaded) { missing++; continue; }
        if (fade < 1) { this.fading = true; ctx.globalAlpha = fade; }
        ctx.drawImage(tile.img, dx, dy, w, h);
        ctx.globalAlpha = 1;
        drawn++;
      }
    }
    if (isBase && ctx) { this.tilesDrawn = drawn; this.tilesMissing = missing; }
  }

  /** Scale up an ancestor tile so zooming never flashes empty background. */
  _drawParentTile(ctx, z, x, y, dx, dy, w, h, layerKey) {
    for (let up = 1; up <= 4; up++) {
      const pz = z - up;
      if (pz < MIN_ZOOM) return;
      const f = 1 << up;
      const px = Math.floor(x / f), py = Math.floor(y / f);
      const parent = this.tiles.get(this._tileKey(pz, ((px % (1 << pz)) + (1 << pz)) % (1 << pz), py, layerKey));
      if (!parent || !parent.loaded) continue;
      const sub = TILE_SIZE / f;
      const sx = (x - px * f) * sub;
      const sy = (y - py * f) * sub;
      ctx.drawImage(parent.img, sx, sy, sub, sub, dx, dy, w, h);
      return;
    }
  }

  /* ---------------------------------------------------------------- */
  /* Loop                                                              */
  /* ---------------------------------------------------------------- */

  /** Static content: repainted only after invalidate() or a change of view. */
  addBaseOverlay(fn) { this.baseOverlays.push(fn); }
  /** Work that must run every animation frame even when nothing is drawn. */
  onFrame(fn) { this.frameHooks.push(fn); }
  addOverlay(fn) { this.overlays.push(fn); return () => { this.overlays = this.overlays.filter((o) => o !== fn); }; }
  addPicker(fn) { this.pickers.push(fn); return () => { this.pickers = this.pickers.filter((p) => p !== fn); }; }
  invalidate() { this.needsRedraw = true; }
  /** Only something in the moving layer changed. */
  repaint() { this.needsFrame = true; }

  start() {
    if (this.running) return;
    this.running = true;
    this.lastFrame = performance.now();
    const loop = (now) => {
      if (!this.running) return;
      this._frame(now);
      this._raf = requestAnimationFrame(loop);
    };
    this._raf = requestAnimationFrame(loop);
  }

  stop() {
    this.running = false;
    if (this._raf) cancelAnimationFrame(this._raf);
  }

  _frame(now) {
    const gap = now - this.lastFrame;
    const dt = Math.min(gap / 1000, 0.1);
    // How long the last repaint really held things up, painting included.
    if (this._timing) {
      this._timing = false;
      this.repaintEvery = clamp(Math.min(gap, 400) * 5, REPAINT_MS, REPAINT_MAX_MS);
    }
    this.lastFrame = now;
    this.time += dt;

    this.frameTimes.push(dt);
    if (this.frameTimes.length > 60) {
      this.frameTimes.shift();
      this.fps = 1 / Math.max(this.frameTimes.reduce((a, b) => a + b, 0) / this.frameTimes.length, 1e-6);
    }

    if (this.anim) {
      const t = clamp((now - this.anim.start) / this.anim.duration, 0, 1);
      const e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      this.centre = {
        lon: lerp(this.anim.from.lon, this.anim.to.lon, e),
        lat: lerp(this.anim.from.lat, this.anim.to.lat, e),
      };
      this.zoom = lerp(this.anim.from.zoom, this.anim.to.zoom, e);
      if (t >= 1) this.anim = null;
      this.needsFrame = true;
    }

    if (this.zoomGoal) {
      const g = this.zoomGoal;
      const left = g.zoom - this.zoom;
      const step = Math.abs(left) < 0.004 ? left : left * (1 - Math.exp(-dt * 16));
      this.zoomBy(step, g.x, g.y);
      if (step === left) this.zoomGoal = null;
    }

    if (this.glide) {
      const g = this.glide;
      this.panByPixels(g.vx * dt * 1000, g.vy * dt * 1000);
      const slow = Math.exp(-dt * 5.5);
      g.vx *= slow; g.vy *= slow;
      if (Math.hypot(g.vx, g.vy) < 0.02 * this.dpr) this.glide = null;
    }

    for (const hook of this.frameHooks) hook(now);
    if (!this.visible) return;

    const motion = this.motion();
    const due = this.needsRedraw || this.needsFrame || this.fading || this._coarse || this.tilesArrived
      || motion === 'full'
      || (motion === 'ambient' && now - this.lastDraw >= AMBIENT_MS - 2);
    if (due) this.draw(now);
  }

  draw(now = performance.now()) {
    if (!this.canvas.width) return;
    const view = this.view;
    const W = view.width, H = view.height;

    if (view.k !== this._k || view.ox !== this._ox || view.oy !== this._oy) {
      this._k = view.k; this._ox = view.ox; this._oy = view.oy;
      this.lastMove = now;
      this.needsFrame = true;
    }
    const settled = now - this.lastMove > SETTLE_MS;

    const b = this.baseView;
    const sinceRepaint = now - this.lastRepaint;
    const ratio = b ? view.k / b.k : 1;
    const dx = b ? view.ox - b.ox : 0, dy = b ? view.oy - b.oy : 0;
    let stretched = false;

    if (!b || this.needsRedraw || this.fading
      || (settled && (this._coarse || this.tilesArrived || ratio !== 1))
      || (this.tilesArrived && sinceRepaint > this.repaintEvery)
      || (ratio !== 1 && (sinceRepaint > this.repaintEvery || ratio > 2.2 || ratio < 0.6))
      || (ratio === 1 && (Math.abs(dx) >= W * 0.6 || Math.abs(dy) >= H * 0.6))) {
      this._paintBase(view, settled, now);
    } else if (ratio !== 1) {
      stretched = true;
    } else if (dx || dy) {
      this._slideBase(view, dx, dy);
    } else if (!this.needsFrame && !this.motion()) {
      return; // waiting for the view to settle; nothing new to show yet
    }

    this.needsFrame = false;
    this.lastDraw = now;
    this.draws++;
    if (stretched) {
      // The full stretch underneath fills the rim while zooming out.
      const x = view.ox - b.ox * ratio, y = view.oy - b.oy * ratio;
      this.ctx.imageSmoothingQuality = 'low';
      if (ratio < 1) this.ctx.drawImage(this.base, 0, 0);
      this.ctx.drawImage(this.base, x, y, W * ratio, H * ratio);
      this._coarse = true;
    } else {
      this.ctx.drawImage(this.base, 0, 0);
    }
    this._run(this.overlays, this.ctx, view);
    this._drawScaleBar();
  }

  _paintBase(view, settled, now) {
    this.needsRedraw = false;
    this.tilesArrived = false;
    this.fading = false;
    this._coarse = !settled;
    this._drawTiles(this.baseCtx, view, { x: 0, y: 0, w: view.width, h: view.height }, settled);
    this._run(this.baseOverlays, this.baseCtx, view);
    this.baseView = { k: view.k, ox: view.ox, oy: view.oy };
    this.lastRepaint = now;
    this.basePaints++;
    this._timing = true;
  }

  /** Move the base by whole pixels and paint only what came into view. */
  _slideBase(view, dx, dy) {
    const { width: W, height: H } = view;
    const ctx = this.baseCtx;
    ctx.globalCompositeOperation = 'copy';
    ctx.drawImage(this.base, dx, dy);
    ctx.globalCompositeOperation = 'source-over';
    const strips = [];
    if (dx) strips.push({ x: dx > 0 ? 0 : W + dx, y: 0, w: Math.abs(dx), h: H });
    if (dy) strips.push({ x: 0, y: dy > 0 ? 0 : H + dy, w: W, h: Math.abs(dy) });
    for (const area of strips) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(area.x, area.y, area.w, area.h);
      ctx.clip();
      this._drawTiles(ctx, view, area, false);
      this._run(this.baseOverlays, ctx, view);
      ctx.restore();
    }
    this.baseView = { k: view.k, ox: view.ox, oy: view.oy };
    this._coarse = true;
  }

  _run(overlays, ctx, view) {
    for (const overlay of overlays) {
      try { overlay(ctx, view); }
      catch (err) { console.error('[map] overlay failed', err); }
    }
  }

  _drawScaleBar() {
    const ctx = this.ctx;
    const mpp = metresPerPixel(this.centre.lat, this.zoom);
    const targetPx = 110;
    const rawM = mpp * targetPx;
    const pow = Math.pow(10, Math.floor(Math.log10(rawM)));
    const niceM = [1, 2, 5, 10].map((m) => m * pow).find((v) => v >= rawM) || pow * 10;
    const px = (niceM / mpp) * this.dpr;
    const x = 16 * this.dpr;
    const y = this.canvas.height - 20 * this.dpr;
    ctx.save();
    ctx.strokeStyle = 'rgba(0,0,0,.45)';
    ctx.lineWidth = 3.4 * this.dpr;
    barPath(ctx, x, y, px, this.dpr);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255,255,255,.85)';
    ctx.lineWidth = 1.4 * this.dpr;
    barPath(ctx, x, y, px, this.dpr);
    ctx.stroke();
    const label = niceM >= 1000 ? `${niceM / 1000} km` : `${niceM} m`;
    ctx.font = `${10 * this.dpr}px ui-monospace, monospace`;
    ctx.textAlign = 'left';
    ctx.lineWidth = 3 * this.dpr;
    ctx.strokeStyle = 'rgba(0,0,0,.55)';
    ctx.strokeText(label, x, y - 8 * this.dpr);
    ctx.fillStyle = 'rgba(255,255,255,.92)';
    ctx.fillText(label, x, y - 8 * this.dpr);
    ctx.restore();
  }
}

function barPath(ctx, x, y, px, dpr) {
  ctx.beginPath();
  ctx.moveTo(x, y - 5 * dpr);
  ctx.lineTo(x, y);
  ctx.lineTo(x + px, y);
  ctx.lineTo(x + px, y - 5 * dpr);
}

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const lerp = (a, b, t) => a + (b - a) * t;
const wrapLon = (lon) => ((((lon + 180) % 360) + 360) % 360) - 180;

export { MIN_ZOOM, MAX_ZOOM };
