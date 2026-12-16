# SVG/DXF Nest

Free, quick 2D nesting for laser, plasma, waterjet and CNC routers, running entirely in your browser.
Drop SVG or DXF files, set quantities and sheets, press **Start nesting**, watch the layout improve live, export SVG or DXF.

**Use it:** https://geobruce.github.io/svg-dxf-nest/

Nothing is uploaded: files are read and nested locally, using as many CPU threads as you allow.

## Features

- **Import SVG and DXF** (drag and drop anywhere in the window, several files at once).
  - SVG: paths (all commands incl. arcs and curves), rect (rounded), circle, ellipse, line, polyline, polygon, groups, transforms, nested `svg`, `use`. Physical units (`mm`, `in`, `pt`…) are honoured; unitless files default to 96 dpi (switchable).
  - DXF (ASCII): LINE, ARC, CIRCLE, ELLIPSE, LWPOLYLINE/POLYLINE with bulges, SPLINE (NURBS), INSERT (blocks, arrays). `$INSUNITS` honoured.
  - Loose lines and arcs that meet are joined into closed outlines.
- **Multi-shape files are split into parts.** Every closed outline that is not inside another one is a part; everything inside it belongs to it (holes, engravings, inner text, parts drawn inside holes). Identical shapes are merged into one row with a quantity. If a frame was drawn around everything, use **⇲ Separate** on that row.
- **Quantity per part.**
- **Multiple sheets**: any number of rectangular sheets with quantities, and **any imported shape can be a sheet** (offcuts, discs, sheets with holes or defects).
- **Part spacing** and **sheet edge margin** (separately).
- **True-shape nesting** or fast **bounding-box nesting**.
- **Rotations**: number of allowed angles (1 = none, 2 = 0/180°, 4 = 90° steps, 8 = 45° steps…), optional "try every rotation per part".
- **Part-in-part**: small parts are nested inside the holes of bigger ones.
- **Threads setting**: number of web workers used in parallel.
- **Live view** of the nesting process and of every improvement, with generation, layouts tried, parts placed, sheets used and material use.
- **Export** the result as SVG (mm) or DXF (R12, mm, layers `PARTS` and `SHEETS`).

## How it works

The engine combines the classic no-fit-polygon pipeline used by SVGnest/Deepnest with a modern local search:

1. **Preparation**: outlines are simplified to the curve tolerance and grown by half the spacing (plus the simplification error, so parts can never overlap); sheets are shrunk by the edge margin.
2. **No-fit polygons (NFP)** are computed with Minkowski sums (Clipper), with a fast convex-hull path for convex pairs and exact inner-fit regions for holes, and cached per part pair and rotation.
3. **Placement**: each part goes to the vertex of the feasible region (inner-fit polygon of the sheet minus the union of NFPs of placed parts) with the best gravity / bounding-box score. NFP unions are kept incrementally per part type.
4. **Genetic algorithm** over part order and rotations (as in Deepnest), evaluated in parallel by a pool of web workers.
5. **Ruin-and-recreate compaction**: every new best GA layout is improved further by a local search inspired by recent strip-packing research (Imamichi et al. 2009, Egeblad et al. 2007, and *sparrow*, Gardeyn & Wauters 2025): parts are moved off the last sheet into gaps on earlier sheets, then the used length of the last sheet is repeatedly cut while the displaced parts (plus a few random neighbours) are re-inserted at exact NFP positions in every rotation.

## Run locally

It is a static site with no build step:

```
npx http-server -c-1 .
# open http://localhost:8080
```

(Opening `index.html` straight from disk does not work because browsers block web workers on `file://`.)

Tests: `npm test` (Node 18+).

## License

SVG/DXF Nest is released under the **MIT License**, see [`LICENSE`](LICENSE). Copyright (c) 2026 geobruce and contributors.

The MIT License covers the code in this repository except the third-party file listed below, which keeps its own license.

## Third-party notices

The only third-party code bundled in this repository is `lib/clipper.js`. There are no npm dependencies, CDN scripts or web fonts; everything else (`js/`, `css/`, `index.html`, `test/`, `tools/`, `examples/`) is original to this project.

### Clipper (`lib/clipper.js`)

