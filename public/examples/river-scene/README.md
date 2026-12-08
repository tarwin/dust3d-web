# River scene

A three.js scene built from ten low-poly models that Claude made in
[Dust3D Web](https://dust3d.tarwin.art) through the `dust3d-web` MCP server
(`npx -y dust3d-web-mcp`), each exported as .glb with its rig and animations.

| model | made from | in the scene |
|---|---|---|
| crocodile | Quadruped rig: walk, idle, attack | patrols the river, snaps at piranhas |
| piranha | Fish rig: swim, idle | leaps out of the water |
| toucan | Bird rig: fly, idle, walk | circles over the trees |
| snake | Snake rig, striped wrap skin: slither, idle, strike | slithers round a rock; click it to strike |
| turtle | Quadruped rig: walk, idle | plods along the beach; click it and it stops |
| dragonfly | Insect rig | darts over the water (wings flapped in code, see below) |
| palm, pine, leafy tree, rock | static | scattered on the banks |

- `models/` the .glb files the scene loads
- `sources/` the creatures as .ds3, to open and keep editing in Dust3D Web
- `specs/` the specs of the trees and the rock (`build_model {path}`)

## Run it

It is live at https://dust3d.tarwin.art/examples/river-scene/ (linked from the editor's Agent dialog).
Locally, the editor's dev server serves it at `/examples/river-scene/index.html`, or use any static
file server from this folder:

```sh
python3 -m http.server 8765
```

then open http://127.0.0.1:8765. three.js comes from a CDN (see the import map in `index.html`).

## Notes

The dragonfly's `fly` clip swings both wings the same way for part of its cycle, so the
scene flaps the `LeftWing` / `RightWing` bones itself: a reminder that the bones in these
files are ordinary glTF joints you can drive from code.
