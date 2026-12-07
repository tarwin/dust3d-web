# Dust3D Web

A browser version of [Dust3D](https://github.com/huxingyi/dust3d) (MIT). The upstream C++
core (`vendor/dust3d/dust3d`, no Qt) is compiled to multithreaded WebAssembly. The UI is
new: Vue 3, TypeScript and Three.js.

```
page (app/controller.ts)           ── snapshot XML ──▶  engine worker (engine.worker.ts)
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
| `src/app/store.ts` | The UI's shared state, the open document, and the selection |
| `src/app/controller.ts` | Generation, texturing, rigging, animation previews, open/save/export, reference image, keyboard |
| `src/App.vue`, `src/components/` | The UI. The 2D editor, 3D view and previews stay plain classes, mounted into the components |
| `src/components/PartsTree.vue` | Component tree as a list or grid: select (⇧ range, ⌘ toggle), drag to reorder or nest, group, ungroup, rename, colour, visibility (⌘/⌥-click the eye to solo), lock |
| `src/editor/part-options-model.ts` | Properties of the selected part or group, as data for `PartOptions.vue`: the desktop's options per role (cut face, deform, material, paint, hair, imported model, texture image, ornament, shading, equipment slot, stitching, wrap), and the shared ones for several parts |
| `src/editor/thumbnails.ts` | Part and group thumbnails from the core's per-component preview meshes |
| `src/editor/bone-views.ts` | The Rig tab's Template and Skinned previews (the desktop's bone panel) |
| `src/splitter.ts` | Resizable panes (sizes remembered) |
| `src/editor/scene-edit.ts` | Editing in the 3D view: click to select a part, drag node handles |
| `src/engine/` | Worker hosting the WASM engine, and the page-side client |
| `src/document/assets.ts` | The .ds3 assets the engine needs: imported models (.glb) and images |
| `engine/` | CMake build of the upstream core and `engine.cc` (the WASM API) |
| `engine/src/texture.cc`, `imported.cc` | Texturing and imported models: the desktop app's `uv_map_generator.cc` and `glb_reader.cc`, compiled unmodified |
| `engine/src/rig.cc` | Rig templates, rigging (after texturing, as the desktop does) and the animation catalog |
| `src/components/RigPanel.vue`, `AnimationPanel.vue` | The Rig tab (rig type, bone tree, edge assignment) and the Animation tab (animations and their parameters) |
| `engine/qtshim/` | Header-only stand-in for the bit of Qt those two files use (`QImage`, `QPainter`, `QColor`, …) |

## Setup

```sh
git submodule update --init
pnpm install
pnpm build:engine         # needs emsdk (https://emscripten.org), e.g. ~/emsdk
pnpm fetch:models         # test models into public/models (reference photos as JPEG; --original keeps them as upstream)
pnpm dev                  # http://localhost:5173
pnpm typecheck            # TypeScript and the .vue components (vue-tsc, on TypeScript 6; see tools/vue-tsc.mjs)
pnpm test                 # all of the below
pnpm test:snapshot        # XML and .ds3 round trips are lossless
pnpm test:models          # every test model generates (Node build of the engine)
pnpm test:incremental     # edits regenerated from the cache match a cold rebuild
pnpm test:textures        # every test model UV-maps and textures (--png DIR writes the atlases)
pnpm test:rig             # every rigged test model rigs and plays all its animations
```

Press <kbd>?</kbd> in the app for keyboard and mouse controls (they follow the desktop app).

## Deploying to Netlify

The site is built locally and uploaded as-is: Netlify runs no build, so it never needs
Emscripten. One-time setup: `pnpm netlify login`, then `pnpm netlify link` (existing
site) or `pnpm netlify sites:create`. After that:

```
pnpm build:engine   # only when the engine changed
pnpm deploy:prod    # builds dist/ and publishes it to production
pnpm deploy:draft   # same, to a preview URL instead
```

`public/_headers` ships into `dist/` and sets the cross-origin isolation headers.

## Things to know

- **Cross-origin isolation is required.** WASM threads need `SharedArrayBuffer`, so the page
  must be served with `Cross-Origin-Opener-Policy: same-origin` and
  `Cross-Origin-Embedder-Policy: require-corp`. Vite sets these for dev and preview; set them
  on any production host too. `public/_headers` handles Netlify; Vercel and Cloudflare can do
  the same; GitHub Pages can't.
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
- **Part and group options follow the desktop's.** `part-options-model.ts` mirrors
  `component_property_widget.cc`: the same sections for the same roles, ranges and
  defaults. A value equal to the core's default is removed rather than written.
- **3D picking uses the skeleton.** Upstream no longer reports which node each triangle came
  from, so a click on the mesh selects the part whose bone (an edge as a capsule of its
  nodes' radii) lies nearest the point hit.
- **The engine silences std::cout and std::cerr** (unless built with `-DDUST3D_LOG=ON`).
  Third-party code behind wraps writes progress there directly, and every line would be
  proxied from its pthread to the runtime thread.
- **Reference images can be JPEG.** The `.ds3` entry is always `canvas.png`, as the desktop
  names it, but the bytes may be a JPEG: the editor keeps a JPEG or PNG as loaded and stores
  other formats as JPEG when opaque. The example models' photos are re-encoded the same way
  (`tools/shrink-references.ts`, with a small baseline encoder in `tools/jpeg.ts`), 16 MB → 3.3 MB.
- **Thumbnails come from the core.** Each generation returns the preview mesh of every
  component it rebuilt (`MeshGenerator::generatedComponentPreviews`, what the desktop
  renders its part grid from), so an edit re-renders only the thumbnails it changed.
- **Two layouts.** Side by side (the default), or the desktop's overlay with the skeleton
  over the 3D view (Alt hands the pointer to the 3D view). The X/Y/Z and radius locks act
  in the document's move and resize operations, so they hold in every view.
- **Upstream is untouched.** Portability fixes live in `engine/CMakeLists.txt` (a force-included
  `<iterator>`, and `engine/src/quiet_debug.h` to silence the core's `std::cout` logging;
  `-DDUST3D_LOG=ON` brings it back).

## Agents (MCP)

An AI agent (Claude Code, or any MCP client) can build models here through the
[`dust3d-web-mcp`](mcp/) server: it writes a JSON spec of parts, the open tab compiles and
generates it, and the agent gets views, seam scores and checks back, tunes the joins,
and exports .glb or .ds3. Every agent change is one undo step in the editor.

```sh
claude mcp add dust3d-web -- npx -y dust3d-web-mcp
```

Then turn on **Agent** (top right) in the app, or let the agent call `open_editor`. The
link is off unless you turn it on, and the server only listens on `127.0.0.1`.

- `src/agent/spec/`: the spec format (parse, compile to a snapshot, decompile any document
  back to a spec losslessly, variants, lint): a TypeScript port of upstream Dust3D's
  `tools/agent_modeling` (MIT), which upstream has since removed.
- `src/agent/seams.ts`, `tune.ts`, `metrics.ts`, `render.ts`: seam scoring and tuning,
  mesh/rig/clip checks, offscreen renders. Seam reports come from probe generations
  (`d3_probe`: a full rebuild in a cache of its own, so the live cache is untouched).
- `src/agent/tools.ts`, `link.ts`: the tool handlers and the tab's WebSocket link.
- `mcp/`: the server (stdio MCP and a local WebSocket bridge), the guide and examples.
  `pnpm --dir mcp install && pnpm --dir mcp build`; publish from `mcp/`.
- `pnpm test:agent`: every test model round-trips (document → spec → document gives the
  same mesh), every example builds and scores, and the tuner improves a bad model.

## Licence

MIT, the same as upstream Dust3D: see [LICENSE](LICENSE). Dust3D itself (`vendor/dust3d`) keeps
its own [MIT licence](vendor/dust3d/LICENSE).
