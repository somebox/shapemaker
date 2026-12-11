# Surface controls: problems, current approach and proposed direction

Status: written 2026-11-28 for an outside review of how ShapeMaker smooths
and rounds its shapes, before any of the proposed experiments start. The
full record of the current approach is
[smooth-and-rounding.md](smooth-and-rounding.md) (27 sections). Section 9
below is what the reviewers said and what we take from it. Section 10 is
the prototype of the radius field and its bench (2026-11-29); section 11
builds the printed shell's walls and openings on it, section 12 lays
that shell out on the field's own samples, section 13 holds its wall,
section 14 makes it fast enough, and section 15 runs the slice and the
sweeps on it (2026-12-04).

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
   it. Done on 2026-11-29: see section 10.
3. **Walls and openings on the field** (9.3.3 to 9.3.5). Done on
   2026-11-29, as a prototype behind an option: see section 11; its
   layout, its wall and its time in sections 12 to 14.
4. **Lip roundover, then setback fillets** at Soften 0 if still wanted.
5. **A 20-design slice, the full sweeps, then the deletion milestone.**
   The slice and the sweeps ran on 2026-12-04: see section 15. The
   deletion milestone waits on what 15.6 names.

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

## 10. Prototype: the radius field and the heat step

Status: 2026-11-29, step 2 of the plan in 9.5. Branch
`claude/smooth-field-bench`, on top of `claude/smooth-form-first`, local
only. Nothing in the app reads the new module: what ships is unchanged.

**In short.** The heat step on the radius field passes all three kill lines
of 9.3.6 on 20 shapes at Smooth 25, 50 and 100: no face stays flat at 50 %,
nothing overshoots, and the p95 build time is 53 to 106 ms against a limit of
500. One part of 9.3.2 does not hold up. A Laplacian taken on the solid's own
surface leaves creases along the old edges that finer sampling does not
remove. A Laplacian taken on the sphere of directions, with the solid's area
as the mass, leaves none. Four implicit steps instead of one turn spike tips
into round bumps at 50 %. Recommended: keep the heat step with those two
changes (10.4, 10.9).

### 10.1 What was built

