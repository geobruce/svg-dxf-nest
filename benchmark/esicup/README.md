# ESICUP strip packing benchmarks

The standard academic 2D irregular strip packing sets, ready for the app and for a command line runner.

**The problem.** A strip of fixed height, a list of polygons with a quantity each. All parts must be placed, only the
listed rotation angles are allowed (0, 0/180 or 0/90/180/270 degrees), no mirroring, no spacing, no margin. The score is the
used length of the strip; the usual number is the *density* = total part area / (strip height x used length).

## Sources and licences

- Data: the [ESICUP datasets](https://github.com/ESICUP/datasets) (CC0), in the JSON form of
  [sparrow](https://github.com/JeroenGar/sparrow) (`data/input`, MIT). The 13 files are unchanged in `source/`.
- Reference densities: the table of the sparrow paper, <https://arxiv.org/html/2509.13329v3> (mean of sparrow's 100 runs of
  20 minutes with 3 threads, and the best ever published). `blaz1` is called SHAPES2 there.

## Files

| File | What |
|---|---|
| `source/<name>.json` | the data as downloaded |
| `<name>.svg` | every copy of every part side by side with 30 mm gaps (not nested), original orientation, one closed path each |
| `<name>.zip` | a package the app opens: the svg, the settings and one sheet |
| `results/` | the layouts of a bench run as svg pictures, and its log |

Made by `node tools/esicup-convert.js [name|all]`, which also checks the result through the app's own import code (part count,
part types, total area and every outline against the source).

## Scaling

