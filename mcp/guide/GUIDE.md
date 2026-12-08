# Dust3D Web agent modelling guide

How to build Dust3D models with the `dust3d-web` MCP server: you write a JSON **spec**
(parts made of nodes, groups, stitched shells, a rig and its animations), the open
Dust3D Web tab compiles it into a normal Dust3D document and generates it, and you
look at the result and fix it. The user sees every build in the editor, can undo it,
and can keep editing by hand.

This guide is adapted from the agent modelling guide of upstream Dust3D
(github.com/huxingyi/dust3d, `tools/agent_modeling`, MIT, Dust3D Project), whose spec
format this server speaks. Differences are noted where they matter.

## The loop

```
1. Pick a rig        list_rigs {rig: "Quadruped"}        bone names, animation types and their parameters
2. Write a spec      start from the closest get_example  (bluebird, fox, trex, goblin, goldfish, cat_face, sword, cargo_drone)
3. Build             build_model {spec}                  replaces the open model (one undo step); returns lint,
                                                         mesh checks, the seam score and four views
4. Look              render_views {views, bones, seams}  more angles, the rig, seam markers
5. Check             inspect_model                       lint, mesh, seams, rig weights, every clip's motion
6. Fix and repeat    patch_model {patch} for small changes, build_model for big ones; usually 2-4 rounds
7. Clean the joins   tune_seams                          nudges joining nodes until Dust3D bridges them well
8. Deliver           export_file {path: "out/fox.glb"}   or .ds3 to keep editing in Dust3D (web or desktop)
```

To work on an existing model, `open_file` a .ds3 (or have the user open one) and
`get_model`: any Dust3D document reads back as a spec, so you can study or patch it.
`build_model` also takes `path` (a spec file on disk; `extends`, `image` and `import`
paths are read relative to it).

Coordinates are given in the spec's world frame below; the tools report positions in
the same frame.


## World frame and scale

- **+Y up, +Z forward** (the creature faces +Z), **+X is the creature's LEFT**.
- Canvas units. **Keep the largest dimension around 1.0**: some animation parameters
  are absolute distances tuned for that size.
- Rigged models are grounded automatically (lowest foot moved to y = 0).

## The building blocks

`parts` is a list; each entry is one of these (groups nest).

### 1. Tube part — the workhorse

```json
{"name": "leg", "nodes": [[x, y, z, radius], ...], "bones": [...], "mirror": true, "color": "#aa7744"}
```

An ordered chain of nodes. Dust3D sweeps a cross-section along it, interpolating radius.

- A part is a chain, never a tree. Branches (legs, ears) are separate parts whose first
  node sits inside the part they grow from.
- You do **not** need many nodes. On any edge longer than 1.5x the sum of its end radii,
  Dust3D inserts extra rings one radius in from each end, which keeps joints round and
  gives edge loops where limbs bend. Add nodes only to change the silhouette.
- `rounded` caps the ends; `subdivided` smooths the cross-section; `loop: true` closes
  the chain into a ring (a torus-like part).
- `interpolate: false` turns off those extra rings (and the rings Dust3D adds one radius in
  from each end): the part gets rings only at its own nodes. Use it for rigid, low-poly pieces (props, plates, blades, posts) together with
  `subdivided: false`; a desert shrub drops from about 6000 to 550 triangles. Leave it on
  for anything that bends across several bones (the linter warns).
- A node may carry two more numbers, `[x, y, z, radius, width, thickness]`: that node's
  cross-section is scaled across and through independently (the part's `flatten` and deform
  still apply on top). One part can then taper one way only: a wedge, a hull wide at the
  back and tall at the front, a blade that thins to an edge.
- `hard: true` joins the part to the parts before it with a plain boolean (a crisp edge)
  instead of Dust3D's smooth seam bridge. Use it for machines and props; the seam check
  skips hard joins.
- `mirror: true` adds the X-mirrored copy. Model the left side (x > 0) with `Left`
  bones; the copy gets `Right`. A mirrored part must not cross x = 0. For a separate
  (`Uncombined`) piece this includes its radius: two halves that touch at the midline leave
  non-manifold edges (the linter warns). Put midline details on one unmirrored part at x = 0.
- Cross-section `cutFace`: `"Quad"` (default), `"Pentagon"`, `"Hexagon"`, `"Triangle"`, a
  polygon `[[u, v], ...]` (e.g. a diamond blade `[[1,0],[0,0.18],[-1,0],[0,-0.18]]`), or a
  stroke `{"stroke": [[u, v, r], ...]}`. Profiles are normalized; only shape matters.
  `cutRotation` turns it (1.0 = 180 degrees).
- **Flatten with `flatten`, not the raw deform parameters**: `{"x": 0.2}` squashes to 20%
  along world X. The raw `deformWidth` axis depends on the chain's bend plane (on a
  straight chain along Z it squashes Y), which is easy to get backwards. `deformUnified`
  keeps a flattened part evenly thin instead of scaling with each node's radius.
- `import: "mesh.glb"` sweeps an existing mesh along the chain instead of a
  cross-section (its local Y axis follows the spine). Use a 2-node chain for a rigid prop.
- `image: "texture.png"` paints the part with an image instead of a flat colour.
- `metallic` and `roughness` (0..1) and `emissive` (glow, 0..2: the part's colour times this
  goes into the emissive map) are per part: Dust3D paints them into the exported model's
  metal/roughness and emissive textures, so a game engine shows steel as steel and lamps lit.
