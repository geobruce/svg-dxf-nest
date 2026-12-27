# The sparrow engine with our changes

[sparrow](https://github.com/JeroenGar/sparrow) (MIT) packs parts into one strip; [jagua-rs](https://github.com/JeroenGar/jagua-rs) (MPL-2.0) is its collision engine, both by Jeroen Gardeyn. `patches/` adds, marked `svg-dxf-nest` in the code:

- sheets one after the other in the strip, so parts can move from one sheet to another while they are packed; only the last sheet gets shorter
- fixed shapes of any form that stay free (no-cut zones, the missing corner of a remnant)
- giving up the last sheet: its parts are spread over the others
- starting from a layout that exists already

The changes to jagua-rs are under MPL-2.0, those to sparrow under MIT, `src/` under the licence of this project.

Nobody needs Rust to work on the app: GitHub builds the file (`.github/workflows/engine.yml`), tests it and puts it in `pkg/`.