- **`src/solid/field.js`.** It takes the skeleton after Spike, in mm.
  - **Samples.** Each face is fanned from its area centroid (earcut for a
    face that is not convex). The longest edge of the whole mesh is halved
    until none is longer than 3 mm; that edge is the longest of both
    triangles beside it, so the mesh stays conforming. Then edges inside
    each face are flipped to Delaunay. Every sample lies on the solid, and
    the solid's corners are samples. At Size 100 this gives 3,074 to 19,202
    samples, median 9,124: fewer than the 12,000 the review expected,
    because halving leaves edges between 1.5 and 3 mm.
  - **r and ∇r.** r0 = |p| at every sample, exact. ∇r on the unit sphere
    comes from the area-weighted vertex normal N: ∇r = r (d − N / (N·d)),
    with the slope |∇r| / r = tan θ. It is exact inside a face; on an edge
    it uses the mean normal.
  - **Smooth.** It solves (M + t·L) r = M r0, with M each sample's share of
    the surface area (mm²) and L cotangent weights clamped at zero. The time
    is t = (s · 0.45 · r̄)², with s the Smooth fraction and r̄ the mean
    radius over directions (Grok's figure in the review). The solver is
    conjugate gradients with a Jacobi preconditioner, to a relative residual
    of 10⁻¹². Smooth 0 skips the solve and returns r0 itself.
  - **Two Laplacians** (10.4): `surface`, cotangents on the solid's
    triangles as 9.3.2 proposes, and `sphere`, cotangents of the directions
    on a Delaunay triangulation of their own. The printed triangles are the
    solid's in both.
  - **Steps.** The same time can be taken in N equal implicit steps, each
    from the last. Every step is still a weighted mean. The module's
    defaults are the setup recommended in 10.9: the sphere Laplacian in
    four steps.
  - **Jitter.** Samples closer than 1 % of the sample length (0.03 mm)
    share one unknown in the solve. Jitter splits some corners into pairs
    0.001 mm apart. The slivers beside them stopped the solver at its cap of
    5,000 iterations on the jittered cuboctahedron; merged, it takes 254.
  - **Rescale** (decision 3): a uniform scale so that the largest radius is
    half of Size.
  - **Checks** (`fieldChecks`): closed and consistently wound, and
    star-shaped, in double precision and in float32.
- **`scripts/field-bench.mjs`** and `scripts/lib/field-bench.mjs`: the
  bench (10.2). `node scripts/field-bench.mjs` runs both Laplacians in one
  step; `--metric=sphere --steps=4` runs the recommended setup. Both
  Laplacians together take about 70 s on an Apple M5 Ultra with Node 26.
  Results go to `test/out/field-bench/` (not kept in git).
- **`scripts/field-pictures.mjs`**: the pictures in 10.7.
- **`test/field.test.js`**: eight tests of the invariants above (0.25 s).

### 10.2 The bench

Twenty shapes at Size 100, each at Smooth 25, 50 and 100:

| Kind | Shapes |
|---|---|
| Convex (8) | cube, tetrahedron, dodecahedron, icosidodecahedron, rhombicosidodecahedron, cuboctahedron with jitter 0.35, globe, random hull |
| Spiked (5) | stella octangula (octahedron at its first stellation), icosahedron Spike 2, dodecahedron Spike 1.4, icosahedron truncated 33 % with Spike 1.3, dodecahedron with jitter 0.3 and Spike 1.4 |
| Dimpled (3) | cube Spike 0.35, icosidodecahedron Spike 0.6, dodecahedron Spike 0.55 |
| Mixed (2) | cuboctahedron Spike 0.76 (squares spiked, triangles dimpled), random hull Spike 0.85 |
| Subdivided (2) | icosahedron Subdivide 1, cube with Spike 1.2 and Subdivide 1 |

The measures:

- **Overshoot.** Before the rescale, r must stay between the least and
  greatest r0. Separately, every tip (a corner of the solid higher than all
  samples next to it) must not rise.
- **Closed and star-shaped.** Every edge is used once each way, with Euler
  characteristic 2. Every triangle's cone from the centre is positive, and
  the cones cover the sphere once. Both are checked in double precision and
  after rounding to float32, alongside the self-intersection scan of
  `src/geom/crossings.js`.
- **Flat.** A triangle counts as flat where the surface turns by less than
  1/1000 rad per mm towards each of its neighbours: a radius over 1 m, or a
  sag under 0.1 mm across 30 mm. A face is still flat when over a quarter of
  its area is flat.
- **Folds.** The sharpest turn between neighbouring triangles, at 3 mm and
  at 1.5 mm samples. On a smooth surface it roughly halves when the samples
  halve; on a crease it does not. A run counts as a crease when its fold is
  over 10° and keeps more than 85 % of its angle at the finer samples.
- **Time.** Field (samples and Laplacian), solve and rescale: the median of
  5 runs after a warm-up, then the p95 over the 60 runs.
- **Today's form.** On convex shapes, the exact rolling-ball form K_R ⊕ B_R
  with R as `smoothShaper` sets it (the gold standard). On spiked and
  dimpled shapes, the outer form `smoothShaper` makes. Both are sampled on
  the field's own directions and scaled to the same Size. Mixed shapes have
  no form: they take the fillet pass.

### 10.3 Kill lines

| Line (9.3.6) | Surface Laplacian, 1 step (as 9.3.2) | Sphere Laplacian, 1 step | Sphere Laplacian, 4 steps |
|---|---|---|---|
| Faces still flat at 50 % | **Pass**: no face on any shape; the flattest face at any setting is 2 % flat | **Pass** (1 %) | **Pass** (1 %) |
| A spike overshoots | **Pass**: no run leaves the solid's range of radii, and no spike tip rises | **Pass** | **Pass** |
| p95 build time under 0.5 s | **Pass**: 53 ms (median 26, max 62) | **Pass**: 70 ms (median 32, max 74) | **Pass**: 106 ms (median 46, max 117) |
| *Creases left (not a kill line)* | 23 of 60 runs | 0 | 0 |
| *Closed, star-shaped, no crossings, double and float32* | 60 of 60 | 60 of 60 | 60 of 60 |

- **Mixed shapes.** Seven corners on the two mixed shapes are peaks only at
  the sample spacing and do rise. They are the six square pyramids of the
  mixed cuboctahedron, 2.6 mm high in a hollow whose rim is 12 mm higher
  (38.0 → 38.4 mm at 25 %, 41.0 mm at 100 %), and one apex of the random
  mixed hull. They rise because the hollow they sit in fills. They stay
  inside the solid's range, and they are not the needle that negative
  weights make, which is what this kill line is about.
- **Solver.** Every solve converged. The most iterations were 427 for one
  step and 906 for four, at 3 mm.
- **Smooth 0** returns every sample unmoved, and Subdivide does not reach
  the field: the subdivided shapes match their parents at the parents'
  corners to 10⁻¹³ mm.

### 10.4 The surface Laplacian leaves creases

The fold at the sharpest place at Smooth 25, one step, as the samples
shrink from 3 to 1.5 to 0.75 mm:

| Shape | Surface Laplacian | Sphere Laplacian |
|---|---|---|
| Cube | 39° / 31° / 27° | 19° / 10° / 5° |
| Cube, dimpled | 88° / 74° / 66° | 37° / 27° / 18° |
| Icosahedron, Spike 2 | 102° / 100° / 99° | 64° / 47° / 31° |
| Dodecahedron, jitter, Spike 1.4 | 26° / 22° / 20° | 14° / 7° / 4° |

![Close-ups at 0.75 mm samples, one step. Columns: surface Laplacian at 25 %, sphere Laplacian at 25 %, surface at 50 %, sphere at 50 %. Rows: a cube's corner, a tip of the icosahedron with Spike 2, a corner of the dimpled cube.](images/field-creases.png)

On the surface Laplacian, the cube's folds sit on its edges 4 to 16 mm from
the corners. At the middle of an edge the profile converges (a 2.3 mm
radius at 25 %); near the corners it does not.

**Why.** The heat step takes a mean of r over the solid's own surface, in
that surface's millimetres. The result is then drawn along the rays. Seen
from the centre, the surface bends at every edge: a millimetre across an
edge covers a different angle on each of its two faces. The only exception
is where the edge is seen square-on, as at the middle of a regular solid's
edge. So wherever r changes along an edge (towards a corner, up a spike), a
function that is smooth on the solid's surface has a kink as a function of
direction, and the softened surface keeps a crease there.

The sphere Laplacian measures the same diffusion in the directions' own
geometry, which has no edges. The mass, the area each sample stands for,
keeps the length scale in millimetres. A jump in the mass leaves no crease,
because it only weights the samples. Seen from the centre, many of the
solid's triangles are obtuse, so the sphere Laplacian gets its own Delaunay
triangulation, made by flips on the unit sphere. With it no weight needs
clamping (28 of 36,000 on the globe), and the maximum principle holds as
before. Away from the edges the two Laplacians give nearly the same shape:
the share of its height a tip keeps differs by at most 6.4 points between
them. That largest gap is the icosahedron with Spike 2 at 50 %, which keeps
82.5 % on the surface Laplacian and 76.1 % on the sphere Laplacian.

### 10.5 One step or four

One implicit step is a resolvent, not the heat kernel: it leaves the
curvature peaked along each old edge and at each tip. On the cube at
Smooth 25 (sphere Laplacian), the middle of an edge has a radius of
2.8 to 3.1 mm in one step. In 2 steps it is 4.2 mm, in 4 steps 4.9 mm and
in 8 steps 5.3 mm. Today's rolling ball has 7.2 mm. Each figure holds at 3,
1.5 and 0.75 mm samples. In one step the spike tips stay pointed at 50 %;
in four they are round bumps. Four steps cost twice the solve time (p95
106 ms in all) and make Smooth 100 rounder: r max / r min at 100 ranges
from 1.00 to 1.35, against 1.00 to 1.51 in one step.

![Columns: one step at 25 %, four steps at 25 %, one step at 50 %, four steps at 50 % (sphere Laplacian). Rows: stella octangula, icosahedron with Spike 2, cube.](images/field-steps.png)

### 10.6 Against today's form

At Smooth 50, sphere Laplacian, four steps (3 mm samples):

| Shape | Samples | Field + solve (ms) | Fold, 3 / 1.5 mm | Flat area: today / field | Tips keep | Rescale | Today vs field, RMS (mm) |
|---|---|---|---|---|---|---|---|
| Cube | 6,146 | 14 + 12 | 7° / 3° | 28 % / 0 % | 82 % | 1.22 | 1.3 |
| Tetrahedron | 3,074 | 6 + 5 | 35° / 22° | 26 % / 0 % | 80 % | 1.26 | 2.8 |
| Dodecahedron | 11,522 | 28 + 24 | 3° / 1° | 25 % / 0 % | 89 % | 1.12 | 1.9 |
| Icosidodecahedron | 11,522 | 30 + 36 | 2° / 1° | 22 % / 0 % | 93 % | 1.08 | 1.6 |
| Rhombicosidodecahedron | 7,682 | 18 + 21 | 3° / 1° | 13 % / 0 % | 97 % | 1.04 | 0.8 |
| Cuboctahedron, jitter | 11,662 | 31 + 56 | 5° / 2° | 27 % / 0 % | 86 % | 1.16 | 1.7 |
| Globe | 12,146 | 31 + 45 | 2° / 1° | 12 % / 0 % | 99 % | 1.01 | 0.2 |
| Random hull | 9,124 | 21 + 35 | 5° / 2° | 28 % / 0 % | 94 % | 1.07 | 2.9 |
| Stella octangula | 4,610 | 10 + 8 | 20° / 11° | 0 % / 0 % | 77 % | 1.30 | 1.8 |
| Icosahedron, Spike 2 | 11,522 | 32 + 36 | 30° / 17° | 0 % / 0 % | 73 % | 1.37 | 1.7 |
| Dodecahedron, Spike 1.4 | 7,682 | 19 + 11 | 4° / 2° | 0 % / 0 % | 81 % | 1.23 | 2.2 |
| Truncated icosahedron, Spike 1.3 | 8,642 | 18 + 25 | 3° / 2° | 0 % / 0 % | 84 % | 1.19 | 1.7 |
| Cube, dimpled | 6,146 | 15 + 12 | 20° / 11° | 7 % / 0 % | 81 % | 1.23 | 1.8 |
| Icosidodecahedron, dimpled | 19,202 | 60 + 47 | 9° / 5° | 0 % / 0 % | 86 % | 1.17 | 2.3 |
| Dodecahedron, dimpled | 11,522 | 29 + 23 | 6° / 3° | 0 % / 0 % | 84 % | 1.19 | 1.3 |
| Cuboctahedron, mixed | 10,754 | 26 + 30 | 3° / 2° | fillet pass / 0 % | 86 % | 1.16 | – |
| Random hull, mixed | 9,422 | 22 + 37 | 9° / 4° | fillet pass / 0 % | 93 % | 1.08 | – |
| Icosahedron, Subdivide 1 | 10,242 | 26 + 16 | 2° / 1° | 16 % / 0 % | 87 % | 1.15 | 2.3 |
| Cube, Spike 1.2, Subdivide 1 | 6,146 | 13 + 13 | 4° / 2° | 9 % / 0 % | 83 % | 1.20 | 1.9 |
| Dodecahedron, jitter, Spike 1.4 | 7,682 | 19 + 16 | 4° / 2° | 0 % / 0 % | 81 % | 1.23 | 2.2 |

"Tips keep" is the largest radius after softening as a share of the
solid's; the rescale is the factor that brings it back to Size.

- **Today keeps flat faces.** At 50 %, 12 to 28 % of every convex shape's
  area is flat; the field has none.
- **Distance from the gold standard** (convex shapes, both at Size): an RMS
  of 0.3 to 1.6 mm at 25 % and 0.2 to 2.9 mm at 50 %, and up to 6.7 mm at
  one point (the random hull at 50 %).
- **The same number is not the same amount.** The field setting closest to
  today's form varies by shape. Today's 25 % is closest to the field's 20 %
  on the cube, 12.5 % on the dodecahedron and 5 % on the random hull.
  Today's 50 % is closest to 42.5 %, 27.5 % and 12.5 % on those shapes, and
  to 65 % on the tetrahedron. Today's radius is a share of the nearest
  face's distance; the field's length scale is a share of the mean radius.
  Old links will look different, as decision 4 accepts.
- **Smooth 100 is not a ball.** Today's form at 100 % on a convex shape is
  the inscribed ball.
  The field at 100 % keeps some of the shape: r max / r min is 1.04 on the
  cube and 1.35 on the tetrahedron (four steps).

### 10.7 Pictures

![Columns: the plain solid, then today at 25 %, the field at 25 %, today at 50 %, the field at 50 %, today at 100 %, the field at 100 %. Rows: cube, icosidodecahedron, jittered cuboctahedron, stella octangula, icosahedron with Spike 2, truncated icosahedron with Spike 1.3, dimpled icosidodecahedron, mixed cuboctahedron.](images/field-vs-today.png)

Today's pictures are `compile()` itself, closed and without openings: the
fillet pass on the mixed cuboctahedron (last row), and the form path
everywhere else. The field is the sphere Laplacian in four steps. Every
part is shown at Size 100, today's too, though today's shrinks in fact.

![Columns: the plain solid, today at 50 %, the field at 50 %, a wrap (opening, then closing, by a ball of radius σ), a Gaussian blur of the 3D signed distance field (standard deviation σ). σ is the field's length scale at 50 %: 7.9 mm on the cube, 6.3 mm on the icosahedron with Spike 2, 9.0 mm on the dimpled icosidodecahedron. Grid 176³, voxels of 0.78 to 0.84 mm.](images/field-wrap-blur.png)

- **The wrap** keeps the cube's faces flat with rolled edges: today's look,
  rolled a little wider. It turns spike tips into balls on necks and fills
  the valleys; the dimpled solid becomes lumpy.
- **The distance-field blur** at the same length eats thin features first:
  the spikes are nearly gone and the cube is a pillow. Its strength would
  need its own scale.
- Both are read back along the field's rays (the outermost crossing), so
  any overhang they make does not show. Each takes seconds a shape on this
  grid, against the field's 10 to 120 ms. Neither gives the look the owner
  asked for better than the field does.

### 10.8 Other findings

- **3 mm is too coarse near softened tips.** At Smooth 25, the
  icosahedron with Spike 2 folds 50° between neighbouring triangles at its
  tips at 3 mm and 35° at 1.5 mm (four steps). That is a coarse mesh, not a
  crease, but a print would show the facets. The samples need refining
  where the softened surface turns sharply, for example over 10° between
  neighbours, with the solve repeated on the finer mesh. The maximum
  principle holds on any mesh.
- **The part grows as spikes come in.** At Smooth 100 a spike keeps 64 %
  of its height (four steps), so the rescale grows the body by up to 1.56,
  as decision 3 accepted.
- **Steep flanks.** The plain icosahedron with Spike 2 has flanks at 75° to
  the ray (tan θ 3.73), so the slope-compensated wall step of 9.3.3 there is
  3.9 times the wall. After Smooth 25 the steepest is tan θ 2.10, a step of
  2.3 times the wall.
- **Half of the time is the field.** Sampling and the Laplacian (p95 34 ms)
  do not depend on Smooth, so the app can keep them while the slider moves
  and only solve again (p95 66 ms in four steps).
- **Today's fillet pass** on the mixed cuboctahedron shows flat patches and
  notches at 50 and 100 % (last row of the first picture). It is out of
  scope here, and it goes when the new engine replaces it.

### 10.9 Verdict and next step

- **Keep the heat step.** None of the kill lines of 9.3.6 fires, with
  either Laplacian.
- **Change 9.3.2 in two ways.** Take the Laplacian on the sphere of
  directions, with the solid's area as the mass, instead of on the solid's
  own surface: the surface version leaves creases (10.4). Take the time in
  four implicit steps instead of one: tips and edges come out round (10.5).
- **Before step 3, with the owner:** look at the pictures and set the
  strength. That covers the span (0.45 of the mean radius at 100 %),
  whether Smooth 100 should reach a ball, and how the slider maps to time.
  The code needs no change for any of these.
- **Step 3 (walls and openings on the field)** needs three things the
  prototype does not have yet. First, r and ∇r at any direction: find the
  sample triangle a ray passes through and interpolate. Second, refinement
  near softened tips (10.8). Third, the field build kept per shape while
  Smooth moves.

Not done here, as scoped: walls, openings, Round, the UI, link version 2,
and removing today's form code.

## 11. Walls and openings on the field

Status: 2026-11-29, step 3 of the plan in 9.5. Same branch,
`claude/smooth-field-bench`, local only. The printed shell is built on the
field only when a caller asks for it (`smoothEngine: "field"`, not a state
key): the app, links and project files are unchanged.

**In short.** The shell is laid out as today and moved along its rays onto
the field instead of today's form. All 160 builds of the bench (20 shapes at
Smooth 10, 25, 50 and 100, with and without openings) are closed, with no
crossings in double precision or after rounding to float32, and the size is
as decision 3 asks. No wall is under the 1.4 mm asked for at the field's
samples. On the mesh the thinnest is 1.29 mm, between samples on a sharp
shape at low Smooth (11.4). Over all builds, moving Smooth costs 78 ms
(median) and 428 ms (p95) on Normal, under the 0.5 s of 9.3.6, against
29 and 156 ms for today's form. It is over 0.5 s at Smooth 10 and 25 on the
two heaviest shapes (11.7). Openings warp with the surface as today's do, and
their borders are now measured in millimetres where the field puts them.
Widening the ones that come out too thin (9.3.5) would close half the faces
of the dimpled icosidodecahedron, so the owner chose to measure only
(11.5). The field's surface is smooth, and the streaks seen close up come
from the shell's layout, which today's form shares (11.6).

### 11.1 What was built

- **`src/solid/fieldshaper.js`.** The surface the shell is moved onto, with
  the interface of `smoothShaper` in form.js, so the shell's layout, rims
  and checks stay as they are.
  - **Outer skin** (`fieldSkins`). The field at the Smooth asked for, in
    four steps on the sphere Laplacian (10.9), with finer samples where the
    softened surface still turns by more than 10° between neighbouring
    triangles: each round halves the edge length there, graded back at
    0.5 mm per mm, and solves again. Rounds by Quality: none on Draft (3 mm),
    one on Normal (1.5 mm), two on Fine (0.75 mm), and no further round
    once the field has 50,000 samples. A shape whose surface would take
    more than that at 3 mm (a dimpled icosidodecahedron from about 130 mm
    across, a plain icosahedron from about 210) starts from a longer
    edge (`fieldEdgeMm`): the count grows with the square of Size, and at
    1000 mm the dimpled icosidodecahedron took 1.47 million samples (53 s,
    2.7 GB) before the limit was looked at; now 35,000 (0.6 s). Then the
    uniform scale of decision 3.
  - **Between samples** (`radialSkin`). A ray is found on the sphere's
    Delaunay triangles by walking from the last one (a cube map gives first
    guesses). There, G = |q| / r is interpolated by Clough–Tocher on the
    flat triangle of directions (q is where the ray meets it), from each
    sample's value and its gradient N / (N · X). The result is smooth (C1)
    across every edge, and a plane stays exactly a plane (to 10⁻¹³ mm on a
    cube's face). A first version that blended the samples' tangent planes
    (Phong tessellation along the ray) left small kinks along every edge of
    the samples.
  - **Inner skin** (`fieldWall`). On the same rays: r − w / cos θ, with cos θ
    no less than 0.15. Then every sample of it is measured against the
    outer skin's triangles (the nearest place, searched over neighbouring
    triangles) and moved along its ray to 0.5 % over the wall, twice; a
    sample left under the wall or more than 1 % over it moves, the others
    stay. Under a spike's tip the inner skin comes down further, as it must:
    the tip is solid there (11.4).
  - **Kept between builds:** per shape the unrefined field, which does not
    depend on Smooth (it is half of the field's time, 10.8); per Smooth the
    skins of the last six; per Smooth the inner skins of the last three
    walls.
  - **As a shaper:** samples along edges and rings across bands by how far
    the skin's normal turns (form.js's rules for spiked forms), each quad
    split along the diagonal nearer the skin, every vertex moved along its
    ray, and rim roundovers (Rounding, mm) placed by depth between the skins.
- **`src/solid/shell.js`.** `smoothEngine: "field"` picks the field. Above
  Smooth 0 every side is Tapered (decision 2) and the wall has one rule
  (Even and Scaled give way to it); at Smooth 0 the shell is today's,
  byte for byte. Each face's border is measured where the field puts it
  and reported as printed (11.5). Asked to (`fieldBorderRule: "widen"`),
  the shell widens borders that come out too thin, as 9.3.5 proposed; by
  default it only measures them. A face whose opening would come out under
  0.2 mm stays closed either way.
- **`src/pipeline.js`** passes `smoothEngine` and `fieldBorderRule` to the
  shell. **`src/solid/field.js`** takes a finer edge length by place and
  keeps its sphere triangulation.
- **`scripts/shell-bench.mjs`** and `scripts/lib/shell-bench.mjs`: the bench
  (11.2). **`scripts/shell-pictures.mjs`**: the pictures. The PNG sheet
  helpers moved from `field-pictures.mjs` into `scripts/lib/render3d.mjs`.
- **`test/fieldshaper.test.js`**: eleven tests (1.4 s).

### 11.2 The bench

The 20 shapes of 10.2 at Smooth 10, 25, 50 and 100, hollow (Wall 1.4 mm,
Border 36 %, Tapered sides, Normal), each with its openings and closed:
160 builds through compile's pipeline, on the field and on today's form.
Everything is measured on the finished mesh:

- **Closed** (the shell asserts it), **crossings** in double precision and
  after rounding to float32 (`src/geom/crossings.js`), and the largest
  radius against Size / 2.
- **The wall**: from every vertex of each skin to the nearest triangle of
  the other, against 1.4 mm; and as the field measured it at its samples.
- **Openings**: how many stay open against the unsmoothed shell, the
  narrowest (across its own plane), and the thinnest border (from the
  outline to the face's outline on the outer skin), with the borders only
  measured (the default); then the same with the rule that widens them.
- **Folds** of the outer skin: the turn between neighbouring triangles,
  leaving out slivers under 0.01 mm wide as seen from the centre (11.8).
- **Time**: a cold build (nothing kept), and a build at a new Smooth on a
  shape whose field is kept, the median of three: what moving the slider
  costs.

### 11.3 Results at Smooth 50

On Normal, with openings, against today's form (11.2 for the measures):

| Shape | Samples | Slider / cold (ms) | Today (ms) | Wall on the mesh, least / median / most (mm) | Folds p99: field / today | Open (of plain) | Thinnest border: measure / widen / today (mm) |
|---|---|---|---|---|---|---|---|
| Cube | 6,146 | 25 / 41 | 7 | 1.39 / 1.42 / 1.53 | 7° / 5° | 6 (6) | 9.5 / 9.5 / 7.5 |
| Tetrahedron | 7,892 | 75 / 93 | 6 | 1.35 / 1.42 / 2.16 | 8° / 6° | 4 (4) | 7.0 / 7.0 / 5.0 |
| Dodecahedron | 11,522 | 52 / 89 | 9 | 1.40 / 1.41 / 1.42 | 5° / 6° | 12 (12) | 8.6 / 8.6 / 7.6 |
| Icosidodecahedron | 11,522 | 56 / 100 | 13 | 1.40 / 1.41 / 1.41 | 6° / 5° | 32 (32) | 3.3 / 3.3 / 3.1 |
| Rhombicosidodecahedron | 7,682 | 44 / 68 | 21 | 1.41 / 1.41 / 1.41 | 5° / 6° | 62 (62) | 2.4 / 2.4 / 2.4 |
| Cuboctahedron, jitter | 11,662 | 84 / 114 | 10 | 1.37 / 1.41 / 1.44 | 7° / 6° | 14 (14) | 5.6 / 5.6 / 4.8 |
| Globe | 12,146 | 143 / 181 | 63 | 1.40 / 1.41 / 1.41 | 13° / 12° | 288 (288) | 0.4 / 0.4 / 0.4 |
| Random hull | 9,124 | 62 / 83 | 19 | 1.34 / 1.41 / 1.51 | 17° / 14° | 44 (44) | 1.0 / 1.0 / 1.0 |
| Stella octangula | 8,306 | 78 / 93 | 23 | 1.38 / 1.41 / 1.92 | 8° / 12° | 24 (24) | 3.1 / 3.1 / 2.2 |
| Icosahedron, Spike 2 | 20,279 | 296 / 326 | 72 | 1.37 / 1.41 / 2.02 | 8° / 14° | 60 (60) | 2.1 / 2.5 / 1.4 |
| Dodecahedron, Spike 1.4 | 7,682 | 41 / 64 | 33 | 1.40 / 1.41 / 1.46 | 6° / 7° | 60 (60) | 3.0 / 3.0 / 2.4 |
| Truncated icosahedron, Spike 1.3 | 8,642 | 69 / 108 | 113 | 1.40 / 1.41 / 1.41 | 6° / 7° | 180 (180) | 1.7 / 1.7 / 1.4 |
| Cube, dimpled | 11,618 | 123 / 142 | 25 | 1.37 / 1.41 / 1.71 | 21° / 11° | 24 (24) | 1.7 / 2.6 / 1.1 |
| Icosidodecahedron, dimpled | 19,202 | 116 / 207 | 232 | 1.38 / 1.41 / 1.43 | 19° / 21° | 120 (120) | 0.7 / 2.6 / 0.6 |
| Dodecahedron, dimpled | 11,522 | 62 / 108 | 67 | 1.39 / 1.41 / 1.45 | 8° / 18° | 60 (60) | 1.9 / 2.6 / 1.4 |
| Cuboctahedron, mixed | 10,754 | 72 / 100 | 66 | 1.38 / 1.41 / 1.42 | 15° / fillet pass | 48 (48) | 1.7 / 1.8 / – |
| Random hull, mixed | 9,422 | 84 / 133 | 165 | 1.31 / 1.41 / 1.46 | 32° / fillet pass | 132 (132) | 0.3 / 0.5 / – |
| Icosahedron, Subdivide 1 | 10,242 | 50 / 92 | 21 | 1.40 / 1.41 / 1.42 | 6° / 7° | 80 (80) | 2.9 / 2.9 / 2.5 |
| Cube, Spike 1.2, Subdivide 1 | 6,146 | 41 / 67 | 34 | 1.38 / 1.41 / 1.46 | 7° / 8° | 96 (96) | 2.3 / 2.3 / 1.9 |
| Dodecahedron, jitter, Spike 1.4 | 7,682 | 42 / 74 | 38 | 1.40 / 1.41 / 1.46 | 6° / 7° | 60 (60) | 3.0 / 3.0 / 2.4 |

![Printed shells with their openings, every part at Size 100. Columns: today at 25 %, the field at 25 %, today at 50 %, the field at 50 %, today at 100 %, the field at 100 %. Rows: cube, icosidodecahedron, jittered cuboctahedron, stella octangula, icosahedron with Spike 2, truncated icosahedron with Spike 1.3, dimpled icosidodecahedron, mixed cuboctahedron, cube with Spike 1.2 and Subdivide 1. The field only measures its borders (11.5).](images/shell-vs-today.png)

Over all 160 builds:

| Check | Result |
|---|---|
| Built | 160 of 160; none refused, none falls back |
| Crossings, double / float32 | none / none |
| Largest radius | closed shells within 0.014 mm of Size / 2 (over it between samples); open shells up to 0.04 mm under, where the farthest place is an opening |
| Wall at the field's samples | 1.400 to 1.414 mm |
| Wall on the mesh | least 1.29 mm; 1st percentile at least 1.32; medians 1.40 to 1.43; most 4.13 (a spike's tip, solid) |
| Time on Normal, slider / cold | median 78 / 112 ms, p95 428 / 485 ms, most 770 / 839 ms |
| Today's form, cold | median 29 ms, p95 156 ms, most 269 ms |
| Folds p99, outer skin | median 10.1° against today's 8.7° (the 144 builds where both are measured); over all 160, 90th percentile 24°, most 51° |
| Triangles | median 40,800 (today's 53,200) |
| Faces closed | none when only measuring (the default); widening closes 60 of 120 on the dimpled icosidodecahedron at 25, 50 and 100 %, none elsewhere |


### 11.4 Walls

- **At the field's samples** every wall is 1.400 to 1.414 mm: the slope
  step w / cos θ, then the two rounds of measuring and moving. The step
  alone is exact on a plane. On the curved skins it is a few per cent off,
  and the first round puts nearly every sample right.
- **On the mesh** the medians are 1.40 to 1.43 mm, the 1st percentile is at
  least 1.32 mm (5 % under), and the least is 1.29 mm (8 % under), on the
  random mixed hull at 25 %, closed. There are two causes. Each skin's
  triangles cut inside its curve, so the outer skin's facets come nearer
  the inner skin by their sag, a few hundredths of a millimetre on Normal.
  Today's form has
  this too. And where the outer skin bends sharply between samples (low
  Smooth on a sharp shape), the two skins, each interpolated on its own,
  come nearer than they are at the samples. Measuring between the samples
  as well (at the middle of every triangle of the field) would close the
  gap. So would aiming a few per cent over.
- **Thicker under tips.** Where a softened tip is narrower than the wall,
  the inner skin comes down under it until the wall holds, and the tip is
  solid: 4.1 mm deep under the spiked icosahedron's tips at Smooth 10 and
  2.0 mm at 50. The cut-aways in 11.6 show it.

### 11.5 Openings and borders

Openings are laid out on the plain faces as today and ride along their
rays: they keep their place as seen from the centre and change size with
the surface. The border is measured where the field puts it, from every
point of the opening's outline to the face's outline on the outer skin,
and is what the shell reports. The existing note about borders under the
2.5 mm printing floor now reads those printed widths.

The part is scaled back to Size (decision 3), so on most shapes the borders
come out a little wider than today's. On spiked and dimpled faces they come
out narrower than unsmoothed, as today's do. The dimpled icosidodecahedron's
thinnest border goes from 2.3 mm unsmoothed to 0.7 mm at 50 % (today
0.6 mm). The spiked icosahedron's goes from 2.9 mm to 2.1 (today 1.4).

The widening rule of 9.3.5 was built as well (`fieldBorderRule: "widen"`).
Under it, a face whose border would be thinner than both its unsmoothed
width and the 2.5 mm floor gets a wider border, up to that, with a status
line. A face that then has no opening left stays closed. Across the bench
it widens 283 to 451 faces at each setting and closes 60: half of the
dimpled icosidodecahedron's, at 25, 50 and 100 %. On the random mixed
hull, whose unsmoothed borders are already 0.46 mm, it leaves openings
0.34 mm across where they were 2.5 mm. Under either rule a face whose
opening would come out under 0.2 mm wide stays closed.

![The two border rules. Columns: today at 25 %, the field measuring only (the default) at 25 %, the field widening at 25 %, then the same three at 50 %. Rows: dimpled icosidodecahedron, dimpled dodecahedron, icosahedron with Spike 2.](images/shell-borders.png)

Only measuring keeps the design as drawn, with openings that warp, as
today's do. Widening changes it wherever it acts, most of all on dimpled
shapes.

**Decided (2026-11-29): measure only.** The owner took the
recommendation: borders warp with the surface and are measured where they
are printed, and the existing note says where they fall under the 2.5 mm
floor. It is the default; widening stays available to buildShell but
nothing sets it. Not taken: widening to min(unsmoothed, 2.5 mm), as 9.3.5
proposed. A lower floor, tied to the wall, could still be added later.

### 11.6 Close up

![Close-ups, one feature per row: a tip of the icosahedron with Spike 2, a pit of the dimpled icosidodecahedron, a corner of the cube, a hollow of the mixed cuboctahedron, a tip of the truncated icosahedron with Spike 1.3. Columns: today at 25 %, the field at 25 % on Normal, the field at 25 % on Fine, the field at 50 %. Outer skin in the engine's colour, inner skin darker, rims lighter.](images/shell-closeups.png)

- **The rims are clean** on every shape: a straight wall along the rays
  between the two skins, the same width all round each opening.
- **The skins are smooth.** Spike tips come out as rounded points at 25 %
  and round bumps at 50 %; the cube's corner is one dome.
- **Streaks.** Under flat shading, faint thin lines run across some
  surfaces: at the peaks of the dimpled shape, and across faces with no
  opening (a closed shell, or a face too small for one). They are the
  shell's own triangles, not the field: the shell lays
  each flat face out as rings round its middle, joined along spokes to the
  points on its edges, and moves them onto the surface. Where the edges'
  samples crowd round a peak, the spokes fan into long slivers whose normals
  differ. Today's form shows the same, and more (first column). On Fine the
  field's samples and the shell's rings are finer, but the fans stay.

![Cuts through the centre that hold a feature, closed shells at 50 %. Columns: the whole cut (unsmoothed grey, today, the field), then close round the feature: today, the field, the field with its openings. Rows: cube, icosahedron with Spike 2, dimpled icosidodecahedron, mixed cuboctahedron. Every part at Size 100.](images/shell-sections.png)

![The field's shell at 25, 50 and 100 %, cut open beside a feature: a tip of the icosahedron with Spike 2, a pit of the dimpled icosidodecahedron, an opening of the cube.](images/shell-cutaways.png)

### 11.7 Time

- **Normal.** Moving Smooth on a shape whose field is kept takes 78 ms
  (median) and 428 ms (p95) over all 160 builds. By setting the p95 is
  746 ms at Smooth 10, 484 at 25, 279 at 50 and 145 at 100. A cold build
  adds the unrefined field, 15 to 65 ms.
- **Where it goes**, in the 14 builds over 250 ms (443 ms on average): the
  refined field and its solve 220 ms, the inner skin 106, setting up the
  skin 25, and the shell's own layout the rest, about 90. The two heaviest
  shapes, the dimpled icosidodecahedron and the spiked icosahedron, refine
  to 36,000 to 60,000 samples at Smooth 10 and 25.
- **Fine** refines to 0.75 mm: 1.6 s on the spiked icosahedron at 25 %
  (76,000 samples) and 0.9 s on the dimpled icosidodecahedron. It is for
  export, not for the slider.
- **Room to gain.** Building the field takes about 5 µs a sample, most of it
  in the hash maps of the Delaunay flips; flat arrays would cut that. The
  refined solve could start from the coarser field's answer. And at low
  Smooth, refinement runs along every edge, where little can be gained:
  the rounding there is narrower than the finer samples.

### 11.8 Other findings

- **Jitter splits corners into slivers, on every engine.** The jittered
  cuboctahedron's 12 corners each become two corners 0.001 to 0.09 mm
  apart, with faces between them a few thousandths of a millimetre wide.
  The shell lays slivers on those faces: 480 of the plain shell's 4,320
  triangles are under 0.001 mm high, and 2,332 of today's at 25 %. On a
  curved skin some of them stand up along the ray, so neighbouring normals
  differ by up to 180° though nothing crosses and no triangle faces inward.
  The folds above leave out every triangle under 0.01 mm wide as seen from
  the centre.
- **The same number is not the same amount** (10.6), and the sections show
  it: at 50 % the field has nearly filled the dimples of the icosidodecahedron,
  where today's form keeps a deep valley. Setting the strength (the span, and how the slider maps to it) is
  still open with the owner.
- **Mixed and subdivided shapes need nothing of their own.** The mixed
  shapes, which today take the fillet pass, build like any other. A
  subdivided shape is laid out on its sub-faces and moved onto its parent's
  field, as today onto its parent's form.
- **Straight and Through** turn Tapered above Smooth 0 (decision 2): a test
  checks that the three give the same shell there.

### 11.9 Verdict and next step

- **Walls and openings work on the field.** Every build is closed and free
  of crossings in double precision and in float32. The part is at Size, no
  wall is under the one asked for at the field's samples, and borders are
  measured where they are printed. On Normal the slider's p95 is under
  0.5 s, except at Smooth 10 and 25 on the two heaviest shapes.
- **Borders: measure only** (decided, 11.5).
- **Still open with the owner: the strength** (10.9 and 11.8). At 50 % the
  field nearly fills the dimples that today's form keeps.
- **Next: lay the outer skin out on the field's own triangles** (begun in
  section 12). That
  means the sphere's Delaunay triangles, refined where they need it, with
  the openings cut in as curves of directions. The inner skin would take
  the same directions and the rims would join the two. That drops the
  per-face rings and spokes under the field, and so the streaks and
  slivers (11.6, 11.8). It gives the wall check its triangles directly
  (11.4). And it needs no flat face to lay out on, which Tapered sides
  already do without.
- Then the time (11.7), and then step 4: the lip roundover and Round.

Not done here, as scoped: Round, the UI, link version 2, and removing
today's form code.

## 12. The shell laid out on the field's samples

Status: 2026-11-29, the next step 11.9 named. Same branch, local only,
behind the same option.

**In short.** The ring layout of section 11 fans into slivers round
each flat face's middle, which shows as streaks close up (11.6). Here each
face is triangulated from the field's own samples instead, Delaunay-shaped,
with points added where the skin turns. Over the 160 builds of the bench
the outer skin's fold p99 is 5.8° (median) against the ring layout's
10.7°, smaller in 142 of them; the streaks are gone, most of all on the
dimpled, mixed and random shapes (the random mixed hull: 7° against 51°).
Every build is closed with no crossings, and the walls come nearer the
1.4 mm asked for, but one. The costs: moving Smooth takes 97 ms (median)
and 555 ms (p95) against 82 and 423, so the p95 is over 0.5 s; and where
the field's samples are coarser than the skin's bends (the stella
octangula and the spiked icosahedron at Smooth 10 to 25) it does no better
than the rings, and on the closed stella at 10 % the flat triangles across
a sharp ridge leave a wall of 1.11 mm (12.4). It is the default under the
field engine; the ring layout remains for Rounding and widened borders.

### 12.1 What was built

- **`src/solid/fieldshell.js`.** Under the field engine, each face is
  triangulated from points spread as the field's samples are, instead of
  rings round its middle:
  - its outline: the corners and, on each edge, the field's own samples
    there, which both faces share. Where an edge is no edge of the field's
    solid (a seam of Subdivide), points as far apart as the samples nearby;
  - the opening's outline, laid out on the plain face as today (Border and
    Fillet as they are), with points no nearer together than a third of
    the sample spacing nearby (the fillets' arcs come finer, and would fan
    into slivers; a 4.5 mm arc in such chords sags under 0.01 mm) and no
    further apart than the spacing;
  - the field's samples inside the face, but those within 0.45 of the
    sample spacing of either outline, and one point for samples the field
    holds as one (Jitter's split corners).

  A constrained Delaunay triangulation in the face's plane joins them and
  cuts the opening out. Then, in up to two rounds on Normal (one on Draft,
  three on Fine), every edge over 0.05 mm long across which the outer
  skin's normal turns by more than the Quality step (7.5° on Normal) gets a
  point at its middle, and its faces are triangulated again: a point on a
  face's edge goes to both faces, one on an opening's outline into the
  outline. Every point
  moves along its ray onto the outer skin (a field sample takes its own
  radius, others are read between samples). The inner skin takes the same
  triangles on the same rays, and the rim joins the two outlines along
  the rays.
- Seen from the centre, a face's plane is the sphere seen through it, so
  the triangles keep their winding on both skins: each skin is star-shaped
  and crosses neither itself nor the other, as in 11.1.
- **`src/geom/cdt.js`**: the constrained Delaunay triangulation (points in
  one at a time with Lawson's flips, segments recovered by Sloan's flips,
  kept by parity), and `test/cdt.test.js`.
- **`src/solid/shell.js`** takes this layout under the field unless
  Rounding is on or borders are widened, which keep the ring layout of
  section 11 (`fieldLayout: "rings"` asks for it too).
- `test/fieldshell.test.js` (eight tests); the bench takes
  `--layout=samples|rings` and `--lean`.

### 12.2 Against the ring layout

The bench of 11.2 without the widening rule and today's form
(`--lean`), on each layout alone: 20 shapes at Smooth 10, 25, 50 and
100, with and without openings, Normal.

| Over 160 builds | Sample layout | Ring layout |
|---|---|---|
| Fold p99 of the outer skin: median / p95 / most | 5.8° / 17.5° / 37° | 10.7° / 38.3° / 50.6° |
| Builds with the smaller fold p99 | 142 | 18 |
| Wall on the mesh, least: median / worst | 1.398 / 1.105 mm | 1.385 / 1.291 mm |
| Triangles: median / p95 / most | 43,000 / 268,000 / 646,000 | 41,000 / 142,000 / 384,000 |
| Slider: median / p95 / most | 97 / 555 / 1,216 ms | 82 / 423 / 768 ms |
| Cold: median / p95 / most | 127 / 607 / 1,366 ms | 107 / 498 / 793 ms |
| Crossings, double / float32 | none | none |

By shape (with and without openings, all four settings):

| Shape | Fold p99, worst: samples / rings | Triangles, median: samples / rings | Slider, median: samples / rings | Wall least: samples / rings (mm) |
|---|---|---|---|---|
| Cube | 9° / 11° | 45k / 11k | 172 / 87 ms | 1.39 / 1.38 |
| Tetrahedron | 16° / 22° | 70k / 11k | 122 / 70 ms | 1.34 / 1.30 |
| Dodecahedron | 6° / 7° | 46k / 15k | 77 / 59 ms | 1.40 / 1.36 |
| Icosidodecahedron | 6° / 11° | 45k / 22k | 87 / 56 ms | 1.40 / 1.40 |
| Rhombicosidodecahedron | 6° / 10° | 30k / 34k | 52 / 46 ms | 1.40 / 1.39 |
| Cuboctahedron, jitter | 7° / 12° | 43k / 24k | 175 / 140 ms | 1.39 / 1.32 |
| Globe | 5° / 19° | 49k / 116k | 117 / 131 ms | 1.41 / 1.39 |
| Random hull | 6° / 27° | 36k / 32k | 93 / 83 ms | 1.38 / 1.30 |
| Stella octangula | 37° / 18° | 58k / 45k | 184 / 127 ms | 1.11 / 1.35 |
| Icosahedron, Spike 2 | 17° / 17° | 278k / 118k | 773 / 502 ms | 1.34 / 1.33 |
| Dodecahedron, Spike 1.4 | 7° / 16° | 41k / 53k | 61 / 52 ms | 1.39 / 1.38 |
| Truncated icosahedron, Spike 1.3 | 8° / 15° | 50k / 121k | 129 / 116 ms | 1.37 / 1.37 |
| Cube, dimpled | 24° / 44° | 87k / 51k | 206 / 136 ms | 1.32 / 1.32 |
| Icosidodecahedron, dimpled | 10° / 34° | 137k / 159k | 555 / 423 ms | 1.35 / 1.34 |
| Dodecahedron, dimpled | 8° / 14° | 79k / 78k | 281 / 236 ms | 1.37 / 1.37 |
| Cuboctahedron, mixed | 7° / 26° | 42k / 44k | 78 / 65 ms | 1.39 / 1.37 |
| Random hull, mixed | 7° / 51° | 35k / 81k | 98 / 102 ms | 1.35 / 1.29 |
| Icosahedron, Subdivide 1 | 5° / 11° | 42k / 51k | 72 / 57 ms | 1.40 / 1.39 |
| Cube, Spike 1.2, Subdivide 1 | 10° / 12° | 33k / 65k | 84 / 81 ms | 1.39 / 1.38 |
| Dodecahedron, jitter, Spike 1.4 | 7° / 16° | 41k / 53k | 75 / 55 ms | 1.39 / 1.38 |

### 12.3 Close up

![The two layouts on the field at 25 %, close. Columns: the ring layout shaded, then with every edge drawn; the sample layout shaded, then with every edge drawn. Rows: a peak and a pit of the dimpled icosidodecahedron, a tip of the icosahedron with Spike 2, a corner of the dimpled cube (closed), a stretch of the random mixed hull.](images/shell-layout.png)

The ring layout fans into slivers round every face's middle and along its
spokes, and the shading shows them as streaks. The sample layout's
triangles are even and Delaunay-shaped, and the streaks are gone. Where
the field's samples are 3 mm apart and the skin barely turns, flat
shading shows faint facets of that size. Before the openings' outlines
were thinned, their fillets' points fanned into thin triangles along every
opening; thinned, they took the globe from 289,000 triangles to 49,000.

### 12.4 What it does not do yet

- **Sharp tips and valleys at low Smooth.** At Smooth 10 to 25 the stella
  octangula's ridges and the spiked icosahedron's tips are rounded more
  tightly than the field's samples can follow (1.5 mm on Normal; a tip of
  the icosahedron at 25 % curves at about 0.5 mm). The sample layout puts
  a vertex on every sample, so its flat triangles span those bends: its
  folds there are as large as the ring layout's or larger, and where the
  outer skin's triangles cross a sharp ridge their chords cut into the
  wall (1.11 mm on the closed stella at 10 %, against 1.35 on the ring
  layout). Along the rays the two skins keep the wall: 1.338 mm or more
  square to the surface at every vertex, on both layouts.
- **What was tried.** More rounds by angle: three or four bring the tips'
  folds level with the ring layout but cost 2.8 times its triangles on
  the spiked icosahedron. Rounds by sag (an edge of length L whose ends'
  normals differ by θ sags L θ / 8 from the skin): fewer triangles, the
  stella's thinnest wall 1.25 mm, the tips' folds no better. Fitting each
  sample's gradient by least squares instead of the area-weighted normal:
  no smoother between samples. Between samples the skin is C1 but its
  curvature jumps (Clough–Tocher pieces), and at a tip sharper than the
  samples that shows as uneven shading however finely the skin is read.
- **The cure is in the field:** samples fine enough where the softened
  skin curves sharply. On Normal the field refines one round (to 1.5 mm)
  where neighbouring samples turn by more than 10°. A second round
  (0.75 mm) kept to the tips and the sharpest ridges is the next thing to
  try; Fine takes a second round wherever the folds remain, which at low
  Smooth is along every ridge, and costs 1.6 s on the spiked icosahedron
  (11.7).
- **Triangles and time.** The sample layout places a vertex on every
  sample, so flat-ish faces carry more triangles than the rings gave
  them (the cube: 50,000 against 11,000), and laying out costs more.

### 12.5 Verdict and next step

- **The sample layout is the better surface.** No fans or streaks, folds
  smaller in 142 of 160 builds, walls nearer the one asked for. It is the
  default under the field engine.
- **Not yet good enough where the field is coarse:** the stella octangula
  and the spiked icosahedron at Smooth 10 to 25 (12.4), and it is slower
  (slider p95 555 ms on Normal).
- **Next:** a second round of the field's own refinement on Normal, kept to
  the tips and the sharpest ridges (12.4; tried in section 13, not taken);
  then the time: the layout's own work and the field's (11.7). Then step
  4, the lip roundover, which the sample layout does not build yet
  (Rounding keeps the rings).

## 13. A finer field at the tips, and the wall held on the shell

Status: 2026-11-29, the next step 12.5 named. Same branch, local only.

**In short.** A second round of the field's refinement on Normal, kept to
the tips and sharpest ridges, does not pay: it doubles the time on the
spiked shapes and leaves the stella octangula's wall no thicker. The thin
wall had another cause. The field's inner skin holds the wall at its
samples, but the shell reads both skins between samples too, and beside a
sharp valley an inner point between samples comes nearer the valley's
flank than the wall, while the valley's floor comes nearer the inner
skin's triangles across its corner below. So the shell now measures its
wall as built and corrects it (9.3.3): every vertex of each skin is measured against the
other skin's triangles where the skins bend, and the inner skin is moved
along its rays where the wall falls short, by at most half a wall. The
closed stella at 10 % now holds 1.255 mm (1.105 before; the ring layout
1.35); the other thin places barely change (the dimpled cube at
10 %, 1.32 mm, is the next thinnest), and the slider's p95 rises from 555
to 661 ms.

### 13.1 A second round of the field's refinement

The field refines where neighbouring triangles of the softened skin turn
by more than 10°: once on Normal (to 1.5 mm), twice on Fine. The rounds
now take a limit each (`refineRounds`), and a second round on Normal was
tried where the folds stay over 30° or 25° after the first: round the
tips and the sharpest ridges only. On the five hardest shapes (the stella
octangula, the spiked icosahedron, the dimpled icosidodecahedron, the
cube and the globe, at 10, 25 and 50 %, with and without openings):

| Second round | Stella: least wall / worst fold p99 | Spiked icosahedron: fold p99 median / most triangles / slowest build |
|---|---|---|
| None (as section 12) | 1.105 mm / 37.0° | 16.2° / 484,000 / 0.9 s |
| Over 30° | 1.076 mm / 32.2° | 13.9° / 742,000 / 1.9 s |

At a limit of 25° (tried with 13.3's correction already in) the picture
is the same, with the slowest build at 2.8 s. The folds shrink a little,
the triangles and the time grow a lot, and the stella's wall does not
hold better. Not taken: Normal keeps one round.

### 13.2 Why the stella's wall was thin

On the closed stella at Smooth 10 the thinnest place (1.08 to 1.11 mm,
with or without the second round) was a vertex of the inner skin beside a
valley between two spikes. Along its own
ray the two skins were 1.94 mm apart, 1.45 mm square to the surface. But
the outer skin's valley floor, 1 to 2 mm to the side, came nearer. The
field's inner skin is measured and corrected at its samples (11.1); the
points the shell adds between samples are read on each skin on its own,
and under a valley the inner skin has a corner that its interpolant
rounds, toward the valley. The other way round, the valley's floor comes
near the inner skin's flat triangles where they cut across that corner.

### 13.3 The wall held on the shell

`holdWall` in `src/solid/fieldshell.js`, once the shell is laid out:

- every vertex of the inner skin is measured against the outer skin's
  triangles (searched outward from those round the same point on the
  outer skin), and one under the wall moves along its ray to 0.5 % over
  it: by what is missing, divided by how squarely the ray meets the way to
  the closest place. Twice more for those that moved;
- then every vertex of the outer skin against the inner skin's triangles:
  one nearer than the wall takes the three corners of the nearest inner
  triangle deeper along their rays, the same way;
- then every edge of the inner skin that folds out (a ridge) against the
  outer skin's edges that fold in (valleys), from a grid: where a ridge
  passes a valley nearer than the wall, the skins are nearest inside an
  edge of each, which neither measure above sees, and the ridge's two ends
  go deeper, the one nearer the place by all of what is missing (over how
  squarely its ray meets the way), the other by at least half. Only these
  edges can hold a nearest place: a ball under the outer skin cannot touch
  the fold of a ridge, nor a ball over the inner skin the fold of a
  valley. Twice more for those that moved.

Along its own ray an inner point stays a point of a star-shaped skin
under the outer one, so nothing can cross.

Only points where either skin bends (a normal more than 8° from a
neighbour's) are measured: elsewhere the skins are near parallel and the
field's wall holds as it is. No inner point moves deeper than three
quarters of a wall in all: without a cap, corrections at a valley added
up to walls of 11 to 13 mm. (Half a wall, as first set, left the edges'
mends short: 0.853 of a 0.12 mm wall on the stellated octahedron at
Smooth 25, against 0.951 with three quarters; a whole wall gains no more
than 0.006 of it on 48 builds.) The shell reports what it measured and moved
(`info.field.wallHeld`).

Then every point of both skins is measured once more, as built, against
the other skin's triangles, looked up in a grid (the walk above can miss
a flank across a valley), and every edge of each skin against the other
skin's edges (`leastEdgeGap`: where a ridge passes a groove the skins are
nearest between two edges, not at a point): that least is the wall the
shell reports (`info.wall.min`), not the samples' before they were mended
and the shell scaled back (`info.field.sampleWall`). On 48 builds it
equals the bench's own measure of the mesh, to 0.0006 mm; the samples'
had it from
13 % thick (0.400 for 0.355 mm) to 9 % thin (1.035 for 1.135 mm). With
the edges mended, the stellated octahedron at Smooth 25 holds 0.968 of
the wall (1.355 mm for 1.4; 0.925 when only points were mended, and down
to 0.75 of a 0.12 mm wall). On 48 builds of the probe the least is 0.876
of a 0.12 mm wall, on the spiked icosahedron at Smooth 25: 0.880 with
points only, and more room for the mends does not raise it. The openings and borders are measured as built
too: scaled back with the shell, and along the rim's straight sides,
which pass up to 29 % nearer the middle than its points on a spike's
face. An opening the scale back brings under the floor is laid out
again closed.

The ring layout (Rounding, widened borders, `fieldLayout: "rings"`)
reports its wall as built the same way, by the same grid
(`leastWall`), with no mending: it is under the samples' wall on the
finished mesh too (1.235 mm for 1.4 on the dimpled cube at Smooth 25,
1.370 on a dodecahedron with Rounding). Both layouts give each point's
skin (`info.field.skinOf`), so the sweeps measure either one, and the
sample layout's mesh carries the labels for its STL (`surface`) as the
ring layout's does.

The lean bench of 12.2 again, on the final code:

| Over 160 builds | Section 12 | With the wall held |
|---|---|---|
| Wall on the mesh, least: worst / 1st percentile | 1.105 / 1.289 mm | 1.255 / 1.358 mm |
| Thickest wall (under a tip, solid) | 4.10 mm | 4.10 mm |
| Builds under 1.35 mm | – | 10: the stella (1.26, 1.33), the dimpled cube (1.32 to 1.35), the tetrahedron (1.34) and the spiked icosahedron (1.34) |
| Fold p99, median / worst | 5.8° / 37° | the same |
| Slider: median / p95 / most | 97 / 555 / 1,216 ms | 97 / 661 / 1,596 ms |

By Smooth the slider's p95 is 1,504 ms at 10, 820 at 25, 443 at 50 and 154
at 100: the low settings, where both skins bend nearly everywhere, carry
the cost. The bench's own classing of vertices was mended on the way: a
point the shell moves deeper is still on the inner skin (it had counted
as a rim, which left its triangles out of the wall measured).

Also tried, and not taken:

- **Splitting edges where the inner skin turns as well** as the outer one:
  more triangles (758,000 against 646,000 on the dimpled icosidodecahedron
  at 10 %) and no thicker wall.
- **A wider search** toward the inner skin (through triangles up to two
  walls away): the stella at 10 % holds 1.31 mm instead of 1.26, but the
  spiked icosahedron takes 4 s and the dimpled icosidodecahedron 7 s.

### 13.4 Verdict and next step

- **Not taken: a second round of the field on Normal.** It costs twice
  the time for a little less fold, and the wall does not hold better.
- **Taken: the wall measured on the shell and mended** where the skins
  bend. It does what 9.3.3 asks, but cannot close every gap: under a
  sharp valley at low Smooth the inner skin's flat triangles across its
  corner still come 5 to 10 % under the wall in a few builds, and the
  half-wall cap stops it short. Raising the cap, or splitting the inner
  skin's triangles there, would trade more time for the last few percent.
- **The time is now the main thing left** for the field: the slider's p95
  on Normal is 661 ms against the 0.5 s of 9.3.6, and over a second at
  Smooth 10 on the heaviest shapes. Where it goes: the field's refined
  solve and inner skin (11.7), then the layout and this wall check.
- **Decided (2026-11-29): the wall may come 5 to 10 % under the one
  asked for at a few sharp valleys at low Smooth.** The owner took that
  over holding it exactly at more cost. The half-wall cap and the bend
  filter stay as they are. Not taken: a deeper cap, or splitting the
  inner skin's triangles under valleys.

## 14. Speed

Status: 2026-11-29, the time left open in 13.4. Same branch, local only.

**In short.** Moving Smooth on Normal now takes 83 ms (median) and 392 ms
(p95) over the 160 builds of 12.2, against 97 and 661 ms in section 13:
under the 0.5 s of 9.3.6. Four builds stay over it, at Smooth 10 on the
two heaviest shapes (530 to 736 ms, against 1.1 to 1.6 s). The field,
the skins, the layout and the wall check do what they did; most of the
gain is the same work done with less waste. One thing changed in what is
built: an edge is no longer halved where the skin sags from it by less
than 0.02 mm (on Normal). That takes 15 to 25 % off the slowest builds
and 40 % of their triangles, and raises the fold measure at sharp tips
at Smooth 10 by 2 to 6°, which does not show close up (14.2).

### 14.1 Where the time went

Profiles of the slider on the two heaviest shapes (the dimpled
icosidodecahedron and the spiked icosahedron, at 10 and 25 %), in order
of what they gave:

- **A walk that circled a sample.** Every lookup on a skin walks the
  sphere's triangles to the direction's own. A direction exactly on a
  sample, as the plain shell's outline points are, comes out ±1e-17
  outside both of that sample's edges in every triangle round it, so the
  walk went round the sample until its cap (about 1,200 steps) and then
  tried every triangle: 552 times in one build of the dimpled
  icosidodecahedron at 10 %, a quarter of its time. A direction within
  1e-14 of an edge's plane now counts as inside it (`WALK_EPS` in
  `src/solid/fieldshaper.js`). Steps walked in that build fell from 1.1
  million to 0.28 million.
- **Lookups started far away.** Each lookup started from the triangle the
  last one ended in, or from the cube map when that was more than 18°
  away. A point of the shell now starts from a triangle at itself: one of
  its own sample's, or the one its neighbour's lookup ended in; the cube
  map takes over beyond 2.6°. Both skins of a field share its triangles,
  so the inner skin's lookup starts where the outer one ended.
- **Hash maps of pairs.** The field's refinement, its Delaunay flips and
  the solve's table of edges kept pairs of samples in JavaScript `Map`s.
  An open table on typed arrays (`PairMap` in `src/solid/field.js`), kept
  in the same order, builds the same field to the bit: 1.5 to 2.1 µs a
  sample for the unrefined field, against 2.1 to 3.2. The layout's tables
  of edges and outlines use it too.
- **Distance searches.** The inner skin's correction (11.1) and the wall
  check (13.3) search outward over triangles for the nearest place. They
  now compare squared distances, and skip a queued triangle whose
  bounding sphere is no longer nearer than the best place found since.
  The inner skin takes half the time it did (87 ms against 174 on the
  dimpled icosidodecahedron at 10 %).
- **Triangulating a face again for each round of midpoints.** The
  constrained Delaunay triangulation (`src/geom/cdt.js`) now keeps its
  state, and a midpoint is inserted into the faces it lies on
  (`triangulation().insert`) instead of each changed face being
  triangulated again from scratch.

Against the code of section 13, on five shapes: the fields are
identical; the shells' points move by under 1e-12 mm; triangle counts
differ by up to 0.7 % where the incremental triangulation breaks a tie
between co-circular points the other way, or a split tips on a rounding
difference.

### 14.2 Not halving what does not sag

Section 12's layout halves an edge wherever the outer skin's normals at
its ends differ by more than the step (7.5° on Normal). At low Smooth
that splits edges of a few tenths of a millimetre all round the tips and
along the ridges. An edge of length L whose ends' normals differ by θ
sags about L · θ / 8 from the skin; one under 0.2 / Detail mm (0.05 on
Draft, 0.02 on Normal, 0.01 on Fine) is now left whole, well under a
printed layer.

| Slider, best of three | No floor | Floor 0.01 mm | Floor 0.02 mm (taken) |
|---|---|---|---|
| Dimpled icosidodecahedron, 10 % | 908 ms, 609,000 triangles | – | 766 ms, 361,000 |
| Spiked icosahedron, 10 % | 704 to 743 ms, 463,000 | 676 to 700 ms | 530 to 577 ms, 260,000 |
| Fold p99 at 10 %: stella closed / open | 37° / 29° | 37° / 29° | 42° / 31° |
| Fold p99 at 10 %: dimpled cube / spiked icosahedron | 23° / 16° | 23° / 16° | 29° / 18° |

The fold measure is the angle between neighbouring triangles, so the
same turn over fewer triangles reads larger. Close up (6 to 8 mm across,
the stella's tip and valley, the dimpled cube's corner and the spiked
icosahedron's tip at 10 %), the shaded skins with and without the floor
cannot be told apart; only their wireframes differ. The least wall is
the same either way (the stella 1.255 mm). A floor half as high gives
back the folds and almost none of the time: the time saved and the fold
come from the same edges, those that sag 0.01 to 0.02 mm.

### 14.3 The bench

The lean bench of 12.2 on the final code. The machine was shared with
other work, so times are best of three, wall clock.

| Over 160 builds | Section 13 | Now |
|---|---|---|
| Slider: median / p95 / most | 97 / 661 / 1,596 ms | 83 / 392 / 736 ms |
| Slider p95 at Smooth 10 / 25 / 50 / 100 | 1,504 / 820 / 443 / 154 ms | 731 / 475 / 308 / 132 ms |
| Cold: median / p95 / most | – | 109 / 441 / 787 ms |
| Triangles: median / p95 / most | 43,000 / 268,000 / 646,000 | 43,000 / 177,000 / 391,000 |
| Wall on the mesh, least: worst / 1st percentile | 1.255 / 1.358 mm | 1.255 / 1.359 mm |
| Fold p99: median / p95 / worst | 5.8° / 17.5° / 37° | 5.8° / 18.0° / 42° |
| Crossings, double / float32 | none | none |

The same eight slow cases timed one after the other, under the same load:

| Slider, best of three | Section 13 | Now |
|---|---|---|
| Spiked icosahedron, 10 % / 25 % | 1,074 / 815 ms | 577 / 518 ms |
| Dimpled icosidodecahedron, 10 % / 25 % | 1,505 / 592 ms | 766 / 430 ms |
| Stella octangula, 10 % | 254 ms | 179 ms |
| Dimpled cube, 10 % | 281 ms | 196 ms |
| Cube, 25 % / dodecahedron, 50 % | 162 / 65 ms | 103 / 56 ms |
| All eight | 4,748 ms | 2,826 ms |

In a fresh process the first few builds take about twice as long, while
the JavaScript engine compiles the code; the bench, like the app after
a few moves of the slider, is past that.

### 14.4 Verdict and next step

- **Taken: the speed work of 14.1.** The slider's p95 on Normal is
  392 ms, within 9.3.6. Over 0.5 s remain the dimpled icosidodecahedron
  (0.73 s) and the spiked icosahedron (0.53 s) at Smooth 10.
- **Decided (2026-12-02): the sag floor of 14.2 stays.** It trades a
  fold measure that reads 2 to 6° worse at sharp tips at Smooth 10, which
  does not show close up, for 15 to 25 % of the time and 40 % of the
  triangles on the heaviest builds; the owner took that trade. Setting
  it to 0 in `src/solid/fieldshell.js` (`splitSagLeast`) undoes it.
- **Where the rest goes**, on the slowest build (0.77 s): the refined
  field and its solve 240 ms, the inner skin 90, the layout, the wall
  check and the mesh's own checks the rest. Not tried yet: starting the
  refined solve from the coarser field's answer (11.7), and measuring
  the wall only where the outer skin is concave.
- **Next, by 9.5:** the field now meets the kill lines of 9.3.6 on the
  bench, so step 5's slice of 20 designs and the full sweeps can run on
  it; step 4 (lip roundover and setback fillets at Smooth 0) only if
  still wanted.

## 15. The slice and the sweeps

Status: 2026-12-04, step 5 of 9.5. Same branch, local only.

**In short.** The slice of 20 designs builds clean on both engines. Of
3,000 random designs, the 2,412 without Rounding build on the field with
no fault in the mesh: all 2,213 it builds are closed, one piece with a
hole per opening, cross nothing in double or float32 and keep their Size.
Today's engine builds 2,033 of the same designs, 1,914 of them clean;
299 designs are clean on the field only, none on today's only, and the
field refuses 197 to today's 365. Getting there took five fixes to the
field (15.3). Two things stand before the deletion milestone (15.5).
Near the tips of tall spikes and in deep dimples at low Smooth the wall
comes out thin: under 0.9 of the one asked for on 124 of 1,855 hollow
builds, under 0.8 on 78. And Rounding still takes the ring layout under
the field, with a fault on 64 of its 539 builds.

### 15.1 What was run

`scripts/field-sweep.mjs` builds each design through `runPipeline`, as a
link holds it, on today's Smooth and on the field (`smoothEngine:
"field"`), each build in a process of its own, six at once (so times run
slow, the same for both), stopped after 120 s. The designs and measures
are in `scripts/lib/sweep.mjs`.

- **The slice:** 20 designs that between them cover every base family
  and every control the field reads (solid, closed, ellipse openings,
  every Sides, Break out, Spike and dimples, Truncate, Dual, Jitter,
  Subdivide in both styles, Rounding, Scaled walls, Draft and Fine, other
  sizes), each at Smooth 15, 40 and 80: 60 builds on each engine.
- **The random sweep:** 3,000 designs from seed 1, every base and every
  control drawn over its range, weighted toward common use: 85 % hollow
  and 80 % of those with openings, Size 100 mm in 80 %, Normal in 70 %,
  Rounding in 20 %, and Smooth 1 to 20 % in 30 % of designs (where the
  field works hardest), 1 to 100 % in the rest.
- **Measured on every build:** closed; one body (two for a closed hollow
  shell, outside and inside); a hole per opening; no crossings in double
  or after rounding to float32; the reach against Size/2. On the field's
  sample layout also the least wall between the skins' triangles and the
  fold p99.
- **A fault on the field:** it throws or times out, is open, has the
  wrong bodies or holes, crosses itself, comes over Size/2 by more than
  0.01 mm or short of it by more than 1 % (an opening where the field is
  widest leaves the part a little short: decision 3), or its wall falls
  under 0.9 of the one asked for.

### 15.2 The slice

On the final code. Every design built on both engines, all closed, one
piece with a hole per opening, crossing nothing in double or float32: no
fault on either.

| 60 builds each | Today | The field |
|---|---|---|
| Built / refused / threw | 60 / 0 / 0 | 60 / 0 / 0 |
| Faults | none | none |
| Time, cold: median / p95 / most | 45 / 267 / 317 ms | 155 / 602 / 973 ms |
| Median at Smooth 15 / 40 / 80 | 50 / 48 / 35 ms | 172 / 155 / 143 ms |
| Triangles, median at Smooth 40 | 62,000 | 30,000 |
| Reach / (Size/2): least / median | 0.47 / 0.92 | 0.995 / 1.000 |
| Wall least / asked (sample layout, 54 hollow builds) | – | worst 0.965 |
| Fold p99: median / p95 / worst | – | 4.8° / 17.1° / 24.1° |

Times are cold builds (every cache cleared, so the field is built from
scratch each time; moving the slider reuses it, section 14) with six at
once. The slowest are the dimpled icosidodecahedron (0.97 s) and the
spiked icosahedron (0.71 s) at 15 %, as on the bench. The thinnest wall
is 3.5 % under, at the stella's valleys at 15 %, within what was accepted
in 13.4 (4.7 % at the spiked icosahedron's tips at 40 % until the edges
were mended, 13.3). Four builds come short of
Size by 0.01 to 0.26 mm, where an opening takes the widest place (the
truncated cube at 40 %). Three use Rounding, so the ring layout.

![The 20 designs of the slice at Smooth 40, each as its own state has it, each drawn to the same width. Pairs, today then the field, four designs a row. Rows: the default icosidodecahedron, cube, solid tetrahedron, dodecahedron with ellipse openings; closed rhombicosidodecahedron, globe, twisted globe, sphere with Through and Break out; random hull, rhombic enneacontahedron, icosahedron with Spike 2, dimpled icosidodecahedron; stella octangula with Straight sides, truncated cube, jittered dual dodecahedron, jittered cuboctahedron; subdivided spiked icosahedron, cube with Subdivide 2 in grid and Rounding, rhombic dodecahedron on Draft with Scaled walls, rhombic triacontahedron on Fine at Size 60.](images/shell-slice.png)

### 15.3 What the sweeps found, and what was fixed

The first 480 random designs, on the code of section 14, built 407 on the
field, 17 threw and 56 were refused. Four faults of the field, each now
fixed with a test (commit `505a498`):

- **Openings smaller than the samples.** Section 12 thins an opening's
  outline to a third of the field's sample spacing. An opening under
  about one spacing across was thinned to two points, and its outline
  went out and back on itself: a directed edge used twice, or a rim
  triangle with a repeated corner. 16 of the 17 that threw (9 of them
  clean on today's engine). An outline now keeps points at most a twelfth
  of its own length apart, and never fewer than three
  (`OUTLINE_LEAST_POINTS` in `src/solid/fieldshell.js`).
- **Corners on no face.** Jitter can move a point inside the hull; the
  skeleton keeps it as a corner on no face (112 of the 266 corners of one
  jittered twisted globe). Today's shell carries it into the mesh as a
  point on no triangle. The field took
  it as a sample on no triangle, with no mass, and the heat step divided
  by zero: a solid shell came out with NaN positions after 32 s (the
  last of the 17), and a hollow one was refused as "too thick for this
  shape at this Smooth" (4 designs that today builds clean). Such a
  sample now keeps its own radius out of the solve (`radiusField`), takes
  its ray as its normal, and counts in neither the largest radius (the
  scale to Size) nor the wall (`src/solid/fieldshaper.js`).
- **Subdivide with Through sides** skipped the field: the pipeline lays a
  subdivided shape's shell out on its unsmoothed faces except under
  Through, and that design came out as flat facets of the smoothed
  skeleton (reach 40 to 45 mm of 50, holes miscounted on 3). Under the
  field Through turns Tapered (decision 2), so the pipeline now lays it
  out as any other subdivided shape (`layoutOf` in `src/pipeline.js`).
- **Over Size by up to 0.11 mm.** The field is scaled so that its largest
  sample is at Size/2 (decision 3), but read between samples beside a
  sharp tip its interpolant rises a little higher: 53 of 301 builds on
  the sample layout came over, 14 by more than 0.01 mm, the most 0.11 mm
  (a twisted globe at Smooth 2 on Draft). The shell is now scaled back,
  over the points of its triangles.

The full sweep on that code found a fifth (commit `6ca14ae`):

- **An inner skin through the outer one.** On a tall spike at low Smooth
  (a rhombicosidodecahedron with Spike 2.64 at 4 %) three inner points
  stood up to 29 mm outside the outer skin on their own rays, 5.7 mm over
  Size/2, and the wall there was 0. A look between samples interpolates
  |q|/r by a Clough–Tocher cubic whose slope at a sample is N / (N · X);
  on a steep inner flank N · X nears 0, the slope grows without bound and
  the cubic swung the radius out to three times its triangle's corners. A
  look now stays within 1 % of its corners: under the largest corner's
  radius, and over |q| times the least, where a plane would be
  (`LOOK_SLACK` in `src/solid/fieldshaper.js`). The outer skin rises at
  most 0.2 % over its corners at a sharp tip, so it is not touched
  elsewhere.

Three faults of the sweep itself, also fixed: a build that ran out of
memory (4 GB) ended the whole sweep, as worker threads share one
process, so each build now runs in a process of its own; the wall and
the reach read the points on no triangle that both engines leave in the
mesh, so they are measured over triangles; and the bench's wall measure
(`wallOf`, looking within four walls) took minutes on meshes of hundreds
of thousands of triangles, so 31 builds were recorded as timeouts; they
build in 1.9 to 5.6 s. The sweep now looks within one wall only (`wallUnder`),
which finds the same least wall 12 to 50 times faster.

### 15.4 The random sweep

On the final code (commit `6ca14ae`), 3,000 designs on each engine, split
by Rounding, which takes the ring layout under the field (12.4). Times
are cold builds, six at once.

| 3,000 designs | Today, no Rounding | Field, no Rounding | Today, Rounding | Field, Rounding |
|---|---|---|---|---|
| Designs | 2,412 | 2,412 | 588 | 588 |
| Refused | 365 | 197 | 90 | 45 |
| Threw / timed out | 8 / 6 | 2 / 0 | 0 / 1 | 4 / 0 |
| Built / clean | 2,033 / 1,914 | 2,213 / 2,213 | 497 / 463 | 539 / 498 |
| Holes miscounted / crossing / float32 only | 75 / 43 / 6 | 0 / 0 / 0 | 19 / 13 / 3 | 37 / 0 / 18 |
| Short of Size by over 1 % | 1,574 | 0 | 422 | 0 |
| Time: median / p95 / p99 | 62 / 1,262 / 3,076 ms | 211 / 1,842 / 3,626 ms | 85 / 1,536 / 5,031 ms | 199 / 1,990 / 5,070 ms |
| Triangles: median / p95 / most | 66,000 / 619,000 / 5.7 M | 51,000 / 536,000 / 3.5 M | 95,000 / 1.2 M / 8.9 M | 94,000 / 1.8 M / 30.8 M |

- **The same designs, without Rounding:** clean on both 1,914, on the
  field only 299, on today's only none, on neither 199 (194 of them
  refused by both). Today refuses 171 that the field builds clean: 139
  as "inner edges fold over", 18 as too thick for Through, 14 as Through
  coming out through a neighbouring face. The field refuses 3 that today
  builds: dimples reaching within 0.5 to 2 mm of the centre, which today
  builds with faults.
- **What threw on the field** throws on today's engine too, before the
  shell: a hull with an edge used twice by its faces, and a recursion too
  deep in `buildShell`.
- **With Rounding:** clean on both 462, on the field only 36, on today's
  only 1 (a ring layout crossing in float32).
- **Time.** The field takes about three times today's median, in line
  with the bench (14.3, cold). On Normal alone its median is 223 ms and
  its p95 1.6 s over 1,568 builds, against the bench's 441 ms cold p95:
  the sweep has larger parts, more Subdivide and Jitter, and its share of
  low Smooth.
- **Folds.** The fold p99 is over 45° on 222 of the 2,213 builds, nearly
  all tall spikes, dimples or tetrahedra at low Smooth (median 10 %), and
  36 above 30 % with tall spikes or deep dimples. Not yet looked at close
  up.

### 15.5 What is left

- **The wall at tall tips and in deep dimples, at low Smooth.** 124 of
  the 1,855 hollow builds on the sample layout have a least wall under
  0.9 of the one asked for, 78 under 0.8, the worst 0.23. 113 of them
  are Spike 1.5 or more or dimples, and 100 are at Smooth 15 % or less.
  Today's engine refuses 46 of those designs, builds 67 clean and 11 with
  faults. The thinnest place is not in a valley (13.2) but under a tip:
  near its tip a tall spike is narrower than two walls, and an inner
  point under one flank comes within 0.4 to 0.7 mm of the other flank's
  outside (on two of them the nearest outer triangle is 5 and 10 mm from
  the point's own outer point). Both corrections of the wall, the inner
  skin's at its samples (11.1) and the shell's (13.3), find the nearest
  place by spreading over
  the other skin's triangles from those round the same ray, and only
  through triangles nearer than the wall; the far flank is near in space
  but not along the skin, so neither sees it. On the 16 thinnest designs,
  measuring every point (not only where the skins bend) or letting the
  shell's correction go 2 or 4 walls deep instead of half changed nothing.
  Mending it needs a search by place in both corrections, and then an
  inner skin that may go deep enough to close where a spike is narrower
  than two walls, which makes its tip solid. That changes what 13.4
  decided.
- **Rounding.** Under the field, Rounding keeps the ring layout: 37 builds
  with holes miscounted, 18 crossing in float32, 26 over Size/2 by more
  than 0.01 mm (up to 0.3 %), 3 with degenerate triangles, one out of
  memory, up to 30.8 million triangles. Step 4
  replaces Rounding with Round; the ring layout can go with it.
- **Shared with today's engine.** The two that throw (above). Corners on
  no face reach the mesh as points on no triangle on both engines,
  harmless to an STL; the skeleton could drop them.
- **Not seen, possible:** a midpoint inserted into a face's triangulation
  (`addTo` in `src/solid/fieldshell.js`) that lands exactly on a point
  already there would take that point's place.

### 15.6 Verdict and next step

- **Taken: the five fixes of 15.3** and the sweep (`node
  scripts/field-sweep.mjs --slice`, or `--random=3000`; about 20 minutes
  for the random one, six at once), with the slice in
  `node scripts/shell-pictures.mjs --only=slice`.
- **The slice passes.** The full sweep passes on everything but the wall
  at tall tips and deep dimples at low Smooth, and Rounding. Without
  Rounding the field builds more designs than today's engine, and every
  one it builds is closed, in one piece, crossing nothing and at Size.
- **The deletion milestone (9.3.9) waits** on four things: the wall of
  15.5; step 4, so that Round replaces Rounding and the fillet pass;
  decision 4's version 2 links and project format; and the field as the
  app's engine. Nothing is deleted yet.
- **Open for the owner: the wall at tall tips.** Mend it as 15.5
  describes (a change to 13.4's decision, and to the time); or refuse a
  design whose wall comes out under a share of the one asked for, with a
  status line, as today refuses those that fold over; or accept it for
  these designs.
