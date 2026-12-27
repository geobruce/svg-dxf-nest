# SVG/DXF Nest

Free, quick 2D nesting for laser, plasma, waterjet and CNC routers, running entirely in your browser.
Drop SVG or DXF files, set quantities and sheets, press **Start nesting**, watch the layout improve live, export SVG, DXF or a printable report.

**Use it:** https://geobruce.github.io/svg-dxf-nest/

Every visit starts with the default settings. The browser keeps only the materials you save by name (spacing, sheet edge, turning and sheets) and that you have seen the tour; no cookies. Nothing is uploaded: files are read and nested locally, using as many CPU threads as you allow.

![Load the example, start nesting, pause and export](docs/media/quickstart.webp)

## See it in action

| | |
|---|---|
| **Import a drawing.** The folding chair is read as three parts; **Preview / options** shows every detected part in its own colour (and asks a question only when one applies, e.g. *is the outer outline your sheet?*). The chair back is too big for the 1000 × 500 sheet, so a standard 2440 × 1220 sheet replaces it, and the smaller parts nest inside the holes of the bigger one. | ![Import a DXF, preview it, pick a standard sheet](docs/media/import.webp) |
| **Not enough material?** Parts that don't fit wait next to the sheets. **＋ Add a sheet** while it runs: the search carries on with it. | ![Too many parts for one sheet, add a sheet on the fly](docs/media/more-sheets.webp) |
| **Tumble sort**, just for fun: the sheet spins like a fortune wheel and the parts fall in under 2D physics. | ![Tumble sort](docs/media/tumble.webp) |
| **Four languages**: English, Nederlands, Français, Español. | ![Switching languages](docs/media/languages.webp) |

## No-cut zones

Two common uses, both set per sheet in step 2 (**No-cut zones**):

**Clamps on the edges** (*Automatic*): tick where the machine holds the sheet. Here clamps sit in the corners and the middle of the long edges; their diameter is set to 50 mm and they reach over the edge. The parts keep the no-cut zone clearance from every clamp.

![Automatic no-cut zones as clamps on the edges](docs/media/clamps.webp)

**An L-shaped plate** (*Manual*): the material is missing one quarter, so a rectangle drawn over that corner blocks it. The same works for a damaged area, a screw or a hole in the bed (circle, ellipse or rectangle).

![A manual no-cut zone blocks one quarter of an L-shaped plate](docs/media/lshape.webp)

All clips are 1920 × 1080. GIF and MP4 versions are in [docs/media](docs/media).

## Nesting strategies compared

