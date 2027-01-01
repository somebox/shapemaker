# Shapemaker — developer notes

User-facing overview and usage: [`README.md`](README.md). Binding product
behavior: [`docs/SPEC.md`](docs/SPEC.md).

## Requirements

- **Node.js** 20.10+ (`node --test --test-concurrency`, headless STL export; CI covers 20/22/24)
- **Python 3.10+** for the prototype (fixture generation and mesh acceptance)
- A local HTTP server (ES modules do not load from `file://`)

## Setup

```bash
# Runtime needs no npm install — package.json is for tests and metadata.

# Python prototype — reference for meshcheck / fixtures
uv venv .venv
uv pip install --python .venv/bin/python -r prototype/requirements.txt
```

Serve locally (prefer parent-directory serve to match GitHub Pages subpaths):

```bash
cd ..
python3 -m http.server 8000
# open http://localhost:8000/shapemaker/
```

Or serve the project root without caching (plain `http.server` sends no
cache headers, so an edited module can stay stale across reloads):

```bash
python3 scripts/dev-server.py 8000
# open http://localhost:8000/
```

## Tests

| Tier | Command | Needs Python? |
|---|---|---|
| Unit + parity | `npm test` | No |
| Acceptance | `bash scripts/acceptance.sh` | Yes (`.venv`) |

`npm test` runs four test files at a time, so a run leaves the rest of the
machine free: about 30 s on a 30-core Mac, with 100 s of processor time.
More at once finishes no sooner, because the longest file
(`test/form.test.js`) takes 30 s by itself. `TEST_JOBS` sets another number:

```bash
TEST_JOBS=2 npm test   # lighter: about 38 s
TEST_JOBS=1 npm test   # one file at a time: about 72 s
node --test test/*.test.js   # Node's own default, one file per core: about 31 s
```

Acceptance exports STLs through the same `compile()` the browser uses, then
requires each to be watertight, winding-consistent, degeneracy-free,
positive-volume, and free of self-intersections (see `prototype/README.md`).
It runs one export and one check at a time: about 5 minutes on one core.

`hollow_closed.stl` is expected to report **two bodies**: a hollow closed shell
is one material volume bounded by two disconnected watertight surfaces.

Regenerate geometry fixtures after changing the Python helpers:

```bash
.venv/bin/python prototype/emit_fixtures.py
```

North-star numbers (Ø100 prototype defaults): **7200 triangles**,
**≈16.15 cm³**, pentagon-down height **≈85.07 mm**.

### Headless export

```bash
node scripts/export-stl.mjs out.stl
node scripts/export-stl.mjs out.stl --wall=2.0 --border=4 --fillet=4.5
node scripts/export-stl.mjs out.stl --base=dodecahedron --depth=solid --openings=false
```

### Command line

`scripts/shapemaker.mjs` runs any process on any design, by the same path as
the app:

```bash
node scripts/shapemaker.mjs plan docs/examples/cut-cube-fingers.shapemaker.json
node scripts/shapemaker.mjs build --base=cube --diameter=140 --process=cut --join=ties --out=out/cube
node scripts/shapemaker.mjs build design.shapemaker.json --process=fold --join=sew --fix --pictures
node scripts/shapemaker.mjs settings --process=cut      # every setting and its range
node scripts/build-examples.mjs                         # docs/examples → test/out/examples/index.html
```

`plan` writes nothing and takes `--json`. `build` writes the files the Files tab
lists, the project and the instructions among them, and `manifest.json`.
Exit codes: 0 done, 1 the design doesn't build, 2 usage.

### Production and the sheet engine

`compile()` makes the shape and printed shell; `src/production/` turns a shape
and a job into files; `src/sheet/` is the laser, fold and printed-panel engine under it. In
the app, the Print / Panels / Cut / Fold switch at the top of the Build tab
picks the process; all but Print add their rows, the Flat view and their files
in the Files tab (`src/sheet-mode.js`). The
design, the layer rules, the decisions and what's left to do are in
[docs/PRODUCTION.md](docs/PRODUCTION.md). To add a setting, add a row to
`JOB_DEFS` in `src/production/job.js`: the panel, flags and file format follow.

