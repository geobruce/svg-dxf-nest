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
