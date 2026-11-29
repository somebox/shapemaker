# Surface controls: problems, current approach and proposed direction

Status: written 2026-11-28 for an outside review of how ShapeMaker smooths
and rounds its shapes, before any of the proposed experiments start. The
full record of the current approach is
[smooth-and-rounding.md](smooth-and-rounding.md) (27 sections). Section 9
below is what the reviewers said and what we take from it.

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

## 9. Review

Sections 1 to 8, with the questions in
[surface-controls-review/prompt.md](surface-controls-review/prompt.md),
went to six models through OpenRouter on 2026-11-28: GPT 6.2 Sol, Gemini
4 Carbon, GLM 5.3, Grok 4.7, Kimi K3 and DeepSeek V4 Pro. Their answers are
kept whole in [surface-controls-review/](surface-controls-review/). The
six cost $0.91 together.

### 9.1 Where they agree

- **Soften the shape, not the shell (6 of 6).** Softening belongs on the
  solid after Spike and before the shell: openings, walls and rims are
  built on the softened surface, never moved onto it afterwards. Subdivide
  then only sets how many openings there are; it no longer feeds the
  smoothing.
- **One operator, no fallback (6 of 6).** The convex parts, blends,
  windows, clusters, holding planes, holds, refusals and the fillet pass
  all go. Acceptance is "no fallback path exists".
- **Keep the rays (5 of 6).** The solid is star-shaped, so the surface is
  one radius per direction from the centre, r(d). A surface given that way,
  with r > 0, cannot cross itself. Shared vertex indices keep it
  watertight, and openings laid out in angle cannot overlap. Gemini alone
  would build a 3D signed distance field instead, and warns that steep
  spike flanks are poorly served by rays.
- **No variable-radius corner blends (5 of 6).** Corners where edges of
  different radii meet are "a known swamp" (the Vida, Martin and Várady
  survey is cited twice). Either leave edge fillets to the field, or give
  each corner one radius (the smallest of its edges) and taper the edges
  into it.
- **Walls: neither Scaled nor a plain step along the ray (6 of 6).** A
  step w along the ray leaves a wall of only w·cos θ where the surface is
  steep to the ray. Four of the six would drop the Even/Scaled choice.
- **Sizes from the softened shape (5 of 6).** Readouts and slider limits
  should read the shape that is printed; most would rescale after
  softening so the part keeps its size.
- **Measure openings in final millimetres (6 of 6)**, and widen the
  border, shrink the hole or close the face, with a status line, where a
  strut or opening falls under the printable minimum.
- **Through, and mostly Straight, do not survive softening (5 of 6).**
  Prism cutters are what make Smooth hold back today. Three would drop
  Through, two would keep it only as a separate feature that may fail.
- **Version the URL (5 of 6).** Old links map to new controls
  approximately; byte-identical old STLs are not promised.
- **Our plan (5 of 6):** not three parallel tracks. Settle the
  representation first, try the wrap only as a quick picture, and decide
  the controls and old-link mapping early.

### 9.2 Where they disagree

- **The operator for Soften.** Four (GPT, GLM, Grok, DeepSeek): diffuse
  the radius r(d), a heat kernel on the sphere. Gemini: a Gaussian blur of
  a 3D signed distance field. Kimi: our wrap (opening, then closing) on a
  sampled distance field, with blur only a comparison. The four against
  the wrap say an opening and closing leaves flat faces and curvature
  jumps where ball meets plane, so it reads "mechanical", not organic.
- **Grids.** GLM and Grok say a voxel grid fine enough for small radii
  does not fit (512³); Gemini and Kimi say 128³ to 256³ is enough once
  the field is blurred. Both can be right: openings never go into the
  field, but the low end of Soften needs fine detail.
- **Uniform or feature-relative softening.** DeepSeek would scale the
  blur by local feature size. Grok argues that fights the organic look:
  spike tips have the smallest features, so they would stay sharp.
