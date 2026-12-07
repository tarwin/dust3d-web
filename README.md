# Dust3D Web

A browser version of [Dust3D](https://github.com/huxingyi/dust3d) (MIT). The upstream C++
core (`vendor/dust3d/dust3d`, no Qt) is compiled to multithreaded WebAssembly. The UI is
new: TypeScript + Three.js.

```
page (main.ts, viewer.ts)          ── snapshot XML ──▶  engine worker (engine.worker.ts)
  owns the document                ◀── mesh buffers ──    WASM runtime thread
                                                            └─ generation pthread (engine.cc)
                                                                 └─ core's std::threads (worker pool)
```

| Path | What |
| --- | --- |
| `src/document/snapshot.ts` | The document as the core sees it (string attribute maps), XML read/write matching `snapshot_xml.cc` byte for byte |
| `src/document/document.ts` | Editing: add/connect/move/resize/delete nodes, part merge and split, part flags, undo/redo, .ds3 save |
| `src/document/dirty.ts` | Diffs each snapshot against the last generated one to set `__dirty`, so only changed parts rebuild |
| `src/editor/skeleton-view.ts` | The 2D skeleton editor (front and side profiles on one canvas) |
| `src/editor/parts-panel.ts` | Component tree: groups (group, ungroup, reorder, nest), combine modes, colour, visibility, lock, part flags, role, cut face, rotation and deform |
| `src/engine/` | Worker hosting the WASM engine, and the page-side client |
| `src/document/assets.ts` | The .ds3 assets the engine needs: imported models (.glb) and images |
| `engine/` | CMake build of the upstream core and `engine.cc` (the WASM API) |
| `engine/src/texture.cc`, `imported.cc` | Texturing and imported models: the desktop app's `uv_map_generator.cc` and `glb_reader.cc`, compiled unmodified |
| `engine/src/rig.cc` | Rig templates, rigging (after texturing, as the desktop does) and the animation catalog |
| `src/editor/rig-panel.ts` | Rig type, bone of the selected edges, animations and their parameters |
| `engine/qtshim/` | Header-only stand-in for the bit of Qt those two files use (`QImage`, `QPainter`, `QColor`, …) |

## Setup

```sh
git submodule update --init
npm install
npm run build:engine     # needs emsdk (https://emscripten.org), e.g. ~/emsdk
npm run fetch:models     # test models into public/models
npm run dev              # http://localhost:5173
npm test                 # all of the below
npm run test:snapshot    # XML and .ds3 round trips are lossless
npm run test:models      # every test model generates (Node build of the engine)
npm run test:incremental # edits regenerated from the cache match a cold rebuild
npm run test:textures    # every test model UV-maps and textures (--png DIR writes the atlases)
npm run test:rig         # every rigged test model rigs and plays all its animations
```

Press <kbd>?</kbd> in the app for keyboard and mouse controls (they follow the desktop app).

## Things to know

- **Cross-origin isolation is required.** WASM threads need `SharedArrayBuffer`, so the page
  must be served with `Cross-Origin-Opener-Policy: same-origin` and
  `Cross-Origin-Embedder-Policy: require-corp`. Vite sets these for dev and preview; set them
  on any production host too (Netlify/Vercel/Cloudflare can; GitHub Pages can't).
- **Never block the engine worker's main thread.** The core spawns nested `std::thread`s. When
  the pre-made pool runs dry, Emscripten creates new Workers from that thread. Generation
  therefore runs on its own pthread, and calls from JS into the engine must not take the
  generation mutex (settings go through atomics).
- **Incremental regeneration.** The engine keeps upstream's `GeneratedCacheContext` across
  calls. Mark changed parts and components with `__dirty="true"` in the snapshot. Pass
  `resetCache` when the document is replaced.
- **Textures come from the desktop's own code.** UV mapping and texture baking live in the
  Qt application layer upstream (`application/sources/uv_map_generator.cc`), not the core. The
  engine compiles that file, and the `.glb` reader for imported models, unmodified against
  `engine/qtshim`, which implements only the Qt they call. Anything new upstream fails to
  compile rather than misbehaving. The engine has no image codecs: JS decodes PNGs (with
  `createImageBitmap` in the worker) and registers the pixels, and `QImage::fromData` looks
  them up by their encoded bytes. Texturing runs on its own pthread once edits pause; the
  vertex-coloured mesh shows meanwhile.
- **Rigging and animation are the core's.** After texturing, the engine rigs the UV-mapped
  object when the canvas names a `rigType` (`RigGenerator`, with the templates from
  `application/resources/rig_*.xml`), and generates clips with `AnimationGenerator`. The
  parameter ranges come from the desktop's `animation_parameter_table.h`. The viewer builds a
  Three.js skeleton from the rest-world and inverse-bind matrices, and clips from per-frame
  bone world matrices. Rigging stands the model on y = 0; the preview offsets it back so it
  doesn't jump, and the .glb export keeps it grounded, as the desktop's does.
- **The reference image is the desktop's `canvas.png`.** It fills x 0..width/height and
  y 0..1 in canvas units, as the desktop's turnaround image does, so models made there line
  up. Any image the browser can read is stored as PNG. Setting it marks the document
  modified, but it is not an undo step (nor is it on the desktop).
- **Upstream is untouched.** Portability fixes live in `engine/CMakeLists.txt` (a force-included
  `<iterator>`, and `engine/src/quiet_debug.h` to silence the core's `std::cout` logging;
  `-DDUST3D_LOG=ON` brings it back).