- `smooth` (normal smoothing cutoff in degrees: 0 faceted, 60-90 stylized, 120+ very
  smooth), `disabled` (kept in the document, not in the mesh).
- `slot: "armor/2"` is kept on the part (in its component name) for engines that use
  equipment slots. Dust3D Web exports one mesh: it does not split slots into meshes.

### 2. Group — assemblies and carving

```json
{"name": "head", "combine": "Normal", "group": [ ...parts or groups... ]}
```

A group is unioned on its own and then combined with its siblings. Use it to carve a
whole assembly (`"combine": "Inversion"`) or to control union order (see below).

### 3. Stitching lines — thin shells: fins, wings, leaves, ears, capes

```json
{"name": "tail_fin", "stitch": "lines", "color": "#f6b26b",
 "lines": [{"nodes": [[x,y,z,r], ...], "bones": ["TailStart", "TailEnd"]}, ...],
 "frontClosed": false, "backClosed": false, "sideClosed": false, "targetSegments": 0}
```

Each line is a spline (a "rib"). Dust3D resamples all lines to the same number of
segments and lofts consecutive lines into a quad surface. **Node radius is the shell
thickness** at that point: roughly 0.02-0.04 at the root, tapering to ~0.003 at the edge.

- Order lines across the surface (front to back), each running root to edge. At least 2.
- An open surface gets a solid shell (thickness from the radii). `sideClosed` joins each
  line's two ends (a tube-like loft), `frontClosed`/`backClosed` cap the first/last line.
- `targetSegments` (0 = auto) sets the resolution along the lines.
- `mirror: true` emits a mirrored copy of the whole group (for paired fins/wings). Don't
  use Dust3D's per-part mirror here: it would put both sides into one loft.
- This gives much better fins and wings than flattened tubes: sharp edges, real
  outlines (forked tails, scalloped wings), and bones per rib.

### 4. Stitching loops — faces and sculpted surfaces

```json
{"name": "face", "stitch": "loops", "color": "#e8a25c", "backClosed": true,
 "backCloseDepthRatio": 0.6, "backCloseSharpness": 0.2,
 "loops": [{"name": "outline", "nodes": [...]},
           {"name": "eye", "closed": true, "fillInterior": true, "color": "#2c9a3a", "nodes": [...]}]}
```

Edge loops, like retopology, viewed from the **front** (XY). Dust3D remeshes the area
between loops into a quad grid, then lifts it back to 3D using each node's z.

- Always X-mirrored. Draw one half. An **open** loop is half a shape: put its ends
  on x = 0 (outline, mouth, nose). A **closed** loop entirely on one side is copied to
  the other side (eyes). A closed loop spanning both sides is used as is.
- Each loop colours the surface nearest to it. Loops without a colour inherit the
  group colour. Surround small coloured details (mouth, nose) with a face-coloured
  loop, or their colour floods the area.
- `fillInterior` caps an isolated closed loop (a solid eye patch). `backClosed` closes
  the open outer boundary into a solid, `backCloseDepthRatio` sets its depth, and
  `backCloseSharpness` makes the back rounded (0) or pointed.
- The surface is a single mesh island. Add ears, horns etc. as tube parts next to the
  group; they union onto it.
- A closed loop drawn without `fillInterior` is an opening, and stays one: an eye between its
  lids is left open so the eyelids can close over the eyeball when the eyes blink
  (`headHasEyelids`). Keep loops from crossing each other in the front (XY) view; where they
  do, the projected triangulation leaves slits that are not meant to be there.
- **A character's face** can be modelled on its own and imported as the head: a `backClosed`
  loop mask with eyeball, iris and eyelid parts, built to a `.glb`, then used as the character's
  `head` part with its colour atlas as the `image`:
  `{"name": "head", "import": "face.glb", "image": "face.png", "combine": "Uncombined",
  "rounded": false, "nodes": [[0, chin_y, z, r], [0, crown_y, z, r]], "bones": ["Head"]}`.
  The mesh's height runs along the two nodes and its width is scaled to `2 r`; run the body's
  neck chain up inside it, and give the back of the head a plain `skull` part (hair, hats and
  helmets can `shell` it). The build report counts an imported part's open edges (the eye
  openings) as intended, like a garment's rims.

### 5. Hard-surface shapes — machines, props, armour, faces

Organic parts are round tubes. For anything built rather than grown, use a `shape` entry: it
expands into ordinary tube parts with a custom polygon cut face, flat ends, no subdivision, no
extra rings, `smooth: 30` and `hard: true`, placed and sized in world units, so you never
work out the cut face's frame yourself. Linting, seams, variants, rigging and decompiling
treat the result like any other part.

```json
{"shape": "box", "name": "chassis", "center": [0, 0.46, 0.12], "size": [0.4, 0.18, 0.42],
 "axis": "z", "taper": [0.85, 0.8], "bevel": 0.025, "bones": "Chest"}
{"shape": "beam", "name": "leg", "path": [[0.13, 0.44, 0.3], [0.38, 0.58, 0.4], [0.58, 0.02, 0.58]],
 "profile": "I", "width": 0.07, "height": 0.09, "taper": [1, 0.85, 0.45], "mirror": true,
 "bones": ["FrontLeftCoxa", "FrontLeftTibia"]}
{"shape": "cylinder", "name": "drill", "from": [0, 0.37, 0.46], "to": [0, 0.28, 0.72],
 "radius": 0.065, "radius_to": 0.008, "sides": 8}
{"shape": "plate", "name": "armour", "center": [0.2, 0.46, 0.12], "normal": [1, 0, 0],
 "size": [0.3, 0.12], "thickness": 0.018, "bevel": 0.004}
{"shape": "bolts", "points": [[0.21, 0.51, 0], [0.21, 0.41, 0]], "normal": [1, 0, 0], "radius": 0.01}
{"shape": "groove", "from": [-0.1, 0.1, 0.3], "to": [-0.1, 0.5, 0.3], "normal": [0, 0, 1], "width": 0.015}
```