The sets use arbitrary units. Everything is scaled uniformly so that the strip height is exactly **1000 mm**
(factor 1000 / strip_height; for example swim 5752 units: x0.1739, trousers 79 units: x12.658). Densities do not change with
the scale. The svg is written in mm with 4 decimals (5 for `dagli`: at 4 decimals one of its parts has an area exactly on a
rounding edge of the importer's "same part" test and its copies would not merge into one part).

The importer merges copies and also parts that are the same shape turned by 90 degrees. In `fu`, `jakobs1` and `jakobs2` this
joins a few source items into one part type (all four angles are allowed there, so nothing is loosened); the converter checks that
for every set.

The sheet in the package is one plain sheet of 1000 mm high and a length of about 2 x (part area / 1000), rounded up to 100 mm, so everything fits easily.
The result is read off as the used length (the right end of the right-most part).

## Settings of the packages

spacing 0, margin 0, placement *gravity* (length is x), rotations 1 / 2 / 4 by the angle list, no mirroring, *use the drawn
layout* off, patterns on, sets on, true shape on, tolerance 0.1 mm, no-cut gap automatic. Switched off, because they
would add angles the benchmark does not allow: *Align part edges to the rotation steps* (`edgeAlign`), *Also try parts turned to their
smallest box* (`preRotate`) and *Fine angles for parts with many copies* (`fillAngles`). *Try every rotation per part* and *Turn parts to match
edges* are off by default. All other keys are the app's defaults.

**Known gap in the app (symmetric parts).** The engine spreads the rotation count over the symmetry period of a part with a rotational
symmetry: a rectangle with "2 rotations" gets 0 and 90 degrees instead of 0 and 180, a square with "4" gets 0, 22.5, 45, 67.5. The
app has no setting for this (the engine's `cfg.symmetry: false` is not reachable from the UI or a package), so in the app such parts
can be placed at angles the benchmark does not allow. `tools/esicup-bench.js` sets `cfg.symmetry = false` by default so that
its layouts follow the rules; `--symmetry=on` runs it as the app does.

## Open a set in the app

With the app served at <http://127.0.0.1:5500/>:

| Set | Parts | Open |
|---|---|---|
| albano | 24 | <http://127.0.0.1:5500/index.html?package=benchmark/esicup/albano.zip> |
| blaz1 | 28 | <http://127.0.0.1:5500/index.html?package=benchmark/esicup/blaz1.zip> |
| dagli | 30 | <http://127.0.0.1:5500/index.html?package=benchmark/esicup/dagli.zip> |
| fu | 12 | <http://127.0.0.1:5500/index.html?package=benchmark/esicup/fu.zip> |
| jakobs1 | 25 | <http://127.0.0.1:5500/index.html?package=benchmark/esicup/jakobs1.zip> |
| jakobs2 | 25 | <http://127.0.0.1:5500/index.html?package=benchmark/esicup/jakobs2.zip> |
| mao | 20 | <http://127.0.0.1:5500/index.html?package=benchmark/esicup/mao.zip> |
| marques | 24 | <http://127.0.0.1:5500/index.html?package=benchmark/esicup/marques.zip> |
| shapes0 | 43 | <http://127.0.0.1:5500/index.html?package=benchmark/esicup/shapes0.zip> |
| shapes1 | 43 | <http://127.0.0.1:5500/index.html?package=benchmark/esicup/shapes1.zip> |
| shirts | 99 | <http://127.0.0.1:5500/index.html?package=benchmark/esicup/shirts.zip> |
| swim | 48 | <http://127.0.0.1:5500/index.html?package=benchmark/esicup/swim.zip> |
| trousers | 64 | <http://127.0.0.1:5500/index.html?package=benchmark/esicup/trousers.zip> |

Press *Start nesting*. The used length is the right end of the parts in the result; density = part area / (1000 mm x that length).
(Or drop a `.zip` on the app, or the `.svg` files with the settings above.)

## Run the benchmark

```
node tools/esicup-bench.js [name|all] [--time=60] [--repeats=1] [--threads=8] [--svg=DIR] [--root=PATH] [--symmetry=off|on]
```

It runs the app's search (the loop of `tools/pattern-bench.js`: GA, patterns, compaction, stagnation) on the job the package gives
the app. Per run it prints placed/total, used length, density, the reference mean and best, the gap to the reference mean in points,
when the best was found, generations, evaluations, and a validation. Density and validation are computed from the *source polygons*
moved by the placements, not from the engine's numbers: no pair of outlines overlaps (exact geometry, `lib/clipper.js`, 1 nm
grid), everything inside the strip, every angle in the list, no flip, every part exactly once. Overlaps are printed with
their depth (how far the outlines would have to move apart) and area in mm and mm2, however small. The engine works on a 1 micron grid and
its parts can stick out of the strip or overlap by a few microns; that shows as `INVALID ... [all below 10 um: contact-level]`.

## Reference densities (percent)

| Set | Sparrow mean | Best published |
|---|---|---|
| albano | 89.47 | 89.82 |
| blaz1 (SHAPES2) | 84.68 | 86.23 |
| dagli | 89.26 | 90.17 |
| fu | 92.24 | 92.41 |
| jakobs1 | 89.09 | 89.26 |
| jakobs2 | 84.77 | 87.73 |
| mao | 86.14 | 86.87 |
| marques | 90.93 | 92.02 |
| shapes0 | 68.60 | 69.98 |
| shapes1 | 75.69 | 76.73 |
| shirts | 89.66 | 90.92 |
| swim | 78.26 | 79.83 |
| trousers | 91.73 | 92.62 |

Source: sparrow paper, <https://arxiv.org/html/2509.13329v3>: mean of 100 runs of 20 minutes with 3 threads, and the best ever published.

## A result (one run, 60 s, 8 threads, `--symmetry=off`)

`node tools/esicup-bench.js all --time=60 --threads=8 --svg=benchmark/esicup/results`; the log is `results/run.log`, the best
layout of each set `results/<name>.svg`. Density from the true source outlines. The reference runs were 100 x 20 minutes with 3 threads
of a different, specialised solver, so the gap is a fact about this engine and this time budget, not a like-for-like comparison.

| Set | Placed | Used length (mm) | Density % | Ref mean | Ref best | Gap to mean (points) | Best found at |
|---|---|---|---|---|---|---|---|
| albano | 24/24 | 2181.56 | 81.44 | 89.47 | 89.82 | -8.03 | 12.5 s |
| blaz1 | 28/28 | 1903.13 | 75.65 | 84.68 | 86.23 | -9.03 | 0.2 s |
| dagli | 30/30 | 1078.88 | 78.13 | 89.26 | 90.17 | -11.13 | 26.3 s |
| fu | 12/12 | 857.76 | 87.42 | 92.24 | 92.41 | -4.82 | 29.3 s |
| jakobs1 | 25/25 | 299.97 | 81.66 | 89.09 | 89.26 | -7.43 | 6.0 s |
| jakobs2 | 25/25 | 371.39 | 74.22 | 84.77 | 87.73 | -10.55 | 15.9 s |
| mao | 20/20 | 743.47 | 77.75 | 86.14 | 86.87 | -8.39 | 14.9 s |
| marques | 24/24 | 822.03 | 80.91 | 90.93 | 92.02 | -10.02 | 6.5 s |
| shapes0 | 43/43 | 1624.81 | 61.38 | 68.60 | 69.98 | -7.22 | 16.8 s |
| shapes1 | 43/43 | 1574.81 | 63.33 | 75.69 | 76.73 | -12.36 | 43.2 s |
| shirts | 99/99 | 1747.79 | 77.24 | 89.66 | 90.92 | -12.42 | 0.8 s |
| swim | 48/48 | 1138.78 | 67.53 | 78.26 | 79.83 | -10.73 | 0.8 s |
| trousers | 64/64 | 3292.73 | 83.73 | 91.73 | 92.62 | -8.00 | 0.6 s |

Validation: all angles in the list, no flips, every part exactly once, all parts inside the strip and no overlaps beyond a few microns.
Every layout is reported `INVALID ... [all below 10 um: contact-level]`: 13 to 104 pairs of parts overlap by up to 0.0050 mm (5 um)
in depth (up to 2.7 mm2 in area along a long contact edge), and parts stick out of the strip by up to 4.4 um. The engine works on a 1 micron
grid and places parts at x = y = -0.004 mm; this is its own rounding, not a pattern of real overlaps. The pattern finder found no pattern in any of the
sets. Where "best found at" is early (shirts, swim, trousers, blaz1: under a second) the search made no further progress in the remaining time.
