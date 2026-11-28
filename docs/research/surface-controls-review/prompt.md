You are reviewing the geometry design of a browser-based tool that makes 3D-printable lattice shells from polyhedra. The design document is below, after the line "=== DOCUMENT ===". Read it whole.

We want specific, actionable feedback on how to adapt the geometry, the internal structures, or the order of operations, so that:
- "soften" gives a genuinely smooth, organic surface (points become round bumps, valleys become smooth transitions) on every shape the pipeline makes, including spiked, dimpled, mixed, distorted and subdivided ones, with no fallback that looks different;
- edge fillets scale with the size of the features they round;
- the result stays watertight, one body, free of self-intersections (also after float32 rounding), with printable walls and openings, and rebuilds in about half a second in a browser (plain JavaScript, WebAssembly allowed);
- the controls a user gets are few, independent and easy to predict.

Answer in Markdown, in these sections, at most about 2,000 words in all:

1. **Verdict** (three sentences): is the proposed direction (D1 to D5) right, and what is the single biggest risk?
2. **Recommendations, ranked** (5 to 8). For each: what to change; why; how (a named algorithm or construction, the data structure, and where in the pipeline); which of problems 1 to 8 it addresses; its risk or cost; and how to test it quickly.
3. **Answers to these questions**, briefly:
   - Q1 Architecture: is "lay out the shell on the flat faces, then move every vertex along its ray from the centre onto a surface" the right architecture for an organic surface? Or should the surface be built first (implicit or signed distance field, subdivision surface, remesh) and the openings placed or cut afterwards? What do we lose either way?
   - Q2 The operator for "soften": morphological opening plus closing ("wrap"), a radial blur on the sphere, a blur of the signed distance field, Laplacian or Taubin fairing, subdivision surfaces on the skeleton (Catmull-Clark, Loop), convolution or implicit blends, or something else. Which, and why for this use?
   - Q3 Computing it in the browser within about half a second: exact or sampled, grid resolution or sample counts, error control, and how to guarantee a watertight, non-self-intersecting result.
   - Q4 Proportional fillets: which size measure per edge, and a robust construction where edges of different radii meet at a corner.
   - Q5 The inner skin and wall thickness under softening: offset, scale or radial, and how to guarantee the minimum wall.
   - Q6 Openings on a warped surface: keeping struts and openings printable, and what to do with Straight and Through sides.
   - Q7 Order of operations: where softening should sit relative to spike, subdivide, openings and walls. Should it act on the skeleton before the shell is built?
   - Q8 Controls: which parameters a user should get, how they interact, names, units and defaults; and how old saved designs (Smooth %, Rounding mm) should map onto them.
   - Q9 The first experiments to run to rule out bad ideas quickly, and the metrics to judge them.
4. **Our plan:** what you would drop, merge or reorder in section 8, and why.
5. **References:** named methods, papers and libraries (usable from JavaScript or WebAssembly) that apply. Only ones you are confident exist; say when you are unsure.

Be concrete: numbers, formulas, data structures, failure cases. Disagree with us where you think we are wrong. Do not restate the document.

=== DOCUMENT ===

# Surface controls: problems, current approach and proposed direction

Status: written 2026-11-28 for an outside review of how ShapeMaker smooths
and rounds its shapes, before any of the proposed experiments start. The
full record of the current approach is
[smooth-and-rounding.md](smooth-and-rounding.md) (27 sections).

## 1. The product in brief

ShapeMaker makes 3D-printable lattice shells from polyhedra: lamp shades,
diffusers, ornaments, enclosures. A design is a base solid (Platonic,
Archimedean, Catalan, geodesic "globe", random points on a sphere),
changed by a fixed chain of operators, then turned into a printable shell
with one opening per face.

- **Runs in the browser** as plain ES modules: no build step, no backend,
  served as static files. The same modules run headless in Node for tests
  and a CLI. Libraries: quickhull3d (hulls), manifold-3d (WebAssembly mesh
  booleans), three.js (view only), earcut (polygon triangulation).
- **Live preview:** every slider change rebuilds the mesh. Typical builds
  take 50 to 500 ms; a few heavy ones take 1 to 4 s. Under about half a
  second feels live.
