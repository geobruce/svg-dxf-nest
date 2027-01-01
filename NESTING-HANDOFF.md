# Nesting handoff

Updated 2026-12-22. All four phases implemented. Local branch nesting/four-way-compaction. No push requested.
Latest verified rollback point: eb9db08490fa4ab5df43fdee16dba7b9d11fe090 (all four phases). Earlier a75571b (pocket preassembly), 5701555 (multi-sheet exchanges), 220f2a5 (gap maps). Original pre-phase fallback 8b03acc.
Use git log -8 --oneline and git status -sb first. A documentation commit may follow the latest code checkpoint. To compare safely use git worktree add --detach ../nest-compare <verified-hash>. Keep any uncommitted changes. Private input files are ignored and stay local. Leave unrelated examples/test_obj3.svg, examples/testobj1.dxf and examples/testobj2.dxf alone.

## Work queue

1. Completed. js/nest-core.js creates U assemblies. js/search-lab.js tries them as secondary candidates after the primary seed. node test/pocket-assembly.test.js --stairs covers the private fixture. The real host type 6 paired with types 49 and 58. The observed standalone assembly produced 10 valid sheets and should never replace a better 9-sheet incumbent. Public eight-vertex U test and set tests passed.
2. Completed and reviewed in js/separate.js gapMaps and test/gap-maps.test.js. Outline spans respect rotation, grain and allowed holes. Gap estimates rank candidates only. Tests passed: gap-maps, separate and separate-speed. Rank usable gaps by geometry and dimensions rather than gross area.
3. Completed. Core, multi-exchange, four-way and separate tests passed. Deadline passed through the production repack caller. Changes in js/nest-core.js compact and test/multi-exchange.test.js. Exchange parts across multiple sheets with transactional validation.
4. Implemented and reviewed. Strategy feedback, gap map, separation, timing, search-lab and allocator tests passed. Separate.createDriver learns only from accepted improvements per time by geometry and task variant. Same search history survives worker-only resume. New tests in test/strategy-feedback.test.js.

## Continuation and checks

Use Astra for planning and review and smaller agents for implementation and bounded test runs. Update this document at each transition. Check git diff before resuming any partially implemented phase. Commit verified work locally and record the commit hash here. Keep main unchanged.

Baseline: staircase 9 sheets, 8.93 s in last strict Chromium trial. Target 9 valid sheets within 20 s. Default two workers, maximum four on detailed drawings. Local baseline preview http://127.0.0.1:8773/?example=staircase if running.
Run python -u tools/browser-pairs.py debug/nine-sheets-paired.zip 1 for a fresh strict browser check.
Run node tools/cutnest-baseline.js 01,02,03,04,05,06,07,08,09,10,11,12,13,14,15,16,17 --portfolio and repeat without --portfolio. Original 01-17 placed 720/720 with strict geometry. Portfolio sheet counts 4,3,4,4,2,4,4,4,4,1,2,2,3,4,2,2,7. Timing varies. The default npm run test:cutnest includes 18/19, which are missing locally. Do not substitute 17b/17c exports.

## Integration notes

The four features were developed in parallel and landed in order 2, 3, 1, 4. Each code checkpoint includes earlier commits. The heading above names the last verified code commit, which may have a later documentation-only commit.

- U preassembly currently looks for straight-sided axis-aligned openings in input coordinates. Rounded backs work. Candidates allow up to three protruding long rectangles. The paired search tries this after its first result, then verifies each expanded layout. A visually occupied pocket does not override sheet count or fitness.
- Gap matching rasterizes the actual outline on a grid up to 48 cells per axis. The result is a ranking estimate. Check candidate validity with the exact engine. Irregular stock keeps its old fallback.
- The exchange search can displace an additional blocker onto a third sheet. It keeps trial states private, checks the changed sheets, and commits only complete improvements. Route exploration has a deadline and a probe cap.
- Adaptive separation tracks accepted improvement per elapsed time for task variants and geometry classes, with decay. Tiny drill holes are ignored when classifying frames. State is local to the search, survives worker-only resume and resets on a fresh start. Inspect NestApp.run.strategyHistory during a run. Rejected worker results earn no reward.

## Validation log

- Both local 01-17 modes placed 720 of 720 with zero strict errors. Fixed placement used 64 sheets across jobs and the two-second portfolio used 56, matching the prior sheet counts. Timed trailing edges vary. No evidence of a sheet-count gain on this suite. Tests 18 and 19 still need the original inputs.
- The four-phase tests are in the npm test chain. Focused commands are node test/pocket-assembly.test.js --stairs, node test/gap-maps.test.js, node test/multi-exchange.test.js and node test/strategy-feedback.test.js. Omit --stairs on a clean checkout without the private archive.
- At 8b03acc the legacy orientation test failed because it expected the GA winner to be mirrored. Its independent winning-layout check remains. The new explicit mirror fixture checks the same full job without grouping, plus compaction and distribution.
- A 48-second run on the combined build before the drill-hole classification refinement retained 9 sheets, no unplaced parts, 2 mm minimum distance. The first three trial buckets revealed drill holes classified ordinary parts as frames, now corrected.

- Final preview http://127.0.0.1:8775/?example=staircase (local snapshot, available while the server is running). First nine sheets at 12.668 s with 8 requested workers, 4 effective. At 40 s all 102 placed, original outlines validated with 2 mm minimum gap. Final bounding right edge 2836.426 mm, sampled renderer peak 985 MiB. This does not beat the best prior offcut. No long-term memory guarantee. Focused tests and benchmarks were run, not the full npm suite.

## Next session

No unfinished phase. To continue, read this file first, run git status -sb and compare git log -8 --oneline. For a fresh preview, serve a localhost-only snapshot of index.html, js, css, lib and examples/staircase.zip. Do not publish the archive. Keep a local code checkpoint and update this log after each change.
Suggested next experiment: try additional filler choices and host orientations while preserving the original 9-sheet incumbent. Measure accepted improvements across repeated runs at fixed time budgets. The observed standalone U candidate still needs one extra sheet, and quick slender transfers had no accepted wins in the 40-second sample. Obtain original trials 18 and 19 when available.

## 2026-12-23 check and fix (Claude, branch nesting/speed-workers from 2e5769d, not merged, not pushed)

- Measured with python -u tools/browser-pairs.py debug/nine-sheets-paired.zip N (1 worker): 6e01cb9 6.9 s, 873f9aa..a75571b about 9.5 s, eb9db08/2e5769d 13.9-14.9 s to nine sheets. The 8.93 s in this file was not reproducible.
- Cause: the paired search is time-driven (deadline windows), so small timing changes flip its path. Biggest flip: the wall-clock back-off in refinePairs (if a 25 ms repack attempt was slow, no repack for 2.5 s). Removed. Second: NFP cache evictions at 350000 vertices; raised to 1500000 (cfg.nfpCacheVertices; outer 400000).
- Result: 8.3-9.4 s (mean 8.9 s), 5/5 strict passes. CutNest 01-17 portfolio unchanged: 56 sheets, 720/720, 17/17 strict. npm test passes.
- Workers, 90 s staircase, one run each (scratchpad workers-mem.py): 4 workers 2923 mm last sheet, peak 1.6 GB; 8 workers 2637 mm, 2.4 GB; 16 workers 2923 mm, 4.7 GB. Memory goes up and down (no leak seen), about 300 MB per worker on this drawing. Cap for detailed drawings is now 8 when navigator.deviceMemory >= 8, else 4 (Firefox reports none: 4).
- Lesson: time-to-nine-sheets on one job is noisy and path-dependent; compare with 3+ runs per version and avoid wall-clock thresholds in search decisions.

## 2026-12-23 repeatable search and largest offcut (Claude, branch nesting/offcut from 32cfde7, not merged, not pushed)

What changed
- Repeatable search (js/search-lab.js, js/nest-core.js). The paired search no longer decides by the clock. Budgets are steps: refinePairs iterations (shared meter across its phases, planned from pairTimeMs and a job-based cost evalMs = 0.0003 ms x vertices x parts + 0.5 ms x parts), rectangleSearch iterations (30 per planned ms), packEnvelope/repackTail tries, compact room tries (0.3 per planned ms) and squeeze attempts (0.1 per planned ms). Wall clock is only an outer stop (3 x the plan in the lab, 2 x in compact). Randomness is seeded: cfg.seed (default 0 = the old streams) is added to every seed; compact and exchangeSheets use a seeded generator instead of Math.random. test/determinism.test.js: same job and seed gives the same layout twice, one run under 6 CPU burners. Staircase in node: identical hash with and without load.
- Offcut (js/offcut.js, exported as NestCore.measureOffcut / largestEmpty, test/offcut.test.js): largest axis-aligned empty rectangle per sheet that keeps spacing from every part, margin from the edge, keepout gap from no-cut zones. Raster at 3 mm over the real outlines (covers every touched cell, grows by the spacing), then stretched on the exact outlines; a full strip counts. nest-core uses a cheap box-only form in finish (ocOf, cached per sheet state).
- Objective (finish): sheets first (unchanged), then the largest offcut on any sheet (weight 0.4 of the smallest sheet), then last-sheet extent (0.25, was 0.5), then fullness of earlier sheets (0.15, was 0.3); together still below one sheet. chooseTail/tailCost, exchangeSheets score and the lab's refinePairs use it; adopt/adoptLayout with maxFitness and the app's offerBest compare finish fitness, so everything is consistent. refinePairs compares part area on the last sheet for the first half of its steps (that finds the sheet count) and the fitness in the second half.
- Emptying step: core.emptyOffcut / emptyOffcut() in nest-core takes the sheet with the least part area (any sheet), moves its parts into other sheets (smallest first, then biggest first) with placeOne on private copies, keeps it only if the changed sheets are clear on the true outlines and the score is better; the sheet with the largest offcut becomes the last. Run inside compact (after exchangeSheets, cfg.offcutTries, default 8) and by the lab after the paired search (polishOffcut, verified by adoptLayout). cfg.offcutPolish=false and cfg.offcutObjective=false turn them off.
- UI: "Largest offcut W x H" as a third line on the label of the sheet that has it (js/app.js offcutFor, i18n view.offcut in en, nl, fr, es), and result.largestOffcut in the debug package info. js/offcut.js is loaded by index.html and both workers.
- tools/bench-suite.js: node tools/bench-suite.js [--seeds=3] [--jobs=..] [--ms=2000] [--stairs-ms=19000] [--json=f] [--measure=path/to/nest-core.js]. Run it from the folder that holds debug/. Prints per job and the median sheets, placed/total, strict (0.01 mm; * = not exact at 0 mm), ms to the final sheet count, offcut. For the "before" numbers run a copy of the tool inside a checkout of 32cfde7 with --measure pointing at this branch's js/nest-core.js (it only measures).

