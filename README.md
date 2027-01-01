# SVG/DXF Nest

Free, quick 2D nesting for laser, plasma, waterjet and CNC routers, running entirely in your browser.
Drop SVG or DXF files, set quantities and sheets, press **Start nesting**, watch the layout improve live, export SVG, DXF or a printable report.

**Use it:** https://geobruce.github.io/svg-dxf-nest/

Every visit starts with the default settings. The browser keeps only the materials you save by name (spacing, sheet edge, turning and sheets) and that you have seen the tour; no cookies. Files are read and nested locally, using as many CPU threads as you allow. Nothing is uploaded, with one exception: a problem report you send yourself, with your drawings only if you leave that box ticked.

![From an empty page to an exported DXF in 23 seconds](docs/media/quickstart.webp)

**[Read the manual](https://geobruce.github.io/svg-dxf-nest/manual.html)**: a quick start, every feature with an animation, and every button and setting. In the app: *Settings → Manual*, or rest the mouse on any button for a short explanation.

## What it does

- **Import** SVG, DXF and NSP: outlines, holes, layers, groups and quantities from the file name, with a check that finds and repairs open, doubled and crossing lines.
- **Sheets of any shape**: rectangles, L, U, triangle, circle, your own outline or a photo of a leftover. With no-cut zones, grain direction and a material library. With several sizes the app chooses the cheapest mix, or uses them in your order.
- **Nesting on the true shape** with free or limited rotations, mirroring, parts inside holes, and two search engines that work together on all sheets.
- **Large series**: the best sheet is repeated, with a production list. **Filler parts** use up the space that is left.
- **By hand**: drag parts while the others make room, lock parts or whole sheets.
- **Several jobs** (material, thickness) nested one after the other.
- **Export** SVG and DXF with real curves and the original layers, reports, cut lines for the offcut and the skeleton, and the largest cutter that fits.
- Four languages, mm and inches, works offline as an installed app.

### Gimmicks

- **[Square packing challenge](https://geobruce.github.io/svg-dxf-nest/squares.html)**: how small can a box be that holds 17 equal squares? Pick a number, watch the app search and see how close it gets to the world record.

How the search works: [a film that explains it](https://geobruce.github.io/svg-dxf-nest/manual.html#how), and with measurements: [docs/how-it-works.md](docs/how-it-works.md).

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
| **Wooden train tracks** (`train-tracks.dxf`) | 58 pieces of a wooden toy railway, 19 kinds, with the grooves for the wheels on their own layer, in the sizes of the common 40 mm track system (BRIO and compatible; not affiliated with the brand): straights, curves, switches, forks, slopes; 600 × 400 sheets | *Part spacing* | Curves fit into curves, the small pieces fill the gaps |
| **Jigsaw coasters** (`showcase-jigsaw-coasters.svg`) | 40 puzzle-piece coasters: knobs on every edge or sockets in every edge; one 870 × 570 sheet | *Prefer snug fits* | On: the pieces lock together in a checkerboard. Off: knobs meet knobs and pieces are left over. |

## Project layout

| Path | What |
|---|---|
| `index.html`, `css/` | The page and its styles |
| `js/app.js` | User interface, state, undo, guided steps |
| `js/nest-core.js`, `js/ga.js`, `js/minkowski.js`, `js/geometry.js`, `js/nest-worker.js` | Nesting engine (runs in web workers) |
| `js/activity.js` | The "What is happening now" panel's lanes, log and layout comparison (pure logic) |
| `js/sparrow-bridge.js`, `js/sparrow-worker.js` | The second search engine: job to sparrow's strip and back, and its web worker |
| `js/sheet-mix.js` | Sheets of several sizes: which mixes to try (pure logic) |
| `js/allocator.js` | Adaptive threads: the share of the threads per technique (pure logic) |
| `js/separate.js` | Overlap and separate: our own push-together step on the nesting threads, with its plan and scheduling |
| `js/profiler.js` | Debug mode: calls and times per function (works in the page, in workers and in Node) |
| `js/import-svg.js`, `js/import-dxf.js`, `js/shapes.js`, `js/geom-check.js` | Import, part building, geometry check and repair |
| `js/import-panel.js`, `js/import-options.js`, `js/sheet-editor.js` | Repair panel, preview / options dialog, sheet editor |
| `js/cutlines.js`, `js/cuts.js` | Remnant and skeleton cut lines |
| `js/export.js`, `js/report.js`, `js/units.js` | SVG/DXF export, report, units |
| `js/i18n.js`, `js/i18n/` | Translations |
| `lib/` | Third-party libraries (see below); `lib/sparrow/` is the sparrow solver (WebAssembly) |
| `test/` | Node tests (`npm test`) |
| `examples/`, `tools/` | Example files, the scripts that make them, the showcase and sparrow benchmarks |
| `squares.html`, `js/squares.js`, `js/squares-page.js` | The square packing challenge (a gimmick, only linked above) |
| `manual.html`, `js/manual.js`, `js/hints.js` | The manual, and the explanation of a button or setting under the mouse |
| `docs/` | How it works in detail; `docs/media/` holds the animations of the manual |

## Run locally

It is a static site with no build step:

```
npx http-server -c-1 .
# open http://localhost:8080
```

(Opening `index.html` straight from disk does not work because browsers block web workers on `file://`.)

Tests: `npm test` (Node 18+, no dependencies to install).

## The manual and its animations

`manual.html` is the manual; its list of every button and setting is read from the app itself. The animations in `docs/media` show only sheets and parts, never the interface, so a change of the interface does not make them out of date. They are real nestings, made by one script:

```
node tools/animations/make.js                every animation
node tools/animations/make.js holes lock     only these
node tools/animations/make.js --fresh        record the nestings again first
node tools/animations/make.js --stills       a few pictures of each, to look at
```

The film of the real app (`docs/media/kitchen-run.mp4`) does show the interface: `node tools/animations/app-video.js` clicks through the kitchen job and records it again, in about five minutes. Run it after a visible change.

The film that explains the search (`docs/media/how-it-works.mp4`): `node tools/animations/explain-video.js`, about a minute.

All need Chrome and ffmpeg. The kitchen and the staircase are private drawings that are not in this repository; without them those scenes are skipped. `node tools/hint-check.js` opens every screen and lists the buttons and settings that have no explanation yet (texts: `js/i18n/hints.js`).

## External code and licences

There are no npm dependencies and no build tools. Three third-party components are included unchanged in `lib/`:

| Library | Used for | Licence |
|---|---|---|
| [Javascript Clipper](https://sourceforge.net/projects/jsclipper/) 6.4.2.2 by Angus Johnson, JavaScript port by Timo (`lib/clipper.js`) | Polygon union/difference, offsetting, Minkowski sums | Boost Software License 1.0 |
| [sparrow](https://github.com/JeroenGar/sparrow) by Jeroen Gardeyn (KU Leuven), with [jagua-rs](https://github.com/JeroenGar/jagua-rs) 2.0.0, our own changed build (`engine/`, `lib/sparrow/`) | The second search engine (strip packing) | MIT (sparrow), MPL-2.0 (jagua-rs, changes in `engine/patches/`) |

All these licences are compatible with this project's licence. Their full texts are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and `lib/sparrow/THIRD_PARTY_NOTICES.txt`.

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