- **Fabrication-ready output:** the STL must be watertight, consistently
  wound, one body, and free of self-intersections in double precision and
  after rounding to float32. Parts are about 100 mm across and are printed
  by a service (MJF nylon, SLS, TPU). Struts and walls must stay printable:
  openings at least 0.2 mm across where kept, walls never thinner than set.
- **Deterministic:** the same settings give the same bytes. Designs are
  shared as a URL hash of the settings, so old links must keep opening.

## 2. Pipeline and data

```text
base points -> jitter -> convex hull -> dual -> truncate -> spike
  -> subdivide -> scale to mm -> shell -> orient -> export
```

- **The skeleton** after the operators is a polyhedron with planar polygon
  faces. Before Spike it is convex. Spike puts a pyramid on every face
  (height factor t > 1: a spiked star) or sinks one into it (t < 1: a
  dimpled solid). After Spike the skeleton is star-shaped from the origin:
  every ray from the centre leaves it exactly once. Subdivide splits faces
  flat in their own planes (more, smaller faces).
- **Spiked solids** have convex tips and ridges and concave valleys along
  the base edges. **Dimpled** ones have ridges along the base edges, a
  peak at every base corner, and concave valleys running down into each
  pit. Some values of t give a shape spiked on some faces and dimpled on
  others (mixed).
- **The shell** is built face by face in each face's own 2D frame: the
  outer face, an opening inset by Border (a fraction of the face, with a
  corner Fillet in mm, or the largest inscribed ellipse), an inner skin,
  and a rim joining the two outlines. Shared vertices are exact, so the
  mesh is watertight by construction.
- **Inner skin (Wall, Inner wall):** Even moves every face plane in by the
  wall and puts each corner where the moved planes meet best (slightly
  thick where four or more planes meet). Scaled shrinks the whole outer
  surface about the origin by s = 1 - wall / nearest inradius.
- **Sides** (the opening wall's direction): Tapered (along the ray from
  the centre, the default), Straight (along the face normal, tilting only
  beside a tight inner edge), Through (the closed shell minus one straight
  prism cutter per face, by mesh boolean; holes may run into neighbouring
  faces).

## 3. The controls today

| Control | Tab | Unit and range | What it does |
|---|---|---|---|
| Smooth | Shape | 0 to 100 % | Moves the printed shell onto a rounded "form" of the solid (section 5) |
| Rounding | Build | 0 to 5 mm | Rounds every edge and every opening lip by one radius (section 4) |
| Wall | Build | 0.4 to 20 mm | Shell thickness |
| Inner wall | Build, Advanced | Even or Scaled | How the inner skin is offset |
| Sides | Build | Tapered, Straight, Through | Direction of the opening walls |
| Border | Openings | fraction of the face | Width of the strut left round each opening |
| Fillet | Openings | mm | Corner radius of polygon openings |
| Quality | Build | Draft, Normal, Fine | Sampling density |

How they interact today:

- On the form path, Rounding's millimetres are **added** to Smooth's ball
  radius; Rounding also rounds the opening lips. The two controls overlap.
- Through sides can **hold Smooth back** to a lower setting at which the
  holes still fit the form; a form too costly to build is **held** at a
  smaller share of its radius; a form that stands proud of the solid is
  retried smaller and then **refused**, and the shape falls back to the
  older fillet pass. Each of these shows a status line.
- Size readouts and slider limits are those of the plain shape, though the
  smoothed part is smaller.

## 4. How Rounding works (edge fillets)

`buildEdgeRounding` in `src/solid/edgeround.js`, also used by Smooth on the
fallback path.

- **Edges:** along every dihedral edge, a true circular arc of radius r in
  the cross-section, swept along the edge: the tangent cylinder of a ball
  rolling along that edge. It meets each face along a line r·cot(ω/2) from
  the edge (ω the dihedral angle).
- **Corners** of three or more faces: the strips are trimmed back and the
  gap is closed by a cap sampled from the corner's tangent sphere and the
  cylinders. This assumes one radius at a corner.
