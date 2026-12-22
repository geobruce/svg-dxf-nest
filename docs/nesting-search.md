# Reducing sheet count on mixed jobs

The local benchmark uses 102 parts of 96 types on 3050 × 1525 mm sheets.
Nine sheets require 73.83% nominal area utilization. A saved nine-sheet layout
establishes feasibility. Its first recorded nine-sheet result occurred at
314.673 seconds. The replay reads the input job and ignores saved placements.

## What changed

* [Bambu Studio's placement objective](https://github.com/bambulab/BambuStudio/blob/master/src/libslic3r/Arrange.cpp)
  rewards close alignment with neighbors. One additional genetic search candidate
  scores the combined area of a pair divided by its enclosing rectangle, weighted
  by the square root of the smaller-to-larger area ratio. The original area-first
  candidate remains in the population. Both use the same feasible regions.
* [Large neighborhood search for irregular bin packing](https://www.sciencedirect.com/science/article/pii/S0377221726005941)
  separates sheet assignment from single-sheet feasibility. Here, workers try
  disjoint transfers from the last sheet, then use overlap separation on each
  destination. Concurrent successful transfers
  can be combined after rechecking the destination, ownership, clearance and fitness.
* [Sparrow](https://arxiv.org/abs/2509.13329) optimizes strips. The app already
  uses it to improve individual sheets. On eligible jobs, the opening allocation
  gives half the workers to separation and a quarter to Sparrow for 12 seconds
  from the first complete layout, then resumes adaptive allocation.

## Experiments on the saved input

* [MergeDJD](https://arxiv.org/abs/2603.00484) merges complementary pieces
  before placement. Extending the existing exact pair planner to one-offs among
  the largest 12 eligible types took 14.7 seconds in one trial and still needed
  ten sheets. The planner uses no-fit polygons, so this timing measures our
  adaptation rather than the paper's corner-based merge algorithm.
* [PackingSolver's tree search](https://github.com/fontanf/packingsolver/blob/master/src/irregular/tree_search.cpp)
  maintains a trapezoid skyline. A cheaper 32-row approximation with all rotations
  left 49–56% of the last sheet occupied across six scoring weights. It was
  excluded from the default search.
* Neighbor scoring with preferred rotations reduced the initial last-sheet area
  from 61% to 43% in a direct comparison. The percentage measures part area on
  that sheet divided by full sheet area. It does not measure reusable offcut size.
* Before multi-sheet reconstruction, three 20-second trials on eight workers placed all 102 parts and
  passed validation. All needed ten sheets. In seed order 1000, 1001, 1002,
  the last sheet held 9, 8 and 8 parts, occupying approximately 26%, 25% and 25%.
  The earlier comparison runs without the new scheduling, merging or neighbor
  score left 16, 11 and 10 parts. These small samples are exploratory.
  The sheet-count goal remains open.

## Multi-sheet reconstruction

When adaptive separation is available, one worker can rebuild the last sheet
and the two or three least occupied earlier sheets from scratch. This path
requires identical stock, a complete layout, sets disabled and a flexible
placement order. It starts when the last sheet is at most 40% full and the
selected parts would use at most 90% of the reduced capacity by area.
The pool is limited to 64 parts. The worker tries area order, the existing
groups, and changes to placement order and rotation. Each attempt first
withholds the last sheet. A partial gain must reduce both leftover area and
part count, fit the remaining parts back on the last sheet and improve the
full layout score. The engine validates the complete replacement before use.

Each task has a 750 ms budget checked between attempts and a limit of 32
attempts. An evaluation in progress can exceed that budget. At least nine
other tasks start between reconstructions.

| Seed | Completed reconstructions | Improved best | Parts on sheet 10 | Sheet 10 fill |
|---|---:|---:|---:|---:|
| 1000 | 6 | 0 | 7 | 20% |
| 1001 | 7 | 2 | 5 | 23% |
| 1002 | 5 | 1 | 10 | 32% |

These eight-worker, 20-second trials passed validation and still required
ten sheets. The six-strip regression case in `test/separate.test.js`
checks a successful three-to-two reduction and rejection of an invalidated
replacement.

## Geometry-aware sheet selection

For identical plain rectangular sheets, a grid with 48 cells on the long
side samples placed outlines. Holes count as occupied. A summed-area table
estimates how much material intersects a moving part's bounding rectangle.
The estimates rank moves only. Exact placement and full layout validation
decide whether coordinated moves are accepted. Jobs above 32 sheets or
512 parts skip the grid to bound scheduling work.

The planner ranks reconstruction destinations by occupied area fraction
plus 0.6 times the average minimum overlap fraction for up to six large
remaining parts. It can spend up to a third of the reconstruction budget
trying to move a blocker to another sheet while placing a remaining part
in its place. The scheduler uses two moves per chain.

For seeds 1000–1002 the two-move trials left 8, 6 and 10 parts on the
last sheet (24%, 18% and 29%). All passed validation. Extending chains to
three moves left 7, 10 and 11 parts. Ranking groups by the best destination
for each part with a shorter chain budget left 11, 9 and 10. Only the
two-move scheduler was retained. These trials do not establish a consistent
advantage over the earlier area-based ranking.

## Combined experimental search

The two controls under **Experimental multi-sheet search** are off by
default. The distance kernel runs automatically when available.

* **Combine saved sheets and repair overlaps** keeps up to 400 distinct
  part assignments from the current run in memory. A bounded exact-cover
  search branches on an uncovered part with few candidate sheets. It
  stops after 1,200 search nodes, so failure does not prove infeasibility.
  Complete covers keep the stored positions and go through full validation.
  No debug archive or previous job is used to initialize the library.
* If a cover is unavailable, the worker temporarily removes the last sheet,
  spreads its pieces across the remaining sheets and repairs conflicts in
  rounds. It can transfer a part in conflict to another sheet. Unchanged
  sheets require no repair. The worker may also offer a separately validated
  full layout that keeps the last sheet and uses a successfully repaired bin.
  Speculative overlaps never go to the preview. The target is one sheet
  fewer than the incumbent, so ten sheets trigger a nine-sheet attempt.
  This requires adaptive separation, identical rectangular stock without
  keepouts, at least five sheets in the queue, at most 512 instances,
  compact sets off and flexible order.
* **Group shapes and align long edges** adds one genetic candidate on jobs
  with at least 24 types and five available sheets, true shapes and flexible
  order. It estimates shape families by bounding-box fill and aspect ratio.
  It favors early placement of irregular rails and wedges, keeps narrow
  rectangular fillers for later, and scores allowed orientation candidates
  by box area, row height and dominant hull edge direction. The normal
  placement engine still applies grain and rotation restrictions.
* The nearest-edge loop in indexed separation uses double-precision
  WebAssembly with a 4 MiB cache per participating worker. JavaScript handles
  small outlines, oversized data and unavailable WebAssembly. Rebuild the
  checked-in module with `node tools/build-nearest.js` with wabt 1.0.37
  available to Node. No assembler is needed to run the app.

For seeds 1000–1009 the combined configuration found a complete validated
ten-sheet layout in every trial. None reached nine sheets in 20 seconds.
The final sheet held 13, 10, 12, 12, 10, 10, 5, 9, 11 and 14 parts.

In a separate paired comparison, the previous search and all five changes
together each used ten sheets in all three trials. The table shows how
many parts remained on the final sheet. Lower counts alone do not prove
better material utilization.

| Seed | Previous search | Combined |
|---|---:|---:|
| 1000 | 13 | 14 |
| 1001 | 9 | 13 |
| 1002 | 14 | 8 |

These trials preceded the second WebAssembly kernel. An instrumented run
showed 55.7% of measured self time in polygon clipping, 16.6% in Minkowski
convolution and 2.0% in separation depth. These figures are diagnostic
and sensitive to profiling overhead. The second kernel tests edge directions
in batches in `tools/sweep.wat`. On 200 real-part polygon sums, two runs
took 6.77–6.86 seconds versus 6.93–7.06 seconds in JavaScript. The exact
polygons matched. Neither that result nor the nearest-edge microbenchmark
establishes an end-to-end speedup.

## Reproduction

Run each seed separately on an idle machine. The archive is local and is not
part of the source distribution.

```powershell
foreach ($seed in 1000..1009) {
  node tools/replay-nest.js debug/nest-debug-20261220-131302.zip 20 8 $seed --target=9 --baseline
  node tools/replay-nest.js debug/nest-debug-20261220-131302.zip 20 8 $seed --target=9 --all
}
```

The command reports the first validated complete layout at or below the requested
sheet count and checks the final best layout. Validation allows 0.01 mm numerical
tolerance. A repeat of seed 1000 measured a 1.99985 mm minimum gap with 2 mm
requested. Inspect the reported distance for strict clearance requirements.
The command exits unsuccessfully for
unplaced parts, failed validation or a missed target. The time limit applies to
search. Archive loading and final validation are outside that budget.
Worker scheduling varies across runs, even with fixed seeds.

## Paired search

The local **More examples → Staircase** option and `?example=staircase` load
the four drawings, ten available sheets, a single worker, and the tested
rotation and pairing settings. Press Start to run the search from scratch.
The drawings stay out of version control. Rebuild `examples/staircase.zip`
with `node tools/staircase-example.js` from the original local debug archive.
The generated archive contains the source DXFs and import options only.

For jobs with at least 24 types and two or more sheets, the paired search
also checks for axis-aligned rectangular parts on identical rectangular
stock. It tries multiple orderings, placing parts into maximal free rectangles
and favoring close fits. It validates candidates with the original geometry.
Use `node tools/compare-pairs.js 05 19000 portfolio` to replay the rectangle
trial. Timings from this command measure the candidate within one process.

The local reference consists of nine CutNest DXFs. To measure them independently,
run `node tools/inspect-cutnest.js debug/nest-debug-20261220-131302.zip debug/cutnestfiles`.
This measurement assumes identical rectangular sheets at the origin. It samples
outline clearances and matches parts by area. Bounding boxes within 1 mm agree
for 64 of 102 parts with the saved angles, 91 with smallest-box rotation, and
99 with edge alignment as well. Equal boxes do not prove equal outlines.

The new candidate is opt-in. Enable **Group shapes and align long edges** and
**Also try parts turned to their smallest box**. Use true shapes, four rotations,
loose parts (sets off), and turn off largest-first. It runs on jobs with at least
24 types and five sheets. For the staircase trial keep edge alignment, snug
lookahead, patterns, other experimental options and the drawn seed off. Use one
worker. The original job permits mirroring, with 2 mm spacing and margin.

The solver receives no reference coordinates. It shortlists slender shapes of
similar dimensions and scores contact points on their no-fit polygons by the
fraction of the combined bounding box filled. It keeps complementary pairs as
units for one candidate and tries order and orientation changes. Each stock
type has a tree of successful placement prefixes. A rejected part can reuse
the same prefix because it added no obstacle. Better candidates are rebuilt
and checked against the original geometry before display. The first generation
can spend up to about 19 seconds on this worker, with intermediate results
shown during refinement. A fixed local random sequence keeps this candidate
reproducible across runs. Repeats measure runtime stability on one input.

## Running the comparisons

The local CutNest refinement comparison uses the same saved starting layout
for each variant. Keep the two batches of trial inputs and returned DXFs under
`debug/cutnest-trials` and `debug/cutnest-trials-2` respectively, with batch
two returns in `finished`. From PowerShell run

~~~powershell
$jobs = 1..17 | ForEach-Object { '{0:D2}' -f $_ }
node tools/compare-pairs.js ($jobs -join ',') 19000 portfolio
node tools/extend-bench.js $jobs
node tools/read-cutnest.js
~~~

Open `debug/cutnest-all.html` for the comparison. The additional search uses
an approximate nine-second budget, checked between operations. The combined
pass first ranks irregular contacts by depth saved, then redistributes loose
parts across sheets. Even quantities also allow a half-job trial that repeats
dense sheets and repacks the combined remainder. The original search streams
its results before this extra work starts. Timing to first solution and total
refinement time are separate measurements.

~~~sh
node tools/search-lab.js debug/nest-debug-20261220-131302.zip 20 1 10 pairs -
node tools/search-lab.js debug/nest-debug-20261220-131302.zip 20 8 1 "*" m-gussets,m-brackets
~~~

The first command measures the paired candidate. The second screens the
baseline, individual options and combinations. Use `race` in place of `"*"`
and increase the seed count to repeat the baseline and strongest challenger.
Logs and the first qualifying layout per variant go under `benchmark/`.
The timer starts before core construction and worker startup. Loading the ZIP,
preparing the input and independent verification are outside the search timer.

For browser timing, install Python Playwright and its Chromium, then run
`python tools/browser-pairs.py debug/nine-sheets-paired.zip 10` at the project
root. The browser gets only the sources and debug settings. The clock starts
immediately before Start. Each trial launches a new browser and checks its
result against the original job with zero clearance tolerance in the independent
validator. For this job, enable merging identical parts at import to recover
the 96 types from the four source files.

On this machine, ten fresh headless Chromium runs of the staircase input
reached nine sheets in 13.026 to 13.860 seconds (mean 13.351 seconds), all
with 102 parts, a minimum gap of 2.0036 mm and no margin violation. The
eight-worker paired and combined searches missed the 20-second deadline in
the initial screen. In three-second smoke tests with eight workers, baseline,
paired and combined settings all produced three sheets for m-gussets and four
for m-brackets. These small jobs exercise fallback behavior.

Sheet nine of the paired result holds 23 parts and 86.5% material by area.
The CutNest reference holds three parts there at 10.04%. Concentrating waste
into one reusable offcut remains a separate objective.

* `progressive` tries coarser geometry on selected workers.
* `clipper2` uses the bundled WebAssembly clipping library on selected workers.
* `shareNfp` shares no-fit polygons within a job. Browsers without shared
  memory use a bounded transfer queue.
* `persistentRepair` resumes a global separation attempt across worker slices.
* `all` combines these four. `aligned` enables smallest-box rotation alone.
  `pairs` adds the paired search to aligned, `combined` also enables all four
  options, and `edges` combines pairs, shared geometry and edge alignment.

## Consolidating the last two sheets (December 22)

The paired search now tries to combine the final two sheets if at most
eight pieces are left on the last one. It tries enclosing rectangles for
nearly rectangular pieces, then validates the original shapes, angles,
inventory and spacing before reporting any change. Earlier sheets stay
fixed. The paired search continues independently. When it catches up with
a less crowded final sheet, it can compact that alternative too.

Local test command (one worker, the four source drawings, no saved placements)

```sh
python tools/browser-pairs.py debug/nine-sheets-paired.zip 10
```

In the new baseline run, 8 of 10 fresh Chromium sessions reached nine
sheets in 20 seconds. With consolidation enabled, 10 of 10 passed. Times
to the first nine-sheet layout in seconds were 9.248, 9.732, 9.207, 9.477,
9.530, 9.631, 9.369, 8.441, 6.507 and 6.639 (mean 8.778). Each result
passed the original-outline check with zero added validation tolerance.
Runs measure timing variation on the same deterministic input. The original
314.673-second recording used different settings and is not a controlled
speed comparison.

A separate check of the final local `?example=staircase` preset reached
nine sheets at 6.52 s in the app trace. After further refinement, the
last sheet used 2728.623 mm of its 3050 mm length, compared to 3035.881 mm
in the previous paired layout. That leaves a 321.377 mm strip before
allowances for cutting it free. All 102 instances passed with a minimum
gap of 2 mm. Eight global repair attempts on each of the two nine-sheet
layouts did not produce eight sheets. Feasibility remains unknown.


## Adaptive worker limits

Maximum workers covers both nesting and Sparrow search workers. Separation
shares the nesting pool. The effective limit also respects the number of
logical cores reported by the browser. At 10,000 or more input part vertices
across distinct types, the limit is four because each worker owns geometry
caches. This is a conservative estimate based on drawing complexity.

With adaptive scheduling enabled, preparation and the paired opening search
start with one worker. The opening search releases its priority when it
reduces the sheet count, finishes, or reaches 12 seconds. Ordinary search
can grow to two workers before the first layout and four after four seconds
or a layout. After eight seconds without a better layout, the scheduler
can ramp up to the effective limit. It adds at most one slot per half-second
tick. Busy workers finish their current task before handing the slot back.
The status display shows active search workers and the effective limit.

## Local CutNest regression runs

The trial drawings are local inputs in `debug/cutnest-trials/` (01 through 05)
and `debug/cutnest-trials-2/` (06 onward). Run `npm run test:cutnest` for a
fixed area-sorted placement and `npm run test:cutnest:portfolio` for a fresh
search with a two-second target per drawing. The latter can run longer
while a geometry operation finishes. Each case runs in a separate process.

Both commands check IDs, quantities and original outlines with no added
validation tolerance. They emit one JSON record per trial, including
sheet count and final used width. Missing drawings, invalid placements,
timeouts and unplaced parts produce a nonzero exit. The default list covers
01 through 19. Select a subset with `node tools/cutnest-baseline.js 03,10,11 --portfolio`.
Neither run uses saved layouts as starting positions. Test the browser
scheduler separately with the staircase example.