| shape | what it makes | main keys |
|---|---|---|
| `box` | a bevelled box, or a frustum/wedge with `taper` | `center`, `size` ([x, y, z] with `axis` "x"/"y"/"z", or [width, height, length] with an `axis` vector and `up`), `bevel`, `taper` (number, or [width, height] at the far end), `profile` |
| `beam` | a profile swept along a path, mitred at the bends | `path`, `profile` (rect, I, L, T, U, trapezoid, ngon, polygon), `width`, `height`, `thickness`, `web`, `top`, `taper` (number or one per point), `up` |
| `prism` | your own profile `points` [[side, up], ...] in metres | as beam |
| `cylinder` | an n-sided post, pipe, lens or cone | `from`, `to`, `radius`, `radius_to`, `sides` |
| `plate` | a thin panel lying on a surface, lifted clear of it | `center`, `normal`, `size` [w, h], `thickness`, `lift`, `up` |
| `bolts` | hex bolt heads sunk into a surface | `points`, `normal`, `radius`, `height` |
| `groove` | a cut (Inversion) for panel lines, straddling the surface | `from`, `to`, `normal`, `width`, `depth` |

How they combine:

- **Kitbash by default.** Each shape is its own closed shell (`Uncombined`) that simply
  overlaps its neighbours, as game props are built. There is no boolean to fail, and
  overlapping shells cost only a few hidden faces.
- **Carving switches a list to booleans.** In a list (the model, or a group) that holds a
  groove or an `Inversion` part, the shapes are unioned instead (hard, crisp edges) so the
  cutter has one surface to carve. Keep the carved piece and its grooves in their own group:
  many booleans in one run are where Dust3D's CSG gets fragile.
- `mirror: true` writes an explicit mirrored copy (`<name>_mirror`, Left/Right bones swapped),
  a separate part you can see, override or remove by name.
- Don't end one shape exactly where another begins (a rotor hub centred on an arm's end):
  coincident cap vertices weld into open edges. Push one a few millimetres into the other.
- Multi-bone rigid parts (a leg beam spanning coxa, femur and tibia) bend only at their own
  nodes, which is right for machines.
- Hard shapes also work on organic models: a brow ridge, jaw, armour slab or backpack on a
  person or animal. Give such a part `"hard": false, "smooth": 45` if it should still shade
  softly.

### 6. Wrap modifier — one seamless body, garments that fit it

A group with `"wrap"` is turned into **one new surface wrapped around everything its
children generate** (tubes, stitched shells, imported meshes, nested groups): no booleans,
no seams, no inner faces, a face count you set. The surface is all quads with edge flow:
Dust3D remeshes it with the AutoRemesher core (a curvature aligned cross field and a quad
parameterization), so edge loops run around the limbs, the neck and the torso, and a garment's
openings are cut cleanly along their crease.

```json
{"name": "body", "color": "#e2c4b0", "wrap": {"mode": "creature", "smoothness": 0.014, "faces": 2800},
 "group": [ ...torso, bust, neck, arms, hands, legs, feet... ]}
{"name": "tunic", "slot": "chest/1", "combine": "Uncombined", "color": "#5d86b3",
 "wrap": {"mode": "cloth", "keep": false, "bindTo": "body", "offset": 0.009, "smoothness": 0.03,
          "drape": 0.7, "drapeLength": 0.08, "thickness": 0.0025, "faces": 1050},
 "group": [{"shell": "torso", "name": "tunic_torso", "offset": 0, "range": [0.27, 1], "combine": "Normal"},
           {"shell": "bust", "name": "tunic_bust", "offset": 0, "combine": "Normal"},
           {"shell": "arm", "name": "tunic_sleeve", "offset": 0, "range": [0, 0.42], "combine": "Normal"},
           {"shell": "neck", "name": "tunic_neckline", "offset": 0.016, "combine": "Inversion"}]}
```

- `mode`: `"creature"` — a tight skin over bones and muscle shapes (the children are replaced
  by it); `"cloth"` — a loose garment (by default worn *over* the children, which stay).
- `smoothness` — blend radius between children: creases narrower than about half of it fill
  in (a bust into the chest, a shoulder into the torso). Keep it small (0.01-0.02) on a body,
  or close limbs web together; larger (0.03-0.05) on cloth bridges gaps (no cleavage).
- `offset` — distance over the children. Garments: at least 0.005 over the body skin (both
  surfaces are approximations; less and the body shows through at rest), and layers 0.004
  apart (a tunic 0.009 over trousers 0.005).
- `drape` (cloth, 0..1) — how straight the cloth falls from an overhang (a bust, the hips)
  instead of following the body back in. `drapeLength` limits the fall (0 = to the bottom of
  the group): a tunic 0.08, a skirt unlimited with `drape` 0.9.