- **What becomes of edge fillets (D1).** Fold them into the field as a
  varying radius (Kimi, DeepSeek); a closed-form fillet per concave edge
  (GLM); only a lip or strut roundover, as a share of wall and strut
  (Gemini, Grok); or later, after walls and openings work (GPT).

### 9.3 Candidates to adapt the plan

The points worth taking, best first. Each names who raised it.

1. **One representation: the radius field r(d) and its gradient.** One
   module computes the exact r(d) of the skeleton after Spike and its
   surface gradient ∇r; Soften, walls, openings, sizes and checks all read
   it. The plug-in point of Phase 0 becomes "r and ∇r per direction" (GLM,
   Grok, DeepSeek, GPT).
2. **Soften = one implicit heat step on r with positive weights.**
   Solve (M − tK) r = M r₀ on the skeleton refined to edges of about 3 mm
   (about 12,000 vertices), with K a graph Laplacian using 3D edge lengths
   and no negative weights. Positive weights give a maximum principle:
   the result stays between the lowest and highest radius of the input,
   so it stays star-shaped and a spike never overshoots. Soften 0 is the
   identity, so there is no jump. The 3D edge lengths keep it close to
   millimetre-uniform, where a pure angular blur rounds tips faster than
   deep pits (Grok; GPT and GLM by kernel; GLM would blur ln r).
3. **Walls on the same rays, compensated for slope.** Along a ray, the
   step that gives a wall w measured square to the surface is
   δ = w · √(1 + |∇r|² / r²), which is w / cos θ. The inner skin keeps
   the outer skin's rays, so rims stay ruled between matching points.
   Then measure the wall as the distance between triangles of the two
   skins (a bounding-volume tree, since sampled vertices miss the closest
   pairs) and correct once where it falls short (GLM and Grok give the
   same formula; GPT the measurement).
4. **Rescale after softening.** Uniform scale so the softened part keeps
   its largest radius (or its volume: to be tried); sizes and slider
   limits read the result (Grok, Gemini, Kimi, GPT).
5. **Openings in angle, checked in millimetres.** Lay out as today, map,
   measure stretch, smallest opening and smallest strut; widen that face's
   border or close it, with a status line (GLM, Grok, Kimi, GPT).
6. **A test bench with kill lines.** Add our own convex rolling-ball form
   as a gold standard for accuracy; round to float32 before validating;
   count folds at two mesh densities so a coarse mesh is not mistaken for
   a crease; a ray crossing count. Kill Soften if faces are still flat at
   50 %, if a spike overshoots, or if p95 build time is over 0.5 s (Kimi,
   GPT, Grok, GLM).
7. **Edge fillets by setback, one radius per corner.** Where edges are
   rounded crisply (Soften 0), set how far the fillet reaches onto each
   face as a share of that face's usable width, and convert by the
   dihedral angle: r = f · b · tan(ω/2), so the setback never overruns the
   face. Each corner takes the smallest radius of its edges and the edges
   taper to it. A lip roundover as a share of the smaller of wall and
   strut covers the rims (GPT, Gemini, Grok, GLM).
8. **Decide the controls and URL version first.** For example: Soften %,
   Lip %, Wall mm, Border, Size, perhaps Keep size; no Smooth, Rounding,
   Inner wall or Sides. Old links get an approximate mapping under a new
   URL version (GPT, GLM, Grok, Kimi).
9. **A deletion milestone.** Once the new path passes a 20-design slice and
   then the full sweeps, remove the form code and the fillet pass (Kimi,
   Grok, GLM).

### 9.4 Not taken, or not yet

- **A 3D signed distance field as the main representation** (Gemini). It
  gives exact offsets and handles overhangs, but loses the
  one-radius-per-direction guarantees, and the low end of Soften needs
  fine grids. Kept as the alternative if the radius field fails on steep
  spikes.
