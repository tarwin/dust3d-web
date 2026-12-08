# Menagerie Chess

A chess game where every piece is a low-poly animal that Claude made in
[Dust3D Web](https://dust3d.tarwin.art) through the `dust3d-web` MCP server
(`npx -y dust3d-web-mcp`), each exported as .glb.

| piece | light | dark |
|---|---|---|
| king | polar bear | black bear |
| queen | swan | black swan |
| bishop | barn owl | horned owl |
| knight | stag | moose |
| rook | elephant | rhino |
| pawn | rabbit | mouse |

Play against the computer at three strengths, or with a friend on one screen. Full rules:
castling, en passant, promotion and undo.

- `models/` the .glb files the game loads
- `chess.js` the rules and a small alpha-beta engine
- `index.html` the three.js board, pieces and interface

## Run it

It is live at https://dust3d.tarwin.art/examples/chess/ (linked from the editor's Agent dialog).
Locally, the editor's dev server serves it at `/examples/chess/index.html`, or use any static
file server from this folder:

```sh
python3 -m http.server 8765
```

then open http://127.0.0.1:8765. three.js comes from a CDN (see the import map in `index.html`).