- **Openings** (cloth): an `"Inversion"` child cuts an opening of its shape — a neckline
  (a copy of the neck, `offset` 0.015-0.03 = how low it is cut), armholes, a slit. Flat cuts:
  `openTop` / `openBottom` (fractions of the group's height). `thickness` gives the rim a
  hem: an inner lip two faces deep, not a full inner shell (no triangles wasted inside).
  A garment with no opening is closed; where a limb leaves it the closed end reads as a hem.
- `keep` — show the children too (`true` is the cloth default). A garment over **part** of
  the body (a top must not swallow the arms) wraps *guides*: copies of the body chains it
  covers, made with the existing `shell` element at `offset` 0 and `"combine": "Normal"`, with
  `keep: false`. `range` picks the stretch (a short sleeve = the first 40% of the arm).
- `bindTo` — **give every garment `"bindTo": "<body group>"`**. Its skin weights then come
  from the body's own parts, through the same blend, so body and garment bend alike and the
  body stays inside in every pose. Without it the weights come from the group's children.
- `faces` — the quad count of the surface (before the hem lip; for a garment, of what is
  kept after its openings are cut). Body 2500-3500, garments 500-1200. A part much thinner
  than a quad (a hand at a low budget) gets few loops: raise `faces` rather than shrink it.
- Keep garments at least a few quads across: a narrow band cut out of a big shape by two flat
  cuts is mostly cut away, and too thin to carry edge loops. Make such a garment closed from
  guides of its own size instead (its closed ends sit against the body like a hem). `weightRadius` (default 0.03) is the joint blend distance, in world units.
- Weights blend only between nodes near each other *in the body* (along a part, or where two
  parts' node spheres overlap, never between a left and right twin), so gaps never bleed:
  but a garment surface that **bridges** two limbs (boots fused between the heels) stretches
  between them. Keep limbs a cell apart: the rest pose stands with feet slightly apart and
  arms clear of the ribs (an A-pose), and close garments use small `smoothness`.
- **Animal coat** (texture): `pattern` paints the wrap's texture with `"spots"` (cheetah,
  fawn), `"rosettes"` (leopard, jaguar), `"stripes"` (tiger, zebra), `"patches"` (giraffe) or
  `"mottled"` (frog, salamander, camouflage), in `patternColor` (default: a dark tone of the
  group's colour), `patternScale` the size of one spot or stripe in world units (0.03-0.1 on a
  body about 1 tall). `belly` (0..1) lightens the underside and fades the pattern there
  (countershading; 0.5-0.7 looks natural). The pattern is computed on the 3D surface, so it runs
  across UV seams without a break and survives any face budget. Stripes run across the wrap's
  long axis: on a quadruped's body and tail that is right; legs at right angles to the body get
  lengthwise stripes, so put stripes on a body wrap and give the legs a wrap of their own (or
  spots) if that matters. E.g. `"wrap": {"mode": "creature", "pattern": "rosettes",
  "patternScale": 0.05, "belly": 0.6}`.
- **Folds and creases** (normal map): `wrinkles` (0..1) bakes a tangent-space normal map
  (exported with the model: glTF `normalTexture`, FBX normal map) with folds placed for the
  reasons cloth folds, worked out from how far the garment stands off the body it is bound to
  (`bindTo`): where it touches the body (the bust, the buttocks, the hips, a thigh) it rests
  and stays smooth; free cloth resting only on a support above hangs from it in soft pipe
  folds to the hem (a skirt falling from the buttocks); free cloth between two supports side
  by side sags in U folds (across the front of a short skirt between the thighs, under the
  bust); free cloth spanning from a support down to another is pulled taut between them.
  Each fold follows the way the cloth is pulled, so it curves with the body. Cloth wrapping a
  limb snugly also bunches on the inside of the elbow and the back of the knee, above a snug
  cuff, at a snug armpit or crotch, and under a tight waistband. So the folds come from the
  shapes: bind the garment to the body (`bindTo`), and model it standing off the body where
  it should hang or bridge (`offset`, `drape`, the shells' shapes); a garment hugging the
  body everywhere gets only the compression creases. Without `bindTo` only the compression
  creases and soft folds hanging to a loose hem are made. `wrinkleSize` scales the width of
  the folds (1, the default, is a natural fold width for the size of the figure; 0.2-4).
  The fold valleys are a little darker in the colour too. On a creature skin (`mode:
  creature`) only shallow creases at the joints are made. The folds are painted for the rest
  pose: they do not move with the joints, so keep them moderate (0.5-0.8) on garments that
  bend a lot. E.g. `"wrap": {"mode": "cloth", "bindTo": "body", ..., "wrinkles": 0.7}`.
- In the Dust3D editor this is the **Wrap Modifier** box of a group's properties (mode,
  settings, Keep Children, Weights From, Faces); the document stores it on the group as
  `wrap`, `wrapOffset`, `wrapSmoothness`, `wrapDrape`, `wrapDrapeLength`, `wrapOpenTop`,
  `wrapOpenBottom`, `wrapThickness`, `wrapFaces`, `wrapKeep`, `wrapBindTo`, `wrapWeightRadius`,
  `wrapPattern`, `wrapPatternColor`, `wrapPatternScale`, `wrapBelly`, `wrapWrinkles`,
  `wrapWrinkleSize`.
- Older specs call this key `"skin"` (and a part's `"shell"` `"wrap"`); both are still read,
  but write `"wrap"` and `"shell"`.

### Variants and patches — change a model without rewriting it

`patch_model {patch}` applies variant operations to the open model (read back as a spec)
and rebuilds it:

```json
{"recolor": {"#6f6a63": "#4a2620"}, "remove": ["mane"],
 "override": {"tail": {"color": "#1a1412", "nodes": [[0, 0.5, -0.4, 0.05], [0, 0.6, -0.7, 0.03]]}},
 "add": [{"name": "horn", "nodes": [[0.05, 0.9, 0.3, 0.03], [0.08, 1.05, 0.25, 0.01]]}],
 "addTo": {"head": [{"name": "brow", "nodes": [[0, 0.95, 0.35, 0.04]]}]}, "scale": 1.15}
```

`recolor` (every colour equal to a key), `remove` (parts or groups by name), `override`
(replace fields of a named part or group; a field set to `null` is removed), `add` (extra
parts at the top level), `addTo` (extra children for a named group, the way to change what a
wrap modifier wraps) and `scale` (every node and radius). Other keys (`name`, `rig`,
`animations`...) replace the model's.

A spec file can also name a base: `{"extends": "wolf.json", "name": "hell_hound", ...the
operations above}`; build it with `build_model {path}`.

## How parts are combined, and getting good edge flow at joins

Dust3D walks each group's children in order. It unions consecutive children with the
same combine mode as one run, then combines the runs (`Inversion` subtracts).

After every union the **seam recombiner** runs. It removes the jagged triangles along
the intersection curve, leaving one edge loop on each part, then **bridges** the two
loops with a strip of triangles, pairing each vertex of the smaller loop with its
nearest vertex on the larger one. So the quality of a join depends on the two loops.

- It must be **one closed ring per side**. Otherwise nothing is bridged and the raw
  boolean triangles stay.
- The loops should be of **similar size and resolution**. A small loop against large
  parent faces gives a **fan**: many bridge triangles sharing one vertex.
- They should sit **close together**. A wide gap gives long, stretched triangles and
  a visible pinch, e.g. a tail grazing a rounded body end.

### The seam check (every build)

Every build and `check_seams` generates the model once more with seam reporting on (the
engine reports each union) and scores every join: the total penalty is 0 when perfect, and
the worst joins are listed with reasons. `check_seams` adds wireframe close-ups of the worst
seams, and `render_views {seams: true}` marks every seam (green clean, amber imperfect, red
bad). The checks, calibrated upstream on hand-made reference models:

| check | bad when | typical cause |
|---|---|---|
| not bridged / several places | not one ring per side | limb passes through, grazes, or touches two parts at once |
| fan | >= 8 bridge triangles on one vertex | limb much finer or coarser than the faces it lands on |
| sliver | a bridge triangle under 5 degrees | loops nearly tangent, or offset along the limb |
| resolution mismatch | loop edge lengths differ > 4.5x | tiny detail on big faces, or vice versa |
| wide gap | bridge longer than 1.35x seam radius | joint on a rounded end cap or at a shallow angle |
| no seam | the part touches nothing before it | a floating part (fine for eyes and props if they are `Uncombined`) |


### Fixing seams

Automatic: `tune_seams`. For the worst seam it finds the part and node
that make it, tries small edits and rebuilds. The edits: sink or pull the node
0.2-0.4 radius along the limb, move it 0.3 radius toward or away from the seam, scale
its radius by 0.85 or 1.15, or add a ring near the joint. It keeps whichever lowers the
total penalty, and repeats. Every node stays within 0.6 of its radius of where you put
it, so the design is preserved. It applies the result to the open model as one undo step
(`apply: false` returns the tuned spec instead) and lists each change. Each trial is a
full generation in the browser: expect seconds for a simple model, a minute or two for a
big creature.

By hand, what usually works:

- Start a limb **inside** the parent, and let it cross the surface **once**, roughly
  perpendicular to it. Enter through the side of a body, not a rounded end cap: attach a
  tail to the rump's side a little before the end of the body chain.
- **Step sizes down gradually.** A limb more than about 3x thinner than the part it
  lands on meets only one or two big faces and fans. The tuner can't fix that within
  its bounds, so change the design: give the limb a flared base (thigh, shoulder, ear
  base, thicker fin root), then continue thin. The linter flags such joins as advisory.
- **Attach to the modelled side.** Dust3D adds mirrored copies after all other parts,
  so a prop held in the mirrored (-X) hand is unioned before that hand exists: first
  floating, then a double seam. Put props on the +X side (the linter warns).
- Resolution mismatch on a stitched-loop surface: the grid size follows the loops'
  edge lengths, so add nodes to nearby loops to make the surface finer.
- Add a node close to the joint (just outside the parent), so the limb's first ring
  outside is at a similar size to the parent's rings.
- Small details (nose, ears) need a finer parent: give the head more nodes, or use
  `Hexagon`/`subdivided` so its faces are closer in size to the detail.
- Keep solid parts in one run and avoid three parts meeting at one spot. The compiler
  moves `Uncombined` parts and groups into a trailing group automatically
  (`"autoOrder": false` keeps your order exactly).
- **Carving splits runs.** An `Inversion` part ends the solid run: the solid parts after it
  are unioned only with each other, then merged with the carved result in one boolean, so
  limbs "don't touch" their body. Put the carved part and its carvers in their own group
  (`{"name": "head", "group": [skull, jaw, socket]}`); the linter flags the problem.
- **Decoration doesn't need a boolean.** Ribs, stripes, armour shells, hats, capes, wings and
  props that overlap the body are best `Uncombined`: skinned to their bone like everything
  else, with no seam to get wrong. Keep booleans for joins that must read as one surface.
- **A boolean can fail** on coincident or grazing surfaces. Dust3D then drops the part; the
  seam report says `boolean failed` for it. `tune_seams` shifts or
  resizes that part slightly; by hand, move it a few millimetres or change its radius.
- Stitched shells lying exactly on x = 0 are nudged by 0.001, because exactly
  coincident geometry breaks Dust3D's boolean (non-manifold edges).

## Rigging and animation

Set `"rig"` to `Biped, Quadruped, Bird, Fish, Insect, Snake` or `Spider`, then give every
edge of every part (and every stitch line) a bone via `bones`: one name per edge, or one
string for all. Valid names, animation types and their parameters: `list_rigs`.

- Follow the template topology: spine bones along the body chain in order, limb chains
  `Upper -> Lower -> Foot/Hand` from body outward.
- A limb's first edge lives inside the body. Give it the body bone it attaches to (front
  leg: `Chest`), or the shoulder bone for arms.
- Single-node parts need no bone. Optional bones (hair, capes, tails) can be left
  unmodelled (the linter says `info:`).
- **Held props and clothes don't move bones.** A bone is placed from the body parts assigned to
  it; parts that are not unioned into the body (`Uncombined`, or inside an Uncombined group: a
  spear, a club, a hat, a garment's guides) ride on the bone without stretching it, as long as
  the bone has body parts too. Give a spear's edges `LeftHand` and the hand bone still runs from
  wrist to fingertips, so every clip that aims the hand aims the hand.
- Animations: `["QuadrupedWalk", {"type": "QuadrupedRun", "name": "run", "params": {...}}]`.
  Tune amplitude-like params for unusual bodies (the goldfish swim uses
  `spineAmplitude 0.035`; the T-rex walk `armSwingFactor 0.2` for tiny arms).
- **Snakes**: give `SnakeSlither` `"headPullFactor": 0`. Its default (0.3) pulls the head
  forward and back by about a fifth of the body's length each cycle while the tail stays
  put, so the whole body visibly squashes and stretches like a concertina. A long, thin
  body of plain tubes bends in steps at every bone; for a smooth S, wrap the head, body
  and tail in one `"wrap": {"mode": "creature"}` group (a `"pattern": "stripes"` or
  `"mottled"` wrap also gives it markings).

### Clip timing, and using the models in a game engine

Each clip is generated with its type's own timing (a walk cycle 1 s / 30 frames, a slam
0.9 s / 48 frames, a death 1.2 to 1.8 s...), the same as a clip added in the editor. Override it
with `params` (`{"durationSeconds": 1.5, "frameCount": 45}`), e.g. to match an attack to the
game's attack interval.

`build` writes `<name>_clips.json` next to the `.glb`: every clip's name, type, duration,
frame count and whether it loops. Game engines don't know which clips loop, so read this
manifest on import. Biped loops sample `frameCount` intervals and add an identical first
pose at `durationSeconds` (so the exported key count is `frameCount + 1`). Biped one-shots
sample `frameCount` keys including both endpoints. Other rigs retain the legacy
`t = i / frameCount * duration` sampling: set their clip length to `durationSeconds` on
import to include the wrap interval. Name clips by what the game does with them (`idle`, `walk`, `attack`, `die`)
using `{"type": ..., "name": ...}`; a flying monster can use the same type for two names.

### Biped neutral posture and gameplay states

Biped animations keep the original bind skeleton and inverse binds. `armPosture` selects
0 = automatic relaxed posture for sideways arms, 1 = force relaxed humanoid posture,
2 = retain the original bind-arm posture. `relaxedArmsFactor` (0–1, default 1) blends the
neutral adjustment. Automatic mode leaves forward-resting creature arms alone. These
settings change the neutral; deliberate attack and airborne gestures still animate.

Directional movement: `BipedStrafeLeft`, `BipedStrafeRight` and `BipedWalkBackward` keep
the character facing its target. Move the character at the exported `movementSpeed`
along `movementDirection` to keep the planted foot stationary. They use shortened strides;
`stepLengthFactor` scales those strides rather than the forward walk's full span.

`BipedCombatIdle`, `BipedBlock` and `BipedFall` are held loops. Blend into combat/block
from the current stance; block is a guard hold, not a shield-contact or parry reaction.
`BipedJumpStart` ends in the same airborne pose that starts `BipedFall` and `BipedLand`.
The character controller owns airtime, vertical displacement and the landing trigger.
`BipedJump` remains the complete jump for preview/NPC use; do not chain its endpoint to Fall.

`BipedTurnLeft` and `BipedTurnRight` are one-shots with a final orientation, default 90°,
adjustable with `turnAngleDegrees` (15–120). Their yaw is baked into Root. Consume the
exported `rootYawDegrees` once before returning to neutral in an engine; applying that
rotation to both actor and animation would double it. `BipedSlash` is an unarmed base
for a right-handed horizontal strike. `BipedDodge` is an in-place evasive sidestep with
compression and recovery; game travel comes from the controller, and it is not a roll.

Biped GLB `extras.dust3dClip` includes `entryPose`,
`exitPose` and `rootYawDegrees` alongside timing, loop and movement metadata. Airborne,
turned and dead endpoints deliberately differ from idle. Weapon placement, contact timing,
state transitions, controller speed and terrain still need validation in the target game.

### A game's clip set, per rig

A creature in a game needs at least `idle`, `walk` (or a flyer's `fly`), `attack`, `hurt` and
`die`, and usually `run`. Every rig has all of them:

| rig | idle | move | attack | hurt | die | also |
|---|---|---|---|---|---|---|
| Biped | `BipedIdle` | `BipedWalk`, `BipedRun`, `BipedHop` | `BipedSlam`, `BipedStab`, `BipedKick`, `BipedCast`, `BipedThrow` | `BipedHurt` | `BipedDie` | `BipedJump`, `BipedRoar`, `BipedChannel` |
| Quadruped | `QuadrupedIdle` | `QuadrupedWalk`, `QuadrupedRun` | `QuadrupedAttack` | `QuadrupedHurt` | `QuadrupedDie` | `QuadrupedRoar`, `QuadrupedEat` |
| Bird | `BirdIdle` (ground) | `BirdWalk`, `BirdRun`, `BirdFly`, `BirdGlide` | `BirdStrike` (ground), `BirdAttack` (flying dive) | `BirdHurt` | `BirdDie` | `BirdEat` |
| Insect | `InsectIdle` | `InsectWalk`, `InsectFly` | `InsectBite` (ground), `InsectAttack` (flying dive) | `InsectHurt` | `InsectDie` | `InsectRubHands` |
| Spider | `SpiderIdle` | `SpiderWalk`, `SpiderRun` | `SpiderAttack` | `SpiderHurt` | `SpiderDie` | |
| Snake | `SnakeIdle` | `SnakeSlither` | `SnakeStrike` | `SnakeHurt` | `SnakeDie` | |
| Fish | `FishIdle` | `FishSwim` | `FishAttack` | `FishHurt` | `FishDie` | |

A run is often the walk type with other parameters (`gaitSpeedFactor: 2`, a longer
`stepLengthFactor`; a faster `FishSwim`). A flyer uses its fly clip as idle and walk.

What the game clips do, and their main parameters:

- **Hurt** (all rigs): the body snaps away from the blow over about 0.1 s, holds for a
  couple of frames (hit-stop), then settles back with one small overshoot, ending exactly at
  rest. Feet stay planted. `recoilFactor`, `hitDirection` (-1 left, 0 front, 1 right),
  `recoverySpeed`, plus per rig: `flinchFactor`, `neckWhipFactor`, `wingFlareFactor`,
  `kinkFactor`, `tailThrashFactor`, `frontLegGuardFactor`, `legScrabbleFactor`... For a flyer
  set `airborne: 1` (`BirdHurt`, `InsectHurt`): the reaction is layered on the flying wing
  beat, so the wings keep beating.
- **Die** (all rigs): one authored death per rig, ending still on the ground, timed with
  gravity: the blow jolts the body, the legs give way (the hips land first, or the body
  drops onto its chest), the body topples or rolls over and hits the ground with a small
  bounce, and the head and limbs follow a moment later and settle. Lying, the limbs are
  half bent and not symmetric (a held weapon lies flat); nothing sinks below the ground.
  `collapseSpeedFactor`, `groundBounce`, `headDropFactor`, and per rig:
  - Biped: `fallDirection` (-1 onto its back, 1 face down, 0 onto its side, for
    big-tailed bipeds), `fallSide`, `legBuckleFactor`, `armFlailFactor`.
  - Quadruped: `fallSide`, `rollIntensityFactor` (1 = onto its side, 2 = onto its back: a
    dead lizard), `legBuckleFactor`, `legSpreadFactor`.
  - Bird: `airborne: 1` for flyers (failing wing beats, a limp fall nose down with the wings
    trailing up, lands breast first at 0.62 of the clip with the wings spread flat; drop the
    model from its flying height to land then), `wingSpreadFactor`, `wingFlapFactor`.
  - Spider / Insect: `legCurlFactor` (1 = the death curl, 0 = legs splayed flat, e.g. a
    mechanical walker), `flipOver` (1 = rolls onto its back, legs folded over the belly),
    `twitchFactor`; the abdomen (a scorpion's tail) falls over to one side.
  - Snake: `thrashFactor`, `flipAngle` (degrees rolled belly-up), `jawOpen`.
  - Fish: `onGround: 1` with `flipAngle: 90` for a fish dying on land or the bottom (drops
    onto its side and flops, head and tail lifting, a few times); otherwise it thrashes and
    rolls belly-up in water. `hitIntensityFactor`, `hitFrequency`, `spinDecay`.
- `QuadrupedAttack`: rock back, lunge off the planted hind feet while the front feet step
  forward, head snap and bite, step back. `chargeDistanceFactor`, `headDropFactor`,
  `headStrikeIntensity`, `jawOpenFactor`, `spineCompressionFactor`, `tailWhipFactor`,
  timing `anticipationDuration` / `strikeMoment` / `strikeEnd`.
- `BipedSlam` (two-handed overhead blow), `BipedStab` (thrust with a guard arm),
  `BipedCast` (gather, then push both hands out): arm targets are directions, so they work
  for arms that hang down at rest (A-pose) and arms held out (T-pose).
- `BipedKick`: knee up, snap the foot out, retract, step down. `kickHeightFactor`,
  `kickReachFactor`, `chamberFactor`, `leanBackFactor`, `armBalanceFactor`, `kickLeg`;
  `bothLegs: 1` is a kangaroo's kick, the body rocking back onto its tail.
- `BipedThrow`: a spear, boomerang or stone hurled at the target. The front foot steps into a
  wide stance while the body coils away and the throwing arm cocks back (upper arm out level,
  forearm up, the hand beside the head, the weapon held level and aimed) and the other arm points
  at the target; then the hips and chest uncoil, the arm whips through and follows across the
  body. The wrist turns the held weapon onto the target from whatever angle it is modelled at
  (`weaponPitch`: 0 = carried upright, 90 = pointing forward), keeping its flat side to the side,
  so the roll never flips between frames. `throwArm` (0 = the modelled left hand), `sidearmFactor`
  (1 = a low, flat boomerang throw), `crouchFactor`, `windupFactor`, `twistFactor`, `leanFactor`,
  `stepFactor`, `offArmPointFactor`, `weaponAimFactor`, `aimHeightFactor`, `releaseTimingFactor`.
  The `hit` event lands at the release.
- `BirdStrike`: rear up with the neck cocked and wings flared, then a peck (`peckFactor`)
  and/or a forward kick (`kickFactor`: emus, cassowaries).
- `InsectBite`: rear up on the back legs, lunge and snap the head (jaws) down, the abdomen
  curling forward to sting (`abdomenCurlFactor`). Needs no wings.
- `InsectAttack`: a flying dive layered on `InsectFly` (so it takes the fly parameters too).
  `InsectFly` has `wingBeatFactor` (beats per cycle, x3) and `wingFlapFactor`; fast beats need
  more frames (60 per second) or they strobe.
- `FishAttack`: S-coil back, dart forward with one hard tail stroke, bite (with a `Jaw`
  bone), head shake. `lungeDistanceFactor`, `coilFactor`, `tailBeatFactor`, `biteShakeFactor`.
- `SpiderAttack`: rear up, lift the front legs, curl the abdomen (a scorpion's tail), lunge
  and slam. `lungeDistanceFactor`, `rearHeightFactor`, `frontLegRaiseFactor`,
  `pedipalpStrikeFactor`, `abdomenCurlFactor`, `strikeTimingFactor`.
- `SnakeStrike`: raise the front third, coil back into an S, lunge and snap the jaw.
  `liftHeightFactor`, `coilFactor`, `lungeDistanceFactor`, `jawOpenFactor`, `strikeTimingFactor`.
- `BipedHop`: a looping two-legged hop in place (kangaroos, hopping birds; walk and run with
  different params). `hopHeightFactor`, `strideFactor`, `crouchDepthFactor`,
  `groundTimeFactor`, `leanForwardFactor`, `tailSwingFactor`, `armTuckFactor`, `hopsPerCycle`.

Loops are whole cycles (speed factors round to whole cycles per clip), so they wrap without a
seam. One-shots (attack, hurt, cast) start and end at the rest pose, so a game can blend
them in from any loop and back.

### Checking clips the way a game plays them

`inspect_model` checks every clip (motion, frame steps, the loop wrap) and warns on:

- **pops**: a frame that jumps much further than the frames within two on either side of it
  (a fast strike that speeds up and slows down is fine; a limb teleporting is not);
- **loop wraps**: the jump from a loop's last frame back to its first, held to a finer
  standard (an idle that twitches once per cycle shows);
- **one-shot ends**: an attack or hurt must end within ~6% of the model size of the rest pose
  or a frame of the base loop (`idle`, else the first loop, e.g. a flyer's `fly`); engines
  blend back over ~0.15 s and a bigger gap reads as a snap. Deaths are exempt.

Fix a warning by tuning the clip's parameters (a smaller amplitude, a longer duration, more
frames for fast wing beats), not by loosening the check.


## Reading the results

| where | what it tells you |
|---|---|
| build_model / inspect_model `lint` | Problems in the spec itself: unknown bones, Left/Right on the wrong side, mirrored parts crossing x = 0, a limb attached to a mirrored copy, runs split by Inversion or Uncombined parts. `advisory:` and `info:` lines are notes. |
| `mesh` | Triangles, separate pieces (eyes and Uncombined parts count), size, asymmetry (about 0 for a symmetric model), open or non-manifold edges, inside-out surfaces. |
| `seams` | The total join penalty and the worst joins with their reasons and positions. Fix every listed problem, or run `tune_seams`. |
| `rig` | Triangle corners that follow only the root (unassigned bones), bones that move nothing. |
| `animations` | Per clip: how far vertices move and the lowest point (over the model's size), frame steps, the loop seam; warnings for pops, still clips and broken rigs. |
| views | Always look. Front: +X (the creature's left) is on the right of the image. Left: the creature's left side, front to the left. |

## What this server does not do (unlike upstream's toolkit)

- No game kit: `slot` parts are not exported as separate meshes; `smoothWeights`, `budget`,
  `Pose` clips and clip `events` are accepted and reported as ignored.
- Export is .glb (with the rig and every clip) and .ds3; no FBX or OBJ.
- Rendering is in the browser tab (it must stay open; a hidden tab still works, but slower).

## Checklist before declaring done

- [ ] lint has no problems (advisories read and either fixed or deliberate)
- [ ] the views look like the brief from every side; proportions read at a glance
- [ ] one piece, apart from deliberate Uncombined parts (eyes, props, decoration)
- [ ] seams: nothing listed as a problem (use `tune_seams`), close-ups show clean strips
- [ ] rigged: no unweighted corners, no bone that moves nothing it should, `render_views {bones: true}` puts bones inside the limbs
- [ ] every clip renders sensibly (`render_animation`), and `inspect_model` has no animation warnings
- [ ] exported where the user wants it (`export_file`), or left open for them to edit
