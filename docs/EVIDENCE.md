# Evidence

Every claim CarbonRoute makes, the command that checks it, and where it stops
being true. Everything here runs with Node alone. Nothing to install.

## 1. The optimiser is good

**Against every possible plan.** On problems small enough to list every plan, we
list them all and compare. `node bench/exact.mjs 40`

> 39 of 40 cases: the best plan that exists. 3,98,160 plans checked one by one.
> The one miss was 0.182% above the best.

**Against published problems.** These are standard problems used in routing
research, with known best answers. "App seed" is what the app itself would
return; mean and worst cover three seeds. `node bench/run.mjs`

| Problem | Stops | Best known | CarbonRoute, app seed | Gap | Mean gap | Worst gap | Time |
|---|--:|--:|--:|--:|--:|--:|--:|
| E-n13-k4 | 12 | 247 | 247 | 0.0% | 0.1% | 0.4% | 0.8 s |
| B-n31-k5 | 30 | 672 | 672 | 0.0% | 0.0% | 0.0% | 2.5 s |
| A-n32-k5 | 31 | 784 | 784 | 0.0% | 2.2% | 5.5% | 2.2 s |
| CMT1 | 50 | 524.61 | 533.0 | 1.6% | 1.3% | 2.2% | 2.9 s |
| CMT2 | 75 | 835.26 | 845.3 | 1.2% | 2.8% | 4.1% | 3.2 s |
| CMT3 | 100 | 826.14 | 840.4 | 1.7% | 1.0% | 1.7% | 6.1 s |
| X-n101-k25 | 100 | 27591 | 28049 | 1.7% | 2.0% | 2.7% | 2.8 s |

The same benchmark on version 2.0 of this app gave mean gaps of 30 to 210% on
every problem above 13 stops.

*Limit: it is a heuristic. On a real day it is good, not provably perfect.*

## 2. Weighing carbon is worth something

Almost any routing tool beats dispatching by hand, so that is not the fair test.
The fair opponent is the same optimiser told to care only about cost. We plan 30
different made-up order books on real Jamshedpur roads. `node bench/value.mjs 30`

| Weights | Days | CO₂e vs cost-only: mean | best day | worst day | Cost vs cost-only | Days cleaner | CO₂e vs by hand |
|---|--:|--:|--:|--:|--:|--:|--:|
| balanced | 30 | −2.0% | −16.5% | +2.1% | +0.4% | 15 of 30 | −52.3% |
| greenest | 30 | −4.4% | −20.2% | +0.0% | +2.6% | 26 of 30 | −53.7% |

**Say this:** *"On our Greenest setting, across 30 test days, weighing carbon cut
CO₂e by 4.4% beyond a cost-only optimiser, for 2.6% more money."*

**Do not say** that the demo day's 14 to 15% is typical. It is near the top of
that range. On about half the days, Balanced and cost-only are equally clean.

*Limits: "by hand" is a deliberately simple rule (booking order, least-loaded
vehicle), not a measurement of any company. The orders are made up. Many
near-cheapest plans exist, so the cost-only opponent lands within about 1.7% of
the cheapest plan we have ever found for it.*

## 3. The electric van is cleaner than the diesel van

| If… | Demo day CO₂e vs cost-only | 6 other days, mean | e-Van vs diesel van, same round |
|---|--:|--:|--:|
| As shipped | −14.6% | −0.8% | −47.5% |
| Grid flat all day | −14.6% | −1.5% | −40.6% |
| Grid 10% dirtier | −5.3% | −0.2% | −42.3% |
| Grid 15% cleaner | −15.7% | −2.8% | −55.4% |
| Charger wastes 24% | −12.0% | −1.8% | −41.3% |
| e-Van uses 20% more | −11.0% | −11.6% | −37.4% |
| Diesel van does 22 km/L | −14.2% | −2.5% | −41.7% |
| Diesel van does 17 km/L | +0.0% | −1.4% | −54.0% |
| Diesel van does 22 km/L and traffic never slows its mileage | −9.9% | −1.6% | −8.9% |
| Diesel costs 20% more | −13.3% | −0.9% | −47.5% |
| Wages 30% higher | −15.4% | −5.9% | −47.5% |

`node bench/sensitivity.mjs`. The e-Van stays ahead even when the diesel gets its
best listed mileage and traffic never hurts it. The benefit of weighing carbon
moves around a lot between cases, and in one of them it is zero on the demo day.

