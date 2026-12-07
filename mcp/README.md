# dust3d-web-mcp

An [MCP](https://modelcontextprotocol.io) server that lets an AI agent (Claude Code, or any
MCP client) build, check, tune and export 3D models in
[Dust3D Web](https://dust3d.tarwin.art), the browser build of
[Dust3D](https://github.com/huxingyi/dust3d).

The agent describes a model as a JSON spec: chains of nodes with radii swept into
tubes and unioned, stitched shells, hard-surface shapes, a wrap modifier, a rig, and
procedural animations. The open Dust3D Web tab turns the spec into a normal Dust3D
document and generates it, so you watch the model appear, can undo every agent step,
and can keep editing by hand. The agent gets pictures and measurements back: four-view
sheets, seam close-ups, animation strips, lint, mesh checks, join (seam) scores and
per-clip motion checks. It can also tune the joins automatically.

This is an unofficial companion to Dust3D Web. It is not the Dust3D project's own tool.

## Set up

Add it to your MCP client. For Claude Code:

```sh
claude mcp add dust3d-web -- npx -y dust3d-web-mcp
```

For other clients, the server command is `npx -y dust3d-web-mcp` over stdio. It needs
Node 20 or newer.

Then ask for a model ("make me a low-poly fox with a walk cycle and export it to
fox.glb"). The agent calls `open_editor`, which opens Dust3D Web in your browser with
its agent link on. Or open https://dust3d.tarwin.art yourself and click **Agent** (top
right): the dot turns green when the tab is connected.

Chrome may ask whether the page may access devices on your local network: allow it.
The tab talks to this server on `127.0.0.1` only.

## Tools

| tool | what it does |
|---|---|
| `get_guide`, `get_example` | the spec format and how to get clean joins; eight worked examples |
| `open_editor`, `get_status` | open and connect a tab; the open document |
| `build_model` | build a spec (inline, or a file path with `extends`, `image`, `import` read from disk); returns lint, mesh checks, seam score and four views |
| `patch_model` | variant operations on the open model: recolor, remove, override, add, addTo, scale |
| `get_model` | the open document as a spec (any Dust3D model reads back) or as XML |
| `render_views` | front/back/left/right/top/bottom/three-quarter views, optionally with the rig or seam markers |
| `inspect_model` | lint, mesh (pieces, watertight, slivers, symmetry), seams, rig weights, clip motion |
| `check_seams`, `tune_seams` | score every join with close-ups; nudge joining nodes until they bridge cleanly |
| `list_rigs`, `render_animation` | rigs, bones and animation types with parameters; frames of a clip |
| `export_file`, `open_file` | write .glb (with rig and clips) or .ds3; open a .ds3 from disk |
| `new_document`, `undo`, `redo` | |

Each build, patch or tune is one undo step in the tab. Tools that would discard unsaved
work refuse unless the agent passes `force` (it should ask you first).

## How it works

```
agent ⇄ stdio ⇄ dust3d-web-mcp ⇄ WebSocket on 127.0.0.1:41783 ⇄ Dust3D Web tab (WASM engine)
```

The server listens on the first free port from 41783 to 41790. The tab, with its agent
link on, finds every server on those ports, so several agent sessions can share one tab.
The server accepts connections only from Dust3D Web pages: https://dust3d.tarwin.art,
https://dust3d-web.netlify.app, the URL in `DUST3D_WEB_URL` (set it to your dev server,
e.g. `http://localhost:5173`) and any in `DUST3D_WEB_ORIGINS`. Files are read and written
by the server, never by the page. The images, models and base specs a spec names must be
inside the working folder or the spec's own folder.

The engine, the spec compiler and every check run in the browser tab. The server only
relays calls and handles files, so it is small and has no native dependencies.

## Environment

| variable | default | |
|---|---|---|
| `DUST3D_WEB_URL` | `https://dust3d.tarwin.art` | the app `open_editor` opens (e.g. `http://localhost:5173` for a dev server) |
| `DUST3D_WEB_PORT` | first free of 41783-41790 | listen on this port only |
| `DUST3D_WEB_ORIGINS` | | more page origins allowed to connect, comma separated (a self-hosted copy) |

## Credits

The spec format, the guide and the examples come from upstream Dust3D's
`tools/agent_modeling` toolkit (MIT, Dust3D Project), ported to TypeScript to run in the
browser. Its game-kit features (equipment slot meshes, posed clips, clip events, triangle
budgets) are not supported: those keys are accepted and reported as ignored.

## Licence

MIT. See [LICENSE](LICENSE).