Numbers (bench-suite, 3 seeds, CutNest 01-17 at pairTimeMs 2000, staircase 19000)
- CutNest 01-17 sheets (median over seeds): 56 before, 56 after; sum of offcut areas over the 17 jobs 34.25 m2 before, 36.86 m2 after (+8%). Offcut got larger on 5 jobs, smaller on 5 of 17 (job 11 seed 0 even finds 1 sheet instead of 2).
- Staircase: seed 0 (the old stream) 9 sheets, but seeds 1 and 2 stay at 10 sheets within the plan (with 40 s planned, seed 1 reaches 9 as well). So 9 sheets is partly luck of the path. Offcut at 9 sheets is still 475 x 422 mm (before: the same), not the CutNest 2537 mm. The 10 sheet layouts have 2256-2578 mm x 1521 mm strips. The nine-sheet layouts fill all sheets (parts per sheet 8,10,5,8,10,10,10,18,23); the CutNest layout needs about one sheet less of density than ours, so the emptying step finds no free gaps. Needs a better packer, not a better objective.
- Chrome strict check, staircase, 1 worker, 5 runs: 9 sheets in 6.7-7.1 s each (before 8.3-9.4 s).
- npm test passes (offcut and determinism tests are in the chain). cutnest-baseline fixed 64 sheets, portfolio 55 (job 17 now takes about 9 s in portfolio mode, pass a timeout such as 60000 as the second argument), 720/720 strict (0 mm).
- Memory, 90 s, 8 workers, cap kept: peak 2810 MiB (the same harness on 32cfde7 gives 2504), plateau 2.4-2.8 GB, no steady growth. One earlier run before the allocation fix peaked at 3123 MiB: ocOf/largestEmpty now reuse buffers.

Known gaps and notes
- compact is step-bounded in its loops, but the phases still have time slices (fourWay sweeps, exchange, emptying) that are wall-clock stops; they end earlier on a slow machine.
- Some seeds give a 3 micron spacing shortfall (1.997 mm at tolerance 0) from the engine's micron rounding (also without the new steps); all pass at 0.01 mm.
- The lab portfolio is slower than before for expensive jobs because it now runs its planned steps (staircase about 20-26 s in node, CutNest 17 about 9 s).


## 2026-12-23 analysis: how to nest tighter (Claude, no engine changes yet)

nesting/offcut was merged into nesting/four-way-compaction (fast-forward to 909b876), not pushed. Measurements below use the private staircase and CutNest's nine sheet DXFs; prototypes were throwaway scripts.

- Fill per sheet. CutNest 94 86 84 81 79 79 77 74 10%. Ours (seed 0) 85 72 63 73 68 60 70 82 92%. First eight sheets: 81.8% against 71.5%. CutNest puts plain rectangles beside the big awkward parts on every sheet; we keep them for sheets 8 and 9.
- Cause 1, selection. refinePairs ranks whole layouts by the last sheet (area, later fitness), so a badly filled middle sheet costs almost nothing, and every step re-nests all sheets.
- Prototype: fill one sheet with many orders, keep the fullest, freeze it, go on with the rest. 16 runs of about 55 s, one core each, 3 seeds, all valid at 0.01 mm. With pairs (sets engine) 10 of 10 runs reach nine sheets, last sheet 48-71% full (median 58%). Without pairs 4 of 6. The current search: 1 of 3 seeds in 20-26 s (different time budget). Offcut rectangles are still small, because the last sheet was not pushed to one side and no offcut goal was used.
- Cause 2, placement. Given exactly the parts of one CutNest sheet, our placer never fits them all (8 sheets, edge alignment on and off, 36 s): the best run per sheet is 5 to 11 points short. After a 6 s greedy start, Separate and sparrow recover up to 14 points in 36-45 s, but complete none of the eight.
- Cause 3, angles. 11 of 102 CutNest poses are not in our default list, 3 not with edgeAlign either: parts 1, 2 and 88 at 345, 250 and 130 degrees. Those three are multiples of 5 degrees. edgeAlign alone was no clear win in the prototype (slower evaluations).
- Speed. About 400 to 1500 one-sheet evaluations per minute per core. Some 60% of the time is the old Clipper JavaScript library.
- Suggested order: (1) sheet-by-sheet fill as its own search strategy, workers on different anchors, with look-back (reopen the worst sheet) and the offcut goal on the final sheets; (2) contact angles plus a 5 degree grid, for large parts only; (3) push step inside the sheet fill: accept a slightly overfull sheet and separate it; (4) outward-simplified outlines and Clipper2 for speed.
- solveSheet in js/sparrow-bridge.js takes only the fixed durations (10, 30, 60, ...); others return "Invalid duration".

## 2026-12-23 sheet-by-sheet filling and three follow-ups (Claude, branch nesting/sheet-fill, not merged, not pushed)

Condition from the user: keep protecting the best nestings. New searches only propose: every layout goes through core.adoptLayout and offerBest / fitness, the existing searches run as before, the objective is unchanged.

Saved best layouts: tools/best-nestings.js keeps the best validated layout per job in debug/best-nestings/<job>.json (private, git-ignored). Run from the folder with debug/: `--record=a.json,..` (bench-suite --json files), `--check=a.json,..` (better / equal / worse), no option lists and re-validates them. It stops when a stored fitness no longer matches (the objective changed). First filled from commit 62685c7.

Steps and flags
- cfg.sheetFill (js/sheet-fill.js). ON by default in the app (checkbox "Fill one sheet at a time"), off in the engine and tools unless set. Fill one sheet with many orders, freeze the fullest, go on; reopen the worst sheets with the last; finish with the largest-offcut objective. Workers get it in slices of 40 evaluations (message 'fill', SheetFill.createDriver; the allocator has a technique 'fill'); 1-2 threads: one worker, half the time; at most a quarter of the threads hold a search. In node, the lab runs it after the paired search. 1200 evaluations per search (cfg.sheetFillEvals). Declines jobs that fit one sheet, box nesting, one sheet in the queue. Found in tuning: the value of a part is area x (1 + b x empty share of its box) with b 0 or 1; larger b and a forced big anchor part in the first run did worse (8 of 10 seeds reach nine sheets against 10 of 10), so anchors are used on restarts only.
- cfg.sheetFillClipper2 (default on with sheetFill): Clipper2 for the filling engine. Same layouts on the staircase and CutNest 01 and 17, about 30% faster alone (73 to 50 ms per evaluation), more under load.
- cfg.sheetFillTolerance (off): coarser outward-only outlines while filling. 1.5 mm: a further 0-15% faster, but 8 of 10 seeds instead of 10 of 10.
- cfg.bigAngles (off): contact angles and a 5 degree grid for the largest awkward free parts, through genes. Staircase 8 of 10 seeds with nine sheets (10 of 10 without), 35% slower.
- cfg.fillPush (off): separate.js pushes left-over parts into a nearly full sheet, budget counted in clock reads so it repeats. 4 of 10 (large budget) and 7 of 10 (small) seeds reach nine sheets, 2.5 times slower; few pushes succeed.

Rerun: node tools/bench-suite.js --cfg=sheetFill --seed=0 --jobs=stairs --json=f.json (one process per job and seed, up to about 10 in parallel), then --report=f1.json,... and node tools/best-nestings.js --check=...

Numbers (bench-suite, seeds 0 1 2, pairTimeMs 2000 / staircase 19000 for "before" and "with sheet fill"; "long" = before with 19000 / 75000, about the same time)
- Staircase per seed, sheets / last sheet full / largest offcut mm: before 9/92%/475x422, 10/11%/2418x1521, 10/15%/2256x1521 (20-23 s); long 9/86%/317x1521, 9/93%/475x422, 10/15%/2274x1521 (72-92 s); with sheet fill 9/69%/1871x251, 9/63%/182x1521, 9/65%/370x502 (74 s, three processes among 9).
- CutNest 01-17, median over seeds: sheets before 56, long 55, with sheet fill 56; offcut areas 36.86 / 36.53 / 39.63 m2; mean last-sheet fill 43 / 44 / 38%; mean time 6 / 33 / 29 s. All strict at 0.01 mm. The one sheet of "long" is job 11 (one sheet in 2 of 3 long runs); the sheet fill declines that job.
- Saved bests: final run against them 10 jobs better, 8 equal, 0 worse (best seed per job); CutNest total of the records 55 sheets.
- Chrome, staircase, 1 worker: nine sheets in 8.9-9.2 s, 3/3 and 5/5 strict (74627b8 on the same day: 8.8-9.2 s).
- Chrome, 8 workers, 120 s, default settings (geometrySeed off): 74627b8 still had 10 sheets; now nine after 22-26 s. With geometrySeed on: nine at 9.2 s both, last-sheet offcut 475x422 without sheet fill, about 720x1521 with it, before sparrow took over.
- Memory peak, 8 workers: 2.7-3.5 GB without sheet filling (74627b8: 2.7), 2.9-3.2 GB with it; goes up and down, no steady growth. Slightly above the 3 GB target in some runs.
- npm test passes (46 files, includes test/sheet-fill.test.js).