The Electric page also shows, for each round, the diesel mileage that would prove
us wrong. On the demo day that is about 18 to 19 km/L, against a modelled 10 to 12.

*Limits: running emissions only. Making the vehicle and its battery is not
counted, and neither is the purchase price.*

## 3b. Does buying an EV pay? Often not

Comparing one round in two vans (above) flatters the EV, because it only looks at
rounds an EV already does well. The EV Switch Report asks the buying question.

| Day | Best candidate | Its round | Saves a month | Earned back in | Most it is worth | Answer |
| --- | --- | --- | --- | --- | --- | --- |
| Heavy goods, 2 EVs already | VAN 03 | 105 km, 1,260 kg | ₹3,580 | 15.4 years | ₹9.61 lakh | Do not buy |
| Light parcels, no EVs yet | VAN 04 | 147 km, 714 kg | ₹11,265 | 2.9 years | ₹13.23 lakh | Only at the right price |

At the listing price of ₹11.3 lakh, the light day fails one stress test of seven.
It passes all of them below ₹10.79 lakh.

**Is there a charger where it needs one?** For VAN 04, yes, on paper. HPCL lists a
60 kW charger at Kanan Filling Station, near Ghatshila. By OSRM road distances it is
on the way from Mango to Ghatshila, with no extra distance. The van would arrive at
11:43 with 48% left and charge to 91% in about 82 minutes. No delivery becomes late.
It could also queue 65 minutes there every day and still pay back at the listing price.

An early version of this check used straight lines. It chose a different stop and
called the detour 1 km. The real road detour there is about 20 km, so the check now
refuses to answer without road distances.

*Limits: nobody has visited this charger. The listing does not say which plug it has
or whether it works today. Charging at half speed above 80% is our guess.*

**The weakest number is the diesel mileage.** On the light day our model gives VAN 04
about 12.5 km/L. At the listing price, if the real van does better than about
14.4 km/L, the EV no longer pays back in five years. The listing for that diesel van
says 17 to 22 km/L, though not loaded in town. So measure it before buying.

**The Van Diary does that.** An owner logs each day's distance, load and fuel.
Mileage is measured between full tanks, and every logged day is costed again with an
e-Van, so nothing rests on one repeated day. It gives no answer before 7 working days
and 2 full tanks. *Limits: the electric side is still modelled, at 25 km/h, and no
real owner has used the diary yet.*

We also checked the two e-Vans the heavy day already has. Planned for lowest cost,
that fleet costs ₹7,405 a day. An all-diesel fleet costs ₹7,402. **On that day the
two EVs save no money at all.** What they save there is carbon.

Load decides it. The diesel van takes 1,300 kg and the e-Van 1,000 kg. On the
heavy day the vans are nearly full, so an e-Van pushes work onto other vehicles.

How the report stays honest:

- If the EV can do the round, nothing else in the plan moves. An earlier version
  replanned the whole fleet for every swap, and its verdict on the truck changed
  with how long the search ran. That version was thrown away.
- "Switch" needs all seven stress tests to pass, one at a time.
- Interest is counted. Resale value at the end is not.

*Limits: one made-up day repeated for five years. Prices come from listing sites
and were not confirmed with a dealer. Insurance, tax, subsidies and a new battery
are left out. `node bench/switch.mjs` repeats this table.*

## 4. Charging time, not driving time

An electric vehicle's carbon depends on when its battery is **filled**, not when
it is driven. Version 2.0 had this wrong. India's cleanest hour is about 19%
below its dirtiest, so charging at midday helps, but it does not halve anything.

*Limits: the 19% is national, from 2022 data. Eastern India may be flatter. The
exact hourly shape is our assumption. We use average intensity, not marginal: what
one extra charger causes can differ.*

## 5. Where the figures come from

The Electric page lists every figure, its source, and whether it is published,
reported or our own assumption. The list lives in `src/config.js` as `SOURCES`.

## What we do not claim

- Live traffic. Congestion is a time-of-day model on top of real road times.
- Charger locations. A charging stop assumes a fast charger is reachable. On the
  demo day, the Ghatshila and Musabani round needs one.
- Hills. There is no elevation data yet.
- Measured savings. No real fleet has run this.
