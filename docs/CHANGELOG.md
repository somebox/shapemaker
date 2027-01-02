# Changelog

Notable changes to Shapemaker. Versions follow [semantic versioning](https://semver.org/).

While the project is pre-1.0 this file is kept deliberately light: the public
surface is still moving, and git history is the detailed record. From **1.0**
onward every release gets a full entry here, and breaking changes to the
[project format](PROJECT_FORMAT.md) get a migration note.

## [0.24.0] — Unreleased

### Added

- **Panels: Play has a fourth step, Tightest**, for joints that are loose at
  Tighter. Its tabs are 0.2 mm wider than Normal's, which at Fit 2 leaves
  0.1 mm of room in the slot instead of 0.3. Only the connectors change, so
  faces already printed still fit. A test connector this size snapped in well on
  a Bambu A1 mini at Fit 2, where Normal was loose. Normal is still the default.
- Panels: files of connectors, loose clips and the corner test say which Play
  they are when it isn't Normal, as in `…_connectors_tightest.stl`.

## [0.22.0] — Unreleased

### Added

- **Panels: Raised holes**, on by default with Hidden tabs. Each hole gets a
  collar on the face's inside and the connectors' tabs are longer, so a 3 mm
  face holds its tab over 2.9 mm instead of 1.1. Collars are lower beside sharp
  edges. Nothing changes on the outside. Only test pieces have been printed.
  - Faces and connectors made with it don't go with ones made without. Their
    files have `raised` in their names, and a design saved before opens with it
    off, so that new parts go with the ones already printed.

### Changed

- **Panels: faces from two printers or filaments go in one model**, each made
  at its own Fit. Fit now changes only the slots, where it also moved the
  faces' edges. The faces' files say which Fit they are, as in
  `…_pentagons_fit1.stl`.
- **Panels: the fit tile's tabs are the size of the connectors'**, with Play on
  Normal, so the slot that fits is the Fit to set. A tile printed before this
  reads one step too high.
- Panels: seams close more tightly. Printed faces are designed to sit about
  0.1 mm apart, where the default Fit left 0.19, so they come out about 0.1 mm
  wider than in 0.20.
- Panels already printed from 0.20 go with new parts made with Raised holes off.
  Connectors are the same as before, and so are the slots in the faces. Only the
  faces' edges have moved.

## [0.20.0] — Unreleased

### Added

- **Panels, a fourth way to build**, between Print and Cut on the Build
  switch: every face printed flat with its outside on the bed, and printed
  connectors to join them where edges meet. The faces' edges are angled so the
  seams close, and need no supports. Only test pieces have been printed so far.
  - **Tabs** can stay hidden inside the faces or go right through them.
  - **Plates** By shape gives triangles, pentagons and so on their own files,
    so each can have its own filament; Together mixes them.
  - Faces are 2.5 to 6 mm thick. The joints stay the same size whatever the
    thickness, so the default 100 mm shape keeps all its openings.
  - A **fit tile** and a **corner test** come first in the Files tab: slots
    for each step of Fit with a smooth and a ridged tab to try in them, then
    one real connector with the faces round it, trimmed.
  - **Fit** and **Play** adjust the joints to your printer and filament. Fit is
    read off the tile. Play makes the connectors' tabs tighter or looser, and
    faces already printed still fit them.
  - The command line makes the same files with `--process=panels`.

## [0.19.0] — Unreleased

### Added

- **Drop a project file on the page to open it**, anywhere, as Open does. It
  is off during a Split preview. Other files are turned away with a
  message, and the browser no longer leaves the app to show them.
- The Files tab lists the design's own `.shapemaker.json` beside the STLs and
  SVGs it goes with, in Print, Cut and Fold. Downloading it counts as Save.
  The command line's `build` writes it too.

### Changed

- **The instructions are a file.** What to cut first, how to try the grip, sand
  the edges and put it together filled the Files tab under the list. It's now
  `…_instructions.md`, with the warnings and what each file is, and `build`
  writes it as well. Print has none, as there was nothing to say.
- **The fit test is apart from the model.** Files has two groups: Fit test (the
  fit strip and the grip test; Score test in Fold) and Model files, each with a
  button that downloads that group alone. They replace Download all, which
  fetched the test again with every change. `manifest.json` names the same
  groups, where it said Laser cut, 3D print and Drawing.
- **Cut: edge numbers are boxed where sanding angles are engraved too**, so
  "62 16°" can't be read as one. The angle stands outside the box, and connector
  letters keep clear of it. A panel too narrow for the box has the plain number.
  Shapes with one angle, or square edges, are engraved as before.

### Fixed

- The sanding instructions said to leave edges without an angle. Where a panel
  has no room for it, the angle is only on the neighbour, and both need sanding.

## [0.18.0] — Unreleased

### Added

- **Cut: Grip.** Small teeth on the clips' tabs, ramped so a tab slides into
  its slot and resists coming out. Off, MDF, Ply or Card sets how far they
  stand out (0.2, 0.35 or 0.45 mm); leave it off for acrylic, which teeth can
  crack. Works for printed and laser-cut clips, and brings a grip test: three
  notched handles, one per height, each with its own row of slots on the fit
  strip, since a slot wears with every try. Ply's height is from a test in
  2 mm plywood; the other two are guesses either side of it.

- **Cut: Edges, Square or Sanded.** Square panels meet on the inside and leave
  the seams open on the outside. The panel now says by how much, and the angle
  that closes them: 18° from square on a rhombic triacontahedron. Sanded cuts
  each panel that much larger, 0.65 mm a side in 2 mm sheet there, for you to
  take off the inside on a tilted sander. When a shape needs several angles,
  each is engraved beside its edge. Edges that would need more than 45° stay
  square. Not tried in wood yet.
- **Cut: Ease corners.** Sharp corners of panels, slots and openings get a
  slight radius, 0.5 mm to start with, so pieces drop out and don't tear. The
  tabs of printed connectors are rounded to match, and connectors or a fit
  strip made before this don't match the new slots exactly. Slots for
  laser-cut clips stay square, since the clips' tabs are. Openings with a
  smaller Fillet are eased as well. Saved designs get the new corners too; 0
  brings the old ones back.
- **Cut: Sprues** for printed parts, off to start with. Runners on the bed join
  the parts of a plate, as on a model kit, by points that snap off, so none
  comes loose while it prints. They follow the plate's rows: one from each
  part to the next, and the rows tied to each other at both ends. Clips lie
  the same way round for this, which now and then takes one more plate. Posts
  hold up the ends of tabs that lean over 50°. The status line counts parts
  that no runner can reach. The parts themselves don't change. Checked in
  PrusaSlicer, not printed yet.
- Cut says when a design can't be put together as it is: panels held in one
  place or none, panels that run into or lock out one another because the
  sheet is too thick for a deep dimple or spike, connectors too small for
  their letter, and thin steep tabs that need supports.

### Changed

- **Cut: clips go in the Middle, or connectors at Intersections.**
  Intersections replaces Corners and Weld: where edges meet, one 3D-printed
  connector holds every panel there by one tab each. It stands on a flat base
  that faces the middle of the shape, out of sight, and prints in that pose,
  without supports unless thin tabs lean far over. The base is thin, to bend a little during assembly, and
  carries a letter; with Labels on, each slot is marked with the letter of
  the connector that goes there, and a dot tells which way round it goes when
  that matters. Per edge and Made by apply to Middle only.
- A panel has one slot by each corner instead of two by each edge, close to
  the vertex, so short edges, thick sheet and wide openings all fit better.
  An edge over 100 mm also gets a clip in the middle where one fits.
- A connector's tab is shaped to its corner, with a flank along each of the
  panel's two sides, instead of a rectangle. It is as large as the rectangle
  was and leaves the opening more room: a rhombic triacontahedron 135 mm
  across in 2 mm sheet opens at 36% Border, not 47%. The fit strip's slots and
  the grip test's handles have the same outline. Not cut or printed yet.
- **Cut: Subdivide divides the opening, not the face.** The border stays as
  wide as on an undivided face, so joints clear it just as well; before, most
  divided faces closed. The bars between the openings follow Border too, and
  are never narrower than the wood left beside a slot. Sub-faces too small for
  that stay closed, and the status line counts them. Print and Fold divide the
  face as before.
- Designs saved with Corners still open: printed clips become connectors,
  laser-cut ones stay laser-cut at two per edge.
- Printed tabs are 0.2 mm longer than the sheet is thick (less in sheet under
  2 mm), so they come out level with it.
- Fit sets only how tightly a slot takes a clip tab's thickness; its length
  stays the same. A connector's slot widens all round, and the tab stays as it
  is, so connectors needn't be printed again for a new Fit. A Fit read off the fit strip now cuts panels with exactly the slot
  that was tried.

### Fixed

- Reloading in Cut or Fold no longer goes back to Print. The address now has
  the process and its settings after the shape, so a link from **Share** opens
  in Cut or Fold as well. Print's links are the same as before, and older
  links still open; versions before this one can't read a Cut or Fold link.
- Clips no longer run into each other or into a neighbouring panel at sharp
  or dimpled vertices. They move along the edge, or there are fewer; an edge
  with no room for one is glued, and the status line says so.
- Zip-tie holes no longer run past a panel's edge near a sharp corner, or into
  the next edge's holes. A tie moves along its edge to where both its holes
  have wood all round, or there are fewer; an edge with no room for one is
  glued, and the status line counts it. Edge numbers keep clear of the holes.
- Small printed clips lost the square shoulder beside some of their tabs, on
  most shapes in 3 mm sheet, and wouldn't have sat flat against the panel.

- Printed clips much wider than a thin sheet (3 mm on 1 mm) lost their tabs
  altogether; the chamfer now shrinks to suit the sheet.
- Panels on either side of a valley narrower than a right angle are cut back
  a little further, so the second one can still be pushed onto its tabs past
  the first. Before, tall spikes couldn't be put together at all.
- An opening stays clear of an edge that a valley cuts back, and a short side
  that the cut swallows no longer throws a panel's outline inside out.
- Finger joints beside a valley: fingers keep to the wood the valley leaves,
  and an edge with no room for one gets clips, which the status line counts.
  Before, some outlines crossed themselves.
- A panel with a dent, which Jitter and Truncate can leave between them, is
  cut back at a valley like any other. Before, its outline could run for
  kilometres.
- "Raise Border to …" names a Border at which those faces do open. Often it
  was one that left the openings too small to cut.
- An edge folded nearly flat (under 30°) is glued: its clip came out as a
  broken solid.

## [0.17.0] — 2026-12-11

### Added

- **Cut and Fold**: two more ways to make a shape, on a Print / Cut / Fold
  switch at the top of the Build tab. Shape and Openings are the same in
  every process; Build shows the chosen process's settings, and Files lists
  its files. Both are untested on material: none of their files has been
  cut, folded or sewn yet, and the [test cuts](examples/test-cuts/) come
  first ([PRODUCTION.md §5](PRODUCTION.md#5-order-of-work)).
  - **Cut** lays the faces out as panels for a laser cutter in sheet stock
    (plywood, acrylic, MDF), joined by clips, zip ties or finger joints, with
    edge numbers to match, on a board picked from machine profiles or sheet
    sizes. A fit strip, cut first, sets how tightly the joints fit.
  - **Fold** lays the shape out as nets for paper, card or felt, joined with
    tape, glue flaps or sewn seams, with fold lines scored, perforated or
    marked. A fold strip, cut first, tunes the score.
  - Board files are SVG in millimetres, one per board, one colour per
    operation (cut, valley fold, mountain fold, engrave). Cut with clips
    made by Print also writes one STL per print plate.
    **Flat** on the viewport shows the boards; 3D shows the parts put
    together.
  - Cut and Fold build the shape alone, without the printed shell, so they
    are faster and a Print-only setting can't fail them. They are laid out
    from the shape's flat faces, so Smooth changes them only under
    Subdivide, where it moves the sub-faces' corners. Each visit starts
    in Print; projects saved with a job reopen into it, and changing the job
    marks the project modified. A shared link carries the shape, its
    openings and its Print settings, and opens in Print. In Fold, clicking
    or stepping a face centres the first net on it without turning the
    model.
- **`scripts/shapemaker.mjs`**, one command line for every process: `plan`,
  `build` and `settings`, on a project file or on flags, writing the files
  the Files tab lists. [`examples/`](examples/) has designs for Cut and
  Fold.

### Changed

- Sides option **Cut** is now **Through**, to leave the word Cut for laser
  cutting. Saved designs and links are unaffected: the stored value was
  already `through`.
- **The panel is four tabs**: Shape, Openings, Build and Files, replacing
  Shape, Form and Make. Each tab's caption shows its current value. Everything
  only a printed shell reads is in Build, and the project's name and Undo move
  to the header. Saved designs and links are unaffected.
- **Fields are more compact**: label and value sit over the slider, two to a
  row. No tab scrolls on a 1280 × 720 laptop.
- **Status says the result first**, with the warning and its fix under it, and
  marks the tab that holds the cause. The geometry detail moves to Files.
- **Files replaces Export STL and Export SVG**, listing every file, with
  Download all. Share, Save and Open are there too, and it stays live under
  Split, where it lists the two halves.
- **Phones work.** The panel no longer covers the model: the model, status,
  rows and tabs stack, with the tabs under the thumb, and sideways the tabs are
  a rail. Touch targets are at least 44 px.
- **Smooth on a convex, spiked or dimpled shape is a form the shell moves
  onto**, not a fillet laid over its faces (Subdivide None, with any Sides
  or no openings).
  Corners where four or five faces meet come out smooth (they folded up to
  36°), Smooth reaches all the way to a ball, and Rounding adds to the form's
  radius instead of competing with it. On spiked shapes the tips and ridges
  round with the same ball and long spikes come all the way in (a tall
  icosahedron star's tips stopped at 37.2 mm of 50 at Smooth 100; they now
  reach the ball at 22.9 mm), and the valleys fill with a fillet (on a
  distorted shape with low spikes, spikes that meet over ridges blend with
  their other neighbours as one, and where two of them cross, along a
  valley between them or round a corner, they have a fillet of their
  own). On dimpled
  shapes the ridges and peaks round with the ball and the pits' valleys fill,
  tapering toward the peaks (a dimpled icosahedron's peaks stopped at 42.2 mm
  of 50 at Smooth 100; the shape is now a ball of 18.3 mm). Where a dimpled
  shape's form would take too long to build (irregular peaks, many faces,
  high Smooth), Smooth is held at the highest setting that does not, and the
  status says so. Openings
  keep their place as seen from the centre and get smaller in millimetres as
  the surface moves in. Straight sides stay straight on the form: on a convex
  shape every wall runs down its face's normal at every Smooth setting; on
  spiked and dimpled shapes the walls beside tight edges lean, as they do on
  plain faces, and the status says how far. A wall that would lie along the
  smoothed surface turns toward the centre by itself and the rest of its
  face stays straight; where that does not do, the face keeps Tapered sides,
  with a status line of its own. A face with a leaning wall is also checked
  once it is built, and a wall that still passes through the faceted surface
  turns the same way. Through sides are cut from the form as
  straight holes of the size they have on the plain shape, with rims rounded
  along the bent surface. Where the holes would run into each other or off
  the form's side at the Smooth asked for, Smooth is held at a setting they
  still fit and the status says which: the shape stops changing there (a
  cube with the default border holds at 87%), and Smooth moved further past
  it is answered from the shell already built. Shapes spiked on some faces
  and dimpled on others keep the fillet. A print on the form is turned as
  its resting face asks and set down on its own lowest point (the form can
  lie inside that face, and an opening takes its flat middle away); its
  size is the mesh's, and its edges run along the form between where its
  corners lie on it. Print risk reads it there: a face with any of it on
  the bed is supported, and only the stretches of a curved edge that run
  flat are marked. Split cuts it in the middle of that height. An opening
  the form narrows under 0.2 mm stays closed, as on a flat face: measured
  along the rim's sides as well as at its points (they can pass a few
  percent nearer the middle), and the Fillet slider's ceiling leaves such a
  face out.

- **Smooth curves the print of a subdivided shape too.** With Subdivide
  Once or Twice, Smooth moved the corners and left flat facets between them.
  A print now lies on the same form as with Subdivide None, with the
  sub-faces' borders and openings on it: an icosahedron cut twice is a ball
  at Smooth 100, not a faceted one. Straight sides run down the form's own
  normal at each opening. It rests, and is measured, on its form as above.
  The shape itself has not changed: sheets are cut from the faceted
  skeleton as before, and face numbers, saved designs and links keep their
  meaning. Through sides on a subdivided shape keep the flat facets, and
  the status says so. Such a print has about three times the triangles it
  had.

- **Subdivide moves to Openings**, after Fillet, since it mostly sets how
  many openings there are. Pattern goes with it and is now **Split**
  (Radial or Grid). Smooth stays in Shape. Saved designs and links are
  unaffected.
- **Dual says what it does**: "faces ↔ corners" beside its label, and
  examples behind a **?** button that keyboard and touch reach (and on
  hover). Split's ? describes Radial and Grid. Screen readers hear the same
  text as each button's description.
- **Smooth is about 5× faster** on dense meshes, with identical results.
- **Smooth (`soften`) works on every shape**: it no longer needs Subdivide,
  and is unlocked under Grid and Spike. On convex, spiked and dimpled shapes
  it is the form above. The rest keep a fillet that rounds the shell's
  edges and corners and keeps every face and opening: any other shape (one
  spiked on some faces and dimpled on others, say), a form refused while it
  is built, and Through holes that fit the form at no Smooth setting or do
  not cut it as one body with a hole per opening.
- **Split is faster on dense shapes**: choosing the cut on a subdivided globe
  (380,000 triangles) takes about a quarter of the time. The cut it picks is
  the same.

### Fixed

- Changing the shape no longer sets the Wall to 0 mm. Where the new shape
  has room for less than a 0.1 mm wall, the Wall was rounded down to 0 and
  the build stopped at "Wall thickness must be greater than 0 mm", with no
  fix to click. That is 104 of the first 400 seeds of an icosahedron with
  Truncate 15 and Jitter 8. The Wall now keeps its value there: the build
  says it is too thick for this shape and offers the wall that fits, and
  the next shape with room for the Wall builds with it again. Where the
  wall that fits is under 0.01 mm nothing is offered, as when such a design
  is opened. A Wall that fits at 0.1 mm or more is reduced to fit, as
  before.
- A Wall offered under 0.1 mm ("Use 0.04 mm") is built before it is
  offered, and left out if the mesh fails at it. Of 55 designs in the test
  sweeps that were offered such a wall, 38 failed in the mesh when it was
  applied, nearly all with Rounding or Smooth on, and the error then named
  another setting or none. Those now get the Wall refusal with no button.
  An offer that leads to a refusal of another setting by name is kept, as
  that refusal has its own fix: a border set in millimetres that is too
  wide for the same small faces, say. Offers of 0.1 mm and more are not
  checked, as before: in the same sweeps 38 of 377 of those fail the same
  way.
- A refusal that is slow counts as a slow build. Building the offered wall
  first makes those refusals take as long as a build (a median of 95 ms on
  the 55 designs, from 10 ms). After one over 100 ms, sliders wait for
  release and every edit runs behind the busy badge until a model builds
  again. A quick refusal still leaves the measured time alone. The trial's
  shell is not kept: applying the offer builds it again and is timed as
  the build it is, and the last two models stay cached.
- An edit that has not run yet no longer lands on the next design. On a
  slow design an edit waits a frame for the busy badge to paint, and a
  slider step waits for its frame, or for the pointer to pause. Opening a
  project, picking a start or stepping through history meanwhile left the
  edit's change on the design that replaced the one it was made on: a
  Quality set on the old design, say, on a fresh Cube. Such an edit is now
  dropped. So is one made while a step in history waits for the mesh
  library that Through sides need.
- Smooth on a dense globe no longer freezes the app. Even inner walls tried
  every set of three planes at each corner, and Smooth can gather a pole
  into one corner of hundreds of planes: a Globe at density 36 with
  Subdivide Once and Smooth 30 ran for minutes. Such corners now fit in a
  few steps, each linear in the planes, and that design builds in under a
  second. Ordinary corners
  are fitted exactly as before.
- **Rounding (`roundingMm`) uses full physical radii and accurate slider
  ceilings**: fixed the ball-radius vs. tangency-width clamp (~3× wider fillets
  on obtuse solids), removed the redundant 20% edge-length pre-cap, derived
  `roundingMmMax` from the macro-edge graph so the slider has no dead travel,
  removed 4-valent corner-cap cylinder-union ridges, and scaled arc segments
  with fillet radius.
- A failed rebuild now says so on the status line, even with the last good
  model on screen. The status used to keep showing the old dimensions.
- **Far fewer shapes with tiny, sliver or needle faces build a shell that
  passes through itself.** Truncate, Subdivide or Spike on a distorted or
  random shape leaves such faces, and most of the faults needed Rounding as
  well. Some still do (the counts are below). What changed:
  - Under Even walls the inner copy of the rounding kept its outer size on
    inner faces a fraction of that size, or tilted against them, so strips
    overlapped and reached past the openings. It now shrinks towards its
    corner until the inner face holds, and with Smooth it keeps the mitre
    where two rounded edges meet at a bend. The outside is unchanged, so the
    wall behind such a corner is thinner than the one asked for: the wall
    readout shows the thinnest it measures there, and the shrinking stops
    where it would leave under half the wall, come out through the
    outside, or leave a triangle too thin for the file to hold. Behind a
    rounded corner that keeps its inner copy the wall is not measured, as
    before, and can be thinner than the readout says: by over 5% of the
    wall on 54 of 672 shapes in a sweep, more often with Smooth.
  - A sliver face's inner opening could lie across its own border, even
    with Rounding off. It is now laid out along the inner outline where
    that fits, and a face that keeps its opening is counted in the warning
    below where it does not.
  - A thick Even wall could turn a sliver face inside out on the inner
    surface. Its corners now move together, as the ends of a very short
    edge already did, where one move clears every face around it and the
    corners moved touch no more than 48 faces.
  - A rounded edge ending against a sharp one on a straight boundary
    stepped the face outline and crossed the opening rim. Edges that meet
    within 5° of a straight line now share the narrowest width among them;
    at a sharper bend each keeps its own.
  - Corner caps a fraction of a millimetre across left fins that crossed
    once the STL rounded positions. Those caps are filled flat.
  - A wall could turn a face inside out on the inner surface while every
    edge still pointed its own way, which is all the wall limit watched.
    Such a wall is now refused, with one that fits offered where the
    slider has one, and the Wall slider stops at that same wall, checked
    with the corner moves it is built with. The message names the wall
    from which walls are refused.
    On about one shape in ten the slider ended too late,
    typically by 11% and at worst by half; a plain rhombic
    enneacontahedron went to 35 mm, and a face of it flips at 32.
  - A closed face is fanned from a point that sees its whole outline,
    inside and out, where there is one. It was always fanned from its
    centroid, which does not see all of a dented outline. Where neither
    the centroid nor the outline's mean point sees
    all of it, the fan starts at the middle of the part of the outline's
    inside that does, if that has a micron of room. A face with no such
    point is fanned from its centroid, as before, and counted in the
    warning below.
- **With Rounding, openings on subdivided faces are built as designed.** A
  rounded edge carried one edge's worth of points along the whole parent
  edge, so a subdivided face's side on it had one to four points where it
  has nine without Rounding. The opening is built from points along the
  rays to them, and it ran straight across its own outline: on an
  icosahedron at Subdivide Twice with Rounding 1 mm it came out 3.61 mm
  across where 4.86 mm was designed. Each such side now has its nine
  points, and that opening is 4.68 mm across (4.71 mm with Rounding off).
  Shapes with Subdivide and Rounding have a sixth to two fifths more
  triangles for it (189,000 for 148,680 on that one), and a rim's rounding
  can change on a face along a parent edge, either way, to fit the border
  the opening as designed leaves it.
- **More shapes with Subdivide Twice and Rounding build.** In a sweep of 300
  random states with Subdivide, Rounding, and Truncate or Distort, 48 failed
  with an internal error and 14 still do. Shapes that built before are
  unchanged. Of the 34 that build now, 11 cross themselves somewhere, 6 of
  them with the "could not be fitted" warning. What changed:
  - At a needle corner a rounded edge's end could reach past the first
    subdivision point on its parent edge (a quarter of the way along at
    Subdivide Twice), and the face between that point and the corner lost
    its side on the edge (30 of the 48). Such an edge's rounding now
    narrows until its end stops short of that point, as it already did to
    stop short of the middle of the edge, and the Rounding slider's
    ceiling follows.
  - Where a rounded edge ends at a corner whose other edges are sharp, the
    patch that closes its end can stand edge-on to the centre, and was
    sometimes built facing in. It now faces the way the faces around it do.
  - Under Even walls the inner copy of a corner's rounding could be drawn in
    so far, to 1/64 of its size, that two of its points became one in the
    STL. It now stops before a triangle gets too thin for the file to hold,
    as described above, and a face that still does not fit is counted in
    the warning.
  - Still failing: 6 under Even walls on a Globe or Twisted globe at
    Subdivide Twice, with Rounding off too (nearly every edge there is
    shorter than the length under which Even walls move an edge's two
    corners as one, and the inner surface lands on the outer one), and 8
    with Smooth on as well.
- **Shapes with Smooth, Subdivide and Rounding that failed now build**, with
  the "could not be fitted" warning on almost all of them. In a sweep of 300
  random states with Smooth 20 or 50 as well, 42 failed and 2 still do, and
  the 8 with Smooth above now build. Shapes that built before are unchanged.
  All 48 that build now cross themselves somewhere, as 110 of the 227 that
  already built do; 46 of the 48 carry the warning. What changed:
  - Smooth bends a parent edge into short runs, and Truncate or Distort can
    leave one a few microns long under a band half a millimetre wide. Where
    a knee or a merged end moved such a run's end past its first point, its
    rounded strip was built facing in. Strips now face the way the faces
    beside them do. The strip still folds there, by under half a micron
    (0.05–0.39 µm on the two regression shapes), and the shape is built
    rather than refused: on those two shapes 44 of the 3,428 pairs of
    triangles that cross are at such folds, the rest lie elsewhere, and
    both carry the warning.
  - Where Smooth bends a parent face, two rounded edges can end microns
    apart at one of its corners, on nearly one line from the face centre,
    and the opening got two points that are one point in the STL. Such
    points are now one point.
  - The STL holds the shape placed on its resting face, rounded to float32
    again, and there two more points can be one, or a corner can land on
    the far edge of its triangle. The placed mesh is now checked too: such
    points become one the same way, such an edge is flipped, never across
    the wall (a split half keeps which surface each point is on, and its
    cut points through the wall are on neither) and never into a
    triangle of no area beside it, and a
    shape whose placed mesh still fails is refused when it is built (and a
    split plane whose half fails is not used, also one picked on the
    cut-height slider, and a resting face kept across an edit is checked
    too), rather than written with triangles of no area (2
    and 12 of them on two of the regression shapes, 1 on a third, and 1
    on a plate of welded corner clips, whose triangles now share their
    points), or, where a wall is thinner than a float32 step (7.6 nm
    100 mm from the origin), with no volume or with placing closing the
    wall: bringing the inner surface within 0.48 nm of the outer one
    there, or through it, where they were farther apart as built.
    Surfaces that already touch or cross as built, at the folds the
    warning names, are left as before.
  - The 2 still failing are the Even-wall fault above. It also lets 3 more
    states build with walls hundredths of a millimetre thick, as 3 others
    already did.
- **Even walls on dense globes no longer put the inner surface on the
  outer one**: the Even-wall fault the two entries above leave failing. On
  a Globe or Twisted globe at Subdivide Twice nearly every edge is shorter
  than the length under which Even walls move an edge's two corners
  together, so the corners joined into one group around the whole shape.
  No single move keeps the wall from faces that point every way, and the
  nearest fit was no move at all. The build failed, or built with almost
  no wall, and the Wall slider went to some 10¹⁴ mm. Such a group no
  longer moves together; each of its corners takes its own move. A Twisted
  globe with Truncate 40 at Subdivide Twice now builds at 2.4 mm with the
  wall within 0.1% everywhere, and the slider stops at 8.2 mm. With
  Distort or a light Truncate as well, the corners those leave close
  together now fold early, and such a shape is refused beyond a wall of 0
  to 3.5 mm (4 to 15 mm at Subdivide None). As a check, a wall that
  leaves any corner less than half of it is refused, with Scaled walls
  offered. In a sweep of 600 random states under Even walls, no shape that
  built with its wall changes, nor does its Wall slider. 6 that built with
  almost no wall and 4 that failed are now refused with a message. The 5
  that still fail all have Smooth on, and none is this fault.
- **Straight sides with Rounding no longer fold the flat beside a rim on
  needle faces.** On such a face the straight opening is laid out around a
  point off the face's centre, and the rim's rounding runs out along rays
  from that point, but the flat band from the face's edge to the rounding
  was cut as if it did not. One of its triangles could turn over and cross
  the rounding in the exported STL. Such a stretch of band is now cut along
  its other diagonal, which changes no shape (by more than a few microns,
  where Smooth leaves a subdivided face a little out of flat). Where neither
  diagonal works, that face's rim rounding is halved until one does, or the
  rim stays sharp.
  In a sweep of 200 random states with Straight sides, Rounding, Truncate,
  Distort and Subdivide, 7 had such a fold and 6 of them crossed; none do
  now. Four of them keep their rounding. In each of the other three, one
  face's rim rounding is a half or a quarter of what it was (0.29 mm
  became 0.14 mm on one). The other 170 states that build are unchanged
  byte for byte.