- **Faces and openings:** face interiors stay in their planes, and the
  opening outline does not change (each face's inset ring is clipped).
- **Opening lips:** a quarter-circle roundover from the outer face into the
  opening wall, and its mirror on the inner skin.
- **One radius for all edges.** The code asks for a radius per edge
  (`radiusForEdge`) but returns the same value for every edge, clamped per
  edge where a face is too small to take it. A small face is eaten while a
  large one barely changes.
- **Concave edges** (spike valleys) stay sharp under Rounding, because the
  ball's centre would sit on the wrong side of the fold. The fallback Smooth
  path does round them, with concave fillet strips and harmonic saddle
  patches.

## 5. How Smooth works (the form path)

`smoothShaper` in `src/solid/form.js` (about 4,900 lines). Used for convex,
spiked and dimpled shapes; mixed shapes use the fillet pass.

### 5.1 Lay out flat, then move along rays

The shell is laid out on the plain faces first: borders, openings, rim
roundovers, both skins. Then every vertex p moves along its ray from the
centre to where the form ends: p' = (t(d) / |p|) p, with d = p / |p| and
t(d) the form's radius in direction d. Rim vertices between the skins are
placed by their depth fraction between the outer and inner form. Edges are
resampled where the form bends (rings per ray by how far the normal turns;
chord sag under 0.01 mm). Openings keep their place as seen from the
centre and move in with the surface, so they get smaller in millimetres.

### 5.2 Convex solids

The form is the rolling-ball surface K_R ⊕ B_R: the solid with every face
plane moved in by R (an inset body), grown by a ball of radius R. Faces stay
flat, edges become cylinders and corners spheres, meeting tangentially.
R = s · r_in + Rounding, where s is the Smooth fraction and r_in is the
distance from the centre to the **nearest** face plane, capped at 0.99 r_in.
At 100 % the form is nearly the ball inscribed in the nearest faces.

### 5.3 Spiked solids

An inward fold cannot be rolled by a ball inside the solid. So the solid is
split into convex parts: a body (the convex base) and one cone per spike
(the spike's faces carried down through the solid). Each part is rolled
with the same ball. Their union would leave creases in the valleys, so
along each ray the parts are combined by a smooth maximum:

- part i ends at a_i along the ray and has a blend width κ_i;
- a water level τ is found such that the weights λ_i = clamp((a_i + κ_i/2 -
  τ) / κ_i, 0, 1) sum to one (parts with κ = 0 act as a floor);
- the surface is at τ + ½ Σ κ_i λ_i². Two parts that cross are lifted by
  κ/4; n parts that lie level by ½κ(1 - 1/n).
- κ comes from the valley angle ψ: κ = 2R tan²(ψ/2), so the fill reaches as
  far up each face as a ball resting in the valley would touch it.

For cost and locality each cone is asked only inside a "window", a cap of
directions round its spike, fitted so the cone holds no weight at its edge.
Spikes that share a ridge (truncated solids) are blended as one cluster,
with fillets where their cones cross, extra "holding planes" to keep a cone
under its neighbours, and windows fitted at their corners too. Sections 16
to 24 of the record are these special cases.

### 5.4 Dimpled solids

Along a ray the solid ends at the nearest pit, and each pit at the furthest
of its faces. There is one convex piece per ridge (the ridge's two faces
carried through the solid, cut back by the other faces). Pieces are rolled
and blended as above, with widths that depend on where the ray goes: a
pit's own ridges blend across its valleys (fading to nothing toward the
peaks), pieces at irregular peaks blend by how far apart their balls rest,
and pieces of other pits have no width and count only where they stand
above (section 25). Windows, rings of pits and cost caps limit the work.
A form that would need too many pieces or planes is held at 85, 70, 55, 40
or 25 % of the radius asked for.

### 5.5 Checks and fallbacks

- **Proud:** as the shell moves on, a form that rises over the plain solid
  by more than its blends can explain (0.6 of the widest blend on a
  dimpled form, 0.75 on a spiked one) is refused. A dimpled one is retried
  at a smaller share; otherwise the shape takes the fillet pass. On some
  dimpled shapes a convex piece is not bounded by any face of a pit and
  stands millimetres out of it: the cause of every proud form found.
- **Inner skin:** Scaled multiplies the outer form; Even uses the same parts
  with a ball of R - wall (an exact offset of the form), or the parts inset
  by the wall, sharp, while R is under the wall. A sampled check refuses an
  inner skin closer than a quarter of the wall to the outer one.
- **Through holes** are cut from the shell on the form. A setting whose
  holes collide or run off the side is held to the largest setting that
  takes them (a binary search, remembered per shape).
- **Subdivided shapes:** the printed shell is curved onto the parent
  solid's form; the skeleton's corners are projected onto it.
- **The fillet pass** (fallback, and mixed shapes): edge strips, corner
  caps and concave valley strips with saddle patches on the plain faces,
  openings unchanged. It looks different, and it throws on a few distorted
  dimpled shapes.

### 5.6 What it costs to keep

27 research sections, about 9,000 lines across the form, shell and edge
code, 1,008 tests, and sweeps of 3,470 designs before and after each
change. Most faults of the last dozen rounds were in the valley and pit
blends: creases, steps where a window ends, raised patches, forms standing
proud, and cost blow-ups.

## 6. The problems to solve

1. **Not soft enough.** Below 100 % the result is a rounded box: flat face
   interiors stay at every setting. The wish: sharp points become round
   bumps, valleys and angles become smooth transitions, an organic look.
2. **The radius runs out early** on lopsided shapes: one face near the
   centre caps R for the whole shape (a distorted cuboctahedron reaches a
   3.4 mm ball on a 100 mm part). Deeper dimples cap it lower.
3. **Inward folds are patched, not rolled.** The blends, windows, clusters
   and holding planes are where the bugs live.
4. **Fallbacks change the look abruptly**, and the fillet pass fails on a
   few shapes.
5. **The part shrinks** as Smooth grows (the form lies inside the solid),
   but sizes and limits still read the plain shape.
6. **Rounding is one absolute radius.** Small features are eaten (or
   clamped) while large ones barely change. The wish: a strength relative
   to each feature's size, so small and large faces change alike.
7. **Two overlapping controls** on two tabs, one in mm and one in %, which
   add on the form path.
8. **Openings carry constraints** (Straight sides, Through holds) that cost
   much complexity. The owner is willing to let openings warp with the
   geometry.

## 7. Proposed directions

**D1. Fillet as a strength.** Each edge gets r_e = f · size(e), with
size(e) the smaller of the two faces' sizes (inradius of the face polygon,
distance to its opening, or edge length: to be chosen). Opening lips as a
share of the border or wall. Open questions: corners where unequal radii
meet (variable-radius vertex blends), concave edges, and keeping strips off
the opening outlines.

