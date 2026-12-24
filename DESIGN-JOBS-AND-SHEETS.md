# Jobs, batch nesting and new sheet kinds

## What stays the same
With one job and rectangular sheets the app looks and works as before. New controls are one button in the
files pane ("+ New job") and one row of buttons under the sheet list. Everything runs in the browser; a photo never leaves it.

## Sheets
A `rectSheets` entry may carry an outline:
`{id, w, h, qty, grain, koMode, keepouts, name?, shape?: {kind: 'L'|'U'|'tri'|'photo', p: {...}, rings: [[[x,y]..]]}}`
- `w`, `h` = bounding box, outline starts at 0,0, y down, mm, first ring = outer, no repeated last point.
- No `shape` = plain rectangle. `sheetRings(r)` in app.js is the only place that decides this.
- Shaped sheets show their name and size in the list, with an "Edit" button that reopens the dialog with `p`.
- "Add sheet" area: the size form and standard sizes as now, then buttons: L, U, Triangle, Photo, and
  "Use a part as sheet" and "Sheet from another job" (sheets the other jobs have: pick one to add it to this job).

### Shape wizard (js/sheet-shapes.js)
`SheetShapes.rings(kind, p)` pure -> rings or throws/returns `{error: key}`; `SheetShapes.open({kind, p?, qty?}, onDone)`,
`onDone({kind, p, rings, w, h, qty, name})`.
- L: W, H, width of the upright leg, height of the foot, corner that is missing (4 choices, turned/mirrored).
- U: overall width, length of each leg (outside, may differ), width of each leg, thickness of the bottom, open side (4 choices).
- Triangle: three ways to measure one: base + height + apex position; three sides; right-angled with two sides.
- Live drawing with each dimension on it; the dimension being typed is highlighted; impossible values are explained
  at the field and "Add sheet" stays off.

### Photo of a remnant (js/photo-sheet.js)
`PhotoSheet.open({}, onDone)`, `onDone({kind:'photo', p, rings, w, h, qty, name})`. Pure maths exported for tests.
1. Photo: choose a file, drop it, or take one with the phone.
2. Straighten: drag four corners onto something that is a rectangle in reality and lies on the sheet's plane: the sheet
   itself, a floor tile, or an A4 paper laid on the material (needed for a hide: it has no corners). Give its size
   (A4/Letter/own size/unknown). Known size = correct proportions and scale at once. "Taken straight from above" skips this.
3. Outline: "Find outline" (click on the material, slider for how much colour difference is allowed) or click the points
   one by one; then drag points, click an edge to add a point, delete a point. Works for a hide and for a polygon.
4. Scale: click two points, type the distance. An optional second pair, in another direction, corrects the proportions
   (needed if the size in step 2 was unknown). Already filled in when step 2 gave the size; checking is offered.
   A margin "keep the outline this much inside" (default 0) for photos that are not exact.

## Jobs
job = `{id, name, state, runs, activeRun, ...}`. Exactly one job is open; the existing variables (`items`, `groups`, `sources`,
`rectSheets`, `settings`, `runs`, `best`, `paused`, `prevNests`) always belong to the open job. Opening another job stores them
and loads the others, the same way `switchRun` already does for setups. The engine and all lists stay unaware of jobs.
- Settings (spacing, margin, goal) belong to the job, since they depend on the material. Units, language and mode do not.
- New job: starts with the settings and sheets kinds of the open job, without parts; its name is typed in place.
- Job bar under the top bar, on every screen, only when there are two or more jobs. A card per job: thumbnail of the best
  layout (or of nothing yet), name, "12 pcs · 3 sheets · 78%", state (not started, queued, searching with time left, paused,
  done, parts left over, missing: no sheet / no parts). On the card: rename (also double click) and remove.
- Files go into the open job. Move parts or a whole file with "Move to job" (bulk bar, file card); "New job" is in that list.
  With several files in a job there is a button "One job per file" under them.
- Undo covers everything: a snapshot holds the open job's state plus references to the frozen states of the others.

## Batch
"Nest all jobs" in the job bar with a time per job (30 s, 1 min, 3 min, 10 min; default 1 min).
- Runs the jobs from left to right, one at a time with all threads. Jobs with nothing to nest or no sheet are skipped and say so.
- When the time is over the search is paused (not thrown away), so every job can be resumed for longer afterwards.
- The view follows the running job. Opening another job during a batch pauses the batch; "Continue batch" takes it up again
  with the time that was left. "Next job" ends the current one early.
- At the end: a line with totals (sheets, parts left over). Export has "All jobs (.zip)": per job a folder with DXF and SVG.
- A physical sheet that is in two jobs is counted in both; the list names the jobs that have it.