- **The smallest opening is measured on the opening as it is built**: the
  nearest point of its rim, where it used to be the nearest of the points
  the rim is built from. That read 4.86 mm on the shape above, and 5% over
  what was built on a dodecahedron at Subdivide Once (6.48 mm for 6.16 mm).
  Under Through sides it is measured on the cutter, less the few microns
  its points are nudged by to keep the boolean clear of contacts, and the
  0.2 mm floor is held to that. On a shape that has
  not changed the figure reads the same or lower: about 3% lower where the
  openings are round (10% at Draft quality), and far lower on a sliver
  face, where the points all lie far out along the face and the rim
  between two of them passes close to its centre. It never reads more than
  the opening as designed.
- **A warning says when a face could not be fitted**, with the count.
  Those faces are built as they are and may pass through their neighbours.
  A face that a second layout of its inner opening fits is not counted.
  Under Even walls a thinner wall usually helps, unless every one of the
  faces failed on its outer outline; there, under Scaled walls and on
  solid shapes, only less rounding or less Smooth can. Of those two the
  warning names the one that set the rounding along the faces, or both
  where each did. Before, nothing said so.
- The smallest-opening figure no longer reads 0 mm because one face stays
  closed, and the border and fillet ranges leave closed faces out. A shape
  whose faces all stay closed gets no thin-border warning.
