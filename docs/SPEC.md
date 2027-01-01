# Shapemaker specification

Shapemaker is a static browser app for designing geometric forms that can be
built physically or used as artwork. A user chooses a base polyhedron, changes
its proportions and shell, inspects real dimensions, and exports geometry for
workflows such as 3D printing, laser cutting, model making, or PCB-based
structures.

The creative vocabulary stays deliberately small: base shape, scale, density,
jitter, truncate, spike, openings, seed, orientation, and presets. These
controls should combine into interesting results without turning the app into
general CAD.

## Product goals

- **Immediate feedback:** controls regenerate the preview interactively.
- **Real, inspectable dimensions:** all geometry is expressed in millimetres.
  Overall dimensions and edge lengths remain visible while the user scales or
  edits the shape.
- **Fabrication-ready geometry:** exports are internally consistent and retain
  true scale. STL is watertight, consistently wound, and free of known
  self-intersections.
- **Fabrication-aware preview:** the form can rest on a real-scale reference
  plane while the camera orbits it. Optional printing overlays indicate
  approximate overhang risk without pretending to replace a slicer.
- **Reproducible iteration:** a design can be saved as a portable project,
  reopened later, shared by URL, and restored through undo/redo.
- **Useful starting points:** presets demonstrate attractive and practical
  combinations. The prototype TPU frame remains the default reference.
- **Static deployment:** no backend or build step is required. The complete app
  runs from GitHub Pages or another static HTTP server.

## Scope

### Version 1

- Icosidodecahedron, Platonic solids, cuboctahedron, truncated icosahedron,
  rhombicosidodecahedron, Catalan rhombics (dodecahedron / triacontahedron),
  the rhombic enneacontahedron, lat/long globe, twisted globe, fibonacci
  sphere, and seeded random convex polyhedra. Dual swaps faces and vertices
  of any of them. Spike (after truncate) grows origin-star-
  convex pyramids or dimples on every face; named stars and ring balls are
  presets, not extra bases.
- Uniform free scaling with live dimensions and edge-length inspection.
- On-sphere jitter.
- Solid closed forms and hollow shells, with optional openings on hollow forms.
- Inset-and-fillet openings, or ellipse openings (the ring-ball form).
- Face-based resting orientation.
- STL and camera-projected SVG export.
- Project save/load, URL state, undo/redo, presets, measurements, and honest
  print-risk overlays.

### Not in version 1

- General CAD, user-facing booleans, or concave forms that are not
  origin-star-convex (every ray from the origin must hit the surface once).
  Origin-star-convex spikes and dimples are in scope, and Through sides use a mesh
  boolean internally; Kepler–Poinsot pentagram faces are not in scope.
- Slicing, or scored orientation of the unsplit model (Split already
  ranks session-only print poses; click-to-rest stays a face pick).
- Toolpaths, Gerber generation, or slicer output. Laser-cut and folded output
  has shipped since 0.17.0, as Cut and Fold in the Build tab, and faces
  printed flat are Panels in 0.20.0, but they aren't specified here yet: their
  decisions and acceptance are in
  [`PRODUCTION.md`](PRODUCTION.md) until they move into this file.
- Opening styles beyond polygon and ellipse, several openings per face, or
  editable operator stacks.
- Valley / concave fillets, or resin drain-hole design. Convex dihedral
  rounding is in scope (ridge-only on spiked meshes).
- Mobile-first layout.

Ideas without a committed use case, including true round struts, live in
[`ROADMAP.md`](ROADMAP.md) rather than the active specification.

## Application contract

```text
compile(state) -> {
  skeleton,
  mesh,
  metrics,
  validation,
  orientation,
  state
}

compileShape(state) -> { skeleton, validation, state }
compileShapeView(state) -> compileShape() + { mesh, orientation, edgeMm, extentsMm, limits }

Skeleton    { positions: Float64Array, faces: number[][], edges: [i, j][] }
Mesh        { positions: Float32Array, indices: Uint32Array,
              faceId: Uint32Array }
Orientation { faceIndex, matrix }
```

Rules:

1. `compile()` is the only regeneration API used by UI, exports, project and
   URL restore, and tests. `compileShape()` is the same path stopped before
   the shell, with the same skeleton, for production steps that need no mesh.
2. Geometry modules never import Three.js and must run headlessly under Node.
3. Stage outputs are treated as immutable.
4. Geometry is correct by construction; no normal- or topology-repair pass is
   used.
5. User-reachable failures return structured validation and do not throw
   through the `compile()` boundary.
6. The orientation matrix is computed once and applied by preview and export;
   geometry buffers remain unoriented.
7. The parameter schema is the source of defaults, bounds, visibility,
   project serialization, and URL serialization.

## Geometry pipeline

```text
base points -> (jitter) -> convex hull -> (plane-perturb) -> dual -> truncate -> spike -> subdivide/smooth -> scale -> shell -> orient -> export
```

From Milestone 3 the interactive path is points → hull+merge+face-identity
(`assertSkeleton`) → scale to mm in the pipeline → shell. Jitter, dual,
truncate, spike, subdivide, and smooth are shipped; order is jitter → dual →
truncate → spike → subdivide → smooth. Origin-centered hull input is required by
`assertSkeleton`'s outward-winding check. After Spike the mesh is origin-
star-convex (`assertStarShaped`), not necessarily convex.

### Base points and jitter

Base generators produce origin-centered point clouds normalized to unit
circumradius (max vertex radius = 1): Platonic solids, the default
icosidodecahedron, the cuboctahedron, the truncated icosahedron, the
rhombicosidodecahedron, Catalan rhombic solids (vertices at two radii — the
inner ring stays inside the circumsphere), the rhombic enneacontahedron (the zonohedron of the ten
icosahedral three-fold axes: 90 equal-edged rhombi, vertices at three
radii, built directly as a zonotope rather than hulled from a larger cloud),
a lat/long globe, a twisted globe (alternate latitude rings rotated half a
meridian step, so every band is an antiprism of triangles; coplanar merge
off), a
deterministic fibonacci-lattice sphere, or seeded random points with a minimum
angular separation. Parametric point count (sphere and random) tops out near
60 until interactive performance is measured; on the globe the same Density
slider means meridian count (clamped 6–36), so edges follow latitude/longitude
lines after coplanar merge. The sphere's density sets how faceted it is, while
Quality only refines the shell tessellation.

The jitter UI exposes 0–50%; an experimental soft amplitude scale maps that
range so low-slider values stay subtle (jitter 0 remains identity — exact
bases stay exact). At high amplitudes on regular bases a perturbed face
plane can stop bounding the solid; that face simply vanishes (dropping a
non-binding half-space is exact), so extreme jitter deforms gradually
instead of failing. On the random base, jitter moves points along the
sphere; staying on the sphere prevents vertices from silently disappearing
inside the hull. One seed controls random placement and jitter in version 1.

**Jitter direction** is a mode: *Surface* (default) slides points along the
sphere / tilts face planes; *Radial* randomizes the center-to-surface
distance (scaling point radii or offsetting planes along their normals —
parametric points can sink inside the hull and vanish, accepted as gradual);
*Both* applies both. Every mode draws the same random sequence per element,
so switching modes reworks the same randomness instead of rerolling. Radial
point clouds renormalize so Size still means circumdiameter.