Each tile runs the same example set (see [Examples](#examples)) for 14 seconds with one setting changed (step 4, *Advanced nesting*). Parts that do not fit wait in the dashed frame next to the sheet.

**True shape and parts inside holes.** Top: *Brackets & gussets* as bounding boxes (5–6 parts left over) and as true shapes (all 29 fit). Bottom: *Frames & coasters* with *Nest parts inside holes* off (two sheets) and on (one sheet: the coasters, knobs and washers go inside the frames and rings).

![Bounding boxes vs true shape; parts inside holes off vs on](docs/media/trueshape-holes.webp)

**Rotations.** *Gussets & wedges* with no rotation, 0 / 180°, 90° and 45° steps. The big step is 0 → 180°: the right-angled gussets pair up into rectangles and everything fits. More angles add little here and give the search more to try in the same time.

![Rotations 1, 2, 4 and 8](docs/media/rotations.webp)

**Placement.** *Shelf kit* on a 2000 × 1000 sheet. The percentage is how much of the rectangle around the placed parts is covered.

![Gravity left, gravity top, smallest box, largest parts first](docs/media/placement.webp)

| Strategy | What it does | Use it when |
|---|---|---|
| **Bounding boxes** (*True-shape nesting* off) | Treats every part as its rectangle. Very fast, wastes the space around round and odd shapes. | Mostly rectangular parts, or a quick estimate. |
| **Gravity along the long side** (default) | Gravity left on a wide or square sheet, gravity top on a tall one, so the free remnant is always a strip across the short side. | Most jobs; you keep a clean offcut strip. |
| **Gravity left** | True shapes, packed towards the left edge: the right side of the sheet stays free as one long remnant. | Wide sheets, or when you want the remnant on the right. |
| **Gravity top** | The same, packed towards the top edge: the free part is at the bottom. | A sheet you feed lengthwise, or a remnant you want across the width. |
| **Smallest box** | Keeps the parts in the smallest rectangle in the corner, growing in both directions. | You want the offcut L-shaped, or the parts close together for handling. |
| **Largest parts first** | A fixed order, big parts first, instead of the genetic search over the order. | Quick, predictable results with a few large panels and many small parts. |

**Ready before you press Start.** All sheet settings are on the first screen, above the parts. The nest screen opens with your sheets and the parts around them. Meanwhile the app already works ahead in the background (the fit table and the first layouts), so the first layout is there almost at once.

**Your material library.** Switch on *Manage stock* in the Settings menu (it is off at first). Keep the sheets you have in stock: material, thickness, size and how many. Pick them above the parts list or in the sheets panel; *→ Library* keeps a sheet of the job, also an offcut or a drawn shape. Exporting as SVG or DXF takes the sheets off the stock, and exporting the same nesting again does not count twice; *Put back* undoes it. The library lives in your browser, for the address you open the app at; *Save as file* and *Open file* make a backup or move it.

**Shapes that belong together.** The letters of a word, an inlay, a row of dots: when a drawing has groups (SVG groups, DXF blocks), the import asks whether to keep each group together. The shapes then move and turn as one part at the distance they were drawn; other parts may still use the room between them. Or select parts in the table and press *Keep together*; ⇲ takes them apart again.

**Slanted parts and mirrored parts.** Top: *Slanted plates*, drawn at 12–38° like many DXFs from other software. As drawn, they stay slanted and parts are left over; with *Align part edges to the rotation steps* and *Turn parts to match edges of placed parts* they straighten and all 24 fit. Bottom: *Chair legs* (left-hand parts only) with *Allow mirrored parts* off and on: each sabre leg and arm rest locks into its mirror image.

![Slanted parts as drawn vs aligned; mirrored parts off vs on](docs/media/edges-mirror.webp)

**Snug fits.** Top: *Jigsaw coasters* (knob pieces and socket pieces). Normal: knobs meet knobs. With *Prefer snug fits* the pieces lock together in a checkerboard. Bottom: the 9-piece puzzle, the same idea.

![Jigsaw coasters and puzzle, normal vs snug fits](docs/media/snug.webp)

The search is random, so a run can end slightly differently. Snug fits on the puzzle in particular sometimes needs longer than 14 seconds to lock in all nine pieces.

**Academic benchmark.** `benchmark/esicup/` has the 13 standard ESICUP strip packing sets (albano, jakobs, shirts, swim, trousers, ...) as `.svg` and as packages the app opens, for example `index.html?package=benchmark/esicup/swim.zip`, plus `tools/esicup-convert.js` (data to files) and `tools/esicup-bench.js` (runs the search headless and checks the layout with exact geometry). In 60 s the engine reaches 61-88 % density, 4.8 to 12.4 points under the mean of the published reference solver; see [benchmark/esicup/README.md](benchmark/esicup/README.md).

## Examples

Step 1 has three quick examples (**Load example**, **Chair (DXF)**, **Puzzle**) and a **More examples…** list. Each set in that list shows one nesting setting: it loads with the setting on, its sheets and the settings it was tested with; flip the setting named below (step 4) and press **Start nesting** again to compare. The files are in [examples/](examples) and are made by `npm run examples` (`tools/make-showcase.js`); `npm run bench:showcase` (`tools/showcase-bench.js`) nests each set with the setting off and on and prints parts placed, sheets used and material use.

| Set | Parts | Flip | What you see |
|---|---|---|---|
| **Brackets & gussets** (`showcase-brackets.svg`) | 29 triangular gussets, curved arms, corner braces, L brackets, flanges; one 1000 × 650 sheet | *True-shape nesting* | Bounding boxes leave about 5 parts over; true shape places all of them. |
| **Shelf kit** (`showcase-shelf-kit.svg`) | 33 shelves, side panels, gussets, brackets, knobs, tabs; one 2000 × 1000 sheet | *Placement* | Gravity left keeps the right side free, gravity top the bottom strip, smallest box an L-shaped offcut. |
| **Frames & coasters** (`showcase-frames.svg`) | 44 picture frames, rings, a gasket, a hand wheel, coasters, knobs, washers, tabs; two 1000 × 600 sheets | *Nest parts inside holes* | On: everything on one sheet, the small parts inside the frames. Off: two sheets. |
| **Gussets & wedges** (`showcase-gussets.svg`) | 32 right-angled gussets, shelf supports, door wedges; one 1000 × 600 sheet | *Rotations* 1 / 2 / 4 / 8 | Without turning the triangles cannot pair up and parts are left over; with 0/180° they pair into rectangles. |
| **Slanted plates** (`showcase-slanted.svg`) | 24 plates, bars, parallelograms and brackets drawn at 12–38°; one 1000 × 620 sheet | *Align part edges to the rotation steps* and *Turn parts to match edges of placed parts* | Off: the parts stay slanted and some are left over. On: they straighten and all fit. |
| **Chair legs** (`showcase-chair-legs.svg`) | 16 sabre legs and arm rests (left-hand parts only); one 1000 × 700 sheet | *Allow mirrored parts* | Each part locks into its mirror image (turned end over end), which neither a copy nor a 180° turn can do. |
| **Leftover sheets** (`showcase-leftovers.svg`) | 78 brackets, rings, gussets, bars and knobs; an L, a U with uneven legs, a round sheet, one with a no-cut zone in the middle, and full 1200 × 800 plates | *Sheets of any shape* | All sheets are packed at once: parts move from one sheet to another, whatever their shapes |
| **Wooden clock with escapement** (`wooden-clock.svg`) | All 52 parts of "[Hours](https://kerfscript.mylasertools.com/models/hours/)", a wall clock for 3 mm plywood: gear train, escape wheel, anchor, ratchet, dial, hands, pendulum. Copyright (c) 2026 MyLaserTools, AGPL-3.0-only; 600 × 400 sheets | *Fill holes* |
| **The first Meccano crane** (`hornby-crane.svg`) | 70 flat parts for two cranes from Frank Hornby's patent of 1901 (US 810,148, expired; not affiliated with the brand): strips, discs, angle pieces drawn flat; 400 × 300 sheets | *Part spacing* | Long strips in rows, the small parts fill what is left |
| **Meccano parts with rounded ends** (`meccano-rounded.svg`) | 112 parts, 16 kinds: rounded and curved strips, triangles, gussets, discs, a ring. Strips, bracket and sector plate after Hornby's patent of 1913 (US 1,079,245, expired); the rest drawn by us with the sizes of later parts lists, hole patterns not exact; not affiliated with the brand; 400 × 300 sheets | *Part spacing* | Parts inside the ring, curved strips against each other |
| **Rod toy connectors** (`toy-connectors.svg`) | 92 connectors of a rod-and-connector toy (K'NEX style, drawn after the figures of the expired US patent 5,350,331; not affiliated with the brand) on 300 × 200 sheets | *Part spacing* | The arms of one part fit in the sockets of another |
| **Jigsaw coasters** (`showcase-jigsaw-coasters.svg`) | 40 puzzle-piece coasters: knobs on every edge or sockets in every edge; one 870 × 570 sheet | *Prefer snug fits* | On: the pieces lock together in a checkerboard. Off: knobs meet knobs and pieces are left over. |

## How to use it: four steps

The bar at the top shows four steps: **Parts → Sheets → Nest → Export**. Each shows a ✓ when it is done and a small badge when something needs a look (drawing problems, parts too big, parts left over). Nothing is locked: click any step at any time. **Easy / Advanced** (top right) hides or shows the expert settings; Easy is enough for most jobs.

1. **Parts** (its own screen): drop SVG / DXF files on the left or load an example. The middle is a table of every part: size, **Use as** (Part or Sheet), quantity with − / + buttons, turning, and a check column (fits, too big, problems). Advanced adds mirror, grain and fill-holes columns. Ctrl+click or Shift+click selects several rows to change them together. Click a row to see the part on the right:
   - **Too big for your sheets?** Use that shape as a sheet, add a standard sheet that fits, or leave it out.
   - **Drawing problems?** *Check and fix the drawing* opens the repair dialog on the first problem, zoomed in and highlighted in red (spikes, doubled lines, gaps, open outlines). ◀ ▶ or the arrow keys step through the problems; a small map shows where each one lies in the drawing; *Show points* shows the corner points. After a fix it moves on to the next problem.
2. **Sheets**: on the nest screen, right panel: the sheets you cut from (any size or a standard size, each with **No-cut zones**: None, Automatic or Manual), and the clearances.
3. **Nest**: pick a **goal** (Fewest sheets, Long offcut, Square offcut, Tight puzzle, Fast) or set things yourself, then **Start nesting**. The layout improves while it runs; pause when you like. **+ Try another setup** makes a new run (B, C…) with a copy of the settings: change one thing and start it. Each run keeps its own best layout; one run searches at a time. Extra parts can be dropped on the left rail at any time: they are marked NEW and a running search restarts with them.
4. **Export**: compare the runs side by side (sheets, material use, offcut, placed, time; the best is marked), pick one, then SVG, DXF or a printable report. Cut lines, Distribute evenly and Save remnant are here too.
## Features

### Import
- **SVG and DXF**, drag and drop anywhere in the window, several files at once.
  - SVG: paths (all commands incl. arcs and curves), rect (rounded), circle, ellipse, line, polyline, polygon, groups, transforms, nested `svg`, `use`. Physical units (`mm`, `in`, `pt`…) are honoured; unitless files default to 96 dpi (switchable).
  - DXF (ASCII): LINE, ARC, CIRCLE, ELLIPSE, LWPOLYLINE/POLYLINE with bulges, SPLINE (NURBS), INSERT (blocks, arrays). `$INSUNITS` honoured.
  - Loose lines and arcs that meet are joined into closed outlines.
- **Geometry check and repair**: open outlines, small gaps, duplicate and overlapping lines, self-intersections, spikes, tiny noise shapes and suspicious units or scale are detected on import. A repair panel shows each problem on the drawing and fixes it with one click.
- **Multi-shape files are split into parts.** Every closed outline is a part, an outline inside it is a hole, and a shape inside a hole is a part again. Identical shapes are merged into one row with a quantity, and the file name gets a count of its parts.
- **Preview / options** after an import: a large preview with every detected part in its own colour, and only the questions that apply to the file:
  - *Is the outer outline your sheet?* (default: no, it's a part). If yes, it becomes a shape sheet and the shapes inside become the parts.
  - *Shapes inside holes*: keep each outline whole (logos, signs, deep nesting) or cut them as separate parts.
  - *Texts*: DXF TEXT and MTEXT can be kept as information: drawn on their part in the view, the report and the exports (layer `INFO`), never cut and never part of the nesting.
  - **Several files at once** share one dialog: a small picture of every file (click one, or use the arrow keys, to see it large), and each answer counts for all files, or only for the one shown. When every file has the same rectangle around its shapes, that is filled in as the sheet. The files can go to separate jobs: one per material, read from the file names (`sheet-01_birch-ply-18mm.dxf` goes to job `birch-ply-18mm`), one per file, or all in one.
  - A pocket drawn on its own DXF layer that runs out over the edge of a part stays with that part.
  - Enter confirms, Esc cancels. The **Preview / options** button on the file in step 1 reopens it at any time.

- **Colours in an SVG** count as layers: a file with red and green lines asks what each colour is (cut, work on the part, information, leave out). Inkscape layers work the same way. The SVG and DXF exports keep the colours.
- **Layers**: for every layer of a DXF you say what its lines are: part outline and holes, work on the part (pocket, drilling, engraving), information only, or leave out. The app fills in a guess from the layer name. A pocket that sticks out over the edge of a part takes part in the spacing, and a pocket or drill hole is never used as a hole to nest in. Information does not count.
- **Sheets and spacing per job**: importing several files at once, each job gets its own sheets, spacing, sheet edge and rotations in the same window.

### Parts
- **Quantity per part** and a multiplier per file.
- **Per-part orientation** (⟳ on each row): allowed rotations, mirroring and grain direction (along X, along Y or a custom angle). Grain-locked parts only turn by 180°.
- **Mirrored parts**: the switch **Allow mirrored parts** (step 4) lets the nesting also try parts turned over. Every part row and file bar has a **⇋** button: click to turn mirroring on or off for that part only (a dot shows it overrides the global setting); right-click or Alt+click to follow the global setting again.
- **Compact sets** (step 4, *Nest parts in compact sets*, on by default): before nesting, parts that fill each other's empty space are joined into sets that are nested as one part. Examples: two triangles into a rectangle, L shapes hooked into each other like 6 and 9, wedges head to tail. Holes come first: for each kind of part with holes, every hole gets the biggest part that fits (into the smallest hole that takes it), several parts per hole, parts inside the holes of those parts, and the small parts that are the only ones fitting small holes are still there for them. Cheap checks (area, smallest width, largest inscribed circle, bounding box) keep the exact fit tests for parts that can really fit. Parts that may turn freely also try angles that lay one of their long edges along an edge of the hole (and a 15 degree sweep) when the normal rotation steps do not fit (not with rotations set to 1). After that, top-up passes try every loose part in every hole that is left, also in the holes of parts inside other parts, until a full pass adds nothing; the engine setting `fillHoles` removes the work limit of this stage (then it ends only when nothing more fits anywhere; `stats.holesDone` tells whether the stage ran to the end). A part whose holes are filled becomes a set (a block) and moves as one piece, for example a washer with a disc in its bore inside a frame; the search never breaks such a block apart with its split genes (a pair of filled parts breaks up into its blocks), only a block with no room left at all is split on the spot. Filled parts and other sets are then paired into compact blocks like the triangles (two rounds: pairs, and pairs of pairs). When nesting starts you first see the empty sheets with their no-cut zones and all parts next to them, the sets in dashed boxes. The search can also break a set apart for one layout (a gene per part, rare at first) and keeps that only when the layout gets better. A set with no room left on a sheet is split up and its parts are placed one by one. Exports, cut lines and reports always show the individual parts. Only parts that may turn freely join sets (no grain, no own rotation limit). Different parts only pair when there are at least two of each, so one-off puzzle pieces are left to the search. On the triangle gussets example, material use goes from about 67% to 81%.
- **Start from the layout as drawn** (step 4, off by default): when a file's parts are already packed (a tight arrangement the search would hardly find again by itself), each copy's place in the drawing is kept on import. The search also tries that arrangement: the file's parts go on the first sheet as drawn, moved into the corner as one block (turned by 90° if it only fits that way). Parts whose drawn place is not free (off the sheet, in a no-cut zone, spacing larger than the drawn gaps) and everything else are nested around them. It is a gene like the others, so the search drops it when it finds something better.
- **Look for repeating patterns** (step 4, on by default): finds a repeating arrangement (a lattice) in the part shapes themselves, for example a grid of circles with stars in the gaps or interlocking rows, and the search also starts from it. The pattern goes on the first sheet first, each part exactly at its spot when that is free, and everything else is nested around it. It never uses the drawn layout and needs true-shape nesting. The lattice search needs a part type with at least 4 copies; two exact constructions need no minimum: rectilinear parts that tile a common grid (an exact-cover solve), and copies turned around the centre of a rotationally symmetric sheet (round, square, regular polygon).
- **Fill all possible holes** (step 4, on by default; needs *Nest parts inside holes* and *Nest parts in compact sets*): the filling of the holes takes the time it needs. Several complete filling plans are made, each repeated until no loose part fits in any hole at the angles tried, and the one with the most material in holes is used. The filled parts are then fixed blocks for the search and for sparrow (a block is only split when it fits nowhere). The status line shows the progress. Off: the work is limited, so holes can stay empty on jobs with many parts. Parts with a grain direction or their own rotation limit are not planned into blocks; the search can still put them in holes.
- **Also search with sparrow** (step 4, on by default): a second search engine, the strip packing solver *sparrow*, runs next to the genetic search on a few of the threads (a quarter of them, 1 to 4). It slides all parts closer together at once, starting from the best layout found so far (every part inside a hole of another stays with it), and what it finds is checked again on the true outlines before it can become the best layout. When all parts fit on one rectangular sheet (no holes; no-cut zones only near the two short ends, such as corner clamps; 2 to 500 parts) it packs them all together; when the job needs several sheets it works sheet by sheet on the best layout (it moves parts of the last sheet, or parts that did not fit anywhere, onto an earlier sheet and squeezes the last sheet). It needs true-shape nesting and rectangular sheets; on other sheets (also sheets with no-cut zones away from the ends) nothing changes. The status line says "found by sparrow" when the best layout came from it. See [sparrow](#sparrow-the-second-search-engine).
- **Identical parts are really identical**: parts are merged into one entry with a quantity only when their corners match, turned by a multiple of 90°. Mirror images (an S and a Z) and different shapes that happen to share area, perimeter and size (a T and an S tetromino) stay separate parts.
- **Holes may be filled, per part**: in a part's orientation options, *Holes may be filled* (on by default) can be turned off when a part's holes must stay empty; its holes then count as solid.
- **Smallest-box pre-rotation** (step 4, on by default): parts drawn at an angle are also tried turned to the angle with the smallest bounding box, with the rotation steps counted from there as well as from the drawn angle. *Align part edges to the rotation steps* (long straight edges parallel to the sheet sides) is now on by default too.
- **Live progress graph**: while nesting, a small graph in the side panel, right under Start / Pause, shows the material use of the best layout against time or generations, with a marker where the number of sheets drops. When the search stops improving it gets bolder step by step (shown as grey bands and an *exploring n/3* label): a higher mutation rate, more sets broken apart, and restarts with layouts that break many sets. The first improvement calms it down again.
- **What counts as better**: every part placed first, then the fewest sheets, then the largest remnant on the last sheet (its parts packed into a small corner or short strip), then compact earlier sheets, then few broken sets. Everything after the sheet count is capped below one sheet's area, so one sheet less always wins. *Material use* counts only the used part of the last sheet, so it grows as the remnant grows.
- **No wasted orientations**: each part's symmetry is detected (round, rectangular, square, regular polygons and gears, point-symmetric and mirror-symmetric parts, holes included when parts may go inside them), and orientations that would give the same shape are skipped. A disc is never turned, a rectangle only tries 0° and 90° and is never mirrored, a mirror-symmetric part is never mirrored. With bounding-box nesting 180° turns and mirroring are always skipped. Grain-locked parts keep every orientation that matters for the grain.
- **Too big for the sheet?** A part that doesn't fit is flagged at once. Before saying so, the app turns it to the angle with the smallest bounding box (a coarse sweep plus golden-section refinement to 0.01°). If it fits only at that angle, the angle is added to the part's rotations and the row shows **↻ angle**.
- **Placed / not placed**: every row shows how many copies were placed; parts that did not fit are highlighted and **⤵ Nest leftovers** sets them up for a new run.
- **Still to nest**: parts that are not placed are laid out next to the sheets, in dashed frames the size of your largest sheet, with the material they need by area. You see at a glance how much more you need.

### Sheets
- Any number of **rectangular sheets** with quantities, or pick from **standard sheet sizes** (metric and imperial wood sheets, common laser beds).
- **Any imported shape can be a sheet** (offcuts, discs, sheets with holes or defects).
- **Move parts by hand**: pause (or let the search end) and drag a part in the nesting view: the others move aside while you drag, and it stays where you let go. (Drag next to the parts, or with the middle mouse button, to move the view.) Or click a part: it sticks to the cursor. Hold Shift to insert it on that spot; the parts around it are pushed aside and you see it before you click. Click without Shift to put it in the queue of a sheet (the dotted zone below it): queued parts are fitted in with *Fit them in*, or by themselves when you resume. R turns the part, Esc puts it back. On a touch screen: tap the part, *Insert here*, tap the spot.
- **No-cut zones** for clamps and fixtures per sheet: none, automatic (corner fixtures) or manual (draw rectangles in the sheet editor), with their own clearance.
- **Grain direction** per sheet.

### Nesting
- **Part spacing** and **sheet edge margin** (separately), **no-cut zone clearance** (default: the larger of the two).
- **True-shape nesting** or fast **bounding-box nesting**.
- **Rotations**: number of allowed angles (1 = none, 2 = 0/180°, 4 = 90° steps, 8 = 45° steps…), optional *try every rotation per part*.
- **Symmetric parts get finer angles**: the rotation count is also spread over the turn after which a part looks the same again (a square or cross: 90°, a rectangle or strip: 180°). With 4 rotations a cross is also tried at 22.5°, 45° and 67.5°, a strip at 45° and 135°. These come on top of the regular steps and are tried less often, so jobs of mostly rectangular parts stay fast.
- **Many copies of one part**: the search also tries every copy at the same angle, and with *Fine angles for parts with many copies* (on by default) a part with 12 or more copies is also tried in 5° steps. Example: 70 Meccano crosses on a 200 × 400 sheet fit only with every cross at 30° (**More examples… → Meccano crosses**).
- **Edge alignment** (optional): parts are also tried turned so that one of their edges is parallel to a rotation step, and turned to match the free edges of parts already placed (slower, tighter for slanted shapes).
- **Part-in-part**: small parts are nested inside the holes of bigger ones.
- **Largest parts first** (fixed order), **prefer snug fits** (puzzles, matching edges), placement **gravity along the long side / left / top / smallest box**.
- **Sheets on the fly**: add sheets, change their quantity, size or no-cut zones while nesting runs or is paused. The search carries on with the new sheets instead of starting again (its population of part orders stays). **＋ Add a sheet** (step 5) adds one more of your largest sheet whenever parts are left over.
- **Pause / Resume / New run**, **Distribute evenly** (spreads parts over the sheets), **Previous nests** list.
- **Threads setting**: number of web workers used in parallel (with sparrow in use, a quarter of them, 1 to 4, run it and the rest nest).
- **📋 Copy debug info** (Advanced): copies the settings, sheets, parts and the current result as text, to paste in a bug report.
- **📦 Debug package** (Advanced): downloads one .zip with the parts, settings, sheets, the current result, a screenshot and the progress graph. To get back to exactly that situation, drop the .zip on the app (or open it with Open files), or put it in the app's `debug/` folder and open `index.html?package=debug/<name>.zip` (for example `http://127.0.0.1:5500/index.html?package=debug/nest-debug-20261213-124953.zip`). The parts, quantities, settings, sheets and the stored result are restored (Undo brings the old list back); press Start to nest again from there.
- **Live view** with generation, layouts tried, parts placed, sheets used and material use.
- **🎡 Tumble sort** (just for fun): the sheet spins like a fortune wheel and parts drop in one by one under 2D physics. ← → turn the wheel, Space toggles auto-spin, P pauses (the parts settle and freeze), Esc cancels. Parts that fall out are dropped again. The result is checked for overlaps and becomes a normal layout. Not an efficient nest.

### Lock parts in place
- Pause, click a part and choose **Lock here**, or **Lock whole sheet**. Locked parts keep their exact place; **Resume** nests the other parts around them. Click a locked part to unlock it. The export can leave the locked parts out, for a sheet that is partly cut already.

### Cut lines and remnants
- **Remnant cut**: a straight or stepped line separating the used part of the sheet from the remnant; it steers around the no-cut zones it would cross. **Save remnant as sheet** adds the offcut as a shape sheet.
- **Skeleton cuts**: a grid, a maximum piece size, or cuts at the thinnest spots of the skeleton, always keeping a gap to the parts.

### Output
- **SVG** (mm or inches) and **DXF** (R2000; the lines of a part keep the layer they had in the imported DXF, such as a drill or pocket layer, else `PARTS`; further `SHEETS`, optional cut lines, `KEEPOUT` and `INFO`).
- **Original curves**: the nesting works on outlines flattened to short segments (within about 0.05 mm of the curve, which keeps the overlap tests fast), but the export writes the drawing's real curves, mirrored, turned and moved like each part. SVG gets arcs and Béziers; DXF gets `CIRCLE`, `ARC`, `ELLIPSE`, `SPLINE` and `LWPOLYLINE` with arc bulges. Outlines that were only straight lines, and outlines a geometry fix redrew (untangle, merge overlapping shapes, trim overlaps, remove spikes), are written as segments like before. Joining and closing gaps keep the curves. Because the curve can bulge up to that 0.05 mm past the flattened outline, the real gap between two curved edges can be up to 0.1 mm smaller than the part spacing.
- **Report**: a printable HTML page with every sheet, the part list, quantities and material use (print to PDF from the browser).

- **Which cutter fits**: per job the smallest inside radius, the narrowest slot and the number of sharp inside corners, for outlines, holes and pockets per layer, with the largest cutter that fits. Drill holes are listed by diameter. Shown under the spacing settings and in the report.
- **Part names**: the SVG and DXF exports write the name of every part on it, clear of holes and pockets, on layer `svg-dxf-nest-info-label` (can be switched off). Small parts get their number.

### Interface
- **Install as an app** (settings menu): the page then has its own icon and also works without internet. With a connection it always loads the newest version, and it tells you when a newer one comes out while it is open.
- **Units**: mm / inch toggle in the top bar; all values are stored in mm.
- **Languages**: English, Nederlands, Français, Español (top bar; the app starts in English).
- **Settings changed while nesting**: a change that only counts when nesting starts again (anything in the settings panel or the goal chips except the live view, SVG units, merging, cut lines and export options) pauses the search and shows an overlay with what changed since the run started (old → new). **Restart nesting** starts a new search with the new settings; **Keep the paused result** keeps the paused one. Undoing every change hides the overlay again, and Resume carries on.
- **Quick start tour**: on the first visit a guide takes you by the hand through a first nest, on your own files or the Meccano example. Each step flashes the real button to click (add parts, Next, Start nesting, Pause, Compare and export, Export) and goes on once you have clicked it. Before you start it, a click outside the popup closes it; once started it stays with you until you finish it or exit it (× / Exit tour / Escape); the **?** button in the top bar starts it again.
- **Undo / redo**: Ctrl+Z, Ctrl+Y or Ctrl+Shift+Z (Cmd on a Mac), or the ↶ ↷ buttons in the top bar. They cover the parts list and sheets (import, removing, quantities, orientation, mirror, sheets, no-cut zones, nesting settings, Nest leftovers), not the view, the units or typing inside a field (the browser undoes that). Pause nesting first. Not available while a dialog or the sheet editor is open.

### What is happening now
While nesting, a panel in the side panel right under the graph (folded at first: click its title to open it) says what the search is really doing. The upper part lists the current activities, one line each, with equal ones merged ("Adding extra parts to sheet 2 (3 threads)"): indexing holes, filling holes (with the percentage and, when two plans are made, which one), finding sets, looking for patterns, filling sheets (round and layouts tried), and the compaction steps (moving parts from the last sheet to earlier ones, making room on sheet *x*, compacting sheet *x*) and the sparrow tasks (adding extra parts to, compressing, filling the gaps of or swapping parts on sheet *x*, re-packing as strips, improving the whole sheet). The lower part is the log, newest first with the run time (m:ss): finished steps with their numbers, and what every new best layout changed per sheet, marked with a check mark in green: "Added 3 parts to sheet 2: coverage 67.4% → 76.1%" (the same coverage as the sheet label in the drawing), "Sheet 4 compacted: 520 → 480 mm used" (length along the gravity direction), "One sheet less: 4 → 3". A wholly different layout is one line ("Better layout found"); failed tries one after the other are one line with a count ("No extra parts fit on sheet 2 (4 tries)"). Pause and Resume keep the log, a new start empties it. It is display only: the engine reports its phases (`onPhase` of `NestCore.create`, an optional argument of `compact`, `hooks.event` of the sparrow driver) and nothing in the search depends on it. The logic is `js/activity.js`; `test/activity.test.js` checks it, and that plans and layouts are the same with and without the reports.

### Keyboard

| Key | Action |
|---|---|
| Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z | Undo / redo |
| Enter / Esc | Confirm / cancel the Preview / options dialog |
| ← → Space P Esc | Tumble sort: turn, auto-spin, pause, cancel |

## How it works

The engine combines the classic no-fit-polygon pipeline used by SVGnest/Deepnest with a modern local search:

1. **Preparation**: outlines are simplified to the curve tolerance and grown by half the spacing (plus the simplification error, so parts can never overlap); sheets are shrunk by the edge margin, no-cut zones grown by their clearance.
2. **No-fit polygons (NFP)** are computed with Minkowski sums (Clipper), with a fast convex-hull path for convex pairs and exact inner-fit regions for holes, and cached per part pair and orientation.
3. **Placement**: each part goes to the vertex of the feasible region (inner-fit polygon of the sheet minus the union of NFPs of placed parts) with the best gravity / bounding-box score. NFP unions are kept incrementally per part type.
4. **Genetic algorithm** over part order and orientations (as in Deepnest), evaluated in parallel by a pool of web workers, with restarts when it stagnates.
5. **Ruin-and-recreate compaction**: every new best GA layout is improved further by a local search inspired by recent strip-packing research (Imamichi et al. 2009, Egeblad et al. 2007, and *sparrow*, Gardeyn & Wauters 2025): parts are moved off the last sheet into gaps on earlier sheets, then the used length of the last sheet is repeatedly cut while the displaced parts (plus a few random neighbours) are re-inserted at exact NFP positions in every orientation.

## sparrow, the second search engine

[sparrow](https://github.com/JeroenGar/sparrow) (Gardeyn & Wauters, KU Leuven) packs irregular parts into a strip of fixed height and makes it as short as it can. A plain rectangular sheet is such a strip, so the app can hand the job (or one sheet of it) to it, in a browser worker of its own (WebAssembly, `lib/sparrow/`). Only the worker code and the bridge are ours: `js/sparrow-bridge.js` turns the job into sparrow's input and back (the strip runs in the placement direction of the job, along the long side for the smallest-box setting; parts that are mirrored in the current best stay mirrored; parts in holes travel with their host; outlines are simplified outwards only, so they always contain the real ones), and `js/sparrow-worker.js` runs it. Every layout sparrow reports is checked by the nesting engine on the true outlines (spacing, edge margin, holes, allowed orientations, grain) and only then offered as a result, so a layout of sparrow can never be worse than it looks. The first sparrow thread starts with a quick run of 30 s and the others with 60 s; after that each runs 120 s at a time, always from the best layout at that moment.

**Several sheets.** When the parts need more than the first sheet (by area), the job is not one strip, and sparrow works on one sheet of the best layout at a time (the scheduling is in `js/sparrow-bridge.js`, shared by the app and the benchmark, so they cannot drift apart):

- A task is one sheet *k* of the best layout plus a few *extra units* from the last sheet and from the parts that found no place (those first: an unplaced part costs most in the fitness). A unit is a part together with everything in its holes, so a block of the nesting engine (a part with others in its holes) is never opened. sparrow gets the units of sheet *k* and the extras as a strip as high as that sheet. If the strip comes out no longer than the sheet, the extras have moved to sheet *k* and the run stops at once; the last sheet gets shorter or disappears. A second kind of task has no extras: it squeezes the last sheet (the same as the one-strip mode on that sheet's parts). The earlier sheets are not touched.
- The extras fill sheet *k*, by area, up to a density a little above the density it has (the "outer outlines" the strip sees); the margin goes up after a success and down after a failure. Several variants are tried: all of the last sheet at once when it fits, the biggest unit that fits, several medium ones, the biggest ones first. A try that failed is remembered per (units on the sheet, extras) and is not repeated more than twice; a sheet that failed five times with the same units is left alone. Tries last 10 s three times, then 30 s (a success ends the run early, a failure costs the whole time; in the exploratory 120 s runs a success cost about 25 s of a 10 s try against 108 s of a 30 s try and 250 s of a 60 s try, and most successes came within 10 s); the squeeze runs 30, 60, 120 s. Several sparrow threads work on different sheets.
- The result is a whole layout again (`NestCore.adoptSheet`): sheet *k* is replaced and checked like a layout of the one-strip mode (true outlines, orientations, the grain of that sheet, every part exactly once), the extras leave where they were (an emptied sheet disappears), all other sheets keep their placements and blocks as they are. A run takes a while and the best layout may have changed by then: the finished sheet is merged into the current best when that still holds the same units on that sheet (a worker does this, not the page); otherwise the result counts as a layout of its own and is dropped when it is not better. The nesting search compacts every new best of sparrow (the last sheet has gaps now).
- Parts of a block or set that sparrow moved as one piece get their set tags back (verified against the engine's own placement of the set within a few microns), so the compaction afterwards moves them as one piece again; sets whose parts went to different units (pairs) are loose. This holds for the one-strip mode too.
- **Worst sheet first** (`PLAN.schedule = 'worst'`, not the default; `--variants=worst` in the benchmark): the sheet with the lowest efficiency (net area of its parts, holes' contents included, over the sheet area; the last sheet is not ranked, unplaced parts count as part of the last sheet) is the focus, and the ranking is redone after every accepted improvement. Per sheet three stages: (1) compress: sparrow pushes the sheet's units together; the shorter arrangement is kept as working state for the next tasks of that sheet (not offered as a layout, it brings no fitness by itself); (2) fill: first the cheap way, the engine puts single parts of the last sheet into the gaps and the free strip (`NestCore.fillGaps`, three orders), then the sparrow fill tasks with different extras per worker; (3) swaps (`kind: 'swap'`): a bigger unit of the last sheet comes in, one or two smaller single parts go out, only when the net area on the sheet rises; the parts that leave are placed by the engine on another sheet (the last one first) inside `adoptSheet(..., {out})`, and the swap is refused when one has no place. Every try ends when its progress (the shortest strip so far) has not improved for 15 s (`PLAN.stallS`), not after a fixed time. A sheet that got nowhere is done, and open again when its units or the last sheet's units change (a compressed sheet stays compressed when units were only added). When all sheets are done: squeeze the last sheet, one strip try, then the threads go back. Several workers work on the focus sheet with different tasks; when it has nothing left for them they take the next sheet. The status line names the sheet (`sparrow works on sheet 2 (64.5%)`). Measured (120 s, 12 threads, 3 jobs x 3 seeds, mean fitness against sparrow off): fill schedule -0.42%, fill + strip -0.57%, worst sheet first -0.33%, so the fill schedule stays the default (see the benchmark notes below).
- **All sheets at once** (`solveAll`, on by default; sheets of any shape and size, with no-cut zones anywhere; not when sheets have different grain directions): our own version of sparrow (`engine/`) knows sheets that lie one after the other in the strip, with a bar between them. It starts from the best layout (every fourth run from nothing), parts move from sheet to sheet while they are packed and may be mirrored when that is allowed; only the last sheet gets shorter. Every other sparrow worker does this in runs of 30 s, the others keep working on single sheets. Measured against the app without it (150 s, 9 threads, same time and threads): tighter in 20 of 28 runs, practically equal in 6, less tight in 2; one sheet fewer in 7 runs and one more in 1.
- **Strip method** (the second method, `solveStrip`): all units that have no sheet yet go into one strip as high as the next sheet of the queue (its own height, margin and grain) and without a length limit. The strip is cut at the usable sheet length *L*: the units that end before *L* are a valid sheet by themselves (the fallback); the units that end before 1.10 *L* (also those crossing the cut) are packed again with the target *L* and an early stop. If that fails, the unit that sticks out most is dropped and it is tried again; after a success a larger overshoot (1.15, 1.20) is tried, after failures a smaller one (1.05); the valid set with the most area wins. What is left goes into a new strip for the next sheet; the last strip is the last sheet. The result is a whole layout (`NestCore.adoptLayout`, every sheet checked as above), offered when its fitness is better. Over 500 units a selection of about 1.8 sheets of area is used (big ones mixed with small ones). It needs every sheet of the queue to be a plain rectangle, else it is not used on that job (the fill and squeeze tasks still work on the rectangular sheets). The first sparrow workers (one, or two from four) start with this method, the others fill and squeeze; the first run of it only cuts (no retries), the next ones retry. After two failed strip tasks in a row the method is not repeated. It is off in the default schedule: on its own it won 1 of 9 runs (frames worse in 2 of 3), see the benchmark notes; the worst-sheet schedule tries it once at the end.
- When nothing is left to try (no sheet with a task that has not failed), or when no method has improved the best for 90 s, the threads go back to the nesting search. They come back to sparrow when the number of sheets or the parts of the last sheet of the best layout change (after at least 5 s, and only with idle nesting threads, so no running evaluation is lost).
- Not done: swapping a big unit of the last sheet in for smaller units of sheet *k* (the smaller ones would need a second place, which the engine would have to find). Sheets may differ in size and grain: every task uses the size and the grain of its own sheet *k*.

- **Limits**: one strip: a rectangular first sheet (no holes) that all parts fit on by area, 2 to 500 parts, true shapes. Several sheets: only rectangular sheets (no holes) are worked on, at most 500 units on a sheet; the other sheets stay as they are. **No-cut zones** (circles, ellipses, rectangles) are allowed only near the two short ends of the strip (the corners and the short sides), and only when they are a small part of the sheet (see below); a sheet with zones elsewhere is left to the nesting search.
- **No-cut zones near the ends**: sparrow knows nothing about zones, so the job gets one extra piece, a thin full-height "key" with a bump for every zone (the zone plus its clearance, pushed sideways to the key). sparrow puts the key somewhere in the strip, and afterwards the strip is rolled up at the key: everything right of it goes to the start of the sheet, everything left of it to the end, so the bumps land exactly where the zones are. Zones at the start of the sheet are always in the key; zones at the end only when parts are added to the sheet or when the parts need most of the length (otherwise the strip can get as short as possible). The area that the bumps cover beyond the zones themselves may be at most 3% of the sheet (a zone in the middle of the sheet would waste far more), and the zones at the two ends must not reach into each other. The result is checked again against the real zones before it is used. The one-long-strip method (several sheets, second method) is not used on a sheet with zones. sparrow never mirrors, it only offers the part's rotation list. Without SIMD support in the browser, or when the file does not load, it is switched off for that run (one message in the browser console) and its threads go back to the nesting search.
- **Licence**: sparrow is MIT (Jeroen Gardeyn, KU Leuven) and contains jagua-rs 2.0.0 (MPL-2.0). Both are changed for this app: the changes are in `engine/patches/`, and GitHub builds the file from them (`engine/README.md`). The licence texts are in `lib/sparrow/THIRD_PARTY_NOTICES.txt`; see also [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
- **Works offline**: the files are part of the app and run on your own computer; nothing is sent anywhere.
- **Benchmark**: `node tools/sparrow-bench.js [job] --time=60 --sparrow=compare [--fill]` runs the search with and without it (jobs that need several sheets: `m-frames`, `m-gussets`, `m-brackets`, `m-shirts`, `m-shapes1`, `m-unplaced`, or `multi` for all), and checks the best layout on the true outlines of every sheet; the report has the sheets used, the used length of the last sheet, the fill of the earlier sheets, the unplaced parts and the fitness. `--variants=off,fill,strip,both,worst` picks the schedules (`fill` = fill and squeeze only, `strip` = strip method only, `both` = both, `worst` = worst sheet first) and prints the efficiency of every sheet at the start (first best layout) and at the end. Measured, 120 s, 12 threads, seeds 1000/2000/3000, mean fitness against off: frames fill +0.11%, strip +0.26%, both +0.10%, worst +0.07%; gussets -0.26%, -0.19%, -0.58%, -0.53%; brackets -1.12%, 0.00%, -1.21%, -0.51%. Runs vary between repeats (gussets seed 1000 with both: last sheet 261 mm, repeated 337 mm), so differences below about 0.3% are noise; frames is not helped by any schedule.

## Overlap and separate, our own second step

The genetic search places parts one after the other, each where it fits. When it has found nothing better for 4 seconds, a part of the threads (up to half of them, at least one when there are two or more; with sparrow at work on the job, one at most) switch to a different way of working, `js/separate.js`. It works like sparrow's core idea, but with the nesting engine's own no-fit polygons, so it also works on sheets of any shape, with holes and with no-cut zones anywhere, where sparrow cannot work:

- Parts may overlap. Each part that overlaps something is moved to the place where it overlaps least (a few dozen random places, any allowed angle, the best ones pushed out of their overlaps and then fine-tuned). Pairs of parts that stay stuck count more and more, so in the end they push each other apart. A layout without any overlap is valid. A gap of 0.02 mm is asked on top of the spacing, so the result is never at the edge of a check.
- A part with other parts in its holes is one block: only its outer outline counts, nothing else enters its holes, and the parts inside follow it rigidly. It may turn like a single part (to every angle of its list), but only to angles at which every part inside still has an allowed orientation (grain of the sheet, its own rotation list; a part that may turn freely any angle); else it keeps its angle. The parts inside get their pose from the block's final pose (never by adding steps), in whole microns. Single parts may turn to another angle of their list that the sheet's grain allows.
- Two kinds of tasks of 5 to 8 seconds each. *Pushing parts closer* on the last sheet: the target length gets shorter and shorter, and after a failed try two parts swap places. *Making room*: parts of the last sheet, or parts that found no place, are added to an earlier sheet at the spot with least overlap, and everything is pushed apart; the first success ends the task. The plan picks the sheets with the most free room first, and several variants of extras (the whole last sheet, the biggest part that fits, a medium one, several small ones). A task that failed 3 times is not repeated; parts without a place come first.
- Which technique gets how many threads is decided by `js/allocator.js` (see below). Every result is checked by the engine like all others (`NestCore.adoptSheet`: true outlines, spacing, margin, grain, every part exactly once) and only offered when it is better. The log says "found by our engine (push step)". Switch off: `cfg.separate = false` (no setting in the page).
- `node tools/sparrow-bench.js gussets --sparrow=off --separate=on|off --time=40` compares it with the search alone; `--zones=none|corners|mid` puts no-cut zones on the sheets (the check of the result measures the distance to them). `test/separate.test.js` checks it.

- Five switches (Advanced settings, "Push step"; `cfg.sepHoles`, `sepSmartSwap`, `sepFine`, `sepSets`, `sepGoal`; all off by default: in two runs each on m-brackets with a middle zone none of them helped reliably (only `sepHoles` was mixed), off = the step as it was before):
  - **Holes are free room** (`sepHoles`): the holes of parts are real holes during the step (the true no-fit polygon). Loose parts may be moved into the empty room of a hole (part of the random tries aims there); a block (a part with parts in its holes) moves and turns as one piece and its contents count in every overlap; after a failed try a part inside a hole may be taken out of its block and placed elsewhere (only parts without holes of their own; the block keeps the rest).
  - **Smarter swaps** (`sepSmartSwap`): after a failed try, instead of two random parts: the part next to the largest free gap swaps with the part in the most overlapping place of the failed try; or two parts of about the same outer area (within 25%); or the part at the far end moves into the gap beside it; random swapping is one of the four (the gap is found on a 28 x 28 grid of the sheet).
  - **Fine angles** (`sepFine`): a part that may turn freely (`GA.freeTurn`: no grain, no rotation list of its own) also takes up to 6 of the engine's extra angles (symmetry and fill angles) and, while refining, small turns of 1, 2, 3 or 5 degrees either way about its centre. Parts with a fixed list or a grain stay on it. `adoptSheet` gets `anyAngle` for this (only freely turning parts may stand at an angle outside their list).
  - **Sets move as one group** (`sepSets`): the parts of a set of the engine (tags `gs`/`gi`, all of it on the sheet) are one unit that moves and turns rigidly (to the angles at which every member is allowed); with a chance of 20% per try one set is broken up. `adoptSheet` gives the tags back to sets that moved rigidly (`retag`).
  - **Placement goal** (`sepGoal`): with placement "smallest box" the squeeze alternates x and y (the other axis may not get longer) and only counts a smaller box; for every placement a squeeze step only counts when the engine's own fitness of the layout gets better.
  `node tools/sparrow-bench.js <job> --sepvariants=sepnone,holes,swapsmart,fine,sets,goal,all` runs one run per variant (`sepnone` = all five off); `--sepflags=holes,fine` or `--sep4=on|off` for one run; `--placement=box` replaces the job's placement. `test/separate-flags.test.js` checks every switch on and off.
- A task is never dropped for good: after 3 failures it only gets a lower priority (further back with every failure), so there is always a task while the step has threads. A squeeze or fill that fails returns its best unfinished attempt (poses with the least total overlap, the target, the pair weights above 1, by unit ids); the driver keeps a few (8, one per task key) and gives one to the next try of the same task about half of the time (else a fresh start); it is dropped when the sheet's units change or the task works.
- Swap: a bigger unit that does not fit (from the last sheet, or unplaced) goes into an earlier sheet and one or two smaller single parts leave it, only when the net area on that sheet rises; the engine places the parts that leave on the other sheets (it does not open a new one, so the sheet the big unit leaves must keep a part). The "small" fill takes up to 12 parts.

### Debug mode and profiler
`?debug=1` in the address, or "Debug mode (measure functions)" in the advanced settings (takes effect at the next start), measures how often and how long the functions run (`js/profiler.js`; off = nothing is wrapped, no cost). The nesting engine (evaluate, placeOne, nfp, outerNfp, ifp, prepAt, compact and its phases, trueFit / adoptSheet / adopt, the free-region cache, the Clipper calls grouped as Execute / offset / Minkowski), the push step (run, separate(), move, refine, cost, depth), sparrow (toInput, fromSolution, solve, the time inside the solver) and the page (pump, offerBest, render, the GA's next / mutate / crossover, the allocator) are measured. Per function: calls, total, self (total without the measured functions it calls: the self times add up to the measured time, "% time" is a share of that), min, median (from a sample of 512 calls), average and max, in ms. The workers send their numbers every 2 s; the "Profiler" panel (debug mode only) merges them and sorts by any column, with a button to copy the table as text; the debug package gets `profile.json` and `profile.txt`. `node tools/sparrow-bench.js ... --profile[=N]` prints the merged table at the end of every run. Timing costs two clock reads per call, so functions called millions of times per second (`sep.depth`, `core.nfp`) look slower than they are. `test/profiler.test.js` checks the statistics.

### Adaptive threads

The three techniques (the genetic search with its compaction, overlap and separate, sparrow; only those that can be used on the job) share the threads, and the one that makes the fastest progress gets more (`js/allocator.js`, pure logic; the app and the benchmark use the same code):

- **Score**: how much the best fitness got better, per thread-second, credited to the technique that found the layout (a compaction counts for the one whose layout it compacted), both decaying with a half-life of 15 s. Measuring starts when the first layout exists, and one gain counts at most 10% of the best fitness, so the first seconds of the search do not keep the lead for long (placing a part that had no place is a big gain and wins on its own).
- **Shares**: every technique with something to try keeps one thread (with fewer threads than techniques the best one keeps one and the others take turns every 6 s); the rest goes in proportion to the scores. A technique that has found nothing for 12 s is stalled and gives its extra threads away, a quarter of the threads per second at most; when all have stalled the shares are equal and the odd thread goes round. The search has all threads for the first 2 s. Targets are recomputed every second.
- Running work is never stopped: a task ends (5 to 8 s for overlap and separate) and the free thread goes where it is short. Every thread is a nesting worker; sparrow has workers of its own, made when it gets its first thread (at most 60% of the threads), and the number of busy threads over all techniques stays about the total. While several techniques compete, a sparrow run lasts 30 s at most (a run of 120 s cannot give way in time), unless sparrow's score is twice that of any other.
- The activity panel shows the division ("Threads: search 3 · pushing 4 · sparrow 1"). `cfg.adaptive = false` keeps the old fixed rules (a quarter of the threads for sparrow; overlap and separate after 4 s of quiet, half of the threads, and not on sheets sparrow works on); the benchmark has `--adaptive=on|off` and prints the average number of busy threads per technique.

## Project layout

| Path | What |
|---|---|
| `index.html`, `css/` | The page and its styles |
| `js/app.js` | User interface, state, undo, guided steps |
| `js/nest-core.js`, `js/ga.js`, `js/minkowski.js`, `js/geometry.js`, `js/nest-worker.js` | Nesting engine (runs in web workers) |
| `js/activity.js` | The "What is happening now" panel's lanes, log and layout comparison (pure logic) |
| `js/sparrow-bridge.js`, `js/sparrow-worker.js` | The second search engine: job to sparrow's strip and back, and its web worker |
| `js/allocator.js` | Adaptive threads: the share of the threads per technique (pure logic) |
| `js/separate.js` | Overlap and separate: our own push-together step on the nesting threads, with its plan and scheduling |
| `js/profiler.js` | Debug mode: calls and times per function (works in the page, in workers and in Node) |
| `js/import-svg.js`, `js/import-dxf.js`, `js/shapes.js`, `js/geom-check.js` | Import, part building, geometry check and repair |
| `js/import-panel.js`, `js/import-options.js`, `js/sheet-editor.js` | Repair panel, preview / options dialog, sheet editor |
| `js/cutlines.js`, `js/cuts.js` | Remnant and skeleton cut lines |
| `js/export.js`, `js/report.js`, `js/units.js` | SVG/DXF export, report, units |
| `js/tumble.js`, `css/tumble.css` | Tumble sort |
| `js/i18n.js`, `js/i18n/` | Translations |
| `lib/` | Third-party libraries (see below); `lib/sparrow/` is the sparrow solver (WebAssembly) |
| `test/` | Node tests (`npm test`) |
| `examples/`, `tools/` | Example files, the scripts that make them, the showcase and sparrow benchmarks |
| `docs/media/` | The demo clips in this README (1920 × 1080; WebP, GIF and MP4) |

## Run locally

It is a static site with no build step:

```
npx http-server -c-1 .
# open http://localhost:8080
```

(Opening `index.html` straight from disk does not work because browsers block web workers on `file://`.)

Tests: `npm test` (Node 18+, no dependencies to install).

## External code and licences

There are no npm dependencies and no build tools. Three third-party components are included unchanged in `lib/`:

| Library | Used for | Licence |
|---|---|---|
| [Javascript Clipper](https://sourceforge.net/projects/jsclipper/) 6.4.2.2 by Angus Johnson, JavaScript port by Timo (`lib/clipper.js`) | Polygon union/difference, offsetting, Minkowski sums | Boost Software License 1.0 |
| [planck.js](https://github.com/piqnt/planck.js) 1.5.1 by Erin Catto and Ali Shakiba (`lib/planck.min.js`) | 2D physics for Tumble sort only, loaded on demand | MIT |
| [sparrow](https://github.com/JeroenGar/sparrow) by Jeroen Gardeyn (KU Leuven), with [jagua-rs](https://github.com/JeroenGar/jagua-rs) 2.0.0, our own changed build (`engine/`, `lib/sparrow/`) | The second search engine (strip packing) | MIT (sparrow), MPL-2.0 (jagua-rs, changes in `engine/patches/`) |

All these licences are compatible with this project's licence. Their full texts are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md), `lib/planck.LICENSE.txt` and `lib/sparrow/THIRD_PARTY_NOTICES.txt`.

Credits (ideas, no code):
- Approach inspired by [SVGnest](https://github.com/Jack000/SVGnest) (MIT) and [Deepnest](https://github.com/Jack000/Deepnest) (GPL-3.0) by Jack Qiao. No code was copied; the algorithms were re-implemented from their descriptions.
- Research: J. Gardeyn, T. Wauters, *An open-source heuristic to reboot 2D nesting research* (sparrow, 2025); T. Imamichi, M. Yagiura, H. Nagamochi, *An iterated local search algorithm based on nonlinear programming for the irregular strip packing problem* (2009); J. Egeblad, B. K. Nielsen, A. Odgaard, *Fast neighborhood search for two- and three-dimensional nesting problems* (2007).

## Licence

Copyright © 2026 geobruce.

SVG/DXF Nest is licensed under the **GNU Affero General Public License v3.0 or later** (AGPL-3.0-or-later), see [LICENSE](LICENSE).

In short:
- **Anyone may use it for free**, for any purpose, including commercial cutting work. The files you nest and export are yours; the licence does not apply to them.
- **You may copy, change and share it**, as long as you keep this licence and the copyright notices.
- **If you put this code (or a changed version) in other software, that software must be released under the AGPL too, with its full source code.** This also applies when it is only offered as a website or online service: its users must be able to get the source.
- There is no warranty.

Versions published before this change were released under the MIT licence; copies of those versions keep that licence.

For a different licence (for example to use the engine in closed-source software), contact the author.