Open
- CutNest staircase is still far ahead: 9 sheets with the last 10% full; ours 63-69%. Sheets 1-8 average about 75% against 82%.
- Job 11 (two sheets where one is possible): the sheet fill declines jobs whose area is below one sheet.
- Some runs report exact-at-0-mm failures (micron rounding, as before); all pass at 0.01 mm.
- Memory with 8 workers on detailed drawings can pass 3 GB; a lower cap than 8 would fix that.

## 2026-12-23 default number of workers (Claude)

The sheet filling above is merged into nesting/four-way-compaction. The app now starts with Allocator.defaultWorkers (js/allocator.js): half the logical cores, at most 8; at most 4 where the browser does not report memory; 2 with less than 8 GB reported or a touch device. The cap for detailed drawings (workerCount in js/app.js) is unchanged.
- Staircase in Chrome, 32 threads, geometrySeed off: 2 workers still 10 sheets after 170 s; 4 workers nine at 21 s (one run, peak 1.9 GB); 8 workers nine at 21-22 s (three runs), usually with a better final layout, peak 2.8-3.0 GB.
- Nine examples, 40 s, one run each, 2 against 8 workers: same number of sheets everywhere; 8 has the better fitness on seven, chair is equal, jigsaw 0.4% worse.

## 2026-12-23 longer filling searches, packed shapes, and what did not work (Claude, branch nesting/long-fill)

Longer searches (js/sheet-fill.js, LONG): in the app the first filling search keeps 1200 evaluations, every later one gets 7000 (cfg.sheetFillEvals overrides both). The search spreads its budget over the sheets, so one long search beats many short ones.
- Staircase, bench-suite, 5 seeds, sheetFillEvals=7000: 9 sheets, last sheet 46/51/42/63/45% full, first eight 75-78%, 134-157 s (1200: 69/63/65%, about 60-70 s).
- CutNest 01-17, seed 0: 55 sheets both; offcut areas 35.6 -> 40.6 m2.
- Chrome, 8 workers, 4-5 minutes, three side-by-side pairs against 4fae57f: nine sheets at the same time (24-26 s); last sheet used to 2170-2172 mm against 2299-2527 mm.

Packed shapes (js/nest-core.js packPaths, unpackPaths, storedNfp): the no-fit polygon cache keeps one Int32Array per entry (about 8 bytes a point) instead of {X, Y} objects (85). Same entries, same eviction, identical layouts on the staircase and CutNest 17, same speed. placedFree moves the packed numbers directly.
- Node: process 778 -> 410 MB (staircase), 779 -> 423 MB (job 17).
- Chrome, staircase, 8 workers, 5 minutes side by side: peak 4222 -> 2026 MiB. The earlier 2.8-3.0 GB figures came from runs of 90 s or less.
- It was not a leak: memory levels off after about 4 minutes and falls when workers end. A smaller cache (500000 vertices) also kept it below 3 GB, but one run took 84 s to nine sheets instead of 30.
- Left to do if needed: do not store turned copies (they follow from the relative angle), share one store between workers (needs cross-origin isolation, which GitHub Pages does not offer directly).

Did not work (branch nesting/tight-sheets, not merged): a beam search that tries every angle and picks the spot with the most contact fills single sheets better (first three 84-86% against 78%) but not whole jobs; with 7000 evaluations it is worse than the order search (last sheet 56-69%). Raising the priority of parts from badly filled sheets between passes: worse (56-84% against 51-66% without). Combining the best sheets of 12 runs: no gain.

## 2026-12-23 clearer numbers in the results panel (Claude, live)

- Last sheet full (area), largest offcut with its sheet, a tooltip on material use, and a note when fewer workers are used than asked (js/app.js workerLimit, noteWorkers, remnant). Display only: search and worker limits are unchanged. Checked: 45 test files, ui-check at 8 widths, screenshots.
- The team search (branch nesting/team, local) is not merged: with 8 workers it was not better than live. Its measurements are in the handover on that branch.
## 2026-12-23 contact-scored beam filler for one sheet (Claude, branch nesting/tight-sheets, not merged, not pushed)

Result: it fills single sheets clearly better than the order search, but whole jobs do not improve at equal time. cfg.tightFill is OFF (no UI control). Groups of 3-4 were not built.

Put-back test (why this was tried): take a sheet of CutNest's staircase layout, remove a cluster of n neighbouring parts, let the engine put them back (8 sheets x 6 clusters = 48 cases, engine spacing 1.9 mm so that 0.03 mm rounding of the reference does not matter), 1000 random tries each:
- n=3: angle and spot chosen as the engine does 19/48; true spot known, angle random 23; true angle known, engine's spot rule 45; true angle known, spot = extreme region vertex in a random direction 48; both known 48.
- n=4: 11 / 17 / 38 / 48 / 48. n=6: 3 / 3 / 21 / 35 / 47.
- So the corners of the feasible regions hold the right spots; the hard part is choosing the orientation. With exactly 2.0 mm the refills look impossible only because of the reference's rounding.

What was built
- js/tight-fill.js: a small beam (3 states) that tries every listed orientation of up to 20 part types at every region corner and judges a spot by the share of the outline that touches a neighbour or the sheet edge (probe points on a raster of 1200 cells along the sheet). Parts hard to place get a bonus. The engine exports `inner` {newSheet, addPlaced, placedFree, thick} for it. A child whose grown outline overlaps another by more than 8 microns mean depth is refused (the NFP can be that far off).
- js/sheet-fill.js: cfg.tightFill adds 3 beam runs with different leanings per sheet. cfg.tightMode 'back' (default: only when sheets are filled again, so the first layout is unchanged), 'all', 'first'; cfg.tightShare (0.3) is the order search's part of a sheet's budget; tightRuns, tightWidth, tightPerState. TIGHT_CALLS = 140 regions count as one evaluation.
- test/tight-fill.test.js (in npm test).

Single sheets (measured)
- Put-back with the beam (width 4-64, listed angles, about the time of the 1000 random tries): n=3 36/48, n=4 31-35, n=6 18-24. The n=3 misses checked were cases with an empty region at the true angle (reference rounding).
- First three sheets from all 102 staircase parts, seeds 0 1 2: order search (with pairs) 78.5 / 78.0 / 77.6% full at about 4.5 s a sheet; beam without the bonus for hard parts 84-86%.

Whole job: what was tried
- Ranking by area + contact fills less than ranking by contact share alone.
- Without a bonus for hard parts the beam takes the easy ones first: 11-12 sheets. With it: 10 sheets with a single run per sheet.
- Five runs per sheet with some chance in the choices: nine sheets on 3 of 3 seeds in the first pass, last sheet 45-69% full, but 2 to 3 times the time of the order search.
- Penalty for narrow gaps: worse. Wider beam: little gain for much time. Taking neighbouring parts off a sheet and refilling it: small gain, expensive, removed. Pairs from the sets engine as units in the beam: worse (10 sheets, last sheet 25-35% instead of 8%, first eight 71.3% against 73.2%); groups of 3-4 were therefore not built.
- Staircase, about equal time (order search with 1600 evaluations): the last sheet was not reliably emptier with the beam.

18 jobs (bench-suite, seeds 0 1 2), without -> with tightFill ('back')
- Staircase sheets 9/9/9 -> 9/9/9; last sheet full 69/63/65% -> 68/64/58%; mean of the first eight 74.4/75.1/75.0 -> 74.5/75.0/75.9; time 72/72/83 s -> 83/78/118 s (under load); time to nine unchanged.
- CutNest 01-17 sheets 55/56/56 -> 55/56/56; offcut areas 35.5/40.4/40.3 -> 34.9/39.2/40.9 m2; mean last-sheet fill 43/38/38% -> 46/40/39%. Fitness better in 13 runs, worse in 20, identical in 21 (of 54).
- Chrome, staircase: 1 worker with geometrySeed, nine sheets in 8.7-9.3 s, same as the branch it started from (8.7-9.2 s, same layout). 8 workers: nine at 25.7 s with the flag on and off; memory peak 2.2 and 2.0 GB in these single runs.

Rerun: node tools/bench-suite.js --cfg=sheetFill,tightFill --seed=0 --jobs=stairs --json=f.json (one process per job group and seed), then --report and tools/best-nestings.js --check (file names without commas).

Ideas not tried: a faster region update for the beam (most of its time is Clipper and new no-fit polygons), letting one of the app's filling searches run tightMode 'all' for long runs.

## 2026-12-23 what the CutNest comparison files showed, and a partner table (Claude, branch nesting/exact-tight, not merged, not pushed)