**Density** is a direct point-count slider (4–60) for parametric bases;
separation derives from the count (matching the retired Sparse / Medium /
Dense anchors at 12/24/48). On the globe the same control sets meridian count:
the base advertises its effective range (6–36) through the registry
(`pointsRange`), and the slider clamps to it so no positions are dead. The
twisted globe has twice the faces per meridian, so its range is 6–24 and its
start opens at 16.
**Dual** (off / on) is a fixed-order skeleton operator: polar reciprocation
about the origin. A face in the plane n·x = d becomes the vertex n/d, the
cloud is re-hulled with coplanar merge, and the result is renormalized to
unit circumradius. All planes through one parent vertex map to points of one
plane, so dual faces are exactly planar on any parent — one k-gon per
k-valent vertex. Cube and octahedron swap, as do dodecahedron and
icosahedron; the cuboctahedron and icosidodecahedron give their rhombic
Catalan duals; a triangulated parent (sphere, twisted globe, random hull)
gives pentagon and hexagon cells. Every corner of a triangulation's dual
joins exactly three faces, so a following Truncate cuts it exactly. Coplanar
merge always runs for the dual, including on bases that skip it themselves.
**Truncate** (0–50%) is a fixed-order skeleton
operator that cuts every corner: each edge contributes the points at t and
1−t of its length, and the re-hull (with coplanar merge) is the truncated
solid, renormalized to unit circumradius so Size keeps meaning
circumdiameter. Classic stops fall out of the slider: a cube at 50 is the
cuboctahedron, an icosahedron at 33 is close to the truncated icosahedron
(the soccer ball; its sides differ by 3%, and the base of that name has them
equal), a dodecahedron at 50 the icosidodecahedron. On irregular or
jittered solids the cut points are generally not coplanar and the hull
approximates the cut with triangles — still convex, degrading gradually.
**Spike** (0–4, parent circumradius units) is the next skeleton operator:
one apex per face on the centroid ray at radius `t`. Schema 0 skips (it is
not “apex at the origin”). `t` above that face’s inradius is a pyramid;
`t` below (but > 0) is a dimple. Each n-gon becomes n triangles with no
coplanar merge — unmerged flanks are the wireframe openings. Mixed-face
solids share one spherical `t`, so pyramid height differs by family. After
the operator the mesh is renormalized to unit circumradius so Size still
means circumdiameter. Named stars (stella octangula, small stellated
dodecahedron, small triambic icosahedron, great stellated dodecahedron,
great dodecahedron dimple) are presets of a parent plus an exact `t`, not
new `BASE_IDS`. Both Smooth and Rounding stay live under Spike: Smooth fairs
the spiked form (turning sharp spikes into soft rounded lobes and relaxing
concave inner valleys into saddle transitions), while Rounding is
**ridge-only** — reflex valleys skip the rolling-ball strip (the blend centre
would sit on the wrong side of the fold), so the points round and the gutters
stay sharp. Jitter stays on the convex
parent (before spike); surface jitter on a spiked mesh would flatten
parent verts and apexes onto the unit sphere.
**Subdivide** (0/1/2) is the next
skeleton operator: each level splits every face flat, in its own plane, so
mixed-face solids stay closed and level alone only adds resolution.
**Split** picks the polygon split: *Radial* (default) fans 2k triangles
per k-gon from the centroid (8 openings per cube side at level 1);
*Grid* cuts k corner quads (4 per cube side at level 1, 16 at level 2).
Triangles split 4:1 in both. **Smooth** (0–100%) is a localized form fillet
that modifies the geometry of corners, edges, spike tips, and concave inner
joints without inflating flat face interiors or multiplying openings when
Subdivide is None:
- When **Subdivide is None (`subdiv = 0`)** on a **convex, spiked or dimpled
  shape**, with any Sides or no openings, Smooth is a form the
  shell moves onto
  (`src/solid/form.js`). The shell is laid out on the plain faces (borders,
  openings, rim roundovers, both skins), then every vertex moves along its ray
  from the centre onto the rolling-ball form $K_R \oplus B_R$: the solid inset
  by $R = s \cdot r_{\text{in}}$ and grown by a ball of the same radius. Face
  interiors stay flat and in place; edges are cylinder strips and corners
  sphere patches that meet tangentially, including at corners of four or more
  faces. $R$ stops at 99% of the nearest face's distance, where the form is
  close to the ball inscribed in those faces. Openings keep their place as seen from the centre and move in with
  the surface, so they get smaller in millimetres as Smooth rises; Border is
  reported as laid out. Rounding adds its millimetres to $R$ and still rounds
  the rims. The inner skin is the outer form scaled (Scaled walls), or the
  same inset body with a ball of $R - \text{wall}$ (Even walls; the plain
  sharp inner faces while $R \le \text{wall}$). Under that inner form an
  Even wall's inner skin is laid out on the outer skin's rays, not by the
  corner offsets, so a face narrower than the wall cannot fold it.
  A **spiked** shape's form is made of parts: a body under the valleys and
  one cone per spike (the spike's own faces carried down through the solid),
  each rolled with the same ball of radius $R$, so a spike's tip and ridges
  round exactly as a convex solid's do and its faces stay flat. Where the
  parts cross, in the valleys and round the base corners, they are blended
  into a fillet that reaches as far up each face as a ball of radius $R$
  resting in the valley would touch it. $R$ is measured against the nearest
  face plane, so 100% is again close to a ball and long spikes come all the
  way in. An Even wall's inner skin is a form at every setting (the parts
  inset by the wall, sharp, while $R \le \text{wall}$); the wall is never
  thinner than set and is thicker in the valleys, and the readout gives the
  range. Spikes that meet over a ridge (a base edge that is no valley: on a
  truncated solid, the spikes on the larger faces) are one part of the
  blend, a cluster. Such a ridge is rounded by the ball like any edge (the
  two spikes' cones are bounded by the same faces round its ends, and are
  one surface there), and the cluster blends with its other neighbours as
  one, as wide as the shallowest valley round it allows, nearly flat ones
  aside. A small spike between a cluster's spikes that the radius has
  swallowed leaves their faces carried on over it. Each cone counts only
  inside a window round its spike, which ends where the cone holds no
  weight in the blend: along the window's edge, and at the corners where
  that edge crosses the edge of the window of a cone it rests on
  ([section 23](research/smooth-and-rounding.md)). Two cones of one cluster that cross have a fillet
  between them, as wide as the angle they cross at allows (twice the
  radius times sin² of half of it): along a valley between two spikes of
  the cluster, where two faces are carried on under a third spike, and
  where the planes that hold two cones down meet. Cones that only lie on
  one another and bend apart have none, and on a regular solid no two
  cross where it shows
  ([research, section 22](research/smooth-and-rounding.md)). Where a form
  does not stand with clusters that blend (spikes a millimetre or two
  high, on some distorted solids), its clusters have no blend. A valley
  between two spikes of such a cluster has a blend of its own, as wide as
  that valley alone allows, in a band along its line, off round each end
  ([section 19](research/smooth-and-rounding.md)), and the corners where
  the cluster's spikes meet keep creases a few millimetres long
  ([section 20](research/smooth-and-rounding.md)). Two things
  are left on irregular solids. Beside some corners of low, distorted
  spikes a cluster's cone gives way early, and the form lies up to a
  millimetre under the spike's face there (the planes that hold a cone
  down are turned away from the upper half of its spike where they can
  be: [section 21](research/smooth-and-rounding.md)). And where a cone
  holds weight at every size its window could have, the window ends where
  the surface steps least: by a few tenths of a millimetre on some random
  hulls, and by over a millimetre on the odd one
  ([research, section 17](research/smooth-and-rounding.md)).
  A **dimpled** shape (Spike below every face's own distance) is the mirror
  case: its ridges run along the base edges, a valley runs from each base
  corner down into each pit, and every base corner is a peak. Its form is one
  convex piece per ridge: the ridge's two faces carried on through the solid
  and cut back by the other faces that leave them whole. Each piece is rolled
  with the ball of radius $R$, so a ridge rounds exactly as a convex solid's
  edge does and the faces stay flat. On a solid whose peaks are regular
  (Platonic and rhombic bases) one ball rests in each peak and every piece
  there shares it; elsewhere the pieces' balls differ and are blended as far
  as they stand apart. Within a pit the pieces are blended across its valleys
  into the same fillet as a spiked shape's, and the fill tapers to nothing
  toward each peak, where the valley runs into the peak's ball. A piece
  counts only inside a window round its ridge, which ends where the surface
  is the same without it. In a pit it does not border, a piece is the
  surface only where it stands above the pit's own pieces, so one that lies
  along a face there leaves the face flat
  ([section 25](research/smooth-and-rounding.md)). $R$ is
  measured against the nearest face plane, which passes closer to the centre
  the deeper the dimples, so a deeper dimple ends in a smaller ball at 100%
  (and an irregular shape, where one face passes much closer than the rest,
  stops short of a ball). Where peaks are
  irregular the pieces come to count far round the solid as $R$ grows and the
  form would take seconds to build; Smooth then stops at the largest radius
  it can afford, and the status says at what setting. It stops the same way
  where the form at the radius asked for would stand proud of the faces and
  a smaller one does not
  ([section 26](research/smooth-and-rounding.md)). A dimpled form stands
  proud where it rises over the plain faces by more than six tenths of its
  widest blend: a fifth over what a blend can add
  ([section 27](research/smooth-and-rounding.md)). The inner skin
  of an Even wall is a form at every setting, as on a spiked shape.
  A shape spiked on some faces and dimpled on others (Spike between its
  faces' distances), and a shape whose form does not hold, keep the fillet
  below.
  **Straight sides** ride on the form too. A vertex moved along its ray does
  not stay under the one it stood under, so the inner rim is laid out to make
  up for it: each outer rim point is moved first, the wall is run straight
  down the face's normal from where it lands to the inner skin's form, and
  the inner rim point is laid out on the ray through that foot, so it lands
  there. The rule for a tight inner edge is the one below, applied as seen
  from the centre, and the inner band takes the rings the form's bend asks
  for along each spoke of its angular walk. On a convex shape every wall is
  straight at every setting. On a spiked or dimpled one the walls beside
  tight edges lean, more as Smooth rises, and the status gives the lean as
  the wall stands after the move. A leaning wall that would lie flatter than
  10° along either skin (20° where the rim is rounded), or leave the wall's
  thickness on its way down, would pass through the bent skin. It turns
  toward the centre instead, as far as it has to: its inner rim point moves
  by quarters of the way toward where Tapered sides would put it (a wall
  along a ray always stands), its neighbours turn part of the way, and the
  rest of the face stays straight. A face keeps Tapered sides as a whole
  where that does not do: every wall would have to turn all the way, the
  turned rim folds over itself, or the rim is rounded and one of its walls
  lies more than 75° off the normal as it is laid out (its roundover is a
  hairpin there, and a neighbour's would pass through it). The status counts
  those faces apart from the ones no straight hole fits.
  Those limits are set on the form, and the mesh has facets. So once the
  shell stands on the form, every face with a leaning wall is looked at as
  built: its wall and rim against each other and against the two skins
  beside them, triangle by triangle. A face where they cross is built again
  with the walls that crossed turned all the way to the centre, and keeps
  Tapered sides if it crosses again (counted with the faces above). The
  inner band itself is cut so that it lies on the form: a spoke is looked at
  once more between two looks that find the surface unturned, where a
  valley's fill can lie, and the triangles between two spokes join rings
  that lie level on them
  ([research, section 18](research/smooth-and-rounding.md)).
  **Through sides** are cut from the form. The closed shell is laid out and
  moved onto it, then each opening's straight cutter is subtracted (Through,
  below): the outline it has on the plain shape, straight down the face's
  normal, so a hole keeps its size while the surface moves in under it. The
  rays that size a cutter are run against the form's two skins
  (`crossings` in `src/solid/form.js`). With Rounding the flare at the
  cutter's top follows the outer skin round the rim: at each rim point it is
  the arc between the hole's wall and the skin's slope there, ending 2% of
  its radius over the skin, and smaller where the skin falls away steeply.
  The form brings the outer skin down toward where the holes of neighbouring
  faces run into each other, so it cannot always take them: not where two
  holes would come within a quarter of the border (0.4 mm at least) of each
  other on the outer skin (between their flares, where rims are rounded),
  where a rim would leave the form or meet it at under about 12°, where the
  form stands over a face's plane above its opening, where a hole cannot
  open without coming out, or where a rounded rim lies lower on the form
  than its hole may be cut (a cutter ends under its rim's arc, and no
  deeper than the rule that sizes it ends any).
  **Smooth is then held** at a whole setting under the one asked for whose
  form does take them, and the status says which. The search halves 0 to
  100 the same way whatever was asked, so every setting past the last that
  fits gives the same shape: a cube with the default border holds at 87%
  from 88% on. What each setting tried came to is kept beside the
  pipeline's caches, under everything but Smooth, with the shell built at
  the held setting: a further Smooth past the limit on the same shape is
  answered from there, and builds nothing that an earlier one built. Where
  no setting fits, the shape keeps the fillet below, at
  the Smooth asked for, with a status line of its own. It keeps the fillet
  too where the cut shell does not come out as one body with a hole per
  opening (a border cut loose, two holes joined inside the wall): those
  checks look at rims and rays, not at all two cutters can do to each other
  under the skin, so the result is counted. Break out is not counted (it
  cuts through neighbours on purpose). Where the fillet cannot build the
  shape either, it is refused as the fillet refuses a hole that would come
  out through a neighbour, with the same ways out (Break out, Straight
  sides, a thinner Wall or a wider Border).
- When **Subdivide is None** on such a shape, or where no form can take
  its **Through** holes, Smooth runs directly in the
  solidifier (`buildEdgeRounding` with `roundValleys: true`), replacing sharp
  corners and spike tips with spherical dome caps, sharp ridges with
  cylindrical fillet strips, and concave spike valleys with concave circular
  fillet strips and harmonic saddle patches, while keeping each face's flat
  interior in its original plane and leaving the face openings completely
  unchanged in size and outline.
- When **Subdivide is Once or Twice (`subdiv > 0`)**, `subdivideSkeleton`
  projects subdivided vertices onto the rounded parent solid (each convex cell
  inset by $R = s \cdot r_{\text{in}}$ and expanded by $R$, with Grid quads
  split along their canonical $(F_f, V'_a)$ diagonal when `soften > 0`),
  keeping flat face interiors in plane while rounding corners and edges inward.
  The sub-faces stay flat between their moved corners. That skeleton is the
  shape: sheets are cut from it, and face numbers, the size readout and the
  print-risk marks are read from it.
  The **printed shell** of such a shape is curved, as at Subdivide None. It
  is laid out on the same faces with their corners where they were before
  Smooth moved them, so every sub-face lies flat in the face it was cut
  from, and each vertex then moves along its ray onto the form of the solid
  the shape was subdivided from. The surface is the one Subdivide None has
  at that Smooth, carrying the sub-faces' borders and openings; the seams
  between sub-faces are no edges of it. The shell rests on the plane its
  resting sub-face was cut from (a facet of the smoothed skeleton cuts under
  the form), and Wall and Border limits are read from the flat layout.
  **Straight sides** run down the form's own normal at the middle of each
  sub-face, not down the normal of the plane it was cut from, which the skin
  can lie far off (up to 55° at the corner of a cube smoothed to a ball).
  **Through sides** are cut from the flat facets still: the shell is built
  on the smoothed skeleton as before, and a status line says so. So is the
  shell of a shape no form holds on (spiked on some faces and dimpled on
  others).

Operation order is fixed and load-bearing: **jitter → dual → truncate →
spike → subdivide → smooth**.
Jitter distorts the simple base form (plane perturbation on regulars, point
jitter before the hull on parametric bases), dual swaps faces for vertices
while the solid is still simple and convex, truncation cuts corners,
spike erects pyramids or dimples, subdivision adds resolution, and smooth
fillets convex edges. Running jitter after subdivision would perturb
families of near-coplanar sub-face planes, most of which stop binding —
silently discarding the subdivision and smoothing. Jitter after spike is
not offered: surface mode would snap every vertex to unit radius.

**Jitter is available on every base.** On regular bases it perturbs face
*planes* (small tilt and offset) and rebuilds vertices by re-intersecting the
planes through the dual hull — faces stay planar convex polygons, so a
jittered cube is six wobbly quad frames and every solidifier guarantee holds.
Vertices where four or more faces meet split into short edges that grow
gradually from zero with amplitude. On the random base jitter moves the
points themselves on the sphere; those hulls are already triangulated, so
face count is continuous there too.

### Hull, skeleton, and scale

QuickHull closes the point cloud. Coplanar facets are merged using a
size-relative tolerance for regular generators (jittered regulars keep the
merge: their jitter perturbs the merged faces' planes afterwards). Random
bases with nonzero jitter skip the merge entirely — jittered points
are almost never coplanar, so merging would be a no-op with over-merge risk —
and the hull triangles become the faces.

The resulting normalized `Skeleton` is the central shape representation. A
single uniform scale converts it to millimetres. The primary interaction is
free scaling by overall size; the UI continuously reports bounding dimensions
and edge minimum, mean, and maximum. Hovering or selecting an edge reports its
exact length.

For a regular shape, entering an edge length is an alternate way to set the same
uniform scale because all edges are equal. It is not a second independent size
parameter. Constraints that preserve a target mean or selected edge while the
shape changes are future workflow features tracked in the roadmap.

Before additional generators are accepted, skeleton validation must check
finite positions, valid face indices, planarity, non-degenerate faces and edges,
closed edge adjacency, and consistent outward rings.

### Shell

Version 1 supports three combinations:

- solid with closed faces;
- hollow with closed faces;
- hollow with one opening per face.

Openings require a hollow shell because their rims close against the inner
surface. Solid bodies with through-holes require a different construction and
are deferred.

A hollow shell's inner surface is a copy of the outer mesh with every vertex
displaced inward, so shared vertices stay exact and the shell is watertight
by construction. Wall thickness specifies the minimum thickness; the actual
range is reported. (With Rounding or Smooth that is so behind the flat of
each face. Behind a rounded edge or corner the wall can be thinner than the
range says: the range comes from the corners' moves, and the wall behind a
rounding is measured only under Even walls, at the corners whose inner
rounding is drawn in. What is measured there, and how far the wall as
built falls short of the range, is described further down.) **Inner wall**
(`wallMode`, in Build → Advanced) picks the displacement:

- **Even** (default) moves every face plane in along its own normal by the
  wall. Each skeleton corner moves to the point where no incident face plane
  is closer than the wall and the excess is least (`fitCorner` in
  `solid/offset.js`; up to 10 planes it tries every active set, above
  that it descends from a feasible point in a frame scaled so the fit is
  well conditioned, dropping any axis no plane leans on, so a pole where
  Smooth gathers hundreds of planes, or a crease of them, still fits in a
  few steps, each linear in the planes). That is exact where the
  offset planes meet in one
  point (every three-valent corner, every regular solid) and slightly thick
  where four or more planes meet without one: the icosidodecahedron keeps
  1.40–1.54 mm, as under Scaled, and spike valleys reach about 1.8× the
  wall. Corners joined by an edge shorter than 5% of the smallest inradius
  move together, so Distort's split corners don't fold. That needs one
  move that keeps the wall from every face plane the joined corners touch.
  On a dense shape there may be none: at Subdivide Twice 95% of a globe's
  edges are that short, its corners join into one group around the whole
  shape, and for planes facing every way the nearest move is no move at
  all. A group with no such move does not move together; each of its
  corners takes its own move. Edge, strip and cap
  points blend their corners' moves; face-interior points (closed-face
  centres, opening rings) use mean value coordinates over the face corners.
  The wall limit is where an inner edge would shrink below 10% of its length.
  That limit keeps every inner edge pointing its own way, but a sliver face
  between two long edges can still turn inside out: the planes either side
  close over it within a fraction of a millimetre of wall. So where the
  wall asked for would leave a face narrower than 5% of the smallest
  inradius less than a tenth of its width, that face's corners move
  together too, and its inner copy keeps the outer shape under a slightly
  thicker wall. That needs one move that clears every face around the
  sliver. A sliver that runs from one face to another facing it (a strip
  planed off the whole length of an edge) has none, and keeps its corners'
  own moves. So do slivers whose corners, taken together, touch more than
  48 face planes: on a subdivided face they chain through the fan centre
  into a patch no single move clears.
  Wider faces are left alone: moving one as a piece would
  drag its neighbours' corners far from their own planes. A wider face can
  turn inside out as well, each edge still pointing its own way: a rhombus
  closing along its short diagonal, or a triangle Truncate leaves between
  steep neighbours. So the wall limit is also where a face would keep less
  than 1% of its area, seen along its own normal (a tenth of its size each
  way; a face that shrinks evenly reaches both limits at the same wall). A
  wall past either limit is refused. Neither limit sees a corner that does
  not move, so every corner must also keep at least half the wall from
  each of its face planes, or Even walls are refused outright and Scaled
  walls are offered. (On a shape star-shaped about the centre a corner
  with its own move keeps the whole wall, less a fraction of a percent
  where two of its planes are all but parallel; only a group of corners
  moved together can fall short.) Slivers move together only from some
  wall on, so the corner moves, and both limits with them, can change with
  the wall. The Wall slider stops at 90% of the first wall that would be
  refused, each wall tried with the moves it is built with. A refused wall
  is told that first refusal and its cause, not the limit it ran into
  itself, and is offered the slider's maximum. (The slider does not go
  below 0.01 mm. Where the maximum is lower, no wall on the slider fits
  and none is offered. That is so on 4 of the 9,796 Even-wall states in
  the sweeps below, two of them a tetrahedron with Truncate 40, Subdivide
  1 and Smooth 80, whose inner edges fold at 0.0000002 mm. It was so
  before the face limit, on the same four, and each builds with Scaled
  walls.) The maximum is worked out once per shape and kept for the last
  few shapes, so that dragging Wall or Rounding does not search for it
  again on every rebuild.
- **Scaled** shrinks the whole surface by `s = 1 − wall / inradius_min`
  about the origin. The face nearest the centre gets the set wall and faces
  farther out get thicker. This is the construction before Even existed, and
  links and project files without the key load with it.

Both need origin-star-convexity, which is why Spike is legal and general
concave offset is not.

There are two opening styles, chosen by `openingStyle`. Both are
`OpeningGenerator`s working purely in the face's 2D frame; the solidifier
does not know which one ran.

**Ellipse** openings are the ring-ball form. The opening is the largest
inscribed ellipse that shares the face's second-moment shape, centred on the
area centroid, under the same centroid scale (1 − border) as the polygon
inset. The construction is affine-invariant: it is the incircle on a regular
polygon, the Steiner inellipse on a triangle, and the midpoint-tangent
ellipse on a parallelogram, so neighbouring ovals meet a shared edge at the
same point. The ellipse always lies inside the polygon inset, so Border keeps
its meaning as the narrowest strut and every limit sized for the polygon
(border ceiling, rounding band allowance, rim clamp) holds unchanged. Fillet
does not apply and is inert. Ovals fill about 60% of a triangle, 79% of a
rhombus and 91% of a hexagon, so the form reads as rings on the pentagon and
hexagon cells a Dual produces, and as a perforated ball on triangles.

**Polygon** openings use a centroid-scaled inset and tangent fillet. Fillet is authored as
a radius in millimetres; a face whose opening cannot fit the requested radius
clamps it locally, and the applied range is reported. The slider's ceiling
is the room of the face with the least, among the faces wide enough for an
opening: on the outer face, which the skeleton and the border tell, and
at the inner end, where the built shell says which faces it closed
(further down). Where no shell is built, as for a state that is refused,
a face too narrow at its inner end still counts. On a sliver face a
fillet near the largest that fits pulls the opening off the face centroid
the opening is laid out around. Where that would put the centroid outside
the opening, or within 0.1 mm of its rim, the face keeps its unfilleted
opening. The rim is measured as it is emitted, segment by segment between
its samples (under Through sides, the cutter's): on a sliver the samples
can all lie far out while a segment between two passes the centroid
closely. An ellipse is held to the same measure. Where its samples are too
few across a sliver, the rim built from them cuts straight across the
ellipse, and the face takes the bare inset polygon, whose straight edges
are built exactly. A face whose built rim would still come within 0.1 mm
of the centroid stays closed. The smallest opening reported, per face and
for the shape, is this same measure: twice the built rim's distance from the
centroid (under Through sides, the cutter's, less the most the nudge on its
points, below, can bring an edge in), not twice its nearest sample's. It is never over the opening as designed, and falls short of it
by what the rim's straight segments cut off a curved outline. Where the
opening is round at the middle of a side (an ellipse, or a small triangle
whose fillet fills it) that is about 3% at Normal quality, 10% at Draft
and 1% at Fine; along a straight side it is nothing. Each face boundary is
subdivided globally so adjacent faces share identical points. The opening is
sampled on matching centroid rays, preserving the prototype's non-intersecting
annulus construction. Spike does not change this: openings still require
hollow, and each unmerged pyramid flank is one opening.

A face with no room for its opening stays closed, reported as a warning
with the count, split by cause where both occur: too thin for an opening
(under Through sides, too small to cut through), or no room for one
inside its rounded edges (less rounding opens those again). The first is
a face whose opening would be under 0.2 mm across on the outer face
(twice the centroid's distance to its nearest edge, scaled by 1 − border;
for an ellipse also its own minor axis, which can be shorter).
Under Even walls with Tapered sides the opening is held to the floor
where it meets the inner surface too (further down).
Through sides are held to the same measure, and also to the opening they
cut, sampled at a few angles (which alone can read a narrow opening a few
percent wide).
These widths are exact far beyond what the floor needs. The one that loses
digits is an ellipse's minor axis, whose sums cancel more the longer a
face is for its width: on a face 200 mm long with an opening at the floor
it is right to a tenth of a billionth of itself, and it takes a face ten
million times longer than wide to be a percent off. Of the
2.3 million widths held against the floor in the states measured further
down, none comes within 0.00001 mm of it.
Nothing that narrow prints, and the two walls of a slot microns wide, each
leaning its own way under Even walls, cross. With Rounding or Smooth it is
also a face whose centroid cannot see all of its outline: the strips have
moved the outline off it, or dented it so that an edge runs backwards seen
from there, and the opening and its band are laid out along rays from the
centroid. And (not under Through, which cuts its openings out of the
closed shell) a face whose outline the strips have moved in past its
opening. These happen on needle faces (Subdivide or Truncate on a distorted
shape leaves triangles tens of millimetres long and a fraction wide),
where a corner's trim can exceed the face's width. The border and fillet
ranges reported for the shape leave closed faces out, as the smallest
opening does, and with every face closed there is no thin-border guidance.
A closed face is fanned
from its centroid, or from the mean point of its outline where the
centroid cannot see all of the outline: seen from the fan point, every
edge must run the way the outline does. Being inside the outline is not
enough. Where neither point sees all of it, the fan starts at the middle
of the part of the outline's inside that does: what is left of the
outline's box once each edge has cut away the side it faces away from. An
L has such a part, its corner, with neither of the two points in it; a U
has none. That middle is taken only with a micron of room to the line of
every edge, and if the fan from it keeps its area in the single precision
the mesh is stored in: a fan from nearer an edge does not hold there. It
can lie close to the outline, so it is put at the outline's own depth
there (the depths of the outline's points, by mean value weights), not in
the face's plane, which Smooth can leave the outline standing off. The
inner side is fanned from the same point carried in with the face, or from
the inner outline's own mean point, or from the middle of that outline's
own such part, by the same tests. Where none of these serves, the fan
starts at the first of them all the same, and the face is counted in the
warning below. In the 1,200 states of the sweeps below, the third point
changes 23: each names fewer faces in the warning (444 in all, from 611),
ten cross in fewer places, three of them nowhere, and none in more. Among
the 9,000 further states it changes 361: 360 name fewer faces, 106 cross
in fewer places, five of them nowhere, and six that already crossed in
five places or more cross in one to nine more.

Under Even walls with Tapered sides the 0.2 mm floor is held at both ends
of an opening. Each point of the rim is carried to the inner face by its
own blend of the corners' moves, so under a thick wall the two sides of a
small opening lean towards each other, and one that passes the floor on
the outer face can meet the inner surface a few hundredths of a millimetre
wide: the slot described above. The inner rim is measured as it is built,
across its own centroid (twice the centroid's least distance to the rim,
segment by segment), because the inner face has moved off the point the
outer rim is laid out around. A face under the floor there stays closed
and is counted with the faces too thin for an opening; under a thinner
wall it can open again. A face under Straight sides that keeps Tapered
ones (below) is held to it as well. The inner rim is known only once the
inner faces are fitted, and the fit has taken the face as open by then:
what it found of the face's band is dropped with the band, and the closed
face is fanned and reported as any other.

In the 1,200 states of the sweeps below, none of which has Through sides,
this closes 41 faces on 17 of the states that build, and among the 9,000
further states 214 on 84. Their openings were down to 0.05 and 0.04 mm
across at the inner end and at most 0.8 and 1.3 mm at the outer, both
across the rim's own centroid. Of the 531 thousand inner rims held
against the floor in those states, the nearest is 0.00005 mm from it.
With those faces open, 74 of the 101 states crossed somewhere and 35 on
such a face, each of the 35 with the warning below. Closed, 29 of the 35
cross in fewer places, one of them nowhere, and none of the 101 in more;
the warning names fewer faces on 40 of them, on five of those none. The
Fillet slider's ceiling leaves these faces out, as it leaves out a face
too thin on the outer face (under Through sides, with the cutter's nudge
taken off, as the shell measures it). On 37 of the 101 states one of them had the
least room, and the ceiling now goes by the faces left: it is 1.3 times
as high at the median and 4.3 times at most, was at most 0.29 mm on those
states and is at most 0.43 mm. No mesh, warning or other limit changes
with it.

Elsewhere the floor is held on the outer face only, and an opening can be
narrower where it meets the inner surface: under Scaled walls the inner
rim is the outer one scaled by `s`, and Straight sides clip it to an inset
of the inner face. (A Through cutter is as wide at the inner end as at the
outer.) Of the 141,178 openings on the sweep's 1,037 states built with
openings, 221 are under 0.2 mm across at the inner end, on 16 states, down
to 0.05 mm: 127 under Scaled walls with Tapered sides (13 states) and 94
with Straight sides (3). Their outer ends are up to 1.4 mm across. Two of
those 16 states cross, neither on such a face. No outer rim is under the
floor on any state: the narrowest, measured as the floor measures it, is
0.20004 mm.

**Sides** (`openingAxis`) sets the direction of the opening wall through the
shell. Under **Tapered** (`center`, default) each inner opening point is its
outer point moved the same way as the inner face around it: `s ×` the outer
point under Scaled walls (the origin ray), the mean-value blend of the face
corners' moves under Even (the origin ray again on a regular solid). Walls
lean on off-axis faces (up to ≈20° on the icosidodecahedron) and holes taper
inward.

Under **Straight** (`normal`) every inner opening point starts directly
below its outer point, at the inner face's depth there, so the wall runs
along the face normal. The inner rim must keep a flat of
`min(0.4 mm, ½ × the outer border)` along every inner edge. A point that
would come closer moves back along the ray from a centre `o` until it sits
on that inset (`straightRing` in `geom/annulus.js`); only the stretch of
wall beside a tight edge tilts, and the rest stays straight. `o` is the face
centroid when it clears the inset, otherwise the centroid of the opening
clipped to it. The moved points are the radial boundary of that clipped
convex region about `o`, so they stay in ring order and the wall quads
cannot fold. They no longer share rays with the inner boundary samples, so
the inner face band is triangulated by an angular walk about `o` that never
emits a triangle that turns over (`zipperBand`); a band where every triangle
keeps its orientation is a true annulus. A face where less than 5% of the
opening fits the inset, or whose band cannot be walked, keeps Tapered.
Under Scaled walls the same construction applies to the scaled inner face.
On a form (Smooth, above) it runs in the plain inner plane as the centre
sees it, on where the walls have to start for them to stand straight after
the move; the wall-that-keeps-them-straight figure is not given there.

An inner edge moves in linearly with the wall, so each edge stays clear of
the opening up to `wall × (outer clearance − flat) / (outer clearance −
inner clearance)`. The smallest of these over every face is the thickest
wall that keeps every opening straight (`metrics.normalStraightWallMm`).
Openings that tilt by more than 1° anywhere, or keep Tapered, are a status
warning with the worst tilt and that wall. Rounding does not widen the
required flat: a straight wall wins, and the rim radius on a tight face
shrinks to the inner flat that is left.

Under **Through** (`through`) the solidifier builds the closed hollow shell (faces as
plain polygons, no edge subdivision), then subtracts one straight cutter per
face with a mesh boolean (`solid/csg.js`, manifold-3d). The library is
about half a megabyte of WebAssembly and loads on first use: the app waits
for it before a build that cuts (`loadCsg`, `needsCsg`), headless callers
await `loadCsg()` themselves, and a build that cuts without it is a
validation error on Sides. A cutter is the
opening ring extruded along `−normal` (`solid/through.js`). Its depth comes
from rays cast from the opening. Each ray caps how deep the cutter may end
without coming out anywhere: at the cavity's far side, or at another face's
outside for a ray through wall only. A ray that only grazes the cavity — its
pass is under 5% of the wall, as when the rim lies over the inner face's edge
or over a sliver of cavity inside a spike — does not set the far side; the
cutter may run into the wall beyond by up to a quarter wall, as long as half
a wall stays before the outside. Under that cap the cutter opens as deep as
there is room: it ends past the deepest entry into the cavity that still
leaves room before the cap, halfway into that room and at most a wall (plus
rounding) past the entry. Rays that reach the cavity only deeper — through a
neighbouring spike's wall, say — keep a floor, as parts of an opening over
solid wall do; cutting down to them would come out through the neighbour.
The cutter must at least open through the face's own wall. A hole may run
into neighbouring inner faces, and overlapping cutters merge. Two cases are
validation errors: the face's own wall can't open before a ray comes out
through another face's outside (sharp ridges; Fix → Straight), or no part of
the opening reaches the cavity (Wall). Openings under 0.2 mm across stay
closed, reported as a warning. On a Smooth form (above) the same cutters are
subtracted once the shell is on the form, with their depth from rays against
its skins; an opening that would be one of those two errors there sends the
shape to the fillet path, which decides.

**Break out** (`breakOut`, in Build → Advanced, active under Through only,
default off) lifts the first error. Such a face cuts as shallow as opens its
own wall, past the cavity's far side if need be, ending at most a quarter
wall past the entry, and notches the neighbours it crosses; faces that open
without coming out are cut exactly as without Break out. Crossing cuts can
free pieces; the largest connected piece is kept and the rest are dropped,
reported as a warning with their count and volume. Rounding keeps Stage-2 edge strips on the
closed shell's outside and gives each cutter a quarter-circle flare at the
top, so the outer rim is rounded; the inner rim stays sharp. When no edge's
radius exceeds the wall, the cavity is the sharp inner polyhedron — the
surface one wall inside a ridge rounded by r ≤ wall — rather than a copy of
the rounded outside. A copy would round the cavity's ridges and spike tips
with the full radius, leaving material along them that the cutters trim into
thin rods or loose pieces. Larger radii keep the copied cavity. Cutter
vertices get a fixed nudge of up to 1e-4 × the largest inradius along each
axis so cutter features never coincide exactly with shell planes. That can
bring a cutter edge up to √2 nudges nearer the face centroid (5.7 µm on a
shape whose largest inradius is 40 mm), and the cutter's clearance from the
centroid is taken that much less, for the 0.2 mm floor and for the opening
reported. The boolean output then has edges
shorter than 1e-5 × the part size collapsed (only where the collapse fuses no
other edges and turns no triangle by more than 60°), and flat triangles — a
corner within that distance of the opposite edge — removed (`collapseCoincident`,
`fixFlat`). A flat triangle is flipped with its neighbour across the long
edge, which splits the neighbour at that corner, when neither result is flat;
otherwise (a fan over several corners on one line) the corner slides along
the line onto the nearer end of the edge, only where every triangle around it
stays within the tolerance of its plane, keeps its orientation, and a flat one
stays flat. Left in place, such a corner can sit a fraction of a micrometre
on the right side of the edge in double precision and cross it once the STL
export rounds positions to float32, folding through its neighbour. Through costs
5–10× a Tapered build (≈0.5 s on the 288-face globe, ≈4 s at 2,000 faces).

**Rounding** (`roundingMm`) is a separate Build parameter that softens every
hard edge of the model: quarter-circle roundovers on the opening lips (outer
face → opening wall, and the inner mirror) AND circular-arc strips along every
dihedral edge with sphere-patch fans at corners — a rounded cube is a die.
It never changes the opening outline in-plane or the flat face planes.
Default `0` keeps the hard construction byte-identical. Rounding applies to
every depth/face mode (dihedral edges always; rims when hollow+open). On a
spiked mesh only convex ridges and apexes take a radius; reflex valleys
stay sharp.

Subdivide seams that stay coplanar with their parent face are **not** rounding
features: Stage-2 follows the parent (macro) graph so a subdivided icosahedron
rounds the original 30 edges rather than leaving sharp midpoints on the 4:1
split, and every side of every face keeps its edge sampling in the face's
boundary ring: a seam carries the samples itself, and a rounding strip carries
them on each stretch between two subdivision vertices of its parent edge, not
once over the whole edge. A face's opening is built from its samples along the
rays to those points, so it follows the same outline as without rounding.
(Spread once over the parent edge, the samples would leave a subdivided
face's side on it one to four points, and its opening a chord across its own
outline.) A stretch too short to hold its samples apart keeps its two ends
only.
Smooth bends those parent groups out of plane, but they remain one macro
face: Smooth already rounded the creases between siblings, so Rounding fillets
only the parent edges — bent chains, one strip per straight run, mitred at
each subdivision knee by averaging the two strip columns. A strip's quads
wind against the face rings beside it, not by their own normal: Truncate
and Distort can leave a run a few microns long under a band half a
millimetre wide, and a knee mitre or an end-row merge can move its end
column past its first sample, which turns that quad over. (Such a strip
still folds, and the shape may cross itself there. It is built, not
refused: on the two regression shapes the end goes back 0.05–0.39 µm, and
of the pairs of triangles that cross, 44 of 3,428 are at such folds. The
rest lie elsewhere on those shapes, and both carry the "could not be
fitted" warning.) As a safety net any
crease whose rolling-ball band would be narrower than 0.1 % of the
circumradius stays sharp (a micrometre strip is degenerate in float32). Rim
lips are rolling-ball fillets between the face plane and the actual opening
wall (under Tapered it follows the origin ray, so it leans on off-axis
sub-faces); on-axis and Straight lips are the quarter circle. On a Straight
face whose wall tilts, both lips run along the ray from `o`, so a lip stays
on the same ray as its opening point and neighbouring lips cannot cross; if
the inner lip's outer ring would cut a corner of the inner face, its radius
halves until it fits, or the rim stays sharp. The band from the outer
boundary to the outer lip's first ring is paired index for index, but the
boundary samples lie on rays from the centroid and the lip's on rays from
`o`: on a needle face a lip point can come so close to the boundary edge
that a triangle of its quad turns over. That quad is split on its other
diagonal (`bandSplits`; both rings lie in the face plane, so the rim keeps
its shape and radius; where Smooth leaves a subdivided face a little out of
flat, the boundary ring is off that plane by as much, and the two cuts differ
by no more, a few microns). Where neither diagonal holds, the radius halves
with the inner lip's, or the rim stays sharp. An internal invariant failure during rounding
does not emit a corrupt mesh — the last valid preview stays on screen.
Before the mesh is checked, an edge whose two ends are one point in float32
(the STL's precision) becomes one point, and the triangles on it go: on a
parent face Smooth has bent, two strips' ends at a corner can stay microns
apart on nearly one ray from the face centre, and the opening's points on
those two rays then coincide. Only along one surface: an edge through the
wall with no length means a wall that is not there, and that mesh is still
refused. And only where the edge's two ends share no neighbour but the
corners opposite it, as in the boolean's own collapse below: elsewhere it
would fuse two other edges, or pinch the surface to one point that two
sheets meet at, which the edge checks do not see. Such an edge stays, and
the mesh is refused. Through's boolean makes its own mesh and is not
touched.
The STL holds the shell placed on its resting face, or a split half on its
cut, and placing turns and moves it before the file rounds it to float32
again, so two ends a float32 step apart where the mesh was checked can be
one point there. The placed mesh is checked too: such an edge becomes one
point in the same way and within the same surface. A corner a few
nanometres off the long edge of its triangle can also land on that edge;
where the corner and the edge are on one surface the edge is flipped, so
the triangle on its other side is split at that corner and the flat one
goes, with the surface where it was. That triangle must have area: a
flat one has no halves, so it is flipped by itself or refused, and the
corner's flip does not take it away. Across the wall either would leave a
wall with no thickness, and stays to be refused. The shell names each
point's surface (outer, inner); a split half keeps the names, and a cut
point on an edge through the wall is on neither: two such points can be
either side of the wall, so they are not made one, and no flip is made at
one. A mesh that names none
(Through's boolean) is not repaired. A print-clip plate is solid, one
surface, with its triangles sharing their points. Every placed mesh is
checked, not only one with a triangle of no area: a wall thinner than a
float32 step (7.6 nm, 100 mm from the origin) has its two surfaces on one
set of points there, and no volume. Where only some walls are that thin
the solid keeps its volume, so the inner surface is also measured against
the outer one, triangle by triangle: where two come within a sixteenth of
a float32 step at the mesh's largest coordinate (0.48 nm, 100 mm from
the origin), on or through each other, and were farther apart than that
as built, placing closed the wall, and the shape is refused. As built is
measured on the triangles the shell had before placing, not on repaired
ones, since a merged edge makes a triangle that was not built; a
triangle a flip made is always measured. With one test on both sides, a
pair that placing does not move apart is never refused, such as a wall
of 0.95 nm at z = 1, which float32 holds exactly. Two triangles that
already touch or cross as built are left. The folds Smooth leaves, which
the build warns of, are such: 13, 12, 130 and 101 pairs on four shapes in
the wall-mode and recovery tests. A triangle through the wall, at a rim
or on a cut, meets both surfaces and is not measured. Triangles are
mostly wider than the wall, so their boxes overlap across it and each
such pair is tested against the other's plane: about 20 ms on a shell of
95,000 triangles and 60 ms on one of 575,000, each time a shape is placed
(built, written, or split on a plane). A placed mesh that still fails the check is refused
when the shape is built, and a split plane whose half fails is passed
over. Where an edit numbers the faces anew and the app keeps the shell on
the face it rested on, that pose is checked the same way (`restOnFace`).
Of the 68 regression states, 2 had edges that placing makes one point: 1
and 6 of them, whose 2 and 12 triangles had no area in the STL.
One state in the wall-mode tests had such a corner, 2 nm off its edge,
and so did a plate of welded corner clips in the sheet tests (connectors
since).

Clamping is **proportional per feature**: each edge clamps its tangency width
$w = r \cot(\omega/2)$ to its own two faces' local flat allowances (60% of the
border band along that edge on open faces, 80% of the centroid–edge distance on
closed ones) and corner trim ($0.45 \cdot \text{len}$, and a millionth of
the edge short of its first subdivision vertex from that corner: that vertex
is a corner of the faces beside the edge and needs its own strip column, and
at Subdivide 2 it sits a quarter of the way along, within reach of a needle
corner's trim; a trim that ended on the vertex would drop its column),
and each rim to its face's remaining flat and wall — one small feature never
caps the whole model. The applied range is reported as `metrics.roundingMm` {min,max}; the
slider ceiling (`limits.roundingMmMax`) is computed over the macro-edge graph
and opening rims so the top of the slider equals the largest radius the model
can apply. Hollow depths mirror the rounding on the inner shell through the same inner
displacement as every other vertex; under Even walls each strip column
moves with the two nearest vertices along its edge (its corners, or a
subdivision vertex on the edge), weighted by its position between them
along the trimmed strip, so a strip's end column moves exactly with its
corner cap and a column at a subdivision vertex moves with the faces
beside it. Under Even walls a rim whose inner lip ring would cut an inner
edge between samples (tiny faces, where the inner boundary and the inner
opening move by different blends) halves its radius until the band from
the lip to the boundary keeps its winding, or stays sharp.

Under Even walls the inner faces are smaller than the outer ones, and the
copy of the rounding is sized for the outer ones: each corner's strip ends,
inset corners and cap move as one with the corner. Under a thick wall a
tiny face (what Truncate leaves of a vertex) can be a third of its outer
size, or another shape where a corner's inner position is a best fit. So
each face's inner band is checked before anything is emitted: every quad
from the inner boundary ring to the inner opening must keep the winding
its outer ring has in the face plane (on a closed face, every triangle of
the fan from the middle), and the ring must sit on the inner face, rising
no more than a tenth of the band's width off the slope the opening has
along that ray. The opening here is the one Centre lays out, for Straight
sides too, whose own layout comes later and differs a little. Where a
quad fails, the inner copy of the rounding at the corners its two ring
points move with halves about the corner, strips in between blending, and
the faces are checked again, up to six times and once more after the
last: towards the sharp inner corner a shape without Rounding has. The
outer surface takes no part in
this, and a shape whose inner faces all hold builds the same bytes as
before the check existed.

Drawing a corner's inner rounding in also moves it towards the outer
surface, which keeps its rounding, so the wall behind that corner is
thinner than the one asked for (behind a square ridge rounded by 3 mm, a
1.4 mm wall is 0.76 mm once the rounding is drawn in all the way). Each
halving is therefore checked at every inner point that moved
(`solid/clearance.js`). One check is the point's distance to the outer
surface: to its strips and caps and to each face up to its ring, the sharp
edge of a valley that is not rounded included. A face is measured as it
is built. A closed face is the fan to its ring, from the same point. A
face with an opening is its border, from the ring to the edge of the
opening, and a fan that closes the opening: the face counts as whole, so
that the distance is the wall and not the width of the border. With Smooth
the mitre of two rounded edges can leave a ring a few tenths of a
millimetre off its face's plane, and the fan or the border follows it. The
rounding of an opening's lip is not followed. Its radius is fitted to the
inner surface once that is placed, and its arc lies within the border's
own depth. The border is taken flat to the edge the lip is rounded from,
where the built one ends at the start of the lip: with a ring off its
plane that is up to 0.03 mm further from an inner point in the sweep
below, and 0.07 mm among the 9,000 states. (A triangle of the surface
without area is measured as the line it is, and one under a thousandth as
high as it is long by its three sides and its plane. Which part of a
triangle a point lies over is told by sums that cancel to the triangle's
area, and on a needle they are rounding alone: to one 20 mm long and a
millionth of a millimetre high, on its own, they gave a distance up to
0.18 mm too long, never one too short. About one triangle in 500 of the
surfaces measured is that thin. With its neighbours around it the
difference is small: of the 133 million points asked about in the states
below, 26 were measured too far, by 0.00001 mm at most and all on one
state that fails to build either way, and no state is built differently.)
The other check is whether
the straight way the point moved leaves the shell through that
surface, because a point that has come out on the far side is as far from
it as one that kept its wall. The way leaves if it passes out through more
of the surface's triangles than in. Through a side or a corner that
triangles share it could be counted at some of them, at all or at none, so
such a way is gone round instead: a millionth of the surface's size to one
side, along, and back, with both its ends where they are. So is a way
within a billionth of its length of a triangle held as a line, one whose
two sides at a corner are within a millionth of a millionth of a radian of
one line. Such a triangle can still have some height, which the rims of
the triangles beside it need not reach across: a way through it there
would be counted at no triangle at all. (Of the 186 million triangles of
the surfaces in the states below, 3,557 are held as lines. The 34 of them
on states that build are 0.00000000000006 mm high at most, which is the
rounding of their corners' places, and the rest are on states that fail
to build. No way asked about passes within a billionth of the length of
one, so no state is built differently.)
On which hand a way passes each of a triangle's three sides is told by a
sum of its own for each side, which does not need the triangle's normal,
and whether the way reaches the triangle's plane between its ends by the
heights of its ends over it. Each sum's rounding is bounded by the sizes
it is summed from, and a way with a sum within that bound of the value
that decides is gone round, like one through a rim. (The sides used to be
told from the place where the way meets the plane, worked out from the
normal, and a thin triangle's normal is a difference of products that
nearly cancel. Tried against arithmetic without rounding on 589,522 ways
at triangles turned and moved off the axes, that test put a way through a
triangle's middle beside it, or one beside it through it, from a triangle
a ten-millionth as high as it is long on: of the ways that pass clear of
the sides and of their own ends by a hundredth, and not along the plane,
0.5% down to a hundred-millionth, 11% down to a billionth, and a third to
nearly half below that. The sums answer none of the ways wrongly. They go
round 1% of those clear ways on triangles down to a hundred-millionth as
high as long, 4% down to a billionth, 7% down to a ten-billionth and up to
a fifth below, where a sum's rounding is as large as what it has to tell,
and 0.2% or fewer on fatter ones. Of the 186 million triangles of the
surfaces in the states below, 105 are under a ten-millionth as high as
they are long without being held as lines, on 16 states, 12 of which fail
to build. On the 78 million pairs of a way and a triangle asked about
there, the two tests answer the same but for three, on two states: a way
along a triangle's plane, which the old test could not tell from one
through the triangle, passes beside it. No state is built differently.)
A way that still cannot be counted has an end within a billionth of a
triangle's size of the shared side itself, or on a triangle as near its
plane as the sums can tell, and counts as leaving: of the 40 million ways
asked about in the states below, 26 are gone round and none is left
uncounted.
A halving that brings a point within half the wall of the
outer surface, or out through it, is taken back, and the corner keeps the
size it had from then on. A point that was already that close may stay,
not come closer, and one that already stood outside may stay there.
A halving is taken back as well where it leaves a triangle of the inner
rounding without area. The mesh is stored in single precision, where three
points of a small rounding, a little off one line, can come to lie on it,
and a mesh with such a triangle is refused. The faces a halving taken
back leaves folded go on to the second layout and the warning below. The
thinnest wall measured at the corners that stay drawn in is the lower end
of the reported wall range, which is otherwise the range the corners'
moves give: the wall behind a rounding is measured only there. In a sweep
of 1,200 random states it is over 1% thinner than the wall asked for on
82, and under three quarters of it on 14. The status line rounds the
range to 0.1 mm, and shows a thinner wall on 70.

Neither the half nor the reported range is a floor on the wall. The half
is what a halving must leave at the points it moves, and the range is
lowered by those points alone. A corner that keeps its inner rounding is
not measured, and its copy of the rounding can lie closer to the outer
surface than the wall, more often with Smooth. The shells as built were
measured for this: from every point of the inner rounding to the outer
surface and of the outer rounding to the inner, and from the middle of
every side and triangle of each surface to the other, an opening counted
as closed. Of the sweep's 715 states with Even walls, a rounded outline and
no Through sides, 672 do not pass through themselves. On those the wall is
thinner than the reported one by over 5% of the wall on 54 (13 with a
corner drawn in), by over 20% on 20, and under half the wall asked on 5,
all five with Smooth, none with a corner drawn in, and at worst 0.2 mm of
a 1.4 mm wall that is reported in full. It is far more common among 9,000
more states at the extremes (walls from 0.4 mm, Rounding up to 5 mm, Smooth
and Spike). Of those, 8,006 are measured and 5,876 do not pass through
themselves: there the wall is thinner than the reported one by over 5% of
the wall on 2,774 and by over 20% on 1,806, and under half the wall asked
on 1,117, of which 314 have a corner drawn in and 14 report less than
half. Without Smooth it is under half on 9 of 184 with Rounding up to
twice the wall, and on 121 of 610 with over four times. The points of the
inner rounding are where the wall is thinnest. On the sweep's 672, none of
the other three measures finds it over 0.02 mm thinner; among the 5,876,
they find it thinner by over 5% of the wall on 56, by 0.2 mm at most.
Measuring
all those points takes longer than the build itself over the 715 states
(119% of its time), and is not done.

The check for a
way out changes none of the sweep's states. Where a halving takes a point out it
usually leaves too little wall at another, and is taken back for that; it
takes a rounding several times the wall to do otherwise. Among the 9,000
extreme states, 19
have a halving that only this check takes back, and 17 of them are built
differently for it. On 7 of them fewer inner points are left outside the
outer surface (177, from 6,874), on 6 fewer crossings, on none more, and
on 9 more faces in the warning. The check for
triangles lets four states of the sweep build, all with Smooth, three of
them without a crossing. Among the 9,000 it alone takes a halving back on
65, and 62 of those fail to build without it.

A band that still folds, which a sliver face's
can without any Rounding, has its inner opening laid out along the inner
ring's own rays instead: each point as far from the inner face's centre
towards its ring point as the outer opening is along its ray.

Some faces no repair fits: a ring that still stands off its inner face
after the last halving, an inner opening neither layout holds (a band that
only folds against the Centre opening gets the second layout first, and is
not counted if that holds), a closed face no point can be
fanned from (a needle face's inner outline can keep a spur a few microns
long at its tip). They are built as they are and counted, and a warning
gives the count and says they may pass through their neighbours. The count
covers both surfaces, and the advice names only what can change the faces
counted. Under Even walls most of these are inner faces too small for
their rounding, and a thinner wall usually helps, unless every one of them
failed on its outer outline, which the wall leaves as it is. A Scaled
inner surface is a copy of the outer one, and a solid shape has none:
there too the outline itself is at fault, and the warning belongs to the
rounding. Of Rounding and Smooth it names the one that set the radius of
the strips along those faces (of the strips anywhere on the shape, where
none runs along them). An edge is rounded by the larger of the two radii,
so where Smooth's is the larger, Rounding is not what was built, and
turning it down changes nothing. Where each set a strip there, both are
named, Smooth first. Where no strip is built at all (under Subdivide,
Smooth shapes the form and only Rounding sets strips) it names what is
on, Rounding before Smooth, and neither when neither is on.

In that sweep and the 9,000 states, 1,266 carry the warning. Halving the
wall lowered the count on 869 of the 1,102 where a thinner wall is
advised, and on none of the 158 Even-wall states whose faces all failed on
their outer outline. Halving Smooth lowered it on 362 of the 480 where
Smooth alone is named; 291 of those have Rounding on as well, and neither
halving it nor turning it off lowered the count on any of them. Where
both are named (440), halving Smooth lowered it on 319 and halving
Rounding on 68. Where Rounding alone is named, halving it lowered the
count on 178 of 345, and turning it off on 342.

A corner cap is a fan of rings swept from the cap's loop toward an apex
along directions out of the corner sphere's centre X, so the apex must lie
inside the loop as seen from X. On 4+-valent corners with uniform spoke radius,
each ray's radius blends smoothly from its boundary distance $\|b - X\|$ to
$r_{\min}$ so incident cylinders do not poke through the cap as star ridges.
Where strips of very different widths meet (Truncate,
Jitter, Dual) a strip arc can lie on that line or past it, and the apex
aims at the loop's mean direction instead. If that is not inside either,
or any fan triangle ends up facing X (the rings folded), the loop is
filled flat in its best-fit plane. So is a shallow cap, one whose apex is
less than twice the strip-width floor above its loop's plane, if a fan triangle
stands within half a degree of edge-on to X: a ring there can land on a
strip's end column and leave a fin flat against the strip end, which
crosses it once the STL rounds positions to float32. A flat fill (ear-clipped, else fanned
from its centroid) keeps its ear-clip only if no triangle faces the
origin by more than 60° past edge-on: the surface is star-shaped about the
origin, and on a strongly bent loop the best-fit projection can turn a
reflex corner into an ear lying back across a face. Where sharp spokes
leave the raw corner in the loop more than once, each lobe between them is
filled flat on its own, wound against the face rings and strips it shares
edges with: the end of a rounded strip butting into a sharp corner stands
edge-on to the origin, where its normal picks neither side. A face outline that
steps out to a sharp strip end and straight back (a spur of a few microns
where Jitter leaves two faces almost coplanar) drops the spur, whose two
edges only pair with each other; left in, the rim lips on its rays cross.
Two strips that meet end to end on one straight boundary (turning by less
than five degrees), at a vertex where the face across is split into two
nearly coplanar parts, keep one width, the narrower: a rounded strip ending against a sharp one steps the
outline square in, and where that step runs backwards as seen from the
face centre the opening's rays cross.
Arc segment count scales with both the quality preset (`edgeDiv`) and the
subtended fillet arc length so wide roundovers stay smooth under flat shading.

Mesh density is controlled by edge subdivision and fillet-arc sampling. A
user-facing quality preset (Milestone 4) may raise or lower those counts;
it must not introduce smooth shading that makes the preview diverge from the
exported triangle mesh. The viewer uses flat shading so preview ≡ STL.

Border width is authored as a **fraction of each face's apothem**
(`borderFraction`, shown as % in Openings). That scales the frame with every
opening so subdiv, globe bands, and mixed face sizes stay valid without a
global hard-fail on the smallest face. Applied millimetre widths are reported
as a {min,max} range in status. Legacy **constant `borderMm`** remains valid
in hashes, projects, and headless export (`--border=`); exactly one spelling
is authoritative. Printability warnings fire when the thinnest applied border
falls below ≈2.5 mm.

Opening, border, applied-fillet, and applied-rounding measurements are retained
per face and aggregated for status reporting. Metrics must not assume that
faces with the same side count are congruent.

### Orientation

Clicking a face selects it as the resting face. The face's actual plane normal
is aligned with `-Z`, then the shape is translated until its minimum `Z` is
zero. Selection is stored as a skeleton face index; stale indices fall back to a
stable default with a warning. After Spike every skeleton face is a pyramid
flank, so click-to-rest sits on a pointy side; orientation stays valid.

### Model split (session-only)

Viewport **Split** is a print helper, not canonical state: it is never written
to the URL hash, project JSON, or `STATE_KEYS`. While Split is on:

- the panel locks (`inert`) and opens Files, which stays live; so does status;
- the Files tab lists two bed-ready halves (`*_half-a.stl`, `*_half-b.stl`)
  with half B flipped cut-face-down;
- the drawing in Files is still of the unsplit model;
- Share / URL omit the split;
- regenerating the mesh, Undo/Back, or turning Split off clears the preview;
- a **reorient** button (⟳) beside the toggle cycles session-only axis
  alignments ranked by projected overhang of the bed-ready halves (45°
  self-support, area-weighted). Canonical rest is a candidate, not the
  default — a spiked solid sitting on a pyramid flank is often a poor
  split even when it seals. The construction axis, face axes, and vertex
  axes (including spike apexes) are considered, spread-capped so dense
  meshes cannot stall the HUD. Canonical state (faceIndex, URL, history)
  is untouched and the placement reverts when Split turns off; alignments
  that cannot seal are skipped. A relative support readout (mm², not
  grams) sits in the HUD so a reorient click is comparable. A cut-height
  control snaps to valid gaps only and is a seam/shape knob, not a print-
  quality ranking.

Orientation ranking is the printability pass (projected overhang of a
mid-band cut). Once a pose is chosen, the cut plane ranks by **bed
contact then seam**: larger cut area first, a natural seam (an edge
ring the plane can hug) as the tiebreak, then nearer mid-height. Seams
are an aesthetic preference when area is similar — they are not a trump
over a much larger cut. The HUD cut-height slider walks that plane list;
it is a seam/shape knob, not a second overhang ranking. Ranked planes
are tried until one seals; both halves are capped and must pass mesh
invariants, also as their STLs hold them, resting on the cut. A failed
plane or orientation, ranked or picked on the slider, leaves the last
sealed preview in place.

### Export

- Binary STL applies the resting orientation and writes millimetres.
- Seed-dependent filenames include the seed.
- SVG projects skeleton edges from the current camera and retains real units.
- Export compiles through the same `compile()` path as the preview and refuses
  invalid state. When a mesh quality preset exists, preview and STL use that
  same tessellation — there is no separate “pretty” preview mesh.
- More specialized fabrication outputs go through `src/production/`, which
  lists a design's files for the app and the command line alike. See
  [`PRODUCTION.md`](PRODUCTION.md).

## Projects and persistence

A **project** is the durable unit of work. It contains canonical authoring
state plus optional view and descriptive metadata; generated meshes and
exports remain derived artifacts.

Projects use portable UTF-8 JSON files with the extension
`.shapemaker.json`. They are opened, or dropped on the page, and downloaded
locally in the browser, so no account or backend is required. The versioned schema, migration behavior,
canonical serialization, and example file are defined in
[`PROJECT_FORMAT.md`](PROJECT_FORMAT.md).

Project parsing and migration happen before `compile()`. Loading replaces the
current session as one undoable action; saving establishes the clean baseline
without discarding undo history. Unsupported future versions are never
silently overwritten.

URL state is the compact sharing format, while project files are the durable
and human-readable format. Outside Print the URL also carries the process
and its settings, after the state. Optional local recovery may retain an unsaved
session, but does not replace explicit project files.

### Session model (browse → edit)

Choosing a **starting point** (Platonic / icosidodeca / random / named preset)
fills the whole panel with that recipe — a hard reset of Build, Openings and
distort defaults, not a mode switch that preserves those settings. Built-in starts and
presets share one apply path with project Open. In the UI they appear together
in a **Start-from chooser**: thumbnail cards (wireframe previews projected
from each start's skeleton) grouped as built-in shapes and presets. Selecting
a card loads its points (and Form pack) to modify; it is not a lasting Base
mode. Shape controls are size, edge, density, seed, and jitter.

- **Browse:** the draft matches a clean start (or its clean baseline). Clicking
  other starts is frictionless viewing.
- **Edit:** any tweak marks the session modified. The user is drafting from
  that start.
- **Switch while modified:** load the new start and discard the draft with no
  confirm dialog. Safety net is Undo (browser-history snapshots of canonical
  state). Undo must not navigate away from the app.
- Project **Save** remains project files. User-owned preset Save/delete is out
  of scope until a separate “Yours” store is specified.
## Architecture

```text
index.html
vendor/                pinned Three.js, QuickHull, earcut, manifold, fonts
presets.json           named recipes
src/
  compile.js           sole regeneration entry point
  pipeline.js          stage runner and bounded caches
  schema.js            canonical state, control definitions, defaults
  validate.js          state validation and structured geometry errors
  types.js             core type documentation
  bases.js, points/    base shapes
  hull.js, dual.js, truncate.js, subdivide.js, plane-perturb.js   skeleton operators
  skeleton.js, faceframe.js, geom/   shape-independent geometry
  solid/               the printed shell, spikes, mesh booleans
  mesh.js, orient.js, metrics.js, limits.js, split.js
  export/              STL and SVG writers
  sheet/               laser, fold and printed-panel engine: panels, cut, fold, nets, layout
  production/          shape and job to files; used by app and CLI
  main.js, ui.js, controls.js, viewer.js   the app
scripts/               shapemaker.mjs (CLI), acceptance, examples
prototype/             Python reference: geometry, meshcheck, bridge analysis
test/                  fixtures, parity tests, and acceptance references
```

The viewer and UI consume compiled outputs only. Face-local opening geometry is
isolated in `faceframe.js` and `geom/`; shell policy does not depend on a
particular polyhedron.

Preview and export may use different quality settings, but they use the same
solidifier. Pipeline caches are bounded and exclude resting-face selection from
the mesh key. What a solid found out about its Through holes on Smooth's form
is kept the same way, under the solid's key without Smooth.

Project parsing, migration, and serialization are separate from `compile()`.
The parser produces canonical state; `compile()` validates and builds it.

## Validation and metrics

Validation has three layers:

1. `validateState()` checks public parameter semantics and combinations.
2. Geometry stages check constraints that require a skeleton.
3. Mesh invariants detect internal construction defects.

Validation entries have this shape:

```text
{ stage, key, message, clampTo?, faceIds? }
```

The UI keeps the last valid preview visible, identifies the offending control,
and can highlight limiting faces.

Metrics are computed once by `compile()` and include dimensions, triangle
count, volume, edge minimum/mean/maximum, selected-edge length, wall and border
ranges, applied fillet range, minimum opening diameter (of the rim as
built), and the longest
near-horizontal skeleton edge. Placement-dependent metrics use the orientation
matrix.

A hollow closed shell has two disconnected boundary surfaces (outer and inner),
which mesh tools may report as two bodies. This is expected; other version-1
outputs must be a single connected body.

## UI principles

The canvas is primary. The panel is four tabs, one showing at a time, each
captioned with its current value so the design reads at a glance:

- **Shape:** base (start chooser, including named star presets), random
  density/seed, jitter, dual, truncate, spike, smooth, uniform scale. Dual
  carries a short caption (faces ↔ corners). A choice with help (Dual,
  Split) has a ? button beside its label that shows it, for keyboard and
  touch, even while the choice is greyed out; open, the help takes the
  full row. The text also describes each button (`aria-describedby`) and
  shows on hover.
- **Openings:** open or closed faces, outline, border, fillet, and
  subdivide with its split (Radial or Grid), which mostly set how many
  openings there are. Subdivide stays live with closed faces.
- **Build:** what only a printed shell reads: solid/hollow, wall, rounding,
  sides, mesh quality, inner wall, break out; and the resting face and
  material/mass.
- **Files:** every file the design makes, the geometry detail, and project
  save, open and share.
- **Viewport tools:** section plane, optional print-risk overlay, and session
  Split (see Model split above).

`src/panel-model.js` draws the tabs. From 900 px wide they head a column beside
the model. Narrower, the model comes first, then status, the rows, and the tabs
under the thumb. Phone sideways, the tabs are a rail between the model and the
rows. A finger gets at least 44 px, wherever the pointer is one.

Additional principles:

- Free scaling is the default workflow. Measurements update continuously and do
  not require opening a separate dialog.
- The preview is flat-shaded so it matches the exported triangle mesh. Finer
  appearance comes from denser tessellation (quality preset), not smooth normals.
- Clicking or hovering an edge exposes its exact length. Regular shapes may use
  edge length as the scale input.
- Clicking a face is the primary way to choose a resting face; a grouped picker
  is the accessible alternative.
- The reference grid uses 10 mm squares and emphasized 50 mm lines.
- Sliders recompile live while compiles stay under the performance
  threshold (`HEAVY_COMPILE_MS`, 100 ms). Above it, drags update only the
  number readout and the recompile lands on release; a busy badge is
  painted before heavy blocking work so the UI never looks locked.
  Subdivision clicks are predicted heavy from the projected face count
  before any slow compile has been measured. A build sets the measured
  time. A refusal only raises it (`measuredCompileMs` in `perf.js`): most
  stop before the shell and say nothing about a build, but one that builds
  a thin Wall before offering it takes as long as a build. While the draft
  is refused and that time is over the threshold, every edit runs behind
  the badge (`runsBehindBadge`): the prediction scales from the last model
  that built, which may be several edits from the draft.
  An edit that has not run yet is dropped when an Open, a start or a step
  in history replaces the design it was made on: one behind the badge, a
  slider step the panel still holds, and one made while a history step
  waits for the mesh library.
- Ordinary parameter changes preserve the camera view. Reframing occurs on
  first load, explicit reset, or a major size/base change — not on jitter-only
  or seed-only edits. Framing fits the bounding *sphere*, so solids of equal
  circumdiameter occupy equal screen presence (box framing zoomed cubes far
  past round solids).
- A persistent status line says the result first, with the first warning and
  its fix under it, then the busy badge and an Export button that opens Files.
  It is always visible, whichever tab is showing. A failed build says so there
  even while the last good model stays on screen.
- The tab that holds the cause of an error or warning is marked.
- Controls that do not apply stay visible and dimmed (`inert`), not hidden, for
  Shape distort knobs (density / seed / jitter) at minimum.
- Dynamic control limits prevent invalid geometry where possible; structured
  validation is the fallback.
- An edit that changes the shape reduces a Wall, or a border set in
  millimetres, that no longer fits, and the status line says so. The Wall is
  reduced only to 0.1 mm or more, the control's step. Where less than that
  fits it keeps its value and the build refuses it: reducing it further
  would leave a paper-thin wall behind on every later shape.
- A refused Wall is offered the wall that fits. Where that is under 0.1 mm
  the offer is built first (`checkedWallOffer` in `compile.js`) and
  withdrawn if the mesh fails at it, which at such walls it often does. An
  offer that leads to a refusal of another setting by name is kept: that
  refusal has its own fix. The trial's shell is not cached, so applying
  the offer is a build. Offers of 0.1 mm and more are not checked.
- Printing overlays are optional tools, not the default appearance, and never
  communicate only through colour.
- Status separates dimensional/fabrication information from mesh diagnostics.
- Equal canonical state produces an equal versioned URL. Only committed changes
  create history entries.
- The UI visibly distinguishes Browse vs Edit (modified draft) and unsaved
  project changes, and shows the current project name.
- A slim app header shows the product title, version, a link to the source
  repository, and a help control that reopens first-visit onboarding.
- First-visit onboarding (native `<dialog>`) teaches the core loop: pick a
  start, adjust the tabs, click a face to set the resting side, get the files.
  A `localStorage` seen-flag suppresses automatic re-show; this is not
  session recovery.
- A field stacks its label and editable value over its slider, two fields to a
  row; a choice too long for half the panel takes the whole row. Start-from
  stays compact until expanded, and Advanced clusters fold.
- A preview-only section plane may clip the model along bed height for
  inspection; it does not affect export.
- The plate grid carries millimetre labels on major lines; an in-view
  dimension callout complements the status line on wide screens.
- Material density presets yield an approximate mass from compiled volume;
  density choice is a UI preference, not canonical geometry state.

## Deployment

The app is a static ES-module site. It must be served over HTTP(S), not opened
through `file://`.

All browser paths are document-relative (`./...`) so GitHub Pages project sites
work under `/repository-name/`. `.nojekyll` remains at the repository root.
Local deployment testing should serve the parent directory and open
`http://localhost:8000/shapemaker/` to reproduce a Pages subpath.

Project open/save uses browser file input and download APIs. Where available,
the File System Access API may improve repeated saves, but it must remain an
optional progressive enhancement.

## Verification

- Numeric fixtures compare JavaScript geometry helpers with the Python
  prototype.
- The prototype-default model is checked against reference triangle count,
  volume, wall range, and placed height.
- Browser-independent tests exercise `compile()`, validation, orientation,
  solidification, project migration/round-trip, and STL output.
- Every supported project fixture must load, serialize canonically, reload, and
  produce equivalent compiled state.
- `scripts/acceptance.sh` exports representative cases and requires expected
  body count, watertightness, consistent winding, no degenerate triangles,
  positive volume, and zero self-intersections.
- New hull generators and irregular seeds enter the acceptance matrix before
  release.

## Milestones

1. **Place and export — complete:** prototype-default frame, face resting,
   browser preview, STL parity, and geometric acceptance.
2. **Measure, save, and continue:** schema-driven controls, free scaling and
   edge inspection, project open/save, dynamic bounds, URL state, undo/redo,
   and Copy Link.
3. **Change the family:** Platonic solids, QuickHull/coplanar merge, face
   stepper, and presets — shipped in v0.3.
4. **Mesh quality:** tessellation presets (Draft / Normal / Fine) via edge and
   fillet sampling; flat-shaded preview that matches STL.
5. **Distort and invent:** on-sphere jitter (all bases), seeded random hulls,
   density presets, start-from browse/edit session, and irregular-shape
   acceptance.
6. **Share, draw, and judge:** unit-aware SVG and honest print-risk overlays.

Priorities and uncommitted future ideas are maintained in
[`ROADMAP.md`](ROADMAP.md).
