# Shapemaker

A browser app for designing geometric forms for physical fabrication and art.
Choose a base shape, scale and modify it with real millimetre dimensions, then
make it three ways: an STL to 3D print, laser-cut panels with their joints,
or nets to fold from paper, card or felt.

**Live app:** [somebox.github.io/shapemaker](https://somebox.github.io/shapemaker/)

![Shapemaker — the Shape tab, and a spiked dodecahedron with openings at
Smooth 45%](media/screenshot-v0.17.png)

## Try it

Open the [live app](https://somebox.github.io/shapemaker/). No install is
required. On first visit, a short tip walks through the loop:

1. **Pick a start** — choose a built-in shape from the Start from row.
2. **Adjust** — the tabs hold Shape (size, jitter, dual, truncate, spike,
   smooth), Openings (border, fillet, subdivide) and Build (Print, Panels, Cut
   or Fold, and that process's settings).
3. **Click a face** — in Print, set which side rests on the print bed; in
   Fold, centre the first net on it.
4. **Export** — the Files tab lists every file the design makes: the fit test
   to try first, then the model's STLs, SVGs and project file, and
   instructions for putting it together.

The Files tab also has **Share**, which copies a link to the shape, its
openings and its print settings, and **Save** / **Open** for a
`.shapemaker.json` project on your machine. Outside Print the link has those
settings too, and opens there; so does the page when you reload it. Dropping
a project file anywhere on the page opens it as well.

## Print, Panels, Cut or Fold

The switch at the top of the Build tab picks how the shape gets made. Shape
and Openings stay the same in every process, but Smooth's curved form is
Print's alone: the others are laid out from the shape's flat faces, so
Smooth changes them only under Subdivide, where it moves the sub-faces'
corners. Panels and Cut also divide the opening rather than the face under Subdivide,
which keeps a full border for the joints.

- **Print** — a hollow or solid shell with walls in millimetres, oriented on
  its resting face, as an STL.
- **Panels** — every face 3D-printed flat, outside down, with printed
  connectors that join them where edges meet. Each shape of face gets its own
  STLs, so triangles and pentagons can be different colours. A fit tile and
  one corner of the design are there to print first.
- **Cut** — panels from sheet plywood, acrylic or MDF, joined by clips, ties
  or finger joints, laid out for your laser's bed. A fit strip, cut first,
  sets how tight the joints are.
- **Fold** — nets for paper, card or felt, joined with tape, glue flaps or
  sewn seams. Fold lines are scored (valley and mountain on their own
  layers), perforated or marked.

Panels, Cut and Fold are new and little tested on material. Only test pieces
have been printed with Panels, and its Fit depends on your printer and
filament, so print the tile first. Play then loosens or tightens the
connectors without printing the faces again. Cut's fit strip and grip test
have been tried in 2 mm plywood; no finished model has been recorded yet, and
nothing has been folded or sewn.
The [test cuts](docs/examples/test-cuts/) are the ones to make first, and
[`docs/PRODUCTION.md`](docs/PRODUCTION.md#5-order-of-work) tracks them.

| Fold, assembled | Fold, laid out flat |
|---|---|
| [![A spiked dodecahedron as a folded model](media/fold-3d.png)](media/fold-3d.png) | [![The same model's first board, with cut, valley and mountain lines](media/fold-flat.png)](media/fold-flat.png) |

Cut and Fold write one SVG per board in millimetres, one colour per
operation. Panels, and Cut with clips made by Print, write one STL per print
plate. [`docs/examples/`](docs/examples/) has designs for each, and
[`docs/PRODUCTION.md`](docs/PRODUCTION.md) the design behind them.

## Print exports

| Hidden-line SVG | Oriented STL | In the slicer |
|---|---|---|
| [![Hidden-line SVG export](media/example-export.png)](media/example-export.svg) | [![Rendered STL export](media/example-stl-render.png)](media/example-export.stl) | [![Prusaslicer screenshot](media/prusa-slicer-screenshot-thumb.png)](media/prusa-slicer-screenshot.png) |

- **STL** — binary mesh in millimetres, already oriented to the resting
  face. Filenames include size (and seed / point count when those matter).
- **SVG** — camera-matched hidden-line drawing (silhouette and crease
  edges), editable in vector tools.

Optional **Print risk**, **Section** and **Split** tools sit on the
viewport: overhang / flat-bridge overlays, a height clip to inspect cavities,
and a cut into two halves, exported as two STLs.

## What you can change

| Area | Controls |
|---|---|
| Shape: start | Platonic solids, icosidodecahedron, cuboctahedron, truncated icosahedron (the soccer ball), rhombicosidodecahedron, rhombic 12/30/90, globe, twisted globe, sphere, random hull; named star and ring-ball presets |
| Shape: size | Overall diameter; Edge length on regular shapes; Density on the sphere and random hull (point count) and the globe and twisted globe (meridian count) |
| Shape: distort | Jitter (amount, direction, seed), dual, truncate, spike, smooth |
| Openings | Open or closed faces, polygon or ellipse outline, border, fillet, subdivide (radial or grid split) |
| Build: Print | Hollow or solid, wall, rounding, tapered / straight / through sides, mesh quality (Draft / Normal / Fine), resting face, material / mass estimate; advanced: inner wall (even or scaled about the centre), break out |
| Build: Panels | Thickness, labels, tabs (hidden, or right through), raised holes (collars inside, for a firmer hold), plates (by shape of face, or together), print bed; connectors: size, width, grip (a ridge on the tabs), fit, play (tighter or looser tabs), sprues |
| Build: Cut | Sheet thickness, join (clips, ties, fingers), edges (square, or larger to sand to the angle shown), board, labels; clips: size, place (middle, or intersections: one printed connector where edges meet), and in the middle per edge and made by (laser or print); width and sprues (runners that join the parts on a plate) for printed ones, and grip (teeth on the tabs); advanced: ease corners, kerf, fit, print bed |
| Build: Fold | Join (tape, flaps, sew, with seam allowance and holes), fold lines (score, perforate, mark), board, labels, the face the first net centres on |
| Files | Every file the design makes, with a download for the fit test and one for the model files; geometry detail, warnings, Save, Open, Share |

**Ring balls.** Turn **Dual** on and set **Outline** to Ellipse: Dual swaps
faces for vertices, so a triangulated sphere becomes pentagon and hexagon
cells, and each cell opens with its largest inscribed oval. Neighbouring rings
meet along a short neck. The *Ring ball* and *Ring lantern* presets start
there; add Truncate to perforate the junctions between rings.

Quality densifies real triangles in both the preview and the STL — the view
stays flat-shaded so what you see is what you print.

## Run locally

The app is static files (no build step). Serve over HTTP — ES modules do not
load from `file://`:

```bash
# from the directory that contains shapemaker/
cd ..
python3 -m http.server 8000
# open http://localhost:8000/shapemaker/
```

Serving the repo root at `/` also works.

## License

MIT — see [`LICENSE`](LICENSE).

## Docs

| Doc | Audience |
|---|---|
| [`DEV.md`](DEV.md) | Developing, testing, CI, and project layout |
| [`docs/SPEC.md`](docs/SPEC.md) | Product behavior and architecture |
| [`docs/PROJECT_FORMAT.md`](docs/PROJECT_FORMAT.md) | `.shapemaker.json` files |
| [`docs/PRODUCTION.md`](docs/PRODUCTION.md) | Printed panels, laser-cut, folded and sewn output: design and plans |
| [`docs/ROADMAP.md`](docs/ROADMAP.md) | Future ideas and backlog |
| [`docs/CHANGELOG.md`](docs/CHANGELOG.md) | Released versions |

Contributions welcome when they improve physical design, fabrication handoff,
or the experience of creating interesting forms. See [`DEV.md`](DEV.md).
