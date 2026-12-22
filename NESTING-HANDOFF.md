# Nesting handoff

Updated 2026-12-22. Initial design complete. Local branch nesting/four-way-compaction. No push requested.
Latest verified rollback point: 5701555 (multi-sheet exchanges). Previous 220f2a5 (gap maps). Original pre-phase fallback 8b03acc.
Use git log -8 --oneline and git status -sb first. A documentation commit may follow the latest code checkpoint. To compare safely use git worktree add --detach ../nest-compare <verified-hash>. Keep any uncommitted changes. Private input files are ignored and stay local. Leave unrelated examples/test_obj3.svg, examples/testobj1.dxf and examples/testobj2.dxf alone.

## Work queue

1. Completed. js/nest-core.js creates U assemblies. js/search-lab.js tries them as secondary candidates after the primary seed. node test/pocket-assembly.test.js --stairs covers the private fixture. The real host type 6 paired with types 49 and 58. The observed standalone assembly produced 10 valid sheets and should never replace a better 9-sheet incumbent. Public eight-vertex U test and set tests passed.
2. Completed and reviewed in js/separate.js gapMaps and test/gap-maps.test.js. Outline spans respect rotation, grain and allowed holes. Gap estimates rank candidates only. Tests passed: gap-maps, separate and separate-speed. Rank usable gaps by geometry and dimensions rather than gross area.
3. Completed. Core, multi-exchange, four-way and separate tests passed. Deadline passed through the production repack caller. Changes in js/nest-core.js compact and test/multi-exchange.test.js. Exchange parts across multiple sheets with transactional validation.
4. In progress in Separate.createDriver. Adapt strategy selection to measured outcomes by geometry type.

## Continuation and checks

Use Astra for planning and review and smaller agents for implementation and bounded test runs. Update this document at each transition. Check git diff before resuming any partially implemented phase. Commit verified work locally and record the commit hash here. Keep main unchanged.

Baseline: staircase 9 sheets, 8.93 s in last strict Chromium trial. Target 9 valid sheets within 20 s. Default two workers, maximum four on detailed drawings. Local baseline preview http://127.0.0.1:8773/?example=staircase if running.
Run python -u tools/browser-pairs.py debug/nine-sheets-paired.zip 1 for a fresh strict browser check.
Run node tools/cutnest-baseline.js 01,02,03,04,05,06,07,08,09,10,11,12,13,14,15,16,17 --portfolio and repeat without --portfolio. Original 01-17 placed 720/720 with strict geometry. Portfolio sheet counts 4,3,4,4,2,4,4,4,4,1,2,2,3,4,2,2,7. Timing varies. The default npm run test:cutnest includes 18/19, which are missing locally. Do not substitute 17b/17c exports.
