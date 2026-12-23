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