Through sides (`openingAxis: "through"`) run on the manifold-3d WebAssembly
library, which loads on demand. Scripts that call `compile()` on such a state
`await loadCsg()` from `src/solid/csg.js` first; `export-stl.mjs` does this
when the flags ask for Through.

## Canonical state

Authoring state lives in [`src/schema.js`](src/schema.js) (`DEFAULT_STATE`,
`STATE_KEYS`, control definitions). The same codec round-trips through project
files, the URL hash, and dirty tracking. Outside Print the hash has a second
part, the job: `#v1.<state>.<job>` (`src/hashcodec.js`).

| key | default | meaning |
|---|---|---|
| `base` | `icosidodeca` | shape family id (`BASES` in `src/bases.js`) |
| `circumdiameterMm` | 100 | outer diameter across opposite vertices |
| `borderFraction` | 0.36 | frame width ÷ face apothem (Openings %); legacy `borderMm` via `--border=` |
| `wallMm` | 1.4 | minimum wall thickness |
| `wallMode` | `even` | Inner wall: `even` (face planes offset by the wall) or `scaled` (uniform scale about the origin); absent in a link or project → `scaled` |
| `openingStyle` | `polygon` | `polygon` (inset + fillet) or `ellipse` (inscribed oval) |
| `openingAxis` | `center` | Sides: `center` Tapered (origin ray), `normal` Straight (along the face normal; tilts only beside a tight inner edge) or `through` Through (straight cut by mesh boolean; holes may merge) |
| `breakOut` | `false` | Through only: holes may cut through neighbouring faces' outsides; loose pieces are dropped |
| `filletMm` | 4.5 | requested opening corner radius; clamped per face; inert under `ellipse` |
| `jitter` | 0 | distort amount |
| `dual` | false | polar dual (faces ↔ vertices, re-hull with merge) |
| `truncate` | 0 | vertex cut % (re-hull) |
| `spike` | 0 | apex radius in parent circumradius units (0 skips) |
| `subdiv` / `soften` | 0 | subdivision level and smooth |
| `edgeDiv` | 10 | tessellation density (**Quality** control) |
| `faceIndex` | auto (−1) | resting face; default is max-area face |

### Quality (tessellation)

The **Quality** control writes `edgeDiv`; fillet arc segments derive from it
(`round(edgeDiv × 6.4)`). Preview stays flat-shaded so it matches the STL.

| level | `edgeDiv` | arc segments | triangles* | regen* |
|---|---|---|---|---|
| Draft | 4 | 26 | 2,880 | ~5 ms |
| **Normal** (default) | 10 | 64 | 7,200 | ~12 ms |
| Fine | 20 | 128 | 14,400 | ~31 ms |

\* default icosidodecahedron, hollow + open, Apple Silicon. Worst measured case
(random hull at the 60-point cap): Draft ~14 ms, Normal ~33 ms, Fine ~79 ms.

## Project structure