Four generated files (tests 1-3: sheets cut into a puzzle, test 4: 90 mixed parts), nested by CutNest at 10, 60 and 300 s. Scripts and results: debug/prototypes/exact-tight (git-ignored).
- CutNest: spacing exactly 2.000 mm, no mirroring; 83 of 134 parts at unusual angles have an own edge parallel to the sheet edge (chance: 0.2); nearly every part touches two neighbours or the sheet edge. 300 s is no better than 60 s on tests 2 and 3.
- Our engine grew outlines by spacing/2 plus arcTol on straight sides too: parts stay up to 0.05 mm further apart than asked, so exact fits are refused. With CutNest's own parts and angles the order search still only reaches 64-86% where CutNest has 85-92%.

New, all off by default
- cfg.tightGrow (js/nest-core.js tightGrow): straight sides exact, the margin only at corner tips. About as many points as roundGrow, same speed.
- cfg.sizeExp, cfg.addBeta (js/sheet-fill.js): large and awkward parts count for more. With the beam filler from the start (tightFill, tightMode 'all'), without them 2 of 6 staircase runs ended at 10 sheets.
- cfg.partners (js/partners.js, the user's idea): for every pair of parts, long sides laid together, the empty space they save each other; used by the beam filler (partnerAngles, partnerReserve, pairStart).

Measured, one node worker (fill per sheet)
- Test 1: 1 sheet, 99% in 3 of 4 runs with partners; 2 sheets without, and 2 for CutNest. Test 2: 4 sheets (live 5). Test 3: 83% against 76%. Test 4: 4 or 5 sheets, no gain from partners.
- Staircase, 3000 evaluations, 3 seeds: 9 sheets, last sheet 58-65% without partners; with a complete table 61-76%, and 10 sheets in 2 of 9 runs. No gain. The sheet search as in the app: 46-51% (7000 evaluations, 2 seeds, less time).
- The table takes 60 s for the staircase on outlines at 5 mm tolerance.
- CutNest jobs 01-17, one seed, 1500 evaluations, at most 50 s (10 and 11 fit one sheet by area and are declined): the same number of sheets on all 15 (53 in total). Fitness against the sheet search: beam from the start 5 better, 2 equal, 8 worse; with partners 5 better, 3 equal, 7 worse; gains at most 1.5%. Not worth merging as a general extra search; it is for puzzle-like jobs. The open problem is dividing the parts over all sheets.

Papers and what they gave (staircase, one node worker)
- Martinez-Sykora et al. 2017 (matheuristics, irregular bin packing, free rotation): assigning all parts to sheets before nesting did worst; planning only the next sheet with area squared did best; then moving parts from the emptiest sheet to the others (LS2) gained 1-6%, least (1.3%) with about 14 parts per sheet.
- Area squared in the normal sheet search (cfg.sizeExp=1, 7000 evaluations, 3 seeds): last sheet 63/64/70% full against 46/51/42% without; sizeExp 0.5: 58/60/64%; squared with tightGrow: 58/64/57%. All 9 sheets. Worse, stays off.
- Jostle (Abeysooriya et al. 2018), all sheets open, refilled from the other end: first prototype 10 sheets, but only 8-9 passes in 95 s (paper: 500 cycles), so inconclusive. debug/prototypes/exact-tight/jostle.js.
- MergeDJD (Liu et al. 2026, arXiv 2603.00484): joins matching pairs first; helps much on puzzles, little on ordinary parts, like cfg.partners here.
- Not tried: LS2.

Three CutNest runs of the staircase (private files), fill per sheet and offcut length
- 10 s: 96 87 82 73 72 66 66 63 58, 931 mm. 300 s: 96 84 84 82 74 73 70 69 31, 1967 mm. 300 s: 91 78 77 74 73 72 72 70 58, 1175 mm. So it varies a lot; the older 10% result is not typical. Ours, one node worker, 7000 evaluations: 46/51/42% on the last sheet.
- One sheet holds 23-25 small parts (almost all under 6% of a sheet) at 91-96%. The exported sheets are in order of fill (the user noticed), so the files do NOT show in which order CutNest fills them; that sheet may have been made last.
- Given its sets for the 300 s run (31%), the order search fits 2 of the 8 full sheets completely and misses one part on the other 6 (30 s each); the beam is better only when it may choose from all small parts (89% against 79%).
- cfg.smallSheets, cfg.smallPart, tightMode 'small' (off): one or two sheets of small parts first, with the beam, then the order search. 9 runs: 10 sheets in 6 of them, last sheet 50-65% in the others. Worse: our small sheet reaches about 87%, not 96%, and then uses up the small parts for nothing.

## 2026-12-24 tight search for small jobs, in the app and live (Claude, merged from nesting/exact-tight)

- SheetFill.createTight: jobs of 4 to 50 parts (SMALL_JOB) get, as the first and then every second filling search, the beam filler with cfg.partners, tightGrow, edgeAlign and sizeExp 0.7, on an engine of its own. From 6 threads on it runs next to the normal filling search. Every layout goes through the main engine's adoptLayout and then offerBest. Extra angles only with 4 or more rotations. cfg.tightSmall === false switches it off. Larger jobs are scheduled as before.
- js/partners.js now also rewards two straight sides laid together (FLUSH 0.3 of the smaller part); without that, parts without hollows never counted as partners. Two leanings in turn (seed): with these and the partner angles, or hollows only.
- Node, 3 seeds, 1500 evaluations: test 1 on one sheet in 18 of 18 runs, test 3 in 1 of 3 (only with FLUSH 0.3 and partner angles).
- Chrome, 8 workers: tests 1 and 3 on one sheet (99%) after 30 and 20 s, live two sheets; test 2 four sheets after 55 s, live after 85 s (90 s runs, one each).
- Chrome, 13 CutNest jobs, 45 s, 8 workers, one run each: the same number of sheets everywhere; fitness 7 better (up to 2.5%), 4 within 0.1%, 2 worse (03 by 0.5%, 08 by 1.1%).
- 48 test commands pass (new: test/tight-small.test.js).

## 2026-12-24 smallest useful offcut (Claude, live, merged from nesting/min-offcut)

- cfg.offcutMin (app setting "Smallest useful offcut", 250 mm by the user's choice; engine default 0): an empty rectangle only counts as offcut when both sides are at least this long, at most half of the sheet's shorter side. Used by the fitness (largestEmpty) and by the reported offcut (measureOffcut). js/offcut.js, test/offcut.test.js.
- Fixed: with spacing 0 measureOffcut could stretch a few mm over a part (touching was not seen as contact).
- 48 test commands pass; the field was checked in Chrome in mm and inch.

## 2026-12-24 tried on the staircase, no gain (branch nesting/swap-chains, which includes nesting/small-late; local, everything off by default)

One node worker, 7000 evaluations; live: seeds 0-4 all on 9 sheets, mean fitness 44.518, 125 s.
- cfg.smallAt: a dense sheet of small parts later instead of first: 10 sheets in 1 of 3 seeds for every version.
- cfg.chains: swap chains across sheets. Refilling a sheet for the swapped part: 5 of about 890 chains succeed, 44.489 to 44.512. cfg.chainPush (the sheet stays, the part is pushed in with overlap): 9 of 55 succeed, 44.470, but 217 s. Test 2: within 0.2%.
- One search of 14000 evaluations is worse than 7000: 10 sheets in 2 of 5 seeds. Several shorter searches are better.
- cfg.anneal (now and then on from a worse order, Qin et al. 2021): 10 sheets in 1, 3 and 2 of 5 seeds (0.003, 0.01, 0.03), no better scores.
- Read: Bennell & Oliveira 2008 (parts), Qin 2021, Sato 2019 (GPU overlap map: up to 12x on a fine grid, slower on a coarse one, never tested in a whole nesting), Babu & Babu 1999 (a strip only counts when it is large enough: the source of offcutMin).

## 2026-12-24 three more papers, and one check (Claude)

- Abeysooriya thesis, Southampton 2017 (chapters 4 and 7 read): Jostle for several sheets. Free rotation by angle tuning: a part is placed at one of 4 angles, then turned so that its edges lie flat on what it touches; the best stays. Better than 4 angles in nearly all cases, except on puzzles. Placement by maximum use of the convex hull or minimum length beats bottom-left. Joining neighbours whose union is convex and releasing them at a kick was best on puzzles, not on ordinary sets. Mixed sheet sizes save material against one size.
- Elkeran 2013 (one strip): joins pairs by how far they fill each other's hollows plus how full their common hull is (our partner table is close to it); of 15 sets 7 were best with 5 to 40% of the parts paired, 8 with none. Then overlap minimisation, as sparrow does.
- Mundim 2018: many random orders, several placement directions (we have that). 1020 bin sets; a finer grid gave better results, at about ten times the time. Read in part.
- Check: may parts of the emptiest sheet go onto the fuller ones when they are turned flat against a neighbour? Staircase, 5 finished layouts, 343 part/sheet pairs, up to 90 angles each, exact spacing: one fits (a part of 3.1%), with the listed angles none. So turning afterwards gains nothing; angle tuning has to happen while a sheet is built (not tried; the static partner angles gave no gain on the staircase).

## 2026-12-24 turning flat while filling, and more tight searches at once (Claude, local branches, not merged)

- Branch nesting/turn-fit: `cfg.tightTune` (js/tight-fill.js, off). The best few spots are tried again with the part turned so that a long side lies flat against a neighbour or the sheet edge. Single searches in node, test 2, 12 seeds: hollow leaning mean last sheet 52 -> 48% (the last 8 seeds: 7 better, 1 worse), lined leaning no difference; 15 spots instead of 6 no better.
- In Chrome (8 workers) no gain: test 2 after 90 s 48/48/48% live, 48/48/48% turned, with a third search side by side 48/48/71%; after 200 s 48/48% both. Four CutNest jobs: same sheets, score within 1.5%, mostly slightly worse. So it stays off.
- Why test 2 always ends at 84/83/82/48: `createDriver` numbers its searches from `cfg.seed` (0), so every Start runs the same ones and the first gives this layout. Single searches of other seeds end between 36 and 70%.
- Branch nesting/tight-team: with 8 threads or more, half of them fill, three tight searches to one normal. Test 2, 90 s, seed offsets 0/8/16/24: live 48/40/46/40%, team 48/(5 sheets)/66/66%. Worse.
- Tool: `debug/prototypes/exact-tight/chrome16.py`, as chrome15.py plus a seed offset. Compare versions over several offsets: one offset hides the spread.
- The same comparison after 200 s, offsets 0/8/16: live 48/66/46%, team 48/40/46%. Offset 8 gave live 40% after 90 s and 66% after 200 s in another run, so the same seeds also end differently by timing. No gain shown; the team stays out.

## 2026-12-24 new starting points on every start (Claude, live, merged from nesting/new-starts)

- `createDriver` is made anew on every Start, also when Start continues a stopped run, and counted its searches from seed 0 again: continuing repeated the filling searches already done, on large jobs too. js/app.js `fillRounds` now counts the rounds per job (`jobSig`), 64 seeds apart. The first round after opening the page is as before.
- Chrome, test 2, 8 workers, three rounds of 90 s: seeds 1,2,3 / 65,66,67 / 129,130,131 instead of 1,2,3 each time. The best is kept when a run is continued. Last sheet 48% in all rounds, old and new: no gain seen yet in this one try.
- "New run" still throws the earlier result away (after asking); Stop and Start keeps it.

## 2026-12-24 joined pairs and order by kind of part (Claude, live, merged from nesting/join-types)

- js/part-roles.js. `cfg.join` (on in the hollow leaning of the tight search, jobs up to 50 parts): pairs from the partner table that gain at least 35% of the smaller part become one outline for the beam filler, at most 40 pairs. Every beam run draws again which are joined (50%, none, 90%), so none stays joined; swaps, separation and sparrow see single parts. The beam then has an engine of its own with those outlines. Parts with a grain or rotation limit are never joined.
- Node, test 2, 1500 evaluations: seeds 1-12 mean last sheet 51.8 -> 48.5%, seeds 13-32 54.4 -> 48.9%; fitness better on 19, worse on 12 of 32, same time. In the lined leaning no gain (52.8 -> 51.9%, score slightly worse), so it is off there.
- Chrome, 8 workers, 90 s, test 2, offsets 2/10/18/26/34/42 (hollow leaning first): live 46/65/66/65/46/64%, joined 40/70/58/45/49/47%; score 4 better, 2 worse. CutNest jobs 02 03 07 08 (45 s): same sheets, 3 better, 1 worse. Tests 1 and 3 as live. The normal start (offset 0) begins with the lined leaning; the joined one is the second tight search and comes later.
- `cfg.roleOrder` (off): kinds L large irregular, W wedge, C cross/T/L, J jigsaw, S strip, R rectangle and rest, placed in that order. Strict: test 4 five sheets in 16 of 16 runs against four in 2 of 4 without; staircase no better in any of four orders. As a preference (`cfg.roleSoft` 0.4), 8 seeds: test 4 equal, staircase nine sheets in 7 instead of 6 of 8. No clear gain. Not built: keeping strips back for the edges after compaction.
- Trap: js/nest-worker.js loads files in turn. part-roles.js stood after tight-fill.js, so in Chrome every joined search ended with an error that only showed as a worse result. chrome17.py logs what the filling searches report; look at its errors before trusting a comparison.

## 2026-12-24 holes, shared fits, batches (Claude, live, merged from nesting/batch-tight)

- Holes: the engine gets the outer outline and only the holes in which some part of the job could lie with the spacing around it (`Shapes.usefulHoles`, called in buildJob). Test: area, smallest width and reach of a part against the hole's; it never drops a hole that can be used. Parts under 1/10000 of the sheet do not count: the staircase has two scraps (1 mm2 and 4 mm2) that kept all 714 screw holes of 8 mm. Drawing and export are unchanged. When no part has a hole left, the filling engines also drop the closed gaps inside a pair.
  Staircase with partInPart on (the app's default; its example and debug zip have it off), node, 1500 evaluations, seed 0: 77 s and ten sheets -> 25 s and nine, the same layout as with partInPart off. Chrome, 8 workers, one run each: live ten sheets after 90 s, new nine after 25 s. Frames with a large hole: eight parts still go inside.
- Shared fits: `fitStore` in js/sheet-fill.js, `data.geoStore` in js/nest-core.js. All engines of one search share their no-fit polygons, packed as integers, at most 6 million points (about 50 MB). `cfg.fitStore:false` switches it off. Same layouts, node: staircase 35 -> 29 s, tight search on test 2 46 -> 28 s; memory of the process +15 to 45 MB on the staircase, +170 MB on test 2. Chrome, test 2, 60 s, 4 offsets: four sheets in 3 runs after 30-35 s, live in 2 after 55-60 s; test 4 equal.
  Still double: the same pair seen from the other side, and equal outer outlines drawn turned. On the staircase about another third of the fits; needs care with rounding.
- Batches: `SheetFill.createBatch` (not used by the app). Densest sheets frozen, the parts of the emptiest (up to 50) nested again by the tight search. Staircase, five finished layouts, 280 s: 400 evaluations a batch 3 of 10 runs better, 150: 0 of 10, 400 while walking on over denser layouts 1 of 10, 1500: 0 of 8, with outlines 1.5 mm coarser 1 of 8 each; test 4: 1 of 8. Best gain 0.6%, never a sheet. Coarser outlines hardly save time.

## Jobs, batch and special sheets (branch ui/jobs-and-sheets, 24 December 2026)
Design: DESIGN-JOBS-AND-SHEETS.md. The engine is unchanged.
- js/app.js, section "jobs": one job is open and lives in the usual globals; the others wait in `job.live` / `job.snap`.
  Undo snapshots hold all jobs (`stateOf`, `sameJobs`, `applyHist`). Batch: `startBatch`, `batchTick` (clock in a small worker,
  because timers of a background page are slowed down), `holdBatch`, `nextInBatch`.
- `sheetRings(r)` / `sheetArea(r)`: always use these for a `rectSheets` entry, it may carry an outline (`r.shape`).
- js/sheet-shapes.js (L, U, triangle), js/photo-sheet.js (photo: straighten, outline, scale). Both have tests.
- `node tools/ui-check.js --jobs` checks the layout with three jobs. New texts: at the end of js/i18n/*.js.
- Photo outline: tried on six real photos (private, examples/remmanents, do not publish): right by itself on five; the tread
  plate in a bin takes the plates behind it along (two brush strokes). lib/photo-model is 20 MB, needs http (not file://).
- Not checked: a real phone, EXIF of a real camera file. No lens distortion correction. Exactly three distances can fit two
  camera angles (the dialog warns). Jobs and photos are lost on reload, like everything else in the app.

### Bank cards as size reference (photo sheet)

- Step 3 has "Bank cards on the piece": tap the middle of each ID-1 card (85.60 x 53.98 mm). `findCard` finds the four sides (round corners: the corners are where the sides would meet) and keeps other readings (`alts`: magnetic stripe, print, grain); `pickCards` chooses the readings that agree on one plane and one size; `solveCards` fits camera, focal length and scale to all cards and measured distances together and estimates the accuracy.
- Simulated photos (3000 x 2250 px, pieces of 0.6 to 1.6 m, tilt 0 to 40 degrees, real wood and hide as background), 288 fresh cards: 286 right, 1 slightly off, 1 wrong (reported by the dialog). Size with 3 or 4 cards: median about 0.3%, worst 1.0%. Two cards: usually under 1%, but one wrong side can give far more. Not checked against real photos with cards.
- Photos are kept at up to 3000 px (was 2000), because a card is small in the picture.

## 2026-12-24 sparrow got hulls instead of the parts (Claude, branch nesting/last-part, not merged, not pushed)

- Bug: `simplifyOutward` (js/sparrow-bridge.js) fell back to the convex hull when there was no point to leave out (a drawing of true corners, over 60 points). 13 of the 17 detailed staircase outlines went to sparrow with every notch filled, up to 1.89 times their area. Now the ring itself is used; the hull only when the ring crosses itself. Test in test/sparrow.test.js.
- Given CutNest's sets (300 s run, sheets 1-8), sparrow alone, 30 s, 2 seeds, listed angles: 0 of 8 sheets complete -> 6 of 8 (2 4 6 7 8 with listed angles, 5 with free turning). Sheets 1 (25 parts, 96%) and 3 stay open. Spacing 0 / 1 / 5 mm, sheets 2-8, one seed: 0 / 1 / 0 -> 7 / 5 / 3. (At 5 mm it is not known which can fit.)
- Free turning: leave `allowed_orientations` out of the item and sparrow turns it to any angle. The app does not use this. Parts with `extraAngles` are refused by adopt at such angles (GA.freeTurn).
- The whole app, staircase, 60 s, 12 workers: same result as live; sparrow only got 2-4 runs. The gain needs a search that uses it more.
- Prototype (debug/prototypes/last-part, git-ignored): build.js fills one sheet at a time with sparrow (24 workers, 12 s a sheet), pour.js then moves parts of the emptiest sheet into the others, also as swaps (75 s). 3 seeds: 9 sheets, last sheet 54/56/54 -> 42/45/43% full; the live app in the same time (205 s, one run) 48%. The live fitness is still better (43.725 against 44.56-44.98), because the prototype does not push the last sheet to one side.

### Emptying the emptiest sheet, in the app (same branch, `cfg.pour`, on in the app with the setting for sparrow)

- js/sparrow-bridge.js: next to the best layout the driver keeps a working layout (`D.line`). A try (`pourTask`) brings one part of the donor sheet onto another sheet, mostly for one or two easier parts that leave; half of the tries with free turning (`freeItems`). A step counts by `unitCost` = half net area, half smallest box, so awkward parts leave the donor first; after every step the donor is squeezed to one side and offered as the best. The best layout is only replaced by a better fitness.
- From 262 tries: 9.5 s a try finds 9% against 2% with 6 s; 22 of 23 successes add less than 4% of a sheet; tries still over 1.2 / 1.13 / 1.1 times the sheet after 2 / 3 / 5 s never fit (`PLAN.pourCut`, `pourGain`).
- Threads: once the other techniques have been quiet for 8 s sparrow keeps all it may have (60%) until the number of sheets changes (`run.lead`, `Allocator.leadSparrow`). Before, `phaseBudget` went back to 4 threads at every new best and stopped its workers.
- Staircase, Chrome, 14 workers, 150 s, seed offsets 0/8/16/24, fitness (lower is better): live 44.26 44.68 44.23 44.70 (mean 44.47), by net area 44.34 44.39 44.40 44.56 (44.42), by unitCost 44.37 44.08 44.30 44.30 (44.26). Last sheet live 38/59/60/52%, unitCost 41/60/41/44%. All nine sheets. Two offsets better, two slightly worse: a small gain, four runs only.
- CutNest tests, 10 workers, 60 s, one run: test 2 five -> four sheets (after 25 s); test 3 equal (one sheet); test 4 five sheets both, fitness 23.62 -> 23.72 (0.4% worse).
- Open: about 100 tries in 150 s is few; 9 of 10 fail. Ideas: tell beforehand which tries can fit (a learned guess), start sparrow from the present layout instead of from nothing (its wasm interface has no start layout).

## Moving parts by hand (2026-12-26)
- js/hand-place.js (view, queue, worker) and js/shove.js (engine: insert, queue, angles), message `shove` in js/nest-worker.js, applyHand in js/app.js. Built on search() of js/separate.js: `pin` (unit that does not move), `tol` (part that only just fits the sheet), `setNear(r)` (units only move locally). Those three are unused by the normal search.
- Every result goes through adoptSheet. A hand-made layout becomes `best`; a resumed search replaces it as soon as it finds a better fitness (there is no lock on hand-placed parts yet).
- A part in a hole cannot be picked on its own: the whole block comes along.
- Dragging with the mouse (no Shift): a press on a part marks it, 5 px of movement picks it up. The preview starts from the poses of the previous one (`warm` in shove.js), so the others slide instead of jumping: 3 ms instead of 22 ms per step (median), largest jump 127 instead of 499 mm.

### A sheet of paper as size reference (photo sheet, 2026-12-26)
- First choice in step 3: one A4 (or A3, Letter) flat on the piece. `findPaper` looks for bright patches inside the outline that nearly fill their hull, then `findCard` with the paper size finds the sides; if it finds nothing: tap the paper, or drag the corners. `solveCards` and `fitCards` take the reference size as last argument (default: bank card).
- One sheet is enough for the angle and the scale. The warning `paperfar` appears when the estimated error is over 2%: add a distance or a second sheet.
- Only tested on made-up photos (test/photo-sheet.test.js, and one 1000 x 700 mm L-shape in the browser: 1000.4 x 700.2 mm). Real photos with paper still have to be tried; white paper on a white piece is the likely weak spot.

## Layers, job setup, part names, app (2026-12-26)
- `Shapes.layerRoles` guesses a role per layer name ('cut' | 'op' | 'info' | 'drop'); `src.opts.roles` holds only what the user changed. Lines of 'op' and 'info' layers are never outlines or holes: they become extras of the part they lie on (`extras[i].info`). Before this, a pocket inside a part counted as a hole and small parts could be nested in it.
- `Shapes.cutOutline(part)` = the outline for spacing: part + work over its edge, holes minus work in them. Used in buildJob (types[].rings) and in cutlines.js. The item keeps its drawn outline, area and size. Kitchen files: 40 of 152 parts have a pocket over the edge.
- SVG files have no layers yet (import-svg.js does not read Inkscape layers or stroke colours).
- Import dialog: `many.sheets / settings` in, `jobs: [{name, sheets, spacing, margin, rotations}]` out, applied by setUpJob in app.js.
- App: sw.js (network first, copy as fallback; no version number to keep), js/install.js, manifest.webmanifest. Off on localhost unless `?app=1`. Check: `node tools/app-check.js`.
- Start settings: 10 mm between parts, 20 mm to the sheet edge (DEFAULTS in app.js, user wish 2026-12-26); the examples keep their own tested values.
- Which cutter fits: js/cutter-check.js (`analyze`, `describe`), box `#cutterBox` under the spacing, table in the report, report.html per job in the zip of all jobs. Exact arcs come from `curves`; a pocket only counts where it lies on the part.
- Shared cut lines (planned): gap = cutter diameter exactly; shared line in the middle of the gap on its own layer, to be cut on the line without compensation; the other edges stay part outlines with compensation. Needs the cutter diameter, straight parallel edges, tabs, and no pocket over a shared edge.

## All sheets at once: our own sparrow (27 Dec 2026)

- `engine/` = wrapper (`src/lib.rs`) + patches on sparrow 0.3.0 (07f8bf5) and jagua-rs 2.0.0. Rust does not run on the user's PC (Smart App Control): push to the branch `engine/sparrow-build`, GitHub tests and builds it and commits `engine/pkg/`; then copy the three files to `lib/sparrow/` (see its README).
- In the strip: `segments` (sheets with a bar between them) and `zones` (fixed shapes; tested in Rust, not used by the app yet: no-cut zones and leftover pieces could use it). Bars are 300 mm wide: a thin bar costs seconds of preparation. The solver starts from a given layout (`start`), `drop` gives up the last sheet at once (tried on CutNest test c6, 15 runs, never helped: not used by the app).
- `SparrowBridge.solveAll`; driver: every other sparrow worker (`methods.all`), 30 s, every fourth run from nothing. Since later that day for sheets of any shape and size (not when their grain differs). A given layout: only small steps on the last sheet (`explore: 0`).
- Compared with main c144dbb, 150 s, 9 threads each, side by side: staircase x3, CutNest tests c1-c6, kitchen birch 18, cheap 18 and 15 mm. 28 runs: 20 tighter, 6 equal, 2 less tight; one sheet fewer in 7, one more in 1 (c6: 5 or 6 sheets is a coin flip for every version).
- Only the newer sparrow without `solveAll`: 1.2% shorter on one long strip, mixed results in the whole app.
- Tried and left out: pausing `solveAll` when the last sheet is under 10% full (no clear gain).

### Sheets of any shape (27 Dec 2026)

- `sheetInStrip`: a sheet takes the rectangle around it; what is not sheet in there (missing corner, between two legs, outside a circle, a hole, a no-cut zone, above a lower sheet) becomes fixed blocks (`zones` of the engine). A block is grown by margin - clearance (usually negative: it shrinks; sharp corners get a needle, `blockPaths`) and may not touch itself (`apart`), or the engine refuses it. `ALL.slack` = 0.004 mm.
- For plain rectangular sheets the engine's input is the same as before (up to 1e-11).
- Parts without a place wait in columns behind the last sheet (at most `ALL.wait`), in every other run; in the others they stay out, because some fit nowhere.
- Whole app, 150 s, 9 threads, against the version before (two starts each; last sheet used to, mm): c1 on L 7/398 -> 6/274, 6/899 -> 5/870; c2 on U 11/1054 -> 10/764, 11/1004 -> 10/1041; c3 on round 6/505 -> 6/357, 6/490 -> 6/425; c4 on L + U + round + full 9/1156 -> 9/775, 10/354 -> 9/661; cheap18 with a zone in the middle 8/619 four times (two parts fit nowhere). 8 tighter, 2 equal. All parts checked against the true outlines.
- Example `leftovers` (tools/make-showcase.js): 78 parts on four leftovers, no full plate needed. Test: `test/sparrow-shapes.test.js`.
- Not done: sheets with different grain in one job.

### Order of the sheets, unlimited sheets (27 Dec 2026)

- `sheetOrder()` in js/app.js: the list order is the order of use (`ord` on every sheet once an arrow was used). `inf`: `buildJob` puts as many in the queue as could ever be needed (at most 400).
- js/nest-core.js `passedOver`: a sheet that is skipped while a later one is used counts as used, so leaving it out never pays. Nothing changes when all sheets are of one kind. `evaluate` tries a part that fits nowhere on one empty sheet of a kind only.

### Parts locked in place (js/locks.js, 27 Dec 2026)

- `locks` in js/app.js (saved with undo, jobs and the debug package). `buildJob` makes a sheet with locked parts a sheet kind of its own (quantity 1) with the parts as no-cut zones; they are not in `job.instances` (`job.free` = those that may move, `job.total` = all). No search method knows about them.
- `Locks.full(layout, job)` puts them back for the screen, export and reports (`best.layout` is always full); `Locks.bare` / `bareBest()` takes them out: use it for every layout that goes to a worker.
- `relock` carries the layout over to the new job (`Locks.carry`) and has the engine check it (`checkMode: 'keep'`, 0.03 mm slack because nothing moved). `best.goOn`: Resume starts a search from that layout.
- Three faults in `prepSheet` / `ifpConv` of js/nest-core.js came to light, all with no-cut zones: (1) a zone distance below half the part spacing made zones smaller and parts came over their corners; (2) the convolution could leave a "free" region over a zone (now checked, then the exact way); (3) free space inside a zone was never used. Random zones, 20 s runs: 1 in 7 layouts wrong before, 0 of 3900 after.

### Colours of an SVG are layers (js/import-svg.js, 27 Dec 2026)

- `contour.layer` = Inkscape layer label and/or line colour (`#ff0000`), only when the drawing has more than one; more than 8 colours = a picture, no layers. Style sheets in the file are read by class name only. From there the layer roles of the DXF import do the work.
- `inkOf` in js/export.js takes the colour from the layer name again for the SVG and the DXF export.
- The extra check of the free region over no-cut zones only runs for sheets with zones (`S.zoned`); "only when a zone is an island" was too narrow (3 of 3500 random layouts wrong).

### Version number, update button, job names (27 Dec 2026)

- **Every change that goes live needs a higher version**, in js/version.js AND package.json (test/version.test.js compares them). An open page reads package.json on the server (at the start, every half hour, when the menu opens) and shows "Refresh session" in the settings menu plus a dot on the gear. Without a higher number nobody is told. On localhost the look for updates is off, `?app=1` turns it on.
- The job bar shows as soon as there are parts, also with one job; "+ New job" is in that bar. One file in a job without a name gives the job its name; the import dialog has a "Job name" field (`info.job`, `many.job`; `jobs[].title` in the answer).

**Toy examples:** `tools/make-connectors.js`, `tools/make-patent-crane.js` and `tools/make-rounded-parts.js` draw `examples/toy-connectors.svg`, `hornby-crane.svg` and `meccano-rounded.svg`; their heads say what comes from a patent and what is assumed. `tools/make-tracks.js` draws `train-tracks.dxf`, a wooden railway (pieces after a photo, sizes of the common 40 mm system, sources in its head); the DXF has every kind once, the numbers are in js/app.js (checked by test/train-tracks.test.js).

### Shapes kept together (js/joined.js, 27 Dec 2026)

- A joined part is an ordinary part with `p.join = [{o, h}]` (o: its outline, -1 = `p.outer`, else an index in `p.extras`; h: its holes in `p.extras`). Drawing, layers, undo and export need nothing special. Only `Shapes.cutOutline(p)`, the outline for every engine, links the shapes with 0.4 mm bridges; the bridges are never drawn or exported. Use `Joined.shapes/covers/rings` instead of `p.outer` when a question is about the material.
- Groups: import-svg.js / import-dxf.js put `contour.path`, `Joined.tagGroups` makes `contour.grp` of it; `Shapes.buildParts({together: 'apart'|'groups'|'all'})`. joined.js loads before the importers.

### All jobs in a row (27 Dec 2026)

- A job in the batch stops after 20 s without a better layout (`BATCH_QUIET`, counted from `run.bestAt`, only once it has a layout); the time in the menu is a maximum (default 10 min). A single job still runs until the user pauses it.

### Parts with fine teeth (js/nest-core.js, 27 Dec 2026)

- A clock with ten gears had no layout after a minute. `bridgeNotches`: a grown outline with more than 300 corners gets its narrow notches (mouth at most 8 mm and a tenth of the part) bridged, only when that halves the corners. Outward only, so spacing is safe; sparrow still gets the real outline. `cfg.bridgeNotches: false` turns it off.
- The work limit of the hole plans weighs a check by the corners of both outlines (above a product of 300). The five fixture jobs give identical plans and layouts; the clock went from over 70 s to 4 s for the plan and from 63 s to 0.3 s per layout.
- `tools/make-clock.js` makes `examples/wooden-clock.svg` from the three cut files of the "Hours" clock (MyLaserTools, AGPL-3.0-only, credit in the file).

### Local site, version time (27 Dec 2026)

- `python tools/serve.py [port]` serves the app on this computer with `Cache-Control: no-cache` (plain `http.server` lets the browser keep old files). A newer version is now announced on localhost too.
- `AppVersion.date` holds the time as well, in UTC (`2026-12-27T18:30Z`): set it with every version.

### Sheets above the parts, material library (27 Dec 2026)

- `#sheetCore` (list of sheets, all add buttons, no-cut zones, saved settings) is above the parts table in step 1 and nowhere else; the nest screen only lists the sheets (`renderRailSheets`). The zone editor needs the view, so `openEditor` goes to the nest screen and back. Shapes used as a sheet are left out of the parts table; they are only in that list.
- Setting "Manage stock" (`Stock.on()`, localStorage `nest-stock-on`, off by default): off hides the library and exports take nothing; the library itself is kept.
- js/stock.js: the library (localStorage `nest-stock`) and its dialog. A sheet of a job points to it with `stock` (id) and `mat` (name); `sheetDefs[].stock` carries it along with a result.
- `bookStock(best, owner)` runs on SVG, DXF and zip exports, not on reports. `owner.bookKey` (a job, or a kept nest) says which nesting it is: a second export only books the difference. Nest leftovers and other parts in the same job start a new key.
- The older "materials" (js/materials.js: spacing, turning, sheets under a name) are called "Saved settings" on screen now.

### Before Start: the prepared view and the head start (27 Dec 2026)

- `prepare()` (js/app.js, called after every `updateSteps`) runs while nothing is nested: it draws all sheets with the parts around them (`startLayout`, `sheetGrid`, `partsAround`; `layout.start`) and starts one nest worker (`prepareWork`) that makes the plan, the patterns and the first layouts of the GA population, 30 s at most.
- `start()` takes that worker over (`takePrep`) only when `prepKey(job)` is exactly the same: types, sheets, quantities, cfg, seeds, locks, population and mutation. Its messages are kept in `prep.out` and replayed with `run.replay` on (no pumping meanwhile). A new setting that changes the work must be part of that key. Off in debug mode.
- Start to first layout: staircase 5.1 -> 0.4 s, clock 4.7 -> 0.2 s, brackets 1.3 -> 0.1 s. After a change just before Start: as before.

## 1.5.0: one full sheet repeated, filler parts

- `SparrowBridge.solveRepeat` (task kind `repeat` in `createDriver`): for part types with copies for about a sheet or more (`repeatTypes`, first sheet kind of the queue, plain rectangles only) one sheet is solved with n+1 copies until that fails; `repeatSheet` puts it on as many sheets as there are copies for, the rest goes through `core.evaluate`. A fuller sheet found by any technique reopens the task and replaces the emptier ones. `rawOf` first: engine layouts are in mm, `adoptLayout` wants microns.
- Measured on a job of 300 flowers on 1000 x 500 (4 threads, browser): 15 sheets of 20-21 before; now 14 sheets, 13 x 23 + 1 after 19 s.
- Filler parts (`item.filler`, js/filler.js, js/fill-worker.js): not in the search, only their quantity (least number, may be 0) is. `job.fillTypes` = `job.types` + fillers with quantity 0; `job.fillers` = their type numbers. Once all parts are placed and the number of sheets is the lowest possible (`Filler.fewest`) or nothing improved for 20 s, the search stops and `Filler.stage` fills the sheets: open space first, then one more with all parts of that sheet free (rectangles without locked parts). Fillers have ids from `job.total` on; `Locks.bare` takes them out.

## 1.5.1: full sheets stay full, sheets in a grid

- `offerBest` (js/app.js) refuses a layout with as many sheets but more parts on the emptiest one when the job is one repeated part (`emptiesFull`): the last sheet became tighter by taking a part off a full sheet. Any uneven layout goes to a nest worker at once (`levelNext`, message `level`, `SparrowBridge.level`), which copies the fullest sheet; what is left over takes the places of the emptiest sheet so far.
- Until the number per sheet is known, `allocTick` gives sparrow all threads but one (`driver.perSheet().first`). Status line and stats show the number and what is being tried.
- 300 flowers, 4 threads, browser: 22 per sheet after 3 s, 23 after 8 s, search for 24 given up after 49 s.
- Layouts are drawn in rows (`sheetGrid`, cached per layout in `gridOf`), fitted below the stats box (`statsInset`); js/hand-place.js uses the y of each sheet.

## 1.6.0: sheets with a number in front, production list, large series

- js/series.js. `Series.fold(layout)`: every different sheet once with `times` (same sheet kind, same parts at the same place within about 5 microns). Layouts themselves keep one entry per sheet; the view, thumbnails, SVG/DXF (`drawingOf`), report and production list use the folded one. Count sheets with `Series.count(layout)`, never `layout.sheets.length`, and multiply per sheet by `Series.times(s)`.
- Production list (`Series.listHTML`): button in the export panel, saved with every SVG and DXF (setting `exportList`, on by default) and in the all-jobs zip. The number in the drawings ("13x") is text on the layer svg-dxf-nest-info-label, left of each sheet.
- Large series: a job of one part, 500 copies or more, no locked parts, not all drawn in place already (`buildJob`, `Series.plan`): the engine gets about two sheets full (`job.instances`), `job.series = {N, t, si, avail}`, `job.total = N`. `Locks.full` turns the engine's layout into the whole job (`layout.series`, `layout.base`): the fullest sheet k times and one sheet with the rest, taken from the full sheet, so always valid. The run ends by itself when the number per sheet is known (`seriesTick`). Moving and locking parts by hand is off for such a layout.
- 10,000 flowers on 1000 x 500, 4 threads, browser: complete layout after 0.8 s, 454 x 22 + 12 after 5.4 s, 434 x 23 + 18 after 17 s, finished after 50 s.
- Not covered: jobs with several part types that all have hundreds of copies use the ordinary route (sparrow takes at most 500 parts there).
- js/settle.js: 1.5 s after a new best layout one nest worker slides its parts towards the packing side (`settleTick`, message `settle`, `useSettled`), once per layout. Second and third try per sheet: first move the parts that lie wholly in the far half (across) to that edge, because rows that touch hold each other. Every sheet goes through `core.adoptSheet`; used when the fitness is no worse and the largest offcut of the sheet no smaller. Staircase example of 27 Dec: the top of sheet 3 went 115 mm to the left. Rectangular sheets only.

## 1.7.0: report a problem

- js/report-issue.js (settings menu, Bug report): text, debug package saved as a download, link to a new GitHub issue with title and body filled in. A link cannot attach a file: the user drags it in. The link holds no file or part names, because issues are public.

## 1.8.0: fewer buttons

- Gone: Copy debug info, the second Debug package button (it is in Report a problem), New run (Reset, then Start), the link to the advanced settings, Tumble sort with planck.js. Examples: one list on the left; the buttons in the middle show only while there are no parts.
- Class `dbg`: only shown in debug mode (`body.debug-mode`, set by `applyDebug`): population, mutation, candidates grid, the experimental multi-sheet and push step options. The settings themselves still work (goals, debug packages), with the same defaults.

## 1.9.0: send a report from the app

- `server/report-mailbox/` (Cloudflare Worker, R2; README there) receives, never reads back. `js/report-mailbox.js`: `URL_ONLINE` is still empty, so online the window offers GitHub only until the owner has installed the mailbox and the address (with /report) is filled in. On 127.0.0.1/localhost the app looks for `node tools/mailbox-local.js` (port 5512, reports in debug/reports).
- A report is one .zip with report.json (text, email, version, counts, errors) and, with "Include my drawings", the whole debug package, compressed with `Zip.packed`. Dropping it on the app shows the text (`ReportIssue.show`, plain text only: reports come from strangers) and opens the situation.
- Errors nobody caught show `#crashBar` (`crashed` in js/app.js), at most three times a visit.

## 1.10.0: manual, animations, explanations under the mouse

- `manual.html` + css/js: the manual (English). The chapter "Every button and setting" is built in the browser from index.html and the texts, so it needs no upkeep; the other chapters are plain HTML.
- `node tools/animations/make.js` makes docs/media: `record.js` (real nestings from the app), `scenes.js` (what is shown), `stage.js` (drawing). No interface in the pictures. Recordings stay in debug/animations (git-ignored). The kitchen and the staircase are private drawings of the owner, who agreed to publish pictures of them (28 Dec 2026); never push the drawings themselves.
- 1.10.1: `tools/animations/app-video.js` records the film of the real interface (docs/media/kitchen-run.mp4, steps in the .json, shown by js/manual.js). Run it again after a visible change of the interface.
- The 23 seconds of the quick start are measured by the recording `quick` (extra.seconds). When it changes: title and caption in manual.html, and the README.
- 1.12.1: the ring pattern turned parts to angles that were not allowed (own rotations, or fewer than 4); found with Nestbolt's test set. Only parts that may turn freely join a ring now.
- Nestbolt (github.com/skulitom/Nestbolt, MIT) publishes 75 jobs with scores per job (material = full sheets + used part of the last; 60 s, 1 core of a 7950X3D, median of 5 seeds). Ours on 28 Dec 2026, i9-13950HX, 1 run per job, checked on the true outlines: 1 thread 2.4% more material than Nestbolt (median; sparrow does not run with 1 thread), 8 threads 0.25% less (39 better, 14 equal, 22 worse; not an equal budget). Known weak spots: sheets of several sizes are used in list order (largest first gave 6% and 4% less on two jobs), b-albano-nest-mb-given (stuck after 1 s, 7% behind), m-garment-teagan-2 (5%).
- 1.12.0: square packing challenge (`squares.html`, `js/squares.js`, `js/squares-page.js`): the app runs unseen in a frame, a new load per attempt. By request only linked from Gimmicks in the README, not from the app or the manual.
- 1.11.0: film "How the nesting works" (docs/media/how-it-works.mp4): `explain.js` (chapters, texts, drawing), `explain-data.js` (a small puzzle worked out with simplified engines -> explain-data.json), `explain-video.js` (makes it). mp4 files in docs/media are git-ignored except the two named in .gitignore.
- `js/hints.js` + `js/i18n/hints.js`: explanation bubble on mouse over, keyboard focus and long press. A control without its own text uses its `title`. New button or setting: run `node tools/hint-check.js`; it lists what has no explanation.
- README shortened; the technical chapters moved to docs/how-it-works.md.
- 1.13.0, sheets of several sizes: `js/sheet-mix.js` (`cfg.sheetAuto`, on when there are two or more kinds of sheets and none has an `ord`; the arrows or taking the tick away give them one). Two of three search tries nest a cheaper mix (`run.mix.next`, probes that are not part of the GA); a better layout puts its sheets first in `job.queue`, in place, so all techniques use that mix. With sheetAuto `passedOver` is 0 and everything after the sheet area counts less than the difference between two sizes. Not with locked parts or large series. Nestbolt's three mixed jobs, 8 threads, 60 s: 4.122 / 0.976 / 0.657 -> 3.972 / 0.910 / 0.635.
- 1.13.0, one thread: sparrow takes turns with the nesting worker (`oneThread`, `sparrowsTurn` in js/app.js); both workers stay, one is busy; a sparrow run lasts at most 15 s then. Nestbolt's 75 jobs, 1 thread, 60 s, 1 run each: median 2.42% more material than Nestbolt -> 0.00% (24 better, 16 equal, 35 worse); against 1.12.1 43 better, 14 worse.
- b-albano-nest-mb-given is not stuck: the app wants the largest offcut on any sheet (34% of a sheet there, Nestbolt leaves 24%), their score only counts the strip above the last sheet. Really open: jobs that just fit one sheet (b-marques-strip-sheet, m-garment-bruce-3: theirs 0.99 sheet, ours 1.1 with one thread).
- 1.14.0, speed: the nesting workers use Clipper2 (WebAssembly) for the sums of outlines and the free space (`NestCore.quickClip`, `quickPays`; loaded by `loadClip` in js/nest-worker.js; `cfg.fastClipper = false` or a failed load: clipper.js). 35 of Nestbolt's 75 jobs: 1.8 to 3.9 times as many tries (3.1 on average). The other 40 are left as they were: under 12 points a part it gains nothing, and with finger joints (all edges straight up or across) its tries were worse. About 80% of the time is in WebAssembly now, so rewriting the rest in Rust would gain little.
- The order of the points matters: the first of equally good places is taken. Clipper2 lists them differently and adds points on straight edges, which made box jobs up to 9% worse per try; `quickClip` puts them right (identical tries: 186 better, 187 worse).
- Tried and left out: with one thread, sparrow first and with longer runs (21 jobs, 3 runs: no gain, and it cancelled the gain of Clipper2). Not measured on its own yet: `repeat` (how many of one part fit) keeps `solveAll` waiting up to 39 s on jobs with several repeated parts.
- 1.14.0, turns with one thread (js/allocator.js): the order of the turns follows the scores, which keep changing, so the search could win every turn; on m-mechanical-defective-stock sparrow and separate did nothing for a whole minute in 5 of 8 runs. Now one that has not worked for a whole round (18 s with three techniques) goes first.
- 1.14.0 against 1.13.0, 1 thread, 60 s, all 75 jobs, median of 3 runs: 0.78% less material on the 35 detailed jobs, 0.07% less on the other 40. The nine worst again with 8 runs each: no loss outside the spread. 4 threads, 45 s, 35 detailed jobs, 2 runs (the turns do not matter there): 0.09% less.
- Left: m-mechanical-panel-hardware with 4 threads, 1.3% worse (10 runs each). 1.13.0 always gets the split 108/70 there, which happens to squeeze well. With 8 slightly different sheet sizes (3 runs each) the difference is 0.29% +- 0.64%, so probably chance of that one job.
- Tried and left out, not proven: in js/separate.js the squeeze of the last sheet first after two failed moves (with one thread for that step it hardly gets a turn). On those 8 sizes 0.43% +- 0.56% better than without; needs a test on all jobs with 4 threads.
- 1.14.0, overlap fixed (it was in 1.13.0 and before as well): with 0 mm spacing two parts could lie on top of each other (jakobs2 250 cm2, blaz1; parts that may turn freely, when an edge ends up exactly parallel to one of the other part). The no-fit polygon had a slit a few microns wide through forbidden places. `foldedEdge` saw it, but the fallback (`Mink.sum` with the pieces of the convex part) has the same slit: now the fallback is looked at too, and the other part is split instead. Tries with an overlap on jakobs2: 8% before, 0 of 2784 now; all 75 jobs clean (7259 tries), same speed. Test: test/nfp-slit.test.js.
- 1.14.1: example train-tracks.dxf (outlines on CUT, grooves on GROOVES); js/geom-check.js: a pocket on another layer that ends exactly at the edge is no longer reported (endsAtEdge).