- On a sliver face, a fillet near the largest that fits could draw the
  opening's rim to within microns of the face centre, leaving the opening
  lopsided and sometimes under 0.2 mm across. Such a face keeps its
  unfilleted opening, as it already did where the fillet put the centre
  outside.
- At a coarse mesh setting, an ellipse opening on a sliver face could be
  built from so few points that it came out a fraction of its width, under
  0.2 mm across. Such a face takes the plain inset opening, or stays
  closed where that does not fit.
- **Faces with no room for an opening stay closed**, with a warning that
  counts them and says why (too thin, or no room inside their rounded
  edges): openings under 0.2 mm across on the outer face under every Sides
  setting (Through had its own, looser measure; an ellipse is measured
  across its own narrowest), under Even walls with Tapered sides also
  openings under 0.2 mm across where they meet the inner surface (a thick
  wall leans the two sides of a small opening together, and a thinner one
  opens the face again), and
  with Rounding or Smooth, faces whose outline the rounding moves off their
  centre, dents so that the centre no longer sees all of it, or moves in
  past their opening. Their walls could cross before.

  The Fillet slider's maximum used to count every face. It now leaves out
  a face whose opening would be under 0.2 mm across on the outer face
  (under Through sides, once the cutter's nudge is taken off), and one
  closed where its opening meets the inner surface: both stay closed, and
  the slider can go further on shapes that have them.

  Under Scaled walls and under Straight sides the 0.2 mm is held on the
  outer face only, and an opening can be narrower where it meets the inner
  surface: 221 of the 141,178 openings in the sweep below, on 16 of its
  states, down to 0.05 mm. No shell in the sweep crosses on such a face.

  In a sweep of 800 random states, 128 crossed in the exported STL before
  these changes and 13 do now. Twelve of those crossed before. The other
  failed to build before, and now builds with one crossing. With Smooth on
  (400 more states) 93 crossed before and 47 do now, and 12 still fail to
  build (23 before). The new warning marks 26 of the 60 that still cross,
  and 23 states in which the scan finds no crossing. On 82 of the 1,200
  states the wall measured behind a corner whose inner rounding is drawn
  in is over 1% thinner than the one asked for, and on 70 of them the
  wall readout, which rounds to 0.1 mm, shows it: on 14 under three
  quarters of the wall asked, on none under half.

## [0.16.1] — 2026-10-11

### Fixed

- Cut sides no longer leave self-intersections in exported STLs. After the
  mesh boolean, near-flat triangles (a corner a fraction of a micrometre from
  the opposite edge, often along the rim where a hole meets a rounding strip)
  were valid in double precision but folded through a neighbour once the STL
  rounded positions to float32. They are now flipped away, or collapsed where
  several corners lie on one line, without moving the surface. Many Cut
  designs with rounding had 1–5 such crossings; a sweep of 120 now has none.

## [0.16.0] — 2026-10-11

### Changed

- **Cut loads on demand.** The mesh boolean library behind Cut sides
  (manifold-3d, about 0.5 MB of WebAssembly) is fetched the first time a
  design uses Cut instead of at every startup, so a failed load can no
  longer stop the app from rendering. A link to a Cut design waits for it
  before the first build; if it can't load, Sides says so and offers
  Straight. Headless callers `await loadCsg()` (`solid/csg.js`) first.
- **Faster builds on big meshes.** The closed-mesh check that runs after
  every build took hundreds of milliseconds on large meshes; it is now
  linear. Rounded globe builds drop from about 600 ms to 180 ms.

### Fixed

- Cut sides with Rounding no longer leave thin rods or loose specks inside
  spikes. The cavity was a copy of the rounded outside, so its ridges and
  tips carried extra material that the cutters trimmed into slivers; with
  rounding up to the wall thickness the cavity now keeps sharp edges, as a
  wall of even thickness would. Cut designs with rounding up to the wall
  come out slightly lighter and with fewer triangles.
- Cut sides no longer tunnel out through neighbouring spikes. Where part of
  an opening reaches the inside only through the next spike's wall, the hole
  used to be cut that deep and came out at the valley between spikes; with
  Break out on that left one extra hole per valley (a spiked rhombic
  triacontahedron at a 4.2 mm wall: 60). Those parts now keep a floor, the
  hole opens through its own wall, and such designs build without Break
  out. Faces that must break out cut as shallow as opens them. Cut designs
  that built without Break out are unchanged.
- Cut sides no longer fail where the opening's rim lies over the inner
  face's edge or over a thin sliver of cavity. The great dodecahedron preset
  and a tetrahedron at a 6 mm wall now build; designs that already built are
  unchanged.
- The status strip names errors after their control ("Sides: …") instead of
  the state key ("openingAxis: …").
- A link or file that doesn't build no longer opens on an empty viewport:
  the viewport says why and offers the same fix as the panel.

## [0.15.0] — 2026-10-10

### Added

- **Sides** (Form → Openings → Sides; state key `openingAxis`, `center` |
  `normal` | `through`, default `center`). *Tapered* keeps the existing
  construction: each opening wall follows the ray to the origin, so walls
  lean on off-axis faces and holes taper inward; it is byte-identical to
  before. *Straight* runs each wall along the face normal. Where an inner
  edge would leave less than `min(0.4 mm, ½ border)` of inner flat, only
  that stretch of wall tilts back inside it; the rest stays straight. The
  status strip reports how many openings tilt, the worst angle, and the
  thickest Wall that keeps every one straight. All star presets except the
  two great ones stay straight at their default walls (stella octangula,
  small stellated dodecahedron, small triambic icosahedron), as do a cube
  at an 18% border and 3 mm wall, and a tetrahedron up to a 5.7 mm wall.
- **Inner wall** (Form → Advanced). *Even* moves every face in along its
  own normal, so the wall no longer grows on faces far from the centre
  (random hull, seed 1337: 1.40–2.29 mm under Scaled, 1.40–1.63 mm under
  Even). Corners where four or more faces meet without a common offset
  point stay a little thick, and the status strip reports the measured
  range. *Scaled* is the previous uniform scale about the origin. Canonical
  state key `wallMode` (`even` | `scaled`): new designs start Even; links
  and project files without the key load as Scaled, so their STLs are
  unchanged. Regular solids build the same mesh either way. Short dense
  spikes (globe or twisted globe at Spike 0.6) and heavy Distort fold the
  inner surface before 1.4 mm under Even; those report a Wall error with a
  value that fits (0.85–0.93 mm), and Scaled still builds them.
- **Cut** sides (Form → Openings → Sides, value `through`). The closed
  shell is built first, then each opening is cut straight in along its
  face normal with a mesh boolean
  ([manifold-3d](https://github.com/elalish/manifold) 3.5.4, vendored).
  Holes can run into neighbouring inner faces and into each other instead
  of tilting (random hull at 8 mm wall: Straight tilts 16 of 44 openings).
  Rounding rounds the outer rim and the edges; the inner rim stays sharp.
  Builds take 5–10× longer than Tapered. A hole that would exit through a
  neighbouring face (sharp ridges) is an error with a fix to Straight;
  openings under 0.2 mm stay closed.
- **Break out** (Form → Advanced, active under Cut; state key `breakOut`,
  default off). Holes may cut through neighbouring faces' outsides instead
  of failing, and loose pieces the cuts free are dropped with a warning. In
  a sweep of 74 states that failed with the neighbouring-face error, 65
  build with Break out on; the other 9 have no part of the opening that
  reaches the cavity. Acceptance matrix 126 STLs.
- Errors that name a value that fits now show a **Use …** button under the
  control; one click applies that value as a normal, undoable edit.

### Changed

- The Form panel reads top to bottom as Shell, Wall and Rounding, then an
  **Openings** run (Faces, Outline, Border, Fillet, Sides), then a folded
  **Advanced** cluster (Inner wall, Break out). Toggles sit on one row with
  their label, like the sliders. *Opening* is now *Outline*, *Axis* is
  *Sides*, *Walls* is *Inner wall*. **Quality** moved to Make. State keys
  and links are unchanged.

### Fixed

- Rounding no longer fails with "mesh is not closed", "directed edge
  twice", "repeated vertex" or "degenerate triangle" on Distorted,
  Truncated and globe shapes. Strips on short edges now narrow together
  until the corner fits, cap triangulations that leave a hole fall back to
  a fan, and a corner point landing on an untrimmed sharp strip end now
  reuses that vertex instead of duplicating it. A sweep of 15 bases ×
  13 shape options × 4 radii × open/closed (1,560 builds per wall mode)
  finishes without an internal error under both Even and Scaled walls.
- Rounded models no longer fold through themselves on Truncated,
  Jittered, Dual, Spiked and subdivided shapes (the self-intersection
  check in acceptance). Corner caps whose apex fell on or outside their
  own outline now aim at the outline's mean direction, and caps that
  still fold fill flat; a flat fill no longer ear-clips a reflex corner
  back across a face; face outlines drop the micron-scale spurs Jitter
  leaves where two faces are almost coplanar. Under Even walls, inner
  strips now move with the vertices along their own edge (not only its
  end corners), and a rim lip that would cut an inner edge on a tiny
  face shrinks until it fits. Over 15 bases × 7 shape options × 3 radii ×
  both wall modes × Draft and Normal (1,260 rounded builds), the builds
  that self-intersect went from 159 to 5. The 5 left are jittered globes
  and twisted globes at Draft, where a corner smaller than 0.1 mm has an
  outline that folds onto itself.
- A failed build no longer leaves the sliders on the previous shape's
  ranges, and an out-of-range value shows as itself instead of the slider
  maximum. Size edits now shrink a wall that no longer fits, like base
  changes already did. An internal build error highlights Rounding,
  Subdivide or Spike (whichever is in use) instead of Shape.
- A mm Border from an older link now reports its error on the Border
  control, with a value that fits.
- Undo now enables after the first edit of a session.

## [0.14.0] — 2026-09-19

### Added

- **Dual** — a new distort operator (Shape panel, between Jitter and
  Truncate). Polar reciprocation about the origin swaps faces and vertices:
  cube ↔ octahedron, dodecahedron ↔ icosahedron, icosidodecahedron → rhombic
  triacontahedron, and any triangulated base (sphere, twisted globe, random
  hull) → pentagon and hexagon cells. Dual faces are exactly planar on any
  parent, and a triangulation's dual is all three-valent corners, so a
  following Truncate cuts exactly. Canonical state key `dual` (default
  `false`); older hashes and projects load unchanged.
- **Ellipse openings** — a second opening style (Form → Opening). Each face
  opens with its largest inscribed oval: a circle on regular faces, the
  Steiner inellipse on triangles, the midpoint-tangent ellipse on rhombi.
  Border keeps its meaning (the oval sits inside the polygon inset, so every
  existing limit holds) and Fillet is inert. With Dual this is the ring-ball
  form. Canonical state key `openingStyle` (`polygon` | `ellipse`, default
  `polygon`); the polygon path is byte-identical to before.
- **Rhombic enneacontahedron** base ("Rhomb 90"): the zonohedron of the ten
  icosahedral three-fold axes — 90 equal-edged rhombi (60 broad, 30 slim) in
  ten belts, 92 vertices, built directly as a zonotope.
- **Twisted globe** base ("Twist"): the lat/long globe with alternate rings
  rotated half a meridian step, so every band is an antiprism of triangles.
  Density sets meridians (6–24); the start opens at 16.
- **Ring ball** and **Ring lantern** presets (dual + ellipse on the sphere
  and the twisted globe). The preset strip heading is now "Presets".
- Acceptance matrix covers 15 bases and the ring-ball family (105 STLs).

### Fixed

- A skeleton operator refusing the edit-time limits probe (a folding Spike,
  a parent with no clean dual) is reported as a validation message instead
  of escaping the edit as an uncaught error.

## [0.13.0] — 2026-09-13

### Added

- **Rhombicosidodecahedron** (Archimedean): 12 pentagons + 30 squares +
  20 triangles on 60 circumsphere vertices, 120 equal edges (vertex figure
  3.4.4.5). A `regular` base like the cuboctahedron, so Edge↔Size and
  plane-perturb jitter apply; it rests pentagon-down by default and shares
  the icosidodecahedron's axes. Acceptance matrix covers 13 bases (91 STLs).

## [0.12.1] — 2026-09-04

### Changed

- **Rounding follows the parent form under Smooth.** Subdivision children
  of one parent face stay one macro face even after Smooth bends them, so
  Form Rounding fillets the parent edges (now bent chains, mitred at each
  subdivision knee by averaging the two strip columns) instead of every
  sub-facet crease. Under Smooth this removes the per-vertex caps and
  hair-width strips of 0.12.0 (dodecahedron subdiv 1: 75 k triangles
  instead of 94 k, caps only at the 20 true corners) and restores exact
  symmetry. The width floor remains as a safety net.
- **Rim lips are true fillets.** The opening wall follows the origin ray,
  so on an off-axis sub-face it is not perpendicular to the face; the lip
  arc is now the rolling-ball fillet between the face plane and the actual
  wall (radius r, tangent to both, `lipArc`), and the per-face rounding
  clamp uses the real tangent lengths. On-axis lips are unchanged.

## [0.12.0] — 2026-09-04

### Changed

- **Typed values validate as you type and commit on Enter/blur.** A value
  box that is empty, non-numeric, or outside the control's live limits is
  highlighted with a bounds hint instead of being pushed into the model;
  Escape (or leaving the field invalid) reverts, Enter or leaving it valid
  commits. Arrow keys still step live.
- **Slider drags recompile on a budget.** Live recompiles are throttled to
  1.5× the last measured compile time (50–350 ms) and always catch up when
  the pointer pauses; heavy configurations compile only on the pause.
  Release commits as before.
- **Jitter is a collapsible cluster** (folded by default, state remembered)
  whose header shows the current amount and direction.
- **Stable panel layout while editing:** the value column has a fixed
  width so swapping readout↔editor or growing from 1 to 100 never resizes
  the slider track under the pointer.
- `scripts/dev-server.py` serves the project root with `Cache-Control:
  no-store`, so edited modules load on reload instead of the browser's
  heuristic cache.

### Fixed

- **Rounding on subdivided meshes flattened the openings.** Stage-2 face
  rings carried only the two endpoints of each internal seam, so a
  subdivided face's fillet was radially sampled on 3–7 rays — bare
  triangles and chords instead of arcs, and volume *rose* with rounding.
  Seams now keep their edge sampling; the opening outline no longer
  changes with Rounding.
- **Smooth + Rounding threw at low Smooth values** ("Failed to generate").
  Smooth 2 % leaves 0.1–0.3° creases whose rolling-ball strips are
  micrometres wide; those strips and corner caps collapsed to zero area in
  float32. Creases whose band would be narrower than 0.1 % of the
  circumradius now stay sharp; corners mixing sharp and rounded edges cap
  as separate flat wedges, and a parent edge that Smooth bent at its
  midpoint gets a mitre ribbon between the two strips instead of a
  sliver cap.

## [0.11.0] — 2026-08-17

### Added

- **Spike** (`spike`, Shape 0–4): pyramid (or dimple) on every face after
  truncate, before subdivide. Apex sits on the centroid ray at radius `t`
  (parent circumradius = 1); schema 0 skips. One triangle per side, no
  coplanar merge, then renormalize so Size still means circumdiameter.
  Origin-star-convex certificate (`assertStarShaped`); Smooth is inert when
  spiked. Rounding stays live but ridge-only (points round, valleys stay
  sharp). Additive default 0 — old hashes and projects
  normalize unchanged. Named stars are presets (stella octangula, small
  stellated dodecahedron, small triambic icosahedron, great stellated
  dodecahedron, great dodecahedron dimple), not new bases. Acceptance
  matrix: 87 STLs.

### Changed

- **Split ranking is printability, not seam size.** Enabling Split scores
  orientations by projected overhang of a mid-band cut and picks the
  best that seals — the canonical resting face is a candidate, not the
  default. Once a pose is chosen, planes rank by larger cut area, then
  seam, then nearer mid. The HUD shows a relative support readout per
  half; reorient cycles the ranked list; a cut-height slider snaps to
  valid gaps only (shape, not a second overhang ranking).

## [0.10.0] — 2026-08-04

### Added

- **Truncate** (`truncate`, Shape 0–50%): vertex-truncation skeleton
  operator — edge points at t/1−t re-hulled with coplanar merge, unit
  circumradius restored. Cube at 50 = cuboctahedron, icosahedron at 33 =
  the soccer ball, dodecahedron at 50 = icosidodecahedron; composes with
  jitter, subdivide (both patterns), smooth, rounding, and split. Additive
  default 0 — old hashes and projects normalize unchanged. Acceptance
  matrix: 75 STLs (+ the soccer ball).

### Changed

- **Smooth melt phase**: above soften 50 the remaining deep flats of
  mixed-plane-distance solids (icosidodeca, Catalans) clip spherically
  toward the inscribed ball, so soften 100 reaches the ball on every base
  (previously the fillet capped at the shallowest plane and deep faces
  survived as flats). A no-op on uniform solids and below 50 — the fillet
  regime and cube anchors are untouched.

### Fixed

- **Rounding on subdivided meshes**: Stage-2 follows the parent-face graph
  instead of treating coplanar 4:1 seams as zero-radius edges. Icosahedron /
  tetrahedron / octahedron with Subdivide Once or Twice now round the original
  dihedrals (watertight, midpoints leave the sharp parent edges). Tiny
  rounding values below a scale-aware floor are a no-op instead of minting
  degenerate triangles; an internal generate failure keeps the last valid
  preview and names the error.

## [0.9.0] — 2026-08-03

### Added

- **Subdivide Pattern** (`subdivStyle`): *Radial* (default, the previous
  behavior — centroid fans, 8 openings per cube side at Once) or *Grid*
  (corner quads — 4 per cube side at Once, 16 at Twice). Triangles split
  4:1 in both. Smooth is a Radial-only companion (the sphere clip would
  bend Grid's flat quads out of plane): inert and ignored under Grid.
  Additive default — old hashes and projects normalize unchanged.

### Changed

- **Smooth is a true edge fillet**: soften sets a rounding radius (fraction
  of the parent inradius) and vertices project onto the rounded parent
  solid (inset + Minkowski expand). Edges and corners round from the first
  step — the old sphere clip left a cube's edges at 90° until soften ≈ 0.7
  and made two-radius Catalan creases SHARPER; both fixed. Cube corners
  follow the identical trajectory as before, so shared cubes look the same.
- **Split on dense meshes**: candidate planes are banded (a subdivided
  globe could get a cut at 96% height when no mid gap cleared the vertex
  clearance) with tighter clearance tiers, and enabling split falls back
  through the ranked axis alignments when the canonical resting orientation
  has no valid cut.
- **Border is relative by default** (`borderFraction`, Form %): scales with
  each face so subdiv/globe/mixed openings no longer hard-fail on the
  smallest strut. Applied mm range stays in the status strip. Constant
  `borderMm` remains valid for legacy links, projects, and `--border=`
  acceptance fits. Default fraction `0.36` ≈ the old 3.2 mm on the
  smallest icosidodeca face; parity fixtures still pass `borderMm: 3.2`.

### Fixed

- Pattern switches re-run wall/border adaptation (same as Subdivide itself),
  so Grid→Radial no longer leaves an oversized border invalid.
- Rounding slider ceiling under Subdivide uses the pre-subdivision solid
  (same rescue as Fillet) — both soft-clamp per feature in the shell.

## [0.8.0] — 2026-08-02

Stage-1 rim rounding plus a session-only model split for bed-ready STL halves.

### Added

- **Rounding** (`roundingMm`, Form): true rolling-ball fillets on opening
  rims (outer and inner lips) AND on every dihedral edge and corner, with
  `roundingMm` as the physical radius — circular-arc strips on the tangent
  cylinder of each edge (tangency band `r·cot(ω/2)`), corner caps sampled
  from the envelope of the corner's tangent sphere and those cylinders
  (a rounded cube is a die; platonic solids verify against the Minkowski
  ideal to 1e-14 mm). Applies to every depth/face mode; default `0` is a
  byte-identical no-op. **Proportional per-feature clamping**: each edge
  and rim clamps to its own faces' local allowances, so one small feature
  never caps the whole model; `metrics.roundingMm` reports the applied
  {min,max}. The slider ceiling is the largest useful value.
- **Split** (viewport HUD, session-only): cut plane prefers **natural
  seams** (z levels where a skeleton edge ring lies — the cuboctahedron's
  girdle, the rhombic equators), else the minimal-material-cut plane near
  mid-height; ranked candidates are tried until one seals. Preview with
  half A lifted, panel locked while on; a **reorient** button (⟳) cycles
  session-only axis alignments ranked by seam quality — construction axis
  (globe poles, the Sphere's lattice axis), face and vertex axes — without
  touching canonical state. One Export STL click downloads
  `${stem}_half-a.stl` and `${stem}_half-b.stl` (B flipped cut-face-down).
  Not in URL/state; regenerate and Back clear it. SVG stays unsplit.
- Headless `export-stl.mjs --split` writes the same two halves (same seam
  preference as the app).

### Changed

- Acceptance matrix: 74 STLs (65 + 3 rounding + 6 split halves).

## [0.7.0] — 2026-08-02

Four new convex bases via point generators and registry wiring only.

### Added

- **Cuboctahedron** (Archimedean): 8 triangles + 6 squares, all verts on the
  circumsphere.
- **Rhombic dodecahedron** and **rhombic triacontahedron** (Catalan): first
  bases whose vertices sit at two radii. Edge-transitive, so Edge↔Size and
  plane-perturb jitter behave like other `regular` solids.
- **Globe**: latitude/longitude point cloud. Density is meridian count
  (clamped 6–36); coplanar merge yields true lat/long band quads and pole
  triangle fans. Form pack uses a tight border (1 mm) for the small near-pole
  faces.

### Changed

- Acceptance matrix covers 12 bases (65 STLs).
- Export filenames tag `_p{points}` for every parametric base (including globe),
  and `_s{seed}` whenever the base is marked `seeded` (random) or jitter is on.
- Density slider follows each base's `pointsRange` (globe 6–36); out-of-range
  Density from hashes/projects is clamped on normalize so state matches the mesh.

## [0.6.0] — 2026-08-02

Milestone 6 remainder: section plane, scale legibility, material/mass estimate,
and print-risk overlay gated off by default.

### Added

- Preview-only **section plane** (viewport HUD, off by default): Three.js
  clipping along bed height to inspect cavities — DoubleSide walls plus an
  opaque fill cap so cuts read as cross-sections, clipping fully disabled
  until Section is engaged. Export unchanged.
- **Scale legibility**: labeled build plate and an in-view dimension callout
  over the canvas.
- **Material density presets** (PLA / PETG / ABS / TPU / Nylon) with an
  estimated mass readout (volume × density; not canonical geometry).
- **Share popover** and project JSON Export/Load actions.

### Changed

- Print-risk overlays are optional and **off by default** (viewport toggle),
  matching the SPEC “not the default appearance” rule.
- Range values show as a click-to-edit readout; seed lives under the Jitter
  cluster with a reroll glyph (↻).
- Start chooser is bases-only (Prototype TPU / Solid Dodecahedron presets
  retired); the whole header row toggles it, and picking a shape applies and
  closes. Inspect readouts merged into the status strip and Make.

### Fixed

- Wall and border slider ceilings come from the skeleton the shell actually
  solidifies; only the fillet ceiling uses the pre-subdivision solid (safe
  because the shell clamps fillet per-face). A subdivided cube could
  otherwise be offered a border the solidifier rejects.
- Onboarding never auto-opens over a shared link — the visitor came to see a
  specific shape; the header “?” still offers the tour.
- Removed major-grid mm sprites that read as grey haze / lens flare.

## [0.5.0] — 2026-08-01

Panel ergonomics: denser controls, testable control module, export hygiene.

### Added

- `src/controls.js` — pure display helpers + schema-driven control builders
  with unit tests; heavy-compile / session / history policy coverage expanded.
- One-row range controls (label · slider · editable value+unit), taller hit
  targets, label scrubbing (same commit-on-release heavy policy).
- Collapsible Shape/Form/Inspect/Make groups with remembered open state
  (`localStorage`).
- Compact Start-from strip (horizontal scroll); expand via the Start header.

### Changed

- Shared `downloadBlob` helper; Export STL/SVG reuse the last successful
  compile so the download matches the on-screen mesh.

## [0.4.1] — 2026-08-01

Usability chrome: app header and first-visit onboarding.

### Added

- Slim app header with title, version, GitHub link, and a “?” help control.
- First-visit onboarding modal (native `<dialog>`) teaching the core loop —
  pick a start, adjust, click a face to rest, export — gated by a
  `localStorage` seen-flag (the app’s first persistent local state; not
  session recovery). Reopen from the header “?”.

### Changed

- Version display moved from the panel foot into the header.

## [0.4.0] — 2026-08-01

Milestone 5 close-out (distort and invent) plus the first Milestone 6 share
slice: hardened irregular acceptance, locked millimetre borders, session UX
polish, unit-aware SVG export, and print-risk overlays.

### Added

- **Sphere base** (`src/points/sphere.js`): deterministic fibonacci-lattice
  points; density sets how faceted the sphere is, seed only matters under
  jitter. Appears in the start chooser with its own wireframe thumbnail;
  Form pack matches the random hull (border 1, fillet 1.5).
- **Subdivide** (`src/subdivide.js`): spherified surface subdivision, levels
  0/1/2, canonical `subdiv` key. Triangles split 4:1, polygons fan over
  midpoint-split edges (mixed-face solids stay closed); new vertices land on
  the circumsphere. Applied after jitter (order is jitter → subdivide →
  smooth) so subdivision resolves the already-distorted solid.
- **Jitter Direction** (surface / radial / both): radial randomizes the
  center-to-surface distance — point radii on parametric bases (swallowed
  points vanish gradually, cloud renormalized to keep Size honest), plane
  offsets on regulars. All modes share one random sequence per seed.
- **Smooth** (0–100%) on subdivision: an outer-edge fillet by sphere clip —
  corners and edges round onto a shrinking sphere while flat face interiors
  keep their planes, so overall dimensions hold (a smoothed cube is a die,
  not a scaled balloon). 100 reaches the inscribed ball. Subdivision itself
  splits flat, so level alone only adds opening resolution. Sliver faces
  produced by extreme perturbation drop their hole fillet per-face instead
  of failing to compile.
- **SVG export** (`src/export/svg.js`): a clean hidden-line drawing of the
  mesh from the live viewer camera — perspective projection, only the
  visible silhouette and crease segments (no occlusion masks, no scale
  annotations); Export SVG sits beside Export STL.
- **Print-risk overlays**: near-horizontal bridge edges and overhang faces
  computed with the other placed metrics (`src/metrics.js`, exposed as
  `metrics.printRisk`), drawn in the viewer. Bed-contact geometry is
  supported by the plate and never flagged.
- M5 acceptance extremes and a cheap compile matrix
  (`scripts/acceptance.sh` 49 STLs; `test/m5-matrix.test.js`).

### Changed

- Operation order fixed and documented as **jitter → subdivide → smooth**:
  jitter distorts the simple base form, subdivision adds resolution to it,
  smooth fillets its edges. Previously plane perturbation ran after
  subdivision, where the near-coplanar sub-face planes it perturbed mostly
  stopped binding — turning on jitter silently discarded subdivision and
  smoothing.
- Millimetre borders retained after irregular-hull evidence
  (`docs/BORDER_EVIDENCE.md`); adaptation warnings add printability guidance
  when a clamped border lands below ~2.5 mm.
- Session Undo restores project name and clean baseline via `history.state`
  (hash still carries authoring geometry only).
- Form Wall / Border / Fillet use `inertWhen` (dim) instead of hiding.
- Copy Link reports success or failure on the button (no silent failure).
- Headless export accepts `--subdiv`, `--soften`, and `--jitter-mode`.
- Camera framing fits the bounding sphere instead of the box max-dimension,
  so a cube no longer renders far larger than round solids of the same
  circumdiameter.
- Persistent status bar under the view: dimension/mesh stats, the busy
  badge, and Export STL moved out of the panel; the panel itself is more
  compact (less vertical scrolling).
- Removed retired UI machinery: density chip levels and the unused select
  control path.
- Border clamping can no longer strand the session at 0 mm: adaptation
  clamps with sub-0.1 mm precision instead of flooring to zero, heals a
  non-positive border on the next edit of any kind, and the wall/border/
  fillet slider ranges auto-adjust their minimums when tiny faces push the
  ceiling below the default floor.
- The busy badge covers the whole heavy edit: cost is predicted before the
  adaptation probe (doubled for reshape edits, which pay probe + compile),
  so the badge paints before any blocking work instead of after the probe.
- Interactive-performance policy (`src/perf.js`): compiles are timed; above
  a 100 ms threshold sliders switch to commit-on-release (the number readout
  stays live during the drag) and a busy badge is painted before the
  blocking compile starts. Subdivision clicks are predicted heavy from the
  projected face count, and deferred runs launch via rAF with a timeout
  backstop so hidden tabs never hang.
- Session model: Base and named presets hard-reset the full recipe (start-from);
  Browse / Edit chrome; no confirm when switching starts; Undo gated to
  same-document history.
- Start-from chooser: built-in point packs and named presets appear as
  thumbnail cards (SVG wireframes projected from each start's skeleton);
  Shape no longer has a Base dropdown (starts load points to modify).
- Jitter allowed on every base, always visible, soft amplitude; density/seed
  dim when inert; no camera reframe on jitter/seed-only edits.
- Density is a direct point-count slider (4–60 pts) for parametric bases;
  separation derives from the count (retired Sparse/Medium/Dense anchors
  preserved at 12/24/48). Jitter range extended to 0–50%; at extreme
  amplitudes on regular bases a fully-cut face vanishes gracefully instead
  of failing the compile.
- Plane-perturbation jitter on regular bases (`src/plane-perturb.js`): face
  planes tilt/offset and vertices rebuild via the dual hull, so faces stay
  planar convex polygons — a jittered cube is six wobbly quads and the
  icosidodecahedron keeps its 32 faces. High-valence vertices split into
  short edges that grow gradually from zero. The random base keeps on-sphere
  point jitter (already triangulated).
- Fillets hold under jitter: the 2D opening path collapses vertex-split micro
  edges before filleting (arc rounds across the virtual corner) and the face
  frame origin is the polygon *area* centroid, immune to split-vertex ring
  multiplicity. Previously the first jitter step clamped a face's fillet and
  the fillet slider ceiling to ~1.5× a micro edge (≈0.01 mm).
- Binding docs updated for browse→edit, jitter scope, and refactor backlog
  (`SPEC.md`, `ROADMAP.md`).

### Notes

- Mesh quality / tessellation presets (Draft / Normal / Fine → `edgeDiv`
  4/10/20) are shipped and verified — Milestone 4 exit criteria met.
- Milestone 5 exit criteria met; separate jitter seed and amplitude
  calibration stay Later. User presets (“Yours”) stay Later. M6 mass /
  material-density presets remain open.

## [0.3.0] — 2026-07-31

Milestone 3: change the family. Regular Platonic bases and the icosidodecahedron
share one hull → merge → face-identity → shell pipeline.

### Added

- Vendored QuickHull (`vendor/quickhull3d/`) behind `src/hull.js` with adjacency
  coplanar merge, named tolerances, and deterministic face identity.
- `assertSkeleton()` at the hull boundary in production.
- Normalized point generators for five Platonic solids + icosidodecahedron;
  flat `BASES` registry; pipeline caches points / hull / solid (size changes
  do not re-run QuickHull).
- Combinatorial `icosidodecahedronDirect()` kept as geometric oracle; production
  uses the hull path and still hits the v0.2 reference volume / triangle count.
- Base-change adaptation (`adaptStateForBase`) with one-line warning; resting
  face resets; wall/border clamp only when invalid; fillet never auto-clamped.
- Compact face stepper (family + k of N); screen-space edge pick threshold.
- Versioned `presets.json` (Prototype TPU + Solid Dodecahedron) applied through
  the project-open path.
- Acceptance matrix: 6 bases × 3 shell combos + 6 stress opens = 24 STLs.

### Changed

- Face sort is sides-ascending first (triangles then pentagons on the
  icosidodecahedron). Saved `faceIndex` values from v0.2 may rest on a different
  face within the same family after upgrade — no migration (changelog note only).
- Default resting face is max area (then most sides).
- Export filenames use `${base}_${size}mm.stl`.

## [0.2.0] — 2026-07-30

Milestone 2: measure, save, and continue. The Phase 1 demonstration becomes a
design tool with a live parameter panel, project files, URL state, and edge
inspection.

### Added

- Instrument-style Shape / Form / Inspect / Make panel driving `compile()` live
  (size, shell, wall, openings, border, fillet) with dynamic slider limits.
- Vendored Archivo + IBM Plex Mono fonts; title-block group headers, caliper
  sliders, panel-bottom dimension strip.
- `metrics.limits` — proactive wall / border / fillet ceilings from the skeleton.
- `schema.js` canonical codec (`normalizeState` / `serializeState`) shared by
  projects, URL hash, and dirty tracking.
- `.shapemaker.json` Save / Open (project format v1) with round-trip tests.
- Versioned URL hash, replace-on-drag / push-on-commit history, Copy Link.
- Skeleton edge hover/select with exact length in Inspect.
- Mean edge length as a linked uniform-scale input for the regular base.

### Changed

- Canonical authoring state no longer includes `borderFraction` (millimetres
  only). The solidifier still accepts a fraction for tests and legacy partials.
- Copy Link moved from the Milestone 5 list into Milestone 2 (with URL state).
- Local session recovery and File System Access API remain out of scope.

### Verified

- Project fixtures: load minimal/full v1, refuse unsupported v99, save-load
  canonical state.
- Hash codec round-trip and equal-state ⇒ equal-hash.
- Existing geometry parity and acceptance suite still pass.

## [0.1.0] — 2026-07-30

First working milestone. The Python prototype's shell construction is ported
to a static browser app and validated against the original.

### Added

- `compile(state)` — the single regeneration API shared by the UI, exports,
  and tests. Runs headless; no geometry module imports Three.js.
- Icosidodecahedron frame at the prototype's defaults, resting on a face,
  with an orbiting camera on a millimetre build plate.
- Binary STL export in millimetres, oriented to the chosen resting face.
- Structured validation: invalid input returns messages naming the parameter
  at fault rather than throwing or producing a broken mesh.
- Shape-agnostic `skeleton.js` and `faceframe.js`, so later shape families do
  not require changes to the solidifier.
- Continuous integration: unit and parity tests, deployment path rules, and
  mesh acceptance against the Python reference.

### Verified

- Parity with the prototype at default settings: 7,200 triangles,
  16.150 cm³, pentagon-down height 85.07 mm.
- Eight exported meshes pass watertightness, winding, degeneracy, volume, and
  self-intersection checks.

[Unreleased]: https://github.com/somebox/shapemaker/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/somebox/shapemaker/releases/tag/v0.2.0
[0.1.0]: https://github.com/somebox/shapemaker/releases/tag/v0.1.0