- [Javascript Clipper](https://sourceforge.net/projects/jsclipper/) 6.4.2.2, a JavaScript translation by Timo of [Clipper](http://www.angusj.com) 6.4.2.
- Copyright (c) Angus Johnson 2010-2017.
- License: [Boost Software License 1.0](https://www.boost.org/LICENSE_1_0.txt) (full text below).
- Used for polygon offsetting, boolean operations and Minkowski sums. Its original header, with copyright and attributions, is kept intact in the file.

Clipper includes a subset of **JSBN** (Basic JavaScript BN library) for 128-bit integer maths:

- [JSBN](http://www-cs-students.stanford.edu/~tjw/jsbn/), Copyright (c) 2003-2005 Tom Wu, All Rights Reserved.
- License: permissive JSBN license (MIT-style, full text below).

<details>
<summary>Boost Software License 1.0 (Clipper)</summary>

```
Boost Software License - Version 1.0 - August 17th, 2003

Permission is hereby granted, free of charge, to any person or organization
obtaining a copy of the software and accompanying documentation covered by
this license (the "Software") to use, reproduce, display, distribute,
execute, and transmit the Software, and to prepare derivative works of the
Software, and to permit third-parties to whom the Software is furnished to
do so, all subject to the following:

The copyright notices in the Software and this entire statement, including
the above license grant, this restriction and the following disclaimer,
must be included in all copies of the Software, in whole or in part, and
all derivative works of the Software, unless such copies or derivative
works are solely in the form of machine-executable object code generated by
a source language processor.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE, TITLE AND NON-INFRINGEMENT. IN NO EVENT
SHALL THE COPYRIGHT HOLDERS OR ANYONE DISTRIBUTING THE SOFTWARE BE LIABLE
FOR ANY DAMAGES OR OTHER LIABILITY, WHETHER IN CONTRACT, TORT OR OTHERWISE,
ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
DEALINGS IN THE SOFTWARE.
```

</details>

<details>
<summary>JSBN license (Tom Wu)</summary>

```
/*
 * Copyright (c) 2003-2005  Tom Wu
 * All Rights Reserved.
 *
 * Permission is hereby granted, free of charge, to any person obtaining
 * a copy of this software and associated documentation files (the
 * "Software"), to deal in the Software without restriction, including
 * without limitation the rights to use, copy, modify, merge, publish,
 * distribute, sublicense, and/or sell copies of the Software, and to
 * permit persons to whom the Software is furnished to do so, subject to
 * the following conditions:
 *
 * The above copyright notice and this permission notice shall be
 * included in all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS-IS" AND WITHOUT WARRANTY OF ANY KIND, 
 * EXPRESS, IMPLIED OR OTHERWISE, INCLUDING WITHOUT LIMITATION, ANY 
 * WARRANTY OF MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.  
 *
 * IN NO EVENT SHALL TOM WU BE LIABLE FOR ANY SPECIAL, INCIDENTAL,
 * INDIRECT OR CONSEQUENTIAL DAMAGES OF ANY KIND, OR ANY DAMAGES WHATSOEVER
 * RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER OR NOT ADVISED OF
 * THE POSSIBILITY OF DAMAGE, AND ON ANY THEORY OF LIABILITY, ARISING OUT
 * OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
 *
 * In addition, the following condition applies:
 *
 * All redistributions must retain an intact copy of this copyright notice
 * and disclaimer.
 */
```

</details>

## Credits

- **SVGnest and Deepnest** by Jack Qiao ([SVGnest](https://github.com/Jack000/SVGnest), [Deepnest](https://github.com/Jack000/Deepnest), both MIT). The overall approach (no-fit polygons plus a genetic algorithm over part order and rotation) is inspired by these projects. No code was copied; the algorithms were reimplemented from scratch.
- **Research** that shaped the compaction step:
  - J. Gardeyn, T. Wauters, *An open-source heuristic to reboot 2D nesting research* (2025), the paper behind [sparrow](https://github.com/JeroenGar/sparrow).
  - T. Imamichi, M. Yagiura, H. Nagamochi, *An iterated local search algorithm based on nonlinear programming for the irregular strip packing problem*, Discrete Optimization 6(4), 2009.
  - J. Egeblad, B. K. Nielsen, A. Odgaard, *Fast neighborhood search for two- and three-dimensional nesting problems*, European Journal of Operational Research 183(3), 2007.
- **Clipper's own attributions** (Vatti's clipping algorithm, Agoston, and the polygon offsetting paper) are listed in the `lib/clipper.js` header.