- **The wrap as the main operator** (Kimi). Kept as a half-day picture on
  the same bench, to see whether its flat faces read as organic.
- **Feature-relative Soften** (DeepSeek). Tried as a side render only, as
  Grok suggests; expected to leave tips sharp.
- **Dropping Straight and Through outright.** A product decision. Under
  Soften they cannot hold; at Soften 0 they could stay.

### 9.5 The plan, revised (proposed)

1. **Decide with the owner:** the control set and URL versioning, what
   Straight and Through do under Soften, and whether the part keeps its
   size. Done on 2026-11-29: see 9.6.
2. **One prototype:** the radius field, the heat step and the bench, with
   the kill lines of 9.3.6. A wrap picture and a 3D-field picture beside
   it.
3. **Walls and openings on the field** (9.3.3 to 9.3.5).
4. **Lip roundover, then setback fillets** at Soften 0 if still wanted.
5. **A 20-design slice, the full sweeps, then the deletion milestone.**

### 9.6 Decided (2026-11-29)

The owner took the four recommendations below. They bind the prototype
and the work after it. [SPEC.md](../SPEC.md) changes only as each piece
ships.

The control set:

| Tab | Control | Under the new engine |
|---|---|---|
| Shape | Size | The widest extent of the part as printed (decision 3) |
| Shape | Smooth, 0 to 100 % | Same name, key (`soften`) and range. Softens the solid after Spike, before the shell is built; openings are laid out on the softened solid and warp with it. Nothing is held back or refused |
| Build | Round, 0 to 100 % | Replaces Rounding (mm). On edges, how far the rounding reaches onto each face as a share of that face (r = f · b · tan(ω/2), 9.3.7), with one radius per corner, the smallest of its edges. On rims, a share of a full half-round across the smaller of wall and strut. 0 is sharp, 100 as round as each feature allows. Print only, as Rounding is today |
| Build | Wall, mm | Measured square to the surface: the slope-compensated step along the ray, then measured and corrected once (9.3.3) |
| Build | Sides | Tapered, Straight, Through; Straight and Through only at Smooth 0 (decision 2) |
| Build | Shell, Break out, Quality | Unchanged |
| Openings | Faces, Outline, Border %, Fillet mm | Unchanged |

Removed: Rounding (mm) and Inner wall (Even or Scaled). Cut and Fold
sheets follow Smooth only through Subdivide, as today. The edge control is
named Round, not Fillet, because the Openings tab already has a Fillet
(the corner radius of polygon openings).

1. **Round is one control** for edges and rims, each relative to its own
   feature, in line with the owner's wish that small and large features
   change by the same share. Splitting it into Edges and Lip later is one
   more state key. Not taken for now: two controls.
2. **Straight and Through sides only at Smooth 0.** Above 0 they are inert
   and holes follow the rays, as Tapered. Smooth is never held back for
   holes again. Break out stays with Through. Not taken: dropping both, or
   Through under Smooth as a cut that may fail with a status line.
3. **Size is the widest extent of the printed part.** After softening the
   solid is scaled uniformly so that its largest radius is half of Size;
   readouts and slider limits read the printed part. Accepted: at high
   Smooth a spiked shape's body grows as its tips pull in. Not taken:
   keeping the volume, or letting the part shrink as it does today.
4. **Old links convert approximately under a new version.** Link hashes go
   to `v2.` (`src/hashcodec.js` reads only `v1.` today) and project files
   to format 2 (`src/project-format.js` already has a migration ladder). A
   version 1 design opens with a one-time note. Smooth keeps its number and
   takes the new look; Rounding in mm becomes the Round share that gives
   about the same radius on that shape's median edge; Scaled walls take the
   one wall rule; Straight or Through with Smooth above 0 become Tapered.
   Old STLs are not reproduced exactly. The example projects in
   [docs/examples](../examples/) migrate with the rest. Not taken: keeping
   the current engine for version 1 links, which would block the deletion
   milestone (9.3.9).