**D2. Soften as a wrap: morphological opening, then closing.** Roll a ball
of radius r1 round the inside (today's form), then a ball of radius r2
round the outside. The closing fills every pit and valley with a true
round fillet, with no blends and no special cases for spiked, dimpled or
mixed shapes. As r2 grows it tends to the convex hull, so the part keeps
its size. Open questions: how to compute it within the time budget (exact
offsets of polyhedra, a sampled distance field, or along the centre rays,
since the shape is star-shaped), and what happens to openings in pits that
fill up.

**D3. Soften as a blur.** Low-pass the shape: the radial function r(d) on
the sphere (Gaussian or heat kernel, spherical harmonics truncated), the
signed distance field, or the mesh (Laplacian or Taubin fairing on a dense
remesh). Always smooth and always defined, so no fallback; it tends to a
ball. Faces dome and nothing stays flat; the part changes size.

**D4. Openings ride along.** Keep laying openings out on the plain faces
and carry them with the surface map, without special constraints. Measure
how much they stretch and whether they stay printable. Decide whether
Straight and Through sides remain available under softening.

**D5. New controls.** For example "Fillet %" (edges, relative to features)
and "Soften %" (organic, by wrap or blur), perhaps a "Keep size" choice,
replacing Smooth and Rounding. Old links must map onto them.

## 8. The plan as drafted

- **Phase 0:** a fixed test set (about ten shapes at three strengths,
  hollow with openings and closed), one script that measures smoothness
  (sharpest fold between neighbouring triangles), distance from the plain
  shape in and out, part size, smallest opening and its stretch, wall
  thickness, self-intersections and build time, and a page of renders. A
  plug-in point "radius and normal for each direction" so any candidate
  drops into the existing layout.
- **Phase 1, three parallel experiments:** A, proportional fillets (D1);
  B, wrap (D2); C, blur (D3). Each reports pictures, numbers and which of
  its assumptions held.
- **Phase 2:** the same bench over all three and today's build, side by
  side.
- **Phase 3:** a step back on the controls (D5): what users want to do,
  candidate control sets, how openings and Sides behave, naming, how other
  tools split these, and how old designs map.