```
index.html          entry (import map → ./vendor/…, vendored fonts, tokens)
vendor/three/       Three.js r170 ESM + OrbitControls
vendor/quickhull3d/ QuickHull ESM bundle (MIT)
vendor/fonts/       Archivo + IBM Plex Mono WOFF2 subsets
presets.json        versioned preset recipes (named stars)
src/
  main.js           session owner: draft state, history, save/open, export
  ui.js             panel — owns DOM, emits patches, never owns state
  controls.js       schema-driven control builders + pure display helpers
  onboarding.js     header chrome + first-visit dialog / seen-flag
  schema.js         DEFAULT_STATE, control defs, canonical codec
  bases.js          flat BASES registry
  hull.js           QuickHull wrapper + coplanar merge + face identity
  compile.js        THE regeneration API — never throws for bad input
  pipeline.js       points → jitter → dual → truncate → spike → subdivide → scale → shell
  dual.js           polar dual operator (re-hull, always merged)
  skeleton.js       edgeList, inradiusRange, assertSkeleton, assertStarShaped
  faceframe.js      toFaceFrame / fromFaceFrame
  points/           platonic, icosidodeca, cuboctahedron, truncatedicosa, rhombicosidodeca, rhombic, rhombicenneaconta, globe, twistedglobe, sphere, random, jitter
  geom/             poly2, ellipse, edgesub, annulus
  solid/shell.js    depth × OpeningGenerator (polygon inset+fillet, ellipse)
  solid/spike.js    face pyramids / dimples (origin-star-convex)
  export/stl.js     binary STL writer
  export/svg.js     camera-projected SVG
  sheet/            laser, fold and printed-panel engine: panels, cut, printpanels, fold, unfold, seams, layout, svg, assembly
  production/       shape + job → files: job schema, produce(), listArtifacts(), summarize()
  sheet-mode.js     Panels, Cut and Fold rows, Flat toggle and files; flat-view.js draws the boards
  viewer.js         only module that imports Three.js
prototype/          Python reference (meshcheck, original generator)
test/               node --test + fixtures; mini-dom.js runs the real panel
scripts/            shapemaker.mjs (CLI), export-stl.mjs, acceptance.sh, build-examples.mjs, test.mjs (npm test) (+ lib/)
docs/               spec, roadmap, production design, examples/, research/
```

`solid/shell.js` learns the polyhedron only through `skeleton.js` and
`faceframe.js`, so adding bases or jitter does not touch the solidifier.

## Continuous integration

| Workflow | Trigger | What it does |
|---|---|---|
| [`ci.yml`](.github/workflows/ci.yml) | every push and PR | tests on Node 20/22/24; path rules; headless `compile()`; mesh acceptance |
| [`pages.yml`](.github/workflows/pages.yml) | push to `main` | tests, assemble site, publish to GitHub Pages |

CI rules that are easy to break: no root-absolute paths in `index.html`, every
import-map target resolves, and no module outside `viewer.js` imports Three.js.

## Deployment

Static hosting only:

- Every path is `./`-relative — no leading `/`
- `.nojekyll` at the repo root so Pages does not run Jekyll on `vendor/`
- Published artifact: `index.html`, `src/`, `vendor/`, `presets.json`,
  `.nojekyll` (~4 MB)

**Pages source must be "GitHub Actions"** (*Settings → Pages*), not "Deploy
from a branch" — `docs/` is documentation, not the site root.

## Contracts

- Geometry modules must not import Three.js; the pipeline runs under
  `node --test`.
- `compile(state)` is the only regeneration API; `compileShape(state)` is the
  same path without the shell, and `compileShapeView(state)` adds the bare
  faces as a mesh, which is what the app shows and builds outside Print.
- `src/production/` and `src/sheet/` must not touch the DOM or a viewer, and the
  shape pipeline must not import them (`test/production.test.js` checks).
- What a design makes is `listArtifacts()`, for the app and the CLI alike.
- Product razor: a change should improve physical design, fabrication handoff,
  or the experience of creating interesting forms; otherwise it waits.

## Further docs

- [`docs/SPEC.md`](docs/SPEC.md) — product behavior and architecture
- [`docs/PROJECT_FORMAT.md`](docs/PROJECT_FORMAT.md) — portable projects
- [`docs/PRODUCTION.md`](docs/PRODUCTION.md) — shape vs production, decisions, and what's left
- [`docs/examples/`](docs/examples/) — designs for each output, and test cuts
- [`docs/research/`](docs/research/sheet-output.md) — research notes, not binding
- [`docs/ROADMAP.md`](docs/ROADMAP.md) — future work
- [`docs/CHANGELOG.md`](docs/CHANGELOG.md) — releases
