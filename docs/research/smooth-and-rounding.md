# Smooth and Rounding — geometry analysis and implementation plan

Analysis and design plan for separating and fixing **Smooth** (`soften`, Shape
stage) and **Rounding** (`roundingMm`, Build stage). What currently ships is
documented in [SPEC.md](../SPEC.md); once implemented and verified against the
mesh acceptance suite, `SPEC.md` will be updated to match.

---

## 1. Intended roles vs. current behaviour

Shapemaker's pipeline already places the two controls at the right stages:

```text
Shape stage (unit skeleton — changes overall form):
  base -> jitter -> dual -> truncate -> spike -> subdivide / smooth (src/subdivide.js)

Build stage (mm solidifier — fillets hard edges without changing form):
  scale -> Stage-2 dihedral edge rounding (src/solid/edgeround.js)
        -> Stage-1 opening-rim roundovers (src/solid/shell.js)
```

| Operator | Tab / Key | Intended geometry | What happens today |
|---|---|---|---|
| **Smooth** | `Shape` / `soften` (`0–100%`) | Global form fairing with added surface definition: a simple cube becomes filleted and progressively sphere-like; on a spiked star like Stella Octangula, sharp spikes turn into soft bumps/lobes and concave inner joints relax into rounded saddle transitions. | Disabled by default (`subdiv = 0`), disabled whenever `spike > 0` or `subdivStyle = "grid"`, and implemented as a convex-halfspace Minkowski clip that duplicates `Rounding` on convex solids and amputates spikes on stars. |
| **Rounding** | `Build` / `roundingMm` (`mm`) | Physical-radius rolling-ball fillets on sharp convex edges, corners, and opening lips ("sanding and filing down edges so the model is easier to handle" while keeping flat faces, concave valleys, and overall geometry fixed). | Clamps ball radius `r` directly to face-band budgets (`w`), over-clamps corners at `0.2 * edgeLen`, leaves 29–62% of the slider track inert (and preserves pre-subdivision ceiling overrides in `compile.js`), produces 4-pointed star artefacts on 4-valent corners at wide radii, flattens mixed valley/ridge corners, and uses only 3 arc facets at Normal quality. |

---

## 2. Diagnosis of `Smooth`

### 2.1 UI and pipeline lockouts

In `src/schema.js:301` and `src/pipeline.js:49`, `soften` is gated by:

```js
inertWhen: (s) => !(s.subdiv > 0) || s.subdivStyle === "grid" || s.spike > 0
```

1. **Inert on every default shape (`subdiv === 0`)**: Every base and start
   preset begins with `Subdivide = None`. Because `.control[data-inert="1"]`
   (`index.html:637`) applies `opacity: 0.38; pointer-events: none` with no
   explanatory note—and dragging `Smooth` cannot auto-enable mesh refinement—the
   control appears permanently disabled.
2. **Permanently locked when `spike > 0`**: Even after setting `Subdivide` to
   `Once` or `Twice`, any spiked primitive or Star preset disables `Smooth` in
   the UI and strips `soften` from `generatorParams()` (`src/pipeline.js:49`).
3. **Locked under `Pattern = Grid`**: `subdivStyle === "grid"` emits quads on
   $k$-gons ($k \ge 4$). Moving vertices bends quads out of plane and trips
   `assertSkeleton`'s planarity check (`src/skeleton.js:128`), so `Smooth` is
   disabled rather than splitting non-planar quads.

### 2.2 Convex-halfspace Minkowski clip (`src/subdivide.js:71–125`)

Even when active (`subdiv > 0`, `radial`, `spike === 0`), `subdivideSkeleton`
does not perform surface fairing or subdivision smoothing. Instead, given parent
face planes $\{ (n_f, d_f) \}$ with $r_{\text{end}} = \min_f d_f$ and
$R = s \cdot r_{\text{end}}$, it projects each subdivided vertex $p$ onto the
inset halfspace intersection via Dykstra's alternating projection:

$$
K_R = \{ q \in \mathbb{R}^3 : n_f \cdot q \le d_f - R \;\; \forall f \}, \qquad
p' = q + R \frac{p - q}{\|p - q\|} \quad (\text{when } \|p - q\| > R)
$$

followed for $s > 0.5$ by a spherical clip $\|p'\| \le 1 - 2(s - 0.5)(1 - r_{\text{end}})$.

This formulation has three structural problems:

1. **Duplicates `Rounding` on convex shapes**: For $0 < s \le 0.5$, the locus
   $\{ \operatorname{dist}(p, K_R) \le R \}$ is the exact rolling-ball edge
   fillet of the parent convex polyhedron—face interiors remain flat fixed
   points while edges bevel coarsely across 1 or 3 subdivision rings.
2. **Destroys non-convex / spiked shapes**: Representing a solid as
   $\bigcap_f \{ n_f \cdot q \le d_f \}$ is valid only for convex polyhedra. On
   a spiked star, each pyramid's flank planes slice across neighbouring spikes,
   so $\bigcap_f \{ n_f \cdot q \le d_f \}$ reduces to the inner halfspace
   **kernel**. Calling `subdivideSkeleton(stellaOctangula, 2, 0.5)` collapses
   spike tips from $r_{\max} = 1.000$ down to $0.455$, amputating all eight
   spikes.
3. **Zero valley relaxation & unscaled refinement on open stars**: Halfspace
   clipping only trims protrusions; it never relaxes concave valleys into smooth
   saddle transitions. Meanwhile, because `buildShell` constructs each opening in
   a planar `FaceFrame` (`1` opening per planar skeleton face), manually setting
   `Subdivide = Twice` on a 60-face star forces a $16\times$ split ($960$ faces)
   while `spike > 0` still locks `Smooth` out.

---

## 3. Diagnosis of `Rounding`

### 3.1 Measured behaviour across shapes (`compile()` at Ø100 mm)

Setting `roundingMm` to the UI slider ceiling (`limits.roundingMmMax`) on Ø100 mm
models shows both how shallow the applied rounding is and how much of the slider
track is dead:

| Case (Ø100 mm) | Slider Max | Applied `r` | Corner Shave | Dead Slider Zone |
|---|---:|---:|---:|---:|
| Default Icosidodeca (open, hollow) | `4.59 mm` | `0.70 .. 1.93 mm` | `0.23 mm` | **58%** (`1.93 -> 4.59`) |
| Icosidodeca (closed, solid) | `9.57 mm` | `4.01 mm` | `0.47 mm` | **58%** (`4.01 -> 9.57`) |
| Icosahedron (closed, solid) | `6.83 mm` | `6.83 mm` | `1.76 mm` | 0% |
| Dodecahedron (closed, solid) | `11.05 mm` | `10.98 mm` | `2.84 mm` | 1% |
| Cube (open, hollow) | `6.24 mm` | `0.70 .. 6.24 mm` | `4.56 mm` | 0% |
| Cube (closed, solid) | `12.99 mm` | `11.55 mm` | `8.45 mm` | **11%** (`11.55 -> 12.99`) |
| Tetrahedron (closed, solid) | `10.61 mm` | `7.50 mm` | `15.00 mm` | **29%** (`7.50 -> 10.61`) |
| Stella Octangula (closed, solid) | `5.30 mm` | `3.75 mm` | `7.50 mm` | **29%** (`3.75 -> 5.30`) |
| Great Stellated Dodeca (closed, solid) | `5.09 mm` | `1.94 mm` | `8.42 mm` | **62%** (`1.94 -> 5.09`) |

### 3.2 Six bottlenecks in the rounding math

1. **Ball-radius vs. tangency-width unit mismatch (`src/solid/shell.js:334–340`)**:
   Across a convex edge of interior dihedral angle $\omega$, a rolling ball of
   physical radius $r$ consumes tangency width $w$ on each adjacent face and
   shaves radial crest depth $\delta$:

   $$
   w = r \cot\!\left(\frac{\omega}{2}\right), \qquad
   \delta = r \left(\csc\!\left(\frac{\omega}{2}\right) - 1\right)
   $$

   In `shell.js:326`, `allow` (`0.6 * frac * width` when open, `0.45 * width`
   when closed) is a **face-plane band budget** $w_{\max}$, which
   `edgeround.js:176` already enforces via `if (r * cotHalf > budget) r = budget / cotHalf`.
   However, `shell.js:335` *also* clamps `r = Math.min(roundingMm, a)`. On
   obtuse polyhedra ($\omega > 90^\circ \implies \cot(\omega/2) \ll 1$), this
   caps $r$ roughly **$3\times$ too small**: on the Ø100 mm icosidodecahedron
   ($\omega = 142.6^\circ$, $\cot(\omega/2) = 0.338$), clamping $r \le 4.01\text{ mm}$
   yields a strip only $1.35\text{ mm}$ wide and shaves just $0.47\text{ mm}$
   off a $100\text{ mm}$ solid ($0.23\text{ mm}$ when open).

2. **Conservative closed-face apothem cap (`0.45 * width`) and redundant corner pre-cap (`edgeround.js:207`)**:
   - On a closed convex polygon face, insetting every edge $k$ by
     $w_k = \alpha \cdot d_k$ ($d_k = \text{edgeDist}[k]$, centroid-to-edge
     apothem) scales the inner flat island by $1 - \alpha > 0$ up to
     $\alpha < 1$. Capping closed faces at `0.45 * width` (`shell.js:326`)
     leaves $55\%$ of every face radius unroundable, confusing apothem
     homothety ($\alpha < 1$) with half-edge meeting ($\le 0.5 \cdot L$).
   - Before `edgeround.js:254` solves the exact corner trim
     `trimAt <= 0.45 * e.len`, line 207 imposes an extra
     `wCap = 0.2 * e.len * Math.max(Math.sin(gamma), 0.05)`, throttling a closed
     Ø100 mm cube at `11.55 mm` (`20%` of edge length).

3. **Single-face slider ceiling (`src/limits.js:123, 142`) and pre-subdivision override (`src/compile.js:90–100`)**:
   - `computeLimits` computes `roundingMmMax` as $\max_f (0.45 \cdot \text{edgeDistMax}_f)$,
     ignoring that each edge is bounded by $\min(a_{f_1}, a_{f_2}) / \cot(\omega/2)$
     and corner trim. On mixed-face solids like the icosidodecahedron, pentagons
     set the slider ceiling (`9.57 mm`) while every edge touches a triangle
     (`4.01 mm`), making the upper 58% of the slider a no-op.
   - In addition, `limitsFor()` in `src/compile.js:98–100` overrides
     `limits.roundingMmMax` on subdivided shapes with
     `Math.max(limits.roundingMmMax, preSub.roundingMmMax)`. When `subdiv > 0`
     with `openings = true`, micro-face border allowances are smaller than the
     unsubdivided parent's, so this override re-introduces dead slider travel
     even after `computeLimits()` is fixed.

4. **4+-valent corner-cap cylinder union & unclipped wide-face corners (`src/solid/edgeround.js:465–545, 998–1075`)**:
   - At degree $\ge 4$ vertices where faces of different inradii meet (e.g., the
     4-valent vertices of the icosidodecahedron, cuboctahedron, or
     rhombicosidodecahedron), the offset planes $\{ n_f \cdot q = d_f - r \}$ do
     not share a single equidistant sphere centre $X$. Solving a single
     least-squares centre `solve3(A, rhs)` and taking the **union** (`max`) of
     the 4 incident edge cylinders in `envelope(d)` causes the cylinders to
     poke out across the corner cap as a 4-pointed star ridge once larger radii
     are unlocked.
   - Simultaneously, `perFace[m] = trimAt(e, v, m)` computes each face's corner
     trim from its own corner angle $\gamma_m$ alone (`0.727 * w` on a pentagon
     vs. `1.732 * w` on the adjacent triangle), leaving the pentagon's flat
     inset corner sticking out past the triangle's offset plane as a dog-ear
     step.

5. **Mixed sharp/rounded corners at spike bases (`src/solid/edgeround.js:943`)**:
   Skipping reflex spike valleys (`r = 0`) keeps gutters sharp, matching
   ridge-only sanding. However, at every spike-base vertex where rounded ridges
   meet a `r = 0` valley spoke, `spokes.some(sp => !(edges[sp.ei].r > 0))`
   branches to `capPinched`, filling the junction with a flat planar wedge
   rather than smoothly tapering the ridge fillet.

6. **Coarse fixed arc tessellation (`src/solid/shell.js:68`)**:
   `roundingSegmentsFor(edgeDiv)` returns $\max(2, \operatorname{round}(0.3 \cdot \text{edgeDiv}))$,
   which is **`3` segments** at default Normal quality (`edgeDiv = 10`). Under
   flat shading (`SPEC.md` §Preview), 3 facets across a $90^\circ\text{–}110^\circ$
   fillet ($30^\circ+$ steps) look like a multi-bevel chamfer on wide radii.

---

## 4. Mathematical solution

### 4.1 Downstream invariants and true star-convexity certificate

Every downstream stage (`buildShell`, `Even` inner-wall offsets in
`src/solid/offset.js`, sheet unfolding in `src/sheet/panels.js`, orientation,
and STL export) relies on two skeleton invariants in `src/skeleton.js`:

1. **`assertSkeleton`**: closed, manifold, consistently outward-wound faces,
   each strictly planar within $10^{-7} R$ (satisfied identically by any
   non-degenerate triangle mesh).
2. **Strengthened `assertStarShaped` (radial injectivity, not just winding number)**:
   Currently, `starCover(skeleton)` (`src/skeleton.js:155`) checks only that the
   total signed solid angle satisfies $\frac{1}{4\pi} \sum_t \Omega_t = 1 \pm 10^{-6}$.
   By Gauss's law, any closed orientable surface enclosing the origin has total
   winding number $1$—even if a fold causes a ray from the origin to exit,
   re-enter, and exit again ($+1 - 1 + 1 = +1$).
   On a closed manifold mesh (`assertSkeleton`), the radial projection
   $\pi: M \to S^2$, $p \mapsto p / \|p\|$, is a global bijection (every ray from
   the origin intersects $M$ once, transversely) **if and only if** both:
   - $\frac{1}{4\pi} \sum_t \Omega_t = 1 \pm 10^{-6}$, and
   - **every individual fan triangle $t = [a, b, c]$ has strictly positive
     signed solid angle $\Omega_t > 10^{-12}$** (equivalently, scalar triple
     product $\det(P_a, P_b, P_c) > 0$).
   Strengthening `assertStarShaped` to enforce $\Omega_t > 10^{-12}$ per
   triangle turns it into a complete $O(F)$ certificate of star-shapedness.

### 4.2 `Smooth`: localized form filleting across convex and spiked meshes (no centre inflation or unwanted opening multiplication)

Global Catmull–Clark subdivision with circumradius renormalization (`positions /= maxR`)
has two fatal flaws when `Subdivide = None`:
1. Renormalizing shaved corners back out to unit radius inflates the flat face
   centres outward like a balloon rather than filleting the sharp corners/spikes
   inward.
2. Auto-subdividing a 6-face cube into 192 micro-triangles explodes its 6
   openings into 192 tiny holes even when `Subdivide` is set to `None`.

Instead, `Smooth` ($s = \text{soften} / 100 \in [0, 1]$) is implemented as a
**localized form fillet** that modifies only the corners, edges, spike tips,
and concave inner valleys while keeping flat face interiors in their original
planes:

1. **When `Subdivide = None` (`subdiv === 0`, the default on every base and preset)**:
   - The skeleton keeps its exact base faces and opening count (6 on a cube, 24
     on Stella Octangula, 32 on an icosidodecahedron).
   - `buildShell` (`src/solid/shell.js`) invokes `buildEdgeRounding`
     (`src/solid/edgeround.js`) with `roundValleys: true` and band budget
     $a_{\text{smooth}} = s \cdot (0.88 \cdot \text{frac}\text{ open} / 0.80\text{ closed}) \cdot \text{boundWidth}$:
     - **Convex edges & ridges**: replaced by multi-segment circular arc fillet
       strips tangent to both adjacent faces.
     - **Convex corners & spike tips**: trimmed back and replaced by smooth
       spherical dome caps (turning a cube's 8 corners into CAD fillets and a
       star's sharp spike tips into soft rounded bumps).
     - **Concave inner valley joints**: `roundValleys: true` enables circular
       fillet arcs on reflex valley edges (curving outward into the valley) and
       caps mixed ridge/valley saddle vertices with a 12-iteration harmonic
       umbrella saddle patch.
     - **Openings unaffected**: each face's opening outline (`corner2d`)
       derives from the original face corners, so `Smooth` modifies only the
       outer shape geometry and never contracts or alters the openings.

2. **When `Subdivide = Once` or `Twice` (`subdiv > 0`)**:
   - The user explicitly requested subdivided cells/openings.
   - `subdivideSkeleton` (`src/subdivide.js`) splits Grid quads along their
     canonical symmetric $(F_f, V'_a)$ diagonal when $s > 0$, decomposes parent
     faces across non-reflex edges into convex cells (1 cell on convex solids,
     1 cell per spike pyramid on stars), projects vertices onto each cell's
     inset halfspace intersection (`projectOntoInset` with **no `/= maxR`
     inflation** so flat face interiors stay fixed in plane), and relaxes
     shared valley vertices outward.

### 4.3 `Rounding`: physical band budgets, honest ceilings, clean corner caps, smooth arcs

1. **Let `allowForEdge` govern strip width (`src/solid/shell.js:334–340`)**:
   Pass `roundingMm` as the requested ball radius in `radiusForEdge` and let
   `edgeround.js` clamp $w = r \cot(\omega/2) \le \text{allow}$. Measured
   immediately on Ø100 mm models (before changing face allowances):
   - Default icosidodeca (open): $r_{\max}$ rises `1.93 -> 5.70 mm` (**2.96×**).
   - Icosidodeca (closed): `4.01 -> 11.87 mm` (**2.96×**).
   - Icosahedron (closed): `6.83 -> 17.88 mm` (**2.62×**).
   - Rhombic triacontahedron (closed): `6.22 -> 17.01 mm` (**2.74×**).

2. **Remove the `0.2 * e.len` pre-cap and widen closed-face allowance**:
   - Drop `wCap = 0.2 * e.len * sin(gamma)` in `src/solid/edgeround.js:207` so
     the iterative `trimAt <= 0.45 * e.len` corner solver is the single
     along-edge constraint.
   - Raise closed-face band budget in `shell.js:326` from `0.45 * width` to
     `0.80 * width` (safe under centroid homothety $\alpha < 1$), allowing
     closed solids like a cube or dodecahedron to sand down deeply without
     collapsing face rings.

3. **Exact macro-edge slider ceiling (`src/limits.js`) and `limitsFor()` cleanup (`src/compile.js:90–100`)**:
   - Update `computeLimits()` in `src/limits.js` to evaluate Stage-2 edge
     budgets on `buildMacroTopology(skeleton, frames)` over convex macro edges,
     using $\min(a_{f_1}, a_{f_2}) / \cot(\omega/2)$ and the corner-trim cap
     `0.45 * e.len` (plus the Stage-1 rim ceiling when `openings === true`).
   - Because macro-topology evaluation already preserves the parent-edge
     dihedral ceiling on subdivided closed shapes while respecting micro-face
     border bands on subdivided open shapes, **remove the `preSub.roundingMmMax`
     override in `limitsFor()` (`src/compile.js:98–100`)** so subdivided open
     models no longer inherit an unreachable pre-subdivision slider ceiling.

4. **Halfspace-projected corner caps on 4+-valent vertices & cleaner spike-valley corners (`src/solid/edgeround.js`)**:
   - At degree $\ge 4$ corners (e.g., icosidodecahedron, cuboctahedron), clip
     `perFace[m]` against the corner's incident offset planes and project
     corner-cap interior vertices onto the local corner rolling-ball surface
     $\{ q : n_f \cdot q \le d_f - r_f \;\forall f \in F(v) \}$ expanded by $r$,
     eliminating the 4-pointed cylinder-union star ridges and pentagon dog-ears.
   - Improve mixed sharp/rounded junctions on spiked bases (`edgeround.js:943`)
     so rounded ridge strips taper cleanly into sharp valley vertices.

5. **Adaptive arc segment count (`src/solid/shell.js:68`)**:
   - Scale strip/cap segment count $J$ with both `edgeDiv` and maximum subtended
     arc length $r \cdot (\pi - \omega)$ (targeting chord error $\lesssim 0.08\text{ mm}$
     at Normal quality, capped at $J \le 16$) so large fillets look smoothly
     sanded under flat shading while `roundingMm = 0` remains byte-identical.

### 4.4 Visual validation workflow

In addition to topological and numerical checks (`npm test` and
`scripts/acceptance.sh`), Shapemaker already ships a zero-dependency headless
z-buffered PNG renderer (`renderPng` and `fitCamera` in
`scripts/lib/render3d.mjs`) and an analytic hidden-line SVG exporter
(`exportSvg` in `src/export/svg.js`). We use these for direct visual validation
before and after implementation:

1. **Headless PNG contact sheets (`scripts/lib/render3d.mjs`)**:
   - **Cube (`Smooth` vs. `Rounding`)**:
     - `Smooth` (`soften = 50%`, `100%`): verify that a simple cube becomes
       filleted and progressively sphere-like with smooth shading transitions.
     - `Rounding` (`roundingMm = 8–12 mm`, closed & open): verify that flat cube
       faces stay flat while the 12 edges and 8 corners roll over into smooth
       cylindrical/spherical fillets (matching the CAD fillet reference).
   - **Stella Octangula (`Smooth` vs. `Rounding`)**:
     - `Smooth` (`soften = 50%`, `100%`): verify that the 8 sharp spikes turn
       into soft rounded bumps/lobes and the concave inner joints relax into
       smooth saddle transitions.
     - `Rounding` (`roundingMm = 3.5 mm`): verify that the star's triangular
       flanks and sharp inner valleys are preserved while the outer ridges and
       tips roll over as if sanded and filed down.
   - **Icosidodecahedron (`Rounding` at max slider)**:
     - Verify wide-radius rolling-ball fillets across 4-valent triangle/pentagon
       corners with zero star-ridge or dog-ear artefacts.
2. **Hidden-line SVG inspection (`src/export/svg.js`)**:
   - Render crease/silhouette line drawings (`exportSvg`) to confirm clean
     tangency seams and absence of spurious crease lines across faired surfaces
     and corner caps.

---

## 5. Implementation plan

1. **Slice 1 — Fix `Rounding` range, ceilings, corner caps, and arc density**
   - Fix `radiusForEdge` vs. `allowForEdge` in `src/solid/shell.js`, remove the
     redundant `0.2 * e.len` pre-cap in `src/solid/edgeround.js`, raise the
     closed-face band allowance to `0.80 * width`, and project 4+-valent
     corner-cap interiors onto the local corner halfspace intersection.
   - Update `computeLimits()` in `src/limits.js` to compute `roundingMmMax` from
     true macro-edge dihedral and trim budgets, and remove the
     `preSub.roundingMmMax` override in `limitsFor()` (`src/compile.js:98–100`)
     so slider max equals max applied radius across both unsubdivided and
     subdivided states.
   - Make `roundingSegmentsFor` radius/angle-aware so wide fillets are smoothly
     tessellated; keep `roundingMm = 0` byte-identical.
   - Add regression tests in `test/rounding-regressions.test.js`,
     `test/solidifier.test.js`, and `test/limits.test.js`.

2. **Slice 2 — Replace `Smooth` with deterministic subdivision fairing & unlock UI**
   - Strengthen `assertStarShaped` in `src/skeleton.js` to check per-triangle
     positive solid angle $\Omega_t > 10^{-12}$ in addition to total cover $1$.
   - Implement the 5-step deterministic subdivision + umbrella fairing pipeline
     in `src/subdivide.js` (preserving exact `soften = 0` parity for both
     `radial` and `grid`, and canonical $(F_f, V'_a)$ planar quad splitting for
     `soften > 0`).
   - Enable `Smooth` directly from `subdiv = 0` (auto-refining with
     `autoLevel = faces.length <= 12 ? 2 : 1` when `soften > 0`), unlock
     `spike > 0` and `subdivStyle = "grid"` in `src/schema.js` and
     `src/pipeline.js`, and update `src/perf.js` heavy-click prediction for
     `soften: 0 -> >0` when `subdiv = 0`.
   - Update `test/subdivide.test.js`, `test/spike.test.js`, `test/limits.test.js`
     (including border-fit and `borderPrintabilityWarning` coverage on
     auto-refined open shapes), and `test/controls.test.js`.

3. **Slice 3 — Composition, spike-corner polish, sheet checks, visual renders, and spec update**
   - Verify `Smooth + Rounding` composition (`macroFaceId` handling when parent
     dihedrals have already been faired vs. crisp `soften = 0` subdivisions),
     refine mixed sharp-valley / rounded-ridge caps on spiked meshes, and verify
     `produce()` (`cut` and `fold` in `src/sheet/panels.js`) on smoothed shapes.
   - Generate visual validation renders (`scripts/lib/render3d.mjs`) for Cube,
     Stella Octangula, and Icosidodecahedron across `Smooth` and `Rounding`.
   - Run the full unit suite (`npm test`) and Python mesh acceptance matrix
     (`bash scripts/acceptance.sh`) for watertightness, winding, and zero
     self-intersections; update `docs/SPEC.md`.

## 6. Form-first Smooth on convex shapes (stage 1)

Decided 2026-11-21, after reviewing PR #4. Built on branch
`claude/smooth-form-first`, on top of PR #4.

### 6.1 Why

Smooth at `subdiv = 0` shared one fillet pass with Rounding
(`r = max(rRound, rSmooth)`), bounded by 88% of the border. Two limits
followed, and neither can be tuned away inside that pass:

- **Range.** An opening is a centroid scale of its face, so its clearance at
  a face corner shrinks in the same proportion as the strips grow. A fillet
  that only widens toward corners gains about `filletMm · (1/sin(γ/2) − 1)`,
  1.5 mm on a Stella octangula face.
- **Corners of four or more faces.** No one ball is tangent to four faces of
  two kinds, so the corner cap was a stitched blend. It folded 36° on the
  cuboctahedron and 26° on the icosidodecahedron.

### 6.2 What changed

`src/solid/form.js` holds the form and `buildShell` uses it when Smooth is on,
the skeleton is convex, and openings are Centre or off.

1. **Lay out** the shell on the plain faces exactly as at Smooth 0: borders,
   openings, rim roundovers, both skins.
2. **Move** every vertex along its ray from the centre onto the form
   $K_R \oplus B_R$, where $K_R = \bigcap \{n \cdot x \le d - R\}$ and
   $R = s \cdot r_{\text{in}} + \text{roundingMm}$, capped at
   $0.99\,r_{\text{in}}$.

Moving along rays keeps the order of the layout around every face, so the
mesh keeps its structure and neither skin can fold over itself.

**Ray exit, closed form.** $K_R$'s corners, edges and face adjacency come from
the hull of its planes' dual points (`insetBody`), recomputed for each $R$
because faces drop out of the inset body (the cuboctahedron's triangles past
$R = 0.56\,a$). The form is the union of a flat patch per face, a cylinder
per edge and a sphere per corner, all inside it, so the exit along a ray is
the largest exit over the pieces. `ballForm.exit` walks from a hint to the
piece the ray leaves through and checks it exactly; it agrees with the full
search to $10^{-9}$ on every base tested. The first attempt, Dykstra's
projection per vertex (`projectOntoInset`), took 59 s on the default shape.

**Sampling.** The plain layout gets vertices where the form bends: the
form's normal may turn at most `75° / edgeDiv` (5° to 15°) between
neighbours. Edges gain samples near corners, and each band between a face's
boundary and its opening gains rings. Quads are split after the move, along
the diagonal that folds away from the centre.

**Rounding.** A Rounding strip laid on the plain edge and then moved would
sit below the form, a groove along every edge (about 1 mm deep for 3 mm of
Rounding under a 14 mm form radius on a cube; calculated, not built). So
Rounding adds to the form's radius. The rim roundovers are laid out plain,
then each point is placed along its ray between the two formed skins, by its
depth below the face as a share of the plain wall there. That keeps a
roundover tangent to both skins. Where an Even wall's inner skin stays plain
($R \le$ wall) the centre can lie inside a face's wall, and a ray through a
point of that wall leaves the shape by another face. There a roundover point
takes the outer skin's move at the point of the face straight above it,
faded out with depth.

**Walls.** Scaled: the inner skin is the outer form scaled. Even: the outer
form moved in by the wall is the same inset body with a ball of $R -$ wall,
so the wall is exact; while $R \le$ wall the inner skin keeps its plain,
sharp faces. Under the inner form the inner skin is laid out on the outer
skin's rays: each face's inner layout is its outer layout drawn in toward
the centre to its own inner plane. The plain Even layout places the inner
skin by the corner offsets instead, and that copy turns over on a face
narrower than the wall. Once the form sets how far out each vertex sits,
only its ray matters, and the outer skin's rays cannot fold.

### 6.3 Measured (Ø100, Detail Normal, Even walls, openings on)

Deepest dent: the largest fold toward the inside between neighbouring
outer-skin triangles, counting only dents deeper than 0.02 mm.

| Shape, Smooth | Fillet pass (PR #4) | Form-first |
|---|---|---|
| cuboctahedron, 100% | 35.9°, 43,392 triangles, 9 ms | 3.8°, 14,592 triangles, 4 ms |
| icosidodecahedron, 100% | 26.3°, 108,480 triangles, 31 ms | 5.3°, 25,200 triangles, 7 ms |
| cube, 100% | 9.6°, 20,448 triangles, 6 ms | 0°, 6,720 triangles, 2 ms |
| icosidodecahedron, 30% | 28.6°, 40,800 triangles, 10 ms | 2.6°, 46,080 triangles, 14 ms |
| random hull (24 points), 40% | 90°, 3.1 mm deep | 0.17 mm deep |

Reach at 100%: the open cube's corner comes in from 50 mm to 29.1 mm (the
fillet pass stopped at 43.6 mm). Its opening goes from 36.9 mm to 31.2 mm
across.

Every state outside this path builds the same bytes as PR #4 (74 states
compared, including all bases at Smooth 0).

A sweep of 400 random states (all bases, Distort, Truncate, Dual, both wall
modes, Rounding, Detail) left 379 that build cleanly at Smooth 0. With
Smooth on, the fillet pass threw or crossed itself on 43 of them. Form-first
failed on one, since fixed: a rim roundover placed by the nominal wall came
out under the inner skin where an Even wall runs deep beside a distorted
corner. Roundovers now sit between the two formed skins by their share of
the plain wall under their own ray.

A second set, from the work on Rounding crossings: 400 states with Smooth
20, 50 or 80%, Truncate, Distort, Rounding and both wall modes, of which 280
take this path. The fillet pass crossed itself on 59 of the 280 and failed
to build 15. Form-first as first committed crossed on 5, two of which the
fillet pass built clean. All five had Even walls, and there were two causes:

- **The inner skin folded** (4 states). The corner offsets turn the inner
  copy of a narrow face over, sometimes flat in its own plane where the
  crossing scan cannot see it. Moved onto the inner form, the fold became a
  crossing. Two of the four also cross or fail at Smooth 0. Fixed by laying
  the inner skin out on the outer skin's rays (see Walls above).
- **The centre lay inside the wall** (1 state: 1.3 mm under a face, wall
  4 mm). Roundover points placed along their own rays landed on the far side
  of the shape. Fixed by the rule for a plain inner skin (see Rounding above).

After both fixes all 280 build with no crossings, in double precision and in
the float32 the STL holds. Seen from the centre, none of their 7.5 million
outer-skin triangles faces inward. Of 7.3 million inner-skin triangles, 78
face outward, all in the state whose centre lies inside the wall, where the
plain inner skin is rightly seen from behind.

QuickHull does not always return a closed hull for the dual of a globe (large
coplanar groups at the poles). `insetBody` retries on turned and scaled
copies of the points, and the shaper steps the radius down by up to 0.5%.
If no form is found the build keeps the fillet pass.

### 6.4 Decisions and their costs

- **Openings follow the surface.** They keep their place as seen from the
  centre and get smaller in millimetres. PR #4 kept them unchanged in
  millimetres; that promise holds only on the fillet path now. Keeping the
  millimetre size on a form would mean laying the opening out larger to
  compensate.
- **Smooth 100% is a ball** inscribed in the nearest faces, so a cube shrinks
  from 100 mm across corners to 58 mm. Size still names the plain solid.
- **Rounding and Smooth add** on outer edges. With Smooth at its cap,
  Rounding only rounds the rims.
- **Even walls change layout where the form's radius passes the wall.**
  Below it the inner skin keeps the plain layout, so results are continuous
  from Smooth 0. Above it the inner skin follows the outer skin's rays. On
  solids whose corners are all alike (cube, cuboctahedron, icosidodecahedron)
  the two layouts agree. On a distorted cube with a 2.4 mm wall the inner
  skin's vertices differ by 0.1 mm on average and 1.8 mm at most (at twice
  the wall's radius); the smallest opening, measured on the outer rim, does
  not change.

### 6.5 Not done

- **Spiked shapes** kept the fillet pass in stage 1; section 7 gives them a
  form.
- **Straight and Through openings** keep the fillet pass.
- **Subdivide Once / Twice** still projects the skeleton
  (`subdivideSkeleton`). The same form could replace that projection.
  *Done for the printed shell in section 15.*
- **Thin sliver triangles** remain beside sharp face corners on irregular
  hulls (rays crowd there). They are under 0.2 mm deep.
- **Limits** (`roundingMmMax`) are still sized for the fillet pass.
- **Even walls while $R \le$ wall** keep the plain inner layout, with
  whatever folds it has at Smooth 0.

---

## 7. Form-first Smooth on spiked shapes (stage 2)

Status: implemented on top of stage 1 (section 6), 2026-11-22. Spiked shapes
(Spike above every face's own distance) with Subdivide None and Centre
openings, or none, now take the form path. Dimples, Straight and Through
openings and Subdivide keep the fillet pass.

### 7.1 Why

The fillet pass rounds a spike by what its faces' flats allow, so a long
spike barely moves: at Smooth 100% a stella octangula's tips stood at
36.7 mm of 50. Stage 1's form is the answer for a convex solid, but a star
is not convex, and the rolling-ball form of a non-convex solid has no closed
form: where the ball is stopped by a valley edge and a face at once it leaves
a surface around a curve, not a plane, cylinder or sphere.

### 7.2 The form

A spiked solid is a convex base with a pyramid on every face
(`spikeSkeleton` now records where the apexes start, `apexStart`). Its form
is built from convex parts, each rolled with the same ball as in stage 1:

- **A cone per spike:** the spike's own faces carried down through the
  solid. Its tip and ridges round exactly as a convex solid's do, and its
  faces stay flat down to the valleys and on under the neighbouring spikes.
- **A body:** bounded by the plane through each valley edge that halves the
  valley. It is what is left when the spikes have rounded away.

Every part lies inside the solid. Along a ray from the centre the form is the
largest exit over the parts, with the creases where they cross blended away:

$$\rho = \max_{\lambda \ge 0,\ \sum \lambda_i = 1}\ \sum_i \lambda_i a_i + \sum_i \tfrac12 \kappa_i\, \lambda_i (1 - \lambda_i)$$

where $a_i$ are the parts' exits and $\kappa_i$ their blend widths (0 for the
body). Where one part stands clear of the others the result is that part
exactly, so flat faces stay flat and rounded tips keep the ball's radius.
Where two cross it is a fillet $\tfrac14\bar\kappa$ deep at the crossing. The
parts are smooth and the blend depends only on their exits, so the result is
smooth everywhere: there is no crease for a mesh edge to miss. (Not on every
solid as first built: parts with no blend, and windows that ended too soon,
left creases on truncated spiked solids. Sections 16 and 17.)

**Blend width.** $\kappa = 2R\tan^2(\psi/2)$ for a valley whose faces'
normals are $\psi$ apart, taking each spike's shallowest valley. That makes
the fillet reach as far up each face as a ball of radius $R$ resting in the
valley would touch it, and it goes to nothing as a valley flattens, so nearly
flat faces are not inflated and a shape crossing from convex to spiked does
not jump. The first sizing ($\sin^2$, matched to the ball's depth) left
fillets three times tighter than the ball on steep valleys.

**Radius.** $R = s \cdot r_{\text{in}}$ as in stage 1, with $r_{\text{in}}$
the nearest face plane or valley plane, capped at 99%. At that radius every
cone has shrunk to a ball about the centre, so 100% is close to a ball again.

**Keeping a cone out of the result away from its spike.** A cone is asked
only about rays inside its window, a cap about its axis, and must hold no
weight in the blend by the window's edge. Round its spike it is bounded by
its neighbours' valley planes, moved in by a little over half its blend
width, which puts it under the body there. Two things went wrong on the way:

- Bounding by valley planes cut off any spike taller than a first
  stellation, whose tip stands through its neighbours' valley planes (a tall
  icosahedron star's tips came down from 50 mm to 31 mm at Smooth 10%, where
  the ball puts them at 46 mm). A plane now bounds a cone
  only if, moved in, it still clears the ball that rounds the cone's tip.
- Bounding by the other spikes' own faces instead put every cone at the same
  height near every base corner, where they all took weight: three times the
  triangles and creased corners. Faces are now a fallback, used only where a
  cone would otherwise rise through a neighbour and no valley plane holds it.

The window starts just outside the spike's own corners and is widened until
the cone holds no weight on its edge (checked along 48 directions round the
axis and toward each corner and edge middle).

**When the form does not hold.** On some irregular hulls spikes lean over one
another and nothing holds a cone under its neighbour: the form would stand
proud of the solid. Every outer vertex is checked as it is moved, and such a
shape is rebuilt on the fillet pass.

### 7.3 What changed in the layout

- **Even walls: an inner form at every setting.** A convex solid keeps its
  plain inner faces while $R \le$ wall. A spiked one cannot: a thin spike's
  rounded tip comes down through a plain inner skin (the tip recedes by
  $R(1/\sin\gamma - 1)$, several times $R$ on a needle). Its inner skin is
  the same parts inset by the wall, sharp, until $R$ passes the wall, then
  the parts with a ball of $R -$ wall. The wall is never thinner than set and
  is thicker in the valleys; the readout gives the range, measured on a
  sample of the inner skin.
- **Quad diagonals** are chosen by which stays closer to the form (from the
  normals kept at each vertex). Stage 1's rule, the diagonal that folds away
  from the centre, is wrong in a valley.
- **Sampling.** Along an edge the samples for the bend also serve as the
  usual spread (stretch by stretch, the denser of the two), and where the
  radius is small the facet angle is relaxed so an arc stays within 0.01 mm:
  a spiked form is curved nearly everywhere, and without this a spiked
  icosidodecahedron carried three times the fillet pass's triangles.

### 7.4 Measured (Ø100, Detail Normal)

Tips are the furthest point of the mesh from the centre (50 mm on the plain
shape). "Fillet pass" is the stage 1 commit, where spiked shapes still used
it.

| Shape, Smooth | Fillet pass | Form |
|---|---|---|
| stella octangula, solid, 30% | tips 46.0 mm, 29,232 triangles, 20 ms | tips 40.0 mm, 29,256 triangles, 24 ms |
| stella octangula, solid, 60% | 42.0 mm, 29,232, 19 ms | 30.0 mm, 29,400, 18 ms |
| stella octangula, solid, 100% | 36.7 mm, 29,232, 12 ms | 22.0 mm, 14,040, 5 ms |
| stella octangula, open, 50% | 47.8 mm, 53,424, 17 ms | 33.3 mm, 38,352, 17 ms |
| icosahedron, Spike 2, solid, 40% | 44.8 mm, 73,080, 20 ms | 34.9 mm, 100,920, 49 ms |
| icosahedron, Spike 2, solid, 100% | 37.2 mm, 75,432, 41 ms | 22.9 mm, 23,100, 11 ms |
| icosahedron, Spike 2, open, 40% | 48.5 mm, 68,760, 16 ms | 34.9 mm, 174,000, 74 ms |
| dodecahedron, Spike 2.2, open, 35% | 48.5 mm, 68,760, 24 ms | 38.3 mm, 132,480, 77 ms |
| cube, Spike 2.5, open, 50% | 47.4 mm, 61,344, 11 ms | 32.2 mm, 41,952, 15 ms |
| icosidodecahedron, Spike 1.6, open, 30% | 49.3 mm, 115,680, 32 ms | 46.0 mm, 229,680, 147 ms |
| random hull, Spike 1.5, open, 30% | 50.0 mm, 88,672, 34 ms, crosses itself | 47.8 mm, 169,400, 135 ms, clean |

The tip heights are the rolling ball's: a stella octangula's faces lean a
third of the way from each spike's axis, so its tip sits at $50 - 2R$.

How closely the outer skin's triangles follow the form (angle between a
triangle's normal and the form's at its middle): on the solid stella at 30%,
99% of triangles are within 4.4° and the worst is 8.8°; on the solid
icosahedron star at 40%, 6.4° and 8.7°; on the stella at 60%, 12.8° and 22°,
at the saddle corners. A convex shape from stage 1 for comparison
(cuboctahedron, 60%): 2.0° and 2.1°. Chord error stays under 0.06 mm on all
four.

Two sweeps, every state built on the stage 1 commit and on this one:

- **320 spiked states** (13 bases, Spike 1 to 3, Smooth 1 to 100%, Distort,
  Truncate, Dual, both wall modes, Rounding, Detail). 44 are rejected by
  validation on both. 248 take the form. Under the fillet pass 193 of those
  built clean, 39 passed through themselves, 13 did so only in float32 and 3
  failed to build. Under the form 242 build clean and 6 cross only in
  float32. Those six are slivers a few thousandths of a millimetre across on
  needle-thin faces; two of them (both at Smooth 1% on distorted shapes)
  built clean under the fillet pass. 14 spiked states keep the fillet pass,
  11 because their form would stand proud of the solid and 3 that fail to
  build either way; they build as before (3 clean, 8 crossing, 3 failing).
  Build time is 2.2 times the fillet pass's at the median and 5.6 times at
  the 90th percentile (109 ms to 233 ms on average); triangle counts are
  about the same on average (207,000 and 200,000).
- **The 400 Smooth states of section 6.3.** 17 are spiked and take the form:
  the fillet pass built 12 clean, 4 crossing and 1 not at all; the form
  builds all 17 clean. The 280 convex ones and the other 103 build exactly
  as on the stage 1 commit.

77 states off the spiked form build the same bytes as the stage 1 commit
(every base at Smooth 0 and on the convex form, dimples, Straight, Through,
Subdivide). `npm test` passes (912), and acceptance passes on 135 STLs, four
of them new spiked cases.

### 7.5 Decisions and their costs

- **Valleys fill.** The blend adds material in the valleys, as the fillet
  pass did; everything else stays inside the plain solid.
- **The blend is not a rolling ball.** It has the ball's footprint, but its
  section is a parabola in the distance from the centre, and its depth at
  the valley line is $\tfrac12 R\tan^2(\psi/2)$ against the ball's
  $R(1/\cos(\psi/2) - 1)$: the same for shallow valleys, deeper for sharp
  ones (a third deeper at $\psi = 110°$).
- **The blend narrows as $R$ nears its cap,** because the planes that hold
  the cones must stay clear of the inset parts' centre.
- **Openings on a spike shrink a lot.** They keep their place as seen from
  the centre, and a tall spike's faces cover little of the sky.
- **Even walls are thicker in the valleys.**
- **Build time** is about twice the fillet pass's on the sweep (median), more
  on shapes with many spikes. Section 8.2 brings the median to 1.7 times.

### 7.6 Not done

- **Dimples** (Spike below a face's own distance) keep the fillet pass: their
  valleys run up to the apex and the parts above do not describe them.
- **Straight and Through openings, Subdivide:** as in section 6.5.
- **Irregular hulls whose spikes lean over one another** fall back to the
  fillet pass (see the sweep above).
- **Saddle corners at high Smooth** still carry some thin triangles: on a
  stella octangula at 60%, about 1% of the outer skin's area faces more than
  8° off the form.
- **Slider limits** are still sized for the fillet pass.

---

## 8. After stage 2: the Rounding crossings fix merged in, and build time

Date: 2026-11-22. Branch: `claude/smooth-form-first`, merge `f274c8b` and
the commit after it.

### 8.1 The merge

The Rounding crossings fix (`claude/agitated-euler-6d5d35`: `2f2d25a`,
`eae0a16`, `33be1ad`) and the form both changed the face loop of
`src/solid/shell.js`. The merge keeps each on its own ground:

- **The opening layout** moved into `layoutFace()` in the fix. The form path
  lays edges out with differing sample counts, so `layoutFace()` takes the
  face's corner positions in its ring instead of assuming equal spacing.
- **`closeFace()`** takes the fix's fan point and keeps the form path's
  rings between the outline and the fan. A form has no Stage-2 strips, so
  its fan point is always the centroid.
- **What the fix does with the corner offsets** (the fitted inner copy of the
  rounding, the carried inner opening, the inner-ring fallback for a folded
  band) applies where the inner skin is laid out by those offsets. Under an
  inner form the skin lies on the outer skin's rays and those steps do not
  apply.
- **Faces with no room for an opening stay closed** on the form path too
  (the 0.2 mm rule).

Measured on four sets of random states, each built on the fix's tip
(`33be1ad`), the form's tip before the merge (`95e186e`) and the merge:

| Set | Off the form path | On the form path |
|---|---|---|
| 800 Rounding states (Smooth 0) | all 800 as on the fix: 722 clean, 9 cross in float32 only, 8 cross, 2 fail, 59 rejected | none |
| 400 Smooth states | all 103 as on the fix: 51 clean, 1 float32 only, 21 cross, 6 fail, 24 rejected | 297, all clean. 288 the same bytes as before the merge; the other 9 now keep 2 to 47 faces closed |
| 320 spiked states | all 57 as on the fix: 3 clean, 8 cross, 2 fail, 44 rejected | 263: 257 clean, 6 cross in float32 only. 251 the same bytes; the other 12 now keep faces closed |

"As on the fix" is byte for byte, or the same refusal. Of the 12 spiked
states that changed, one that failed to build now builds clean, one that
crossed in float32 is clean, and one that was clean now crosses in float32
(14 pairs; eight of its needle faces now stay closed). Before the merge the
form built 256 of the 263 clean.

`npm test` passes (929) and acceptance passes on all 135 STLs.

Not taken from the fix's review (four models, all "merge after fixes"):
none of its proposed changes is applied yet. They are listed in that
session's notes.

### 8.2 Build time on spiked forms

Stage 2 left build time at 2.2 times the fillet pass's at the median. A
profile of the worst case in section 7.4 (icosidodecahedron, Spike 1.6,
open, Smooth 30%: 229,680 triangles) showed where it went:

- Half the build is the form's ray evaluation. The build asks 310,000 rays
  for 115,000 vertices: 122,000 to place the vertices, 180,000 to decide
  where rings go (about 15 along each of 11,760 rays across the bands).
- Every ray was tested against every spike's window, and 3.3 cones were
  asked per ray, though one or two hold weight.
- 1.4% of the ray-to-part walks failed from their hint and fell back to the
  search over every piece. That search took 13% of the build.

Three changes, none of which changes what the form is:

1. **A second start for the walk.** When the walk from the hint leads
   nowhere, it starts again from the plane the ray would leave first (the
   form lies under every one of its planes moved out by the ball). The
   search over every piece remains behind that and is now rare.
2. **Cones ruled out unasked.** The blend's water level is never below any
   asked form's exit less half its blend width. A cone lies under each of
   its own planes, so if the plane it last left through is already lower
   than that level, less half the cone's own width, the cone holds no weight
   and is not asked. The cone that was on top along the last ray is asked
   first, so the level is high from the start.
3. **Neighbour lists.** Each cone keeps the cones whose windows can overlap
   its own, nearest first. A ray inside one cone's window is tested against
   that list only, and the list is cut off where the remaining windows
   cannot reach the ray.

Forms without a blend (spikes on a base edge that is no valley, and flat
spikes at Spike 1) meet in creases, and a ray along a crease finds two or
three parts at exactly the same distance with different normals. Which one
is taken must not depend on which cones were asked, so a cone is ruled out
only when it is strictly lower, and the asked forms are kept in the cones'
own order. What remains is rounding: the second start can return a
distance that differs from the search's in the last bits, and on a crease
that decides the tie.

Measured against the merge, on the 560 form-path states of the two sweeps
above:

- **Outcomes:** every state keeps its outcome (clean, or the same float32
  crossings).
- **Meshes:** 556 keep their triangles, with vertices within 0.0006 mm
  (386 are bit for bit the same). In the other 4, 2 to 22 triangles take
  the other diagonal. In two of those (a globe with flat spikes, Spike 1,
  where no cone has a blend) a few vertices on a crease move by up to 3 mm
  along the surface; in the other two, vertices stay within 0.03 mm.
- **Time on the 263 spiked states,** as a multiple of the fillet pass's:

| | Median | 90th percentile | Worst | Mean |
|---|---|---|---|---|
| Fillet pass | 1 | 1 | 1 | 78 ms |
| Form, stage 2 | 2.1× | 5.1× | 15.9× | 175 ms |
| Form, now | 1.7× | 3.4× | 8.3× | 96 ms |

- **Single shapes** (Ø100, open, Even walls; fillet pass, stage 2, now):
  icosahedron Spike 2 at 40%: 15, 73, 64 ms. Dodecahedron Spike 2.2 at 35%:
  14, 68, 55 ms. Icosidodecahedron Spike 1.6 at 30%: 27, 140, 113 ms. Random
  hull Spike 1.5 at 30%: 34, 128, 89 ms. Rhombicosidodecahedron Spike 1.5 at
  40%: 68, 297, 219 ms. Convex shapes and the stella octangula are unchanged
  (4 to 14 ms).

What is left is the number of rays and of triangles, not the cost of a
ray. At low and middle Smooth a star on the form has about twice the fillet
pass's triangles at the same Detail (the five shapes above), because every
facet turns by the same angle; at high Smooth it has fewer, and over the
sweep the two average the same. And the rings are placed from about 15
samples a ray so that facets stay even where a flat face meets a curved
one. Both could be traded for speed (fewer samples, or fewer rings on
spiked forms), at the cost of facet quality. That was not done.

---

## 9. Form-first Smooth on dimpled shapes (stage 3)

Status: implemented on top of section 8, 2026-11-22. Dimpled shapes (Spike
below every face's own distance) with Subdivide None and Centre openings, or
none, now take the form path. Shapes spiked on some faces and dimpled on
others, Straight and Through openings and Subdivide keep the fillet pass.

### 9.1 Why

The fillet pass rounds a shape by what its faces' flats allow, and a
dimple's faces are thin triangles. At Smooth 25% a dimpled icosahedron's
ridges carried fillets under a millimetre wide; at 100% its peaks still
stood at 42.2 mm of 50. A dimpled solid is not convex, and it is not a body
with spikes either, so neither earlier form fits it.

### 9.2 The form

A dimpled solid is a convex base with a pit sunk into every face. It is the
mirror case of a spiked one:

| | Spiked | Dimpled |
|---|---|---|
| Ridges | from each apex down to the base corners | along the base edges |
| Valleys | along the base edges | from each base corner down to each pit's apex |
| Peaks | the apexes, convex | the base corners, where ridges and valleys take turns |
| The solid | a body and a pyramid on every face | the base less a pyramid in every face |

Along a ray from the centre a spiked solid ends at the furthest of its
parts. A dimpled one ends at the nearest of its pits, and each pit at the
furthest of its faces. So it has no body and no cone per pit to roll. It
does have one convex piece per ridge:

- **A piece per ridge:** the ridge's two faces carried on through the solid,
  cut back by every other face whose plane leaves both of them whole. Each
  piece lies inside the solid, and where a ray leaves the solid it leaves the
  piece of the face it leaves through. With no ball the pieces reproduce the
  solid to rounding error on every ray tried (five bases, a test).

Each piece is rolled with the ball of radius $R$, as in stage 1. Its ridge
rounds exactly as a convex solid's edge does and its two faces stay flat.
Along a ray the form is the blend of section 7.2 over the pieces. What is
new is that a piece's blend width $\kappa$ depends on where the ray goes:

- **In a pit**, the pit's own ridges blend across its valleys with
  $\kappa = 2R\tan^2(\psi/2)$ for the pit's shallowest valley, as in 7.2.
  The width fades to nothing toward the pit's corners and edges.
- **Round a peak**, every piece there blends with a width set by how far
  apart the pieces' balls come to rest (below): none on a regular solid.
- **Everywhere else** a piece has no width. It lies under the pit's own
  pieces and counts only where it stands above them.

**Why the pit's blend stops short of the peaks.** The blend lifts a
crossing of two forms by $\tfrac14\kappa$, whatever their angle. In a valley
that is the fillet. At a peak the pieces do not cross: they lie on one
another (one ball), and blending $n$ forms that agree lifts all of it by
$\tfrac12\kappa(1 - 1/n)$. A dimpled icosahedron's valleys give
$\kappa = 1.1R$, which would lift each of its peaks by over a third of the
ball's radius. So the pit's width is zero out to a little past the furthest
point of the peak's sphere patches, and fades in from there.

**The taper.** The fill fades in over at least the stretch where the ridges'
rounded strips still cover the valley, and over at least one blend width
along the valley (never more than 0.7 of it). The second rule is for sharp
valleys. A fill is a quarter of its width deep, and under a sharp valley
that is more than the peak's ball has come down. Fading in over the first
stretch alone, a 2.5 mm fill arrived within 2 mm on an icosidodecahedron's
triangle pits (Smooth 30%) and stood in each valley as a bead under the
peak. So a
valley's fillet is whole at the bottom of the pit and tapers toward each
peak, and for a stretch below the peak's ball the valley is sharp (the true
rolling-ball surface, which never fills a valley).

**Peaks that no one ball fits.** On a solid whose peaks are regular, all the
faces at a peak touch one ball, every piece there ends in that ball, and the
pieces agree to the last bit: Platonic and rhombic bases. Elsewhere they do
not. An icosidodecahedron's peaks join triangles' pits and pentagons', the
ball in each ridge comes to rest at a different place, and the pieces meet
in steps (a rhombicosidodecahedron's four ridges at a peak come in as two
elbows, one above the other). Round such a peak the pieces blend with
$\kappa = 4R\,(1 - \sqrt{1 - q})$, $q = (\delta/2R)^2$, for balls $\delta$
apart: a quarter of that is the depth of the groove between two balls,
measured to the cylinder that wraps them both, so the blend fills the groove
level. The valley formula ($2R\tan^2$ of half the crossing angle) lifted
such a peak by twice the groove's depth and was dropped.

**The other pits round a peak.** A piece must stay out of the hollows of the
pits it does not border. Those pits' own two faces at the corner do that,
but together they stand over that pit's valley like a roof, and where the
ridges beside the valley have rounded away the roof's ridge showed through
as a rib along the valley. One plane per pit does it too: through the
corner, square to the pit's valley and touching the ball that rests in the
peak. Every piece keeps that ball and lies under the valley from the corner
down. Where such a plane would pass nearer the centre than the nearest face
(irregular hulls), the pit's own two faces are used.

**Radius.** $R = s \cdot r_{\text{in}}$ with $r_{\text{in}}$ the nearest face
plane, capped at 99%, as before. A dimple's faces pass closer to the centre
the deeper it is, so a deeper dimple ends in a smaller ball: 18.3 mm of 50
on an icosahedron at Spike 0.5, 6.5 mm at Spike 0.25. On an irregular shape
one face can pass much closer to the centre than the rest, and it sets the
range for the whole shape: a distorted cuboctahedron at Spike 0.25 has
$R = 3.4$ mm at 100% and still spans 12.5 to 34.2 mm.

**The blends narrow as $R$ nears its cap.** A blend lifts the surface by up
to half its width whatever is left of the form under it, and the form
shrinks as $R$ grows. So both widths are held to 0.85 of
$r_{\text{in}} - R$. On the icosahedron above that starts to bind at Smooth
43%.

**Windows and reach.** A piece is asked only about rays inside its window, a
cap about the middle of its ridge that holds its own two faces and the peaks
at its ends, widened until the piece holds no weight on its edge (7.2). The
pieces are bounded by the faces of one ring of pits round their ridge (12 to
21 planes on the bases tried). Over the pits that ring has not reached,
nothing bounds a piece and it stands proud of the solid, so its window may
reach only as far as the nearest of those. Where a window has to reach
further, the pieces take another ring of pits, and another; past the last
ring a piece is bounded by every face that leaves it whole and may be asked
about any ray.

**What the form may cost.** At a large radius on a solid with irregular
peaks the pieces have shrunk toward one lumpy ball about the centre, and
each still counts halfway round the solid: every ray has to be put to every
other piece. The first sweep had a dimpled globe at Smooth 70% take 40 s
(552 pieces, each bounded by a thousand planes, all asked about every ray),
and twelve states take over a second. So a dimpled form is refused when its
pieces need more than 30,000 planes in all, or when a ray would be put to
more than 8 pieces on average (more on a solid with few faces, which has
few rays: 2,000 divided by its faces). Smooth then goes as far as it can:
the radius is stepped down (to 85, 70, 55, 40, 25% of the one asked for)
until the form is affordable, and the surface stops changing there instead
of falling back to the fillet pass's sharper one. A status line says at
what setting Smooth is held. Only if none of those radii is affordable does
the shape keep the fillet pass. At Spike 0.5 a rhombicosidodecahedron (120
pieces) is held from Smooth 70% at about 50%, and so is the Sphere base
(points spread evenly on a sphere: 66 pieces, every peak irregular). An icosidodecahedron, a cuboctahedron and the
regular solids go all the way to 100%.

**When the form does not hold.** As in 7.2: every outer vertex is checked as
it is moved, and a shape whose form stands proud, or whose inset pieces
cannot be built, is rebuilt on the fillet pass.

### 9.3 What changed in the layout

- **Rings per ray.** A band's rings had one count, set by the ray that turns
  most. On a dimpled face a ray from a peak crosses the peak's ball and a
  valley (17 facets' worth of turning on an icosidodecahedron), one from the
  middle of a ridge half a rounded edge (9), one from the middle of a valley
  2. Each ray now gets the rings its own turning asks for, and where a ray
  needs fewer, several of the band's rings share one vertex on it (the quads
  between become triangles). That halved the triangle count.
- **Reading the normal beside a crease.** Where a valley is still sharp the
  form's normal on the valley line is that of either side. Rings were being
  spent on that jump (three within 0.06 mm of the line on some rays). A
  dimpled form's edges are now read a hair to one side, and its rays from
  just inside their start.
- **A closer look at the start of each ray.** A dimpled face starts at
  ridges, valleys and peaks, and all their rounding lies in the first few
  hundredths of a ray. Rays are first looked at there (at 1/128, 1/64 … of
  their length) before the usual quarters.
- **A coarser second look.** The stretch between two looks is looked at
  again when the normal turns by more than three quarters of a facet between
  them (half a facet on the other forms). A dimpled form has several times a
  convex one's rays, and this saves about a quarter of its build time.
- **A crossed crease counts once.** Round an irregular peak some creases
  follow no mesh line (where one piece stands over another with no blend
  between them). A ray that crossed one put a ring on it for every facet's
  worth of its angle, all within a few thousandths of a millimetre, and in
  float32 those slivers crossed each other (202 pairs on one truncated
  dodecahedron). A turn that six halvings have not spread out now counts as
  one facet.

Convex and spiked forms, and everything off the form path, are laid out as
before.

### 9.4 Measured (Ø100, Detail Normal)

Peaks are the furthest point of the mesh from the centre (50 mm on the plain
shape). "Fillet pass" is the commit before this one, where dimpled shapes
still used it. Open shapes have Even walls of 1.4 mm.

| Shape, Smooth | Fillet pass | Form |
|---|---|---|
| cube, Spike 0.3, solid, 30% | peaks 44.8 mm, 29,232 triangles, 11 ms | peaks 39.1 mm, 16,944 triangles, 16 ms |
| cube, Spike 0.3, open, 30% | 48.3 mm, 27,504, 10 ms | 39.1 mm, 26,784, 24 ms |
| icosahedron, Spike 0.5, solid, 25% | 46.6 mm, 45,540, 11 ms | 42.0 mm, 45,840, 35 ms |
| icosahedron, Spike 0.5, open, 40% | 48.3 mm, 68,760, 16 ms | 37.2 mm, 67,560, 64 ms |
| icosahedron, Spike 0.5, solid, 100% | 42.2 mm, 77,208, 22 ms | a ball of 18.3 mm, 14,880, 23 ms |
| dodecahedron, Spike 0.4, open, 60% | 48.2 mm, 153,360, 36 ms | 29.4 mm, 57,000, 53 ms |
| great dodecahedron, solid, 30% | 46.2 mm, 63,180, 19 ms | 41.7 mm, 40,260, 31 ms |
| octahedron, Spike 0.3, open, 50% | 46.4 mm, 61,344, 12 ms | 31.2 mm, 31,056, 23 ms |
| cuboctahedron, Spike 0.4, open, 30% | 48.9 mm, 46,272, 11 ms | 41.0 mm, 69,504, 58 ms |
| icosidodecahedron, Spike 0.5, open, 30% | 49.6 mm, 115,680, 30 ms | 43.2 mm, 221,400, 189 ms |
| rhombicosidodecahedron, Spike 0.5, open, 30% | 49.8 mm, 234,720, 64 ms | 44.7 mm, 450,294, 434 ms |
| random hull, Spike 0.3, open, 30%, wall 0.6 | 50.0 mm, 97,060, 65 ms, crosses itself | 48.1 mm, 102,520, 165 ms, clean |
| globe, Spike 0.5, open, 30%, wall 0.4 | 50.0 mm, 930,040, 409 ms, crosses itself | 48.2 mm, 642,144, 1,435 ms, clean |

How closely the outer skin's triangles follow the form (solid shapes; sag at
a triangle's middle, and the angle between its normal and the form's there):

| Shape, Smooth | Sag, 99% / worst | Angle, 99% / worst | Area more than 8° off |
|---|---|---|---|
| icosahedron, Spike 0.5, 25% | 0.04 / 0.07 mm | 8° / 11° | 0.1% |
| cube, Spike 0.3, 30% | 0.04 / 0.09 mm | 18° / 30° | 0.02% |
| dodecahedron, Spike 0.4, 60% | 0.04 / 0.05 mm | 27° / 47° | 1.3% |
| icosidodecahedron, Spike 0.5, 30% | 0.09 / 0.13 mm | 19° / 44° | 0.6% |
| rhombicosidodecahedron, Spike 0.5, 40% | 0.07 / 0.13 mm | 41° / 79° | 2.9% |
| stella octangula, 30% (spiked, for comparison) | 0.02 / 0.03 mm | 4° / 9° | 0.1% |

The triangles that face far off the form are slivers beside the stretch of a
valley that is still sharp, and on irregular peaks.

Sweeps, every state built on the commit before and on this one:

- **The four earlier sets** (800 Rounding states, 400 Smooth, 320 spiked):
  all 1,520 build byte for byte as before, or are refused the same way.
- **320 dimpled states** (13 bases, Spike 0.15 to 0.7, Smooth 1 to 100%,
  Distort, Truncate, Dual, both wall modes, Rounding, Detail). 36 are
  rejected by validation on both. 27 are spiked or convex at their Spike and
  build as before. Of the other 257:
  - **213 take the dimpled form.** Under the fillet pass 183 of those built
    clean, 27 passed through themselves, 2 did so only in float32 and 1
    failed to build. Under the form 209 build clean and 4 cross only in
    float32. Two of those four were clean under the fillet pass: a
    distorted cuboctahedron at Spike 0.25 and Smooth 100% (51 pairs of
    slivers about 0.02 mm across) and a distorted rhombic triacontahedron
    (3 pairs).
  - **35 are dimpled and keep the fillet pass** because the form is refused:
    pieces that stand proud of the solid on distorted and truncated shapes,
    or a form that costs too much at every radius tried. They build as
    before (19 clean, 2 float32 only, 14 crossing).
  - **7 are spiked on some faces and dimpled on others** and build as before
    (6 clean, 1 crossing), and 2 fail to build on both.
  - **Triangles** on the 213: the same at the median, 2.0 times the fillet
    pass's at the 90th percentile, 137,000 against 146,000 on average.
  - **Build time** on the 213, both commits timed side by side: 2.9 times
    the fillet pass's at the median, 5.8 times at the 90th percentile, 50 ms
    against 176 ms on average. Three states take over a second, all globes
    (2.0 to 2.2 s, where the fillet pass took 0.2 to 0.6 s).

`npm test` passes (945), and acceptance passes on 139 STLs, four of them new
dimpled cases.

### 9.5 Decisions and their costs

- **A valley is sharp for a stretch below each peak.** The fill tapers in,
  and between the peak's ball and the start of the fill the valley is the
  crease the rolling ball leaves. It lies on a mesh edge.
- **An irregular peak is a blended knob,** not one ball, and the blend lifts
  it a little above the pieces' own balls.
- **Smooth can stop short of what was asked** on solids with irregular
  peaks and many faces (section 9.2), with a status line saying so. The
  steps down are coarse, so a little further along the slider the surface
  can change slightly the other way.
- **Deep dimples and irregular shapes have a short range** (section 9.2,
  Radius).
- **Build time** is about three times the fillet pass's, at about the same
  number of triangles. Dimpled forms have more rays to place than spiked
  ones: every face has a ridge on one side and valleys on the other two.
- **The mesh follows a dimpled form less closely than a spiked one** (table
  above), mostly beside the sharp stretch of each valley.
- **Openings on a dimpled face shrink a lot,** as on a spike: they keep
  their place as seen from the centre, and a pit's faces are seen nearly
  edge on.

### 9.6 Not done

- **Shapes spiked on some faces and dimpled on others** (Spike between the
  faces' own distances) keep the fillet pass.
- **Straight and Through openings, Subdivide:** as in section 6.5.
- **Going on to a ball where Smooth is now held.** At a large radius the
  inset pieces are a small lumpy body about the centre. One convex body in
  their place (their hull) would be cheap to roll, but switching to it
  fills every valley at once.
- **Distorted and truncated dimpled shapes whose pieces stand proud** fall
  back to the fillet pass (35 of 248 in the sweep). A pit none of whose
  faces can bound a neighbouring piece is the usual cause.
- **Slivers that cross in float32** on 4 of 213 states.
- **Slider limits and the size readout** are still those of the plain shape.

---

## 10. Straight sides on the form (stage 4)

Status: implemented on top of section 9, 2026-11-22. Smooth with Straight
sides (`openingAxis: "normal"`) at Subdivide None now takes the form path on
convex, spiked and dimpled shapes. Through sides, Subdivide and shapes spiked
on some faces and dimpled on others keep the fillet pass.

(The "Centre openings" of sections 6 to 9 are what the panel calls Tapered
sides.)

### 10.1 Why

A Straight opening's wall runs down its face's normal, so the hole has one
section all the way through. The form moves every vertex along its ray from
the centre (section 6.2), and the two ends of a wall stand on different
rays: a wall laid out straight and then moved no longer stands under its
rim. So Straight sides kept the fillet pass, with the folds where four or
five faces meet and the short range of sections 6.1 and 9.1.

### 10.2 How

The outer rim is laid out as before. The inner rim is laid out to make up
for the move:

1. **The outer rim point is moved first,** to where it lands on the form.
2. **The wall is run straight down the face's normal from there** to the
   inner skin (`below` in `src/solid/form.js`). Where the inner skin stays
   plain (Even walls on a convex shape while the form's radius is no more
   than the wall) that is the plain inner face. Otherwise it is the inner
   skin's form: the line is stepped down until it passes under that skin,
   within three plain walls, and the crossing is found by false position.
3. **The inner rim point is laid out on the ray through that foot,** in the
   plain inner plane. Moved along its ray, it lands on the foot.

The rule for a tight inner edge (SPEC, Straight sides: a flat of the inner
face is kept beside every edge, and a wall there is drawn back and leans)
runs in the plain inner plane as the centre sees it. The inner face's
boundary and the targets of step 3 are both taken along their rays onto that
plane.

- **A wall whose line misses.** Beside a tight edge the line of step 2 can
  run past the inner face under its own, into the neighbour's wall, and
  meet nothing within reach. It takes the depth of the nearest wall round
  the rim that did meet the skin. That puts its target outside the inner
  face, as on plain faces, and the tight-edge rule draws it back.
- **The inner band,** between the inner rim and the inner face's boundary,
  is walked by angle as in the plain layout, not paired by index. On an
  inner skin that moves, every spoke of that walk gets the rings its bend
  asks for, and each triangle of the walk is filled between the two chains
  its spokes have become.
- **The lean in the status** is measured on the wall as it stands, between
  where its two ends land.
- **A wall that would lie along a skin.** On plain faces a leaning wall does
  no harm: the skins are flat. On a form they bend, and a wall drawn far
  back lies almost along one and passes through its facets, or turns the
  rim's roundover over. A face keeps Tapered sides when one of its walls
  rises less than 10° from either skin (20° where the rim is rounded), or
  when a drawn-back wall leaves the wall's thickness (checked at five
  points along it). The status counts those faces apart from the ones no
  straight hole fits.

How those limits were set, on the 268 sweep states below that take the form:

| Limits on a wall | Build clean | Open faces that keep Tapered |
|---|---|---|
| none | 255 (5 of the 13 that cross were clean under the fillet pass) | 10.0% |
| lean at most 60°, rise at least 25° (first try) | 267 | 35.7% |
| rise at least 6°, 25° with Rounding | 267 | 23.0% |
| rise at least 6°, 17° with Rounding | 267 | 19.4% |
| rise at least 10°, 20° with Rounding (kept) | 267 | 21.4% |

A cap on the lean itself changed nothing once the rise was limited. Lower
limits let crossings back in: at 3° a spiked globe at Detail 4 crosses, and
with Rounding one state crosses at 12° and three at 6°. The 10% with no
limits are faces no straight hole fits, about as many as under the fillet
pass (9.5% on the same states).

### 10.3 Measured (Ø100, Detail Normal, Even walls of 1.4 mm unless noted)

"Fillet pass" is the commit before this one. Lean is the worst wall's, as
the status gives it (on the fillet pass from the plain layout, on the form
from where the wall's ends land).

| Shape, Smooth | Fillet pass | Form |
|---|---|---|
| cube, 20% | 9,168 triangles, 6 ms | 23,472, 10 ms |
| cube, 60% | 20,448, 8 ms | 14,880, 6 ms |
| dodecahedron, wall 4, 50% | 51,120, 13 ms | 26,520, 11 ms |
| icosahedron, 40% | 38,400, 11 ms | 36,720, 11 ms |
| cuboctahedron, Scaled, 40% | 28,128, 9 ms | 33,408, 13 ms |
| dodecahedron, Scaled, Rounding 1, 60% | 58,320, 16 ms | 33,360, 14 ms |
| rhombicosidodecahedron, 30% | 78,240, 27 ms | 75,840, 26 ms |
| random hull, 40% | 72,440, 20 ms, one wall leans 12.5° | 64,454, 20 ms, none leans |
| stella octangula, 40% | 33,120, 15 ms | 45,600, 30 ms |
| icosahedron, Spike 2, 40% | 68,760, 25 ms, leans 17.1° | 152,918, 92 ms, leans 37.2° |
| dodecahedron, Spike 2.2, 20% | 56,160, 14 ms | 114,600, 78 ms |
| icosahedron, Spike 0.5, 30% | 56,160, 13 ms, leans 53.4° | 94,320, 96 ms, leans 69.7° |
| cube, Spike 0.3, 30% | 27,504, 6 ms, leans 48.1° | 29,136, 26 ms, leans 66.9° |
| dodecahedron, Spike 0.4, Rounding 1, 40% | 90,360, 30 ms, leans 66.8° | 87,840, 75 ms, all 60 faces keep Tapered |

All fourteen build with no crossings on both. On the convex rows without
Rounding the built mesh has an edge down the face's normal under every rim
point, on both (to within a thousandth of a degree); with Tapered sides on
the same form it has none. The fillet pass kept those walls straight too:
what the form adds for Straight sides is the form itself (sections 6, 7
and 9).

Sweeps, every state built on the commit before and on this one:

- **The five earlier sets** (800 Rounding states, 400 Smooth, 320 spiked,
  320 dimpled): 1,802 build byte for byte as before, or are refused the
  same way. The other 38 are Smooth states with Straight sides, now on a
  form: 36 were clean and 2 crossed, all 38 are clean.
- **320 Straight states** (13 bases; convex, spiked and dimpled; Smooth 1 to
  100%; Distort, Truncate, Dual, both wall modes, Rounding, Detail). 32 are
  rejected by validation on both, and 20 keep the fillet pass (a form that
  is refused, or spiked on some faces and dimpled on others) and build as
  before (9 clean, 11 crossing). Of the 268 now on a form:
  - **Crossings.** Under the fillet pass 246 built clean, 2 crossed only in
    float32, 19 crossed and 1 failed to build. On the form 267 build clean.
    The one that crosses is a distorted hull with dimples at Smooth 100%
    (40 pairs, inner skin through outer skin). It crossed before (51 pairs)
    and crosses the same way with Tapered sides: it is the dimpled form's,
    not the walls'.
  - **Convex shapes (144 states):** 4 of 6,765 open faces keep Tapered
    sides. Faces with a leaning wall: 2.7%, against 12.5% under the fillet
    pass.
  - **Spiked and dimpled shapes (124 states, 13,232 open faces):** 32.3% of
    the faces keep Tapered sides, against 14.1% under the fillet pass (about
    half of them for a wall that would lie along a skin). 42.0% have a leaning
    wall, against 66.9%. Every opening is Straight with no remark on 37
    states (26 before), and every one keeps Tapered on 17 (7 before).
  - **Triangles:** 1.12 times the fillet pass's at the median, 3.0 times at
    the 90th percentile; 120,000 on average, against the fillet pass's
    125,000.
  - **Build time,** both commits timed side by side: 1.8 times the fillet
    pass's at the median, 5.2 times at the 90th percentile; 102 ms on
    average, against the fillet pass's 46 ms. Four states take over a second
    (1.1 to 1.5 s, where the fillet pass took 0.2 to 0.8 s).

`npm test` passes (950), and acceptance passes on 143 STLs, four of them new
Straight cases.

### 10.4 Decisions and their costs

- **On spiked and dimpled shapes more faces keep Tapered sides** than under
  the fillet pass (a third against a seventh in the sweep). The faces that
  stay Straight lean less often.
- **A face goes Tapered as a whole** for one wall that would lie along a
  skin.
- **The limits on a wall are measured, not derived** (the table in 10.2).
  They sit between the settings that let crossings in and the ones that
  give up faces for nothing, on this sweep.
- **Walls beside tight edges lean further on a form** on dimpled shapes
  (the table above): the skins have moved in, and the inner face is seen
  more edge on.
- **The wall that would keep every opening straight** is not offered on a
  form: the surface moves with Smooth as well as with the wall.
- **Build time** is about twice the fillet pass's.

### 10.5 Not done

- **Through sides and Subdivide** keep the fillet pass, and so do shapes
  spiked on some faces and dimpled on others.
- **Turning single walls, not whole faces.** A wall that would lie along a
  skin could turn toward the centre by itself (the Tapered wall at that rim
  point always fits), leaving the rest of its face Straight. Done in
  section 11.
- **The dimpled form at Smooth 100% on a distorted hull** still passes
  through itself on one sweep state, with either kind of sides.
- **Slider limits and the size readout** are still those of the plain shape.

---

## 11. Straight sides: turning single walls

Status: implemented on top of section 10, 2026-11-22. A Straight wall that
would lie along a skin no longer sends its whole face back to Tapered sides
(section 10.2): it turns toward the centre by itself.

### 11.1 Why

Stage 4 gave up a face for one wall. On the spiked and dimpled shapes of its
sweep a third of the open faces kept Tapered sides, and about half of those
were faces with a few walls beside one tight edge that would lie along a
skin (2,277 faces).

### 11.2 How

At every rim point there is a wall that always stands: the Tapered one,
along the ray from the centre. Laid out along a ray, a wall is moved along
that ray, and nothing on the form crosses a ray twice.

- **A wall that does not stand turns toward it.** Its inner rim point moves
  a quarter of the way from where the tight-edge rule put it toward the
  Tapered rim point, then a half, three quarters, all the way, until the
  wall stands (the two limits of section 10.2, checked on the wall as it
  will stand after the move).
- **Its neighbours turn part of the way.** No wall turns more than a
  quarter further than the next, and less than that where the rim's points
  are crowded: round a corner of the opening they sit a fraction of a
  millimetre apart, and a wall that turns much further than its neighbour
  carries its foot past the neighbour's. A wall the ramp turns further is
  checked again where it now stands.
- **The turned rim has to be walkable** (the angular walk of the inner
  band, section 10.2). Where it folds over itself the ramp is halved, down
  to a thirty-second, which turns more of the rim a little.
- **A face still keeps Tapered sides as a whole** where every wall would
  turn all the way, where the turned rim folds at every ramp tried, and on
  a rounded rim under the rule below.

**Rounded rims.** A rim's roundover is laid out on the plain faces and moved
with them. On a face seen nearly edge on, a wall that will stand straight
lies almost flat as it is laid out (the move turns it up), and its
roundover is a hairpin a few hundredths of a millimetre across. A
neighbour's roundover that turns a little differently passes through it.
With walls turning everywhere, one sweep state that was clean crossed that
way (a distorted dimpled shape, Rounding 0.5, rim radius left at 0.07 mm,
240 pairs, each with a roundover triangle; on the face looked at they sat at
walls the ramp had turned). So on a rounded
rim single walls turn only on a face whose walls all lean at most 75° as
laid out. How that limit was set, on the 20 rounded sweep states that
turning changes (3,820 open faces):

| Walls turn on a rounded rim | Build clean | Faces that keep Tapered |
|---|---|---|
| never | 20 | 2,254 |
| laid-out lean at most 60° | 20 | 2,237 |
| at most 70° | 20 | 2,155 |
| at most 75° (kept) | 20 | 1,916 |
| at most 80° | 20 | 1,569 |
| at most 85° | 19 | 1,271 |
| always | 19 | 1,186 |

Tried and dropped: a higher rise for turned walls under Rounding (the state
crossed at 20°, was clean at 30°, crossed again at 40°), and a limit on how
far a turned wall's foot may move past its neighbour's (it crossed at every
setting tried).

### 11.3 Measured (Ø100, Detail Normal, Even walls of 1.4 mm)

"Before" is section 10's commit. Walls straight down are counted on the
built mesh: its edges that run down the face's normal, one under each rim
point whose wall is neither drawn back nor turned.

| Shape, Smooth | Before | Now |
|---|---|---|
| cuboctahedron, Spike 0.4, 60% | 24 of 48 faces Tapered | none; 23 to 25 of a face's 50 to 52 walls straight down, the rest lean up to 78.5° |
| icosahedron, Spike 2.5, 60% | all 60 Tapered | none; 16 of 69 straight down, up to 63.9° |
| icosahedron, Spike 0.2, 20% | all 60 Tapered | none; 9 of 43 straight down, up to 83.3° |
| dodecahedron, Spike 0.4, Rounding 1, 40% | all 60 Tapered | none; leans up to 63.4° |
| icosahedron, Spike 0.5, Rounding 1, 30% | all 60 Tapered | the same (hairpin roundovers) |
| octahedron, Spike 0.2, 20% | all 24 Tapered | the same (the turned rim folds) |

All six build with no crossings, before and now. On the first row the 24
faces that were Straight before have 23 walls straight down as well: on
these shapes about half of a face's walls are drawn back from a tight edge
with or without turning.

Sweeps, every state built on section 10's commit and on this one:

- **2,160 states in six sets.** 2,138 build byte for byte as before, or are
  refused the same way. 22 change, all with Straight sides on a spiked or
  dimpled form: 21 were clean and are clean, and one crossed and still does
  (the dimpled hull at Smooth 100% of section 10.3).
- **The 2,277 faces with a wall to turn** (30 states of the Straight set):
  817 now turn single walls and stay Straight. Of the rest, 1,259 have a
  rounded rim with hairpin roundovers, on 96 every wall turns all the way,
  and on 105 the turned rim folds.
  - **Plain rims:** 479 of 577 turn (83%).
  - **Rounded rims:** 338 of 1,700 turn (20%).
- **Spiked and dimpled shapes (124 states, 13,232 open faces):** 26.2% of
  the faces keep Tapered sides, against 32.3% before and 14.1% under the
  fillet pass. 48.2% have a leaning wall (42.0% before, 66.9% under the
  fillet pass). Every opening keeps Tapered on 15 states (17 before).
  Convex shapes are unchanged.

`npm test` passes (951), and acceptance passes on 144 STLs, one of them a
new case with turned walls.

### 11.4 Decisions and their costs

- **A turned wall is neither straight nor along its ray.** It is a wall
  between the two, and the status gives its lean with the others'.
- **Rounded rims gain little** (a fifth of their faces). The 75° limit is
  set by one sweep state, with the next setting up still clean.
- **A face with turned walls leans further** than the same face under the
  fillet pass on some shapes (up to 83° on a deep dimple): the Tapered wall
  itself lies that flat on a face seen nearly edge on.
- **More checks per rim point** where walls turn: each try places the wall
  and tests it at five points. The 22 changed states took 1.1 times as long
  to build at the median, timed under load.

### 11.5 Not done

- **Rounded rims with hairpin roundovers** (1,259 faces in the sweep). The
  roundover would have to be built on the wall as it stands after the move,
  not laid out before it.
- **Turned rims that fold** (105 faces): the Tapered rim point of a wall
  beside a tight edge can lie round a corner of the opening from its own
  foot.
- **Through sides** (section 12), **Subdivide, part-spiked shapes** and the
  rest of section 10.5.

---

## 12. Through sides cut from the form (stage 5)

Status: implemented on top of section 11, 2026-11-23. Smooth with Through
sides at Subdivide None now takes the form path on convex, spiked and
dimpled shapes where the form can take the holes. Where it cannot, the shape
keeps the fillet pass and a status line says so. Subdivide, and shapes
spiked on some faces and dimpled on others, keep the fillet pass.

### 12.1 Why

Through sides are not laid out with the shell. The closed shell is built and
one straight cutter per face is subtracted from it (SPEC, Through), so they
cannot ride on the form as a rim does, and they kept the fillet pass. Of the
320 Through states of the sweep below, the fillet pass built 226 clean; 62
passed through themselves, one more in float32, and 4 failed to build.

### 12.2 How

- **The closed shell goes onto the form** as a shape with no openings does:
  faces fanned from their middles, with the rings the bend asks for, then
  moved.
- **The cutter is the plain shape's:** the outline the opening has on the
  plain face, extruded down the face's normal. A hole keeps its size and
  place as seen down the normal while the surface moves in under it.
  (Tapered and Straight openings keep theirs as seen from the centre, and
  get smaller.)
- **Its depth** follows the rule of the plain faces (rays down through the
  opening: where they reach the cavity, cross it and leave the part). On the
  form the rays are run against the form itself (`crossings` in
  `src/solid/form.js`): along the line, how far the point lies past each
  skin on the ray from the centre, stepped by a quarter wall near a skin and
  by 0.3 of that distance far from both, and refined by false position
  where the sign changes. A ray runs on only as far as a cutter can end: a
  wall (and rounding) past the deepest way into the cavity, with as much
  room again. An inner skin that stays plain is met as its polygons.
- **The rim under Rounding.** On plain faces the cutter flares at its top by
  a quarter circle in the face's plane. On the form the outer skin under
  the rim lies lower and slopes. Each rim point is met with a ray, and the
  flare there is the arc between the hole's wall and the skin's slope at
  that point. Where the skin falls away steeply the edge is thin, and the
  radius is cut so the arc takes no more than twice the radius asked for
  off it. The arc
  ends 2% of its radius over the skin: ending exactly on it left the
  boolean slivers that crossed in float32 on two sweep states.
- **Where the form cannot take the holes** the shape is built on the fillet
  pass instead, the same bytes as before, with a status line ("Smooth rounds
  only the edges at this setting …"):
  - two holes would come within a quarter of the border (0.4 mm at least)
    of each other on the outer skin. The form brings the skin down toward
    the line where the cutters of two faces meet: on a cube with the
    default border from about Smooth 90% on, where three holes meet on the ball
    at every corner;
  - a rim point has no skin under it, or the skin's normal there is more
    than about 78° from the face's (the hole would leave the form by its
    side, or its rim would be a long sliver);
  - the form stands over a face's plane above its opening (a valley's fill
    beside it);
  - a hole cannot open without coming out through another face, or reaches
    no cavity. The fillet pass then decides whether that is an error.

### 12.3 Measured (Ø100, Detail Normal, Even walls of 1.4 mm unless noted)

"Fillet pass" is section 11's commit. Crossings are pairs of triangles that
pass through each other.

| Shape, Smooth | Fillet pass | Form |
|---|---|---|
| cube, 40% | 11,684 triangles, 26 crossings | 19,386, clean |
| cube, 80% | 11,684, 20 crossings | 9,310, clean |
| cube, 100% | 11,684, 20 crossings | the same (three holes meet at each corner) |
| dodecahedron, Rounding 1, wall 2.4, 40% | 35,004, clean | 32,408, clean |
| dodecahedron, 100% | 30,324, 21 crossings | 18,232, clean: a ball with twelve holes |
| icosahedron, Scaled, 100% | 30,204, 21 crossings | 22,390, clean |
| cuboctahedron, wall 4, 30% | 11,520, clean | 31,460, clean |
| random hull, 30% | 30,176, clean | 72,598, clean |
| cube, Spike 0.6, 20% | 13,736, clean | 59,930, clean |
| stella octangula, Break out, 30% | 16,872, clean | 56,910, clean |
| tetrahedron, wall 0.8, Rounding 0.5, border 60%, 100% | fails to build | 7,892, clean |
| twisted globe, Rounding 1, 20% | 515,102, clean, 1.8 s | 504,956, clean, 2.0 s |

Every row is one body with a hole per face.

Sweeps, every state built on section 11's commit and on this one:

- **The six earlier sets** (2,160 states, none with Through sides): all
  build byte for byte as before, or are refused the same way. 56 more
  Through states off the form (Smooth 0, with Rounding, Scaled walls, Break
  out, Subdivide, spikes, Distort) build the same bytes too.
- **320 Through states** (13 bases; 223 convex, 41 spiked, 56 dimpled;
  Smooth 1 to 100%; Distort, Truncate, Dual, both wall modes, Rounding,
  Detail, Break out). 25 are rejected by validation on both and 2 fail to
  build on both.
  - **234 take the form.** Under the fillet pass 185 of those built clean,
    1 crossed in float32 only, 44 crossed, 2 failed to build and 2 were
    rejected (the wall called too thick for Through sides). On the form
    233 build clean. The one that crosses was clean before: a spiked sphere
    with a face 0.0 mm wide, whose needle triangles on the closed form the
    boolean's clean-up leaves overlapping (6 pairs, no cutter near them; the
    closed form alone has none, and none with Rounding off).
  - **61 keep the fillet pass because the form cannot take the holes:** two
    holes would run together (29), a rim leaves the form (18) or meets it
    nearly edge on (8), the form stands over a face's plane (3), a hole
    cannot open (3). Of the 223
    convex states 204 take the form and 18 fall back, 14 of them for holes
    that would run together. The fillet pass builds 54 of the 61 as before
    and rejects 7 as before.
  - **5 have no form** (spiked on some faces and dimpled on others, or a
    form that is refused).
  - **Triangles** on the 230 that built on both: 1.7 times the fillet
    pass's at the median, 3.6 times at the 90th percentile; 65,000 on
    average against 50,000.
  - **Build time** on those, both commits timed side by side: 1.9 times the
    fillet pass's at the median, 3.1 times at the 90th percentile; 227 ms
    on average against 141 ms. Five states take over a second (1.2 to
    2.1 s; three did before).

`npm test` passes (965), and acceptance passes on 148 STLs, four of them new
Through cases on a form.

### 12.4 Decisions and their costs

- **A Through hole does not shrink with Smooth.** It is the plain shape's
  hole. The border between two holes gets narrower on the outer skin as
  Smooth rises, down to a quarter of the plain border.
- **Past that the look changes at one setting,** from the form to the
  fillet pass's rounded edges, with a status line. The fillet pass still
  passes through itself there on some shapes (the cube at 90 to 100%).
- **The limits are chosen, not swept:** the quarter border, the 0.4 mm, the
  78°.
- **The rim's arc takes the skin as a slope at each rim point.** Where the
  skin curves under the arc it is a little off the tangent.
- **Probe rays step along the form.** Two crossings of one skin less than a
  quarter wall apart can be missed, and where they are found depends a
  little on where a ray's steps fall (21 of the 320 sweep states changed
  bytes when rays were made to stop early; all built as clean either way).
- **Build time** is about twice the fillet pass's, most of it the form's
  own evaluation on spiked and dimpled shapes with many faces. Stopping
  rays early and meeting each rim point once took the slowest sweep state
  from 3.3 s to 1.2 s.

### 12.5 Not done

- **Holding Smooth at the highest setting the holes still fit,** as a
  dimpled form holds it, in place of the switch to the fillet pass. Done in
  section 13.
- **The needle faces of a closed form** (the one crossing state).
- **Inner rims** stay sharp, as on plain Through sides.
- **Subdivide, shapes spiked on some faces and dimpled on others, slider
  limits and the size readout:** as before.

---

## 13. Through sides: holding Smooth where the holes fit no further

Status: implemented on top of section 12, 2026-11-23. Where the form asked
for cannot take the Through holes, Smooth is held at a setting whose form
can, and the status says which. The fillet pass remains for shapes on which
no setting fits, and for the few whose cut shell does not come out right.

### 13.1 Why

Section 12 switched such a shape to the fillet pass. The look changed at one
setting (a cube with the default border: a form up to 87%, rounded edges
from 88%), and the fillet pass passes through itself on many of those
shapes: of the 54 sweep states it built, 16 crossed.

### 13.2 How

- **The search.** `throughPlan` (section 12's checks) reads only the form
  and the openings, not the laid-out shell, so a form for another Smooth
  can be asked the same question. The search halves 0 to 100 on whole
  settings, taking the settings from the one asked for upward as not
  fitting. It follows the same path whatever was asked, so every setting
  past the last that fits ends on the same shape and the shape stands still
  while the slider moves on. The fit is not one-sided (a cutter's depth
  goes in steps: a tetrahedron's holes fit up to 65%, not at 66 or 67%,
  again at 68%, and not past it), so the search may end on such a setting.
  Bisecting between 0 and the setting asked for gave 65 or 68% depending on
  what was asked.
- **The shell is then built at the held setting,** the same bytes as when
  that setting is asked for.
- **Failed tries stop early.** The openings that blocked one try are looked
  at first in the next, so a form that fails on them again costs a few
  rays. Tries that fit cost the full plan.
- **Three things the hold brought out,** because held shapes sit exactly on
  the limit, where few of section 12's sweep states were:
  - **A rounded rim that lies lower than its hole is cut.** Beside a
    spike's valley the skin can lie 4 mm under one side of a rim. The rim's
    arc ends on the hole's wall up to twice its radius under the rim point;
    a cutter that ended over it was folded through itself (a spiked
    tetrahedron at 36%: 48 crossings and two tunnels too many). The cutter
    now ends deeper, as far as the rule that sizes it ends any (a wall and
    the rounding past its way in). Cut deeper than that, three cutters met
    inside the spike and freed two crumbs of 0.07 mm³. Past that the form
    cannot take the hole.
  - **Flares.** A rounded rim flares out from the hole's wall by up to its
    radius, and two flares merged where the outlines kept their gap (an
    octahedron with Rounding 1.5 held at 57% came out in 18 pieces). The
    points where a flare meets the skin are now checked too, against the
    other cutter widened by its radius over the foot of its own flare. The
    gap between flares is a quarter of what the rims leave of the borders.
    The full gap between outlines was too strict: it refused, at any
    Smooth, shapes whose plain faces carry flares closer than that.
  - **The cut shell is counted:** one body, with a hole per opening
    (`meshTopology`). The plan looks at rims and rays, not at all two
    cutters can do to each other under the skin. Where the count is off
    the fillet pass builds the shape, at the Smooth asked for. Not under
    Break out, which cuts through neighbours on purpose. Where the fillet
    pass cannot build the shape either, the form's shell stood at first;
    it is now refused, as the fillet pass refuses a hole that would come
    out through a neighbour (one of 900 random Through states with Smooth:
    a dimpled cuboctahedron whose form came out with 24 holes more than
    its 48 openings).
- **Where no setting fits** (also: Smooth 1%, with nothing under it) the
  fillet pass builds the shape as before.

### 13.3 Measured (Ø100, Detail Normal, Even walls of 1.4 mm unless noted)

"Before" is section 12's commit. The crossing scan stops at 50 pairs.

| Shape, Smooth asked | Before (fillet pass) | Now |
|---|---|---|
| cube, 90% and 100% | 11,684 triangles, 50 crossings or more | held at 87%: 8,304, clean |
| tetrahedron, 100% | 6,012, 50 or more | held at 68%: 5,462, clean |
| octahedron, border 20%, 100% | 12,202, 50 or more | held at 64%: 8,602, clean |
| dodecahedron, border 20%, 100% | 30,228, clean | held at 96%: 14,246, clean |
| spiked tetrahedron (1.3), Rounding 0.5, 100% | 21,004, 50 or more | held at 34%: 26,064, clean |
| icosahedron star (2), 60% | 72,264, clean, 0.4 s | held at 28%: 175,038, clean, 1.1 s |
| dimpled cube (0.6), 60% | 23,352, 50 or more | held at 41%: 45,692, clean |
| cube, border 0.3 mm, 50% | 7,022, clean | the same (no setting fits) |

The 320 Through states of section 12, on both commits:

- **275 build the same bytes or are refused the same way.**
- **Of the 234 that took the form as asked, 233 are unchanged.** One (a
  truncated tetrahedron with Rounding at 100%) is now held at 96%, for its
  flares; clean before and now.
- **Of the 54 that kept the fillet pass, 43 are now held on a form** and 11
  keep the fillet pass: 6 for which no setting fits, 1 whose form at the
  held setting is refused (section 9), and 4 whose cut shell failed the
  count (extra tunnels between holes on three dimpled shapes; a strut cut
  loose at both ends on a dimpled tetrahedron at Draft detail). One state
  the fillet pass failed to build ("Not manifold") is held too.
- **The 45 held states:** 44 build clean; under the fillet pass 29 did, 15
  crossed and 1 failed. All 45 are one body with a hole per open face. The
  one that crosses has a closed face 0.01 mm wide (section 12.5's needle
  faces): 4 pairs, where the fillet pass crossed 27.
- **Over the whole set:** clean 274 → 289, crossing 19 → 5, failing to
  build 2 → 1, rejected 25 as before. No state that was clean crosses now.
  The five that cross did before (two on a form, one on the fillet pass,
  two with no form).
- **How far Smooth is held back:** to 57% of the setting asked for at the
  median (a quarter of the states under 25%, a quarter over 78%; from 5% to
  98%). 18 of the held states are convex, 11 spiked, 16 dimpled.
- **Build time** of the 44 held states that built before, both commits
  timed side by side: 2.4 times the fillet pass's at the median, 3.5 times
  at the 90th percentile; 867 ms on average against 395 ms. 14 take over a
  second (4 before); the slowest 4.0 s (2.4 s before). Most of it is the
  tries that fit: three or four full plans, and the shell laid out twice.

The six earlier sets (2,160 states, none with Through sides) and 56 Through
states off the form (Smooth 0, with Rounding, Scaled walls, Break out,
Subdivide, spikes, Distort) all build byte for byte as before, or are
refused the same way.

`npm test` passes (971), and acceptance passes on 150 STLs, two of them new
held cases.

### 13.4 Decisions and their costs

- **Smooth can be held far below what was asked.** A shape whose holes fit
  only a slight form shows it nearly unsmoothed at Smooth 100%, where the
  fillet pass rounded every edge as far as it could. The status names the
  setting.
- **The held setting is a whole number, and not always the highest that
  fits** (the tetrahedron's 68% is; a search that started elsewhere could
  have ended on 65%).
- **A shape that fails the count goes to the fillet pass, not to a lower
  setting.** Looking for a lower one means cutting the shell at each try.
- **The count is exact, and so refuses tunnels between holes** that plain
  Through sides allow (SPEC: holes may run into each other). On the form
  they come with borders left as bridges.
- **The gap between flares has no floor in millimetres.**
- **Build time** more than doubles on held shapes.

### 13.5 Not done

- **Keeping the tries between builds.** Every setting past the limit runs
  the same tries and ends on the same shell; remembering them would make
  the slider free there. *Done in section 14.*
- **A lower setting for shapes that fail the count.**
- **The needle faces of a closed form** (two crossing states now).
- **Tunnels on forms taken as asked** under Break out, and where the fillet
  pass cannot build the shape (one sweep state each).
- **Inner rims, Subdivide, shapes spiked on some faces and dimpled on
  others, slider limits and the size readout:** as before.

## 14. Through sides: remembering what the hold tried

Status: implemented on top of section 13, 2026-11-24. What a build finds
out about a shape's Through holes on Smooth's form is kept for the next
build that differs only in Smooth. A Smooth past the limit is answered from
the shell already built at the held setting.

### 14.1 Why

Section 13's hold tries a handful of forms for every Smooth past the limit
and then builds the shell at the held setting: the same tries and the same
shell each time the slider moves on (13.5). Where the time goes, on the
slowest held state of the sweep (a dimpled icosahedron, 3.7 s): 1.7 s in
six tries, 0.9 s in the two checks of the build itself (the form asked for,
then the held one), 0.6 s in the cut. On a cube, tries and checks take 16
of 55 ms.

### 14.2 How

- **A memory for each shape**, kept by the pipeline beside its caches under
  the solid's key without Smooth (two slots, as the solids have), and
  handed to `buildShell` as `throughMemory`. It holds:
  - whether the holes fit the form, for each Smooth tried or asked for;
  - the setting each Smooth asked for was held at;
  - the faces whose openings stood in the way of the last form that failed
    (the next check looks at those first, as it did within one build);
  - the shell built at the held setting.
- **A Smooth asked for before** goes straight to the shell it ended on,
  before anything is laid out.
- **A Smooth not asked for before** is laid out and checked as ever. Its
  check fails early, on the faces remembered; the search reads its tries
  from the memory and makes only those it lacks; and the shell is the one
  already built. The check keeps its place after the move onto the form:
  a form refused there (section 9) sends the shape to the fillet pass
  whatever its holes do, and a check moved ahead of it would change that.
- **Nothing kept changes a result.** Each entry is what the same build
  would work out again: the fit comes of the form and the openings alone,
  and the held setting of the Smooth asked for (the search's path is fixed,
  13.2). The shell is shared only where nothing in it came of the Smooth
  asked for: not where the count sent the shape to the fillet pass (where
  that cannot build it either, the shape is refused).

### 14.3 Measured

The 320 Through states of section 12, each at up to ten Smooth settings
(the one asked for, 100%, some round it and round the held setting), built
cold (caches cleared before each) and warm (one cache, the settings in two
orders): 4,752 warm builds.

- **Every warm build has the bytes, warnings and metrics of its cold one.**
- **A held setting not asked for before** (508 builds on 119 states): 37 ms
  at the median against 648 ms cold, a 5.6% share at the median and 12% at
  the 90th percentile. The slowest takes 0.66 s (2.0 s cold): what is left
  is laying the shell out and moving it onto the form asked for.
- **A held setting asked for before** (209 builds): 0.3 ms at the median,
  15 ms at most.
- **Settings whose form takes the holes:** as before (2,402 builds, 0.99 of
  their cold time at the median).
- **Cold builds are unchanged.** All seven sets (2,480 states) build the
  same bytes, warnings and metrics as on section 13's commit, or are
  refused the same way. So the first Smooth past the limit costs what it
  did.

In the browser, a cube past its limit: 4 to 6 ms for a setting not asked
for before, against 51 to 55 ms cold.

`npm test` passes (972), and acceptance passes on 150 STLs.

### 14.4 Decisions and their costs

- **One shell is shared by every Smooth held at the same setting.** It is
  the object the solids' cache holds too, so it costs no memory while that
  entry lives, and one shell for each of two shapes after. Solids were
  already shared between calls, so nothing may change one.
- **`buildShell` trusts its memory.** One handed over for another shape, or
  other options, would give a wrong answer. The pipeline is the only place
  that keeps one.
- **The first build past the limit is no faster.**

### 14.5 Not done

- **The first build past the limit.** The fitting try's form and plan could
  serve the build at the held setting (one plan in four or five). The
  settings the slider passed on its way up are known to fit, but the
  search's fixed path seldom lands on them.
- **The rest of 13.5**, as before.


---

## 15. Subdivided shapes: the printed shell on the form (stage 6)

Status: implemented on top of section 14, 2026-11-24. With Subdivide Once
or Twice and Smooth, the printed shell is laid out on the shape's faces as
they were before Smooth and moved onto the form of the solid they were cut
from. The skeleton keeps its facets, and Through sides keep them too.

### 15.1 Why

Smooth on a subdivided shape moved the skeleton's corners onto the rounded
parent and left each sub-face flat between them (section 2.2). At Once an
edge was a chamfer of one ring, and the surface of a subdivided shape was
not the surface Subdivide None had at the same Smooth. On spiked shapes
the corners moved by a rule of their own (a radius of 0.45 of the form's,
then two rounds of relaxing the valleys), so a subdivided star and a plain
one differed in size as well.

### 15.2 How

**Two skeletons, one list of faces.** The shape's skeleton is not touched:
`subdivideSkeleton` still moves its corners, and sheets, face numbers,
saved links and the readouts use it as before. The pipeline gives the
shell a second one, the layout: the same faces (same rings, same order)
with the corners of the skeleton subdivided without Smooth. Smooth moves
corners and adds none, so the two share their vertex numbers. `buildShell`
gets the layout and, as `formSkeleton`, the solid before Subdivide; the
shaper is built from that solid and everything else in the form path runs
as it does at Subdivide None. A face of the mesh, a face's metrics and a
face named in a warning carry the same number in both skeletons.

**Rest.** `compile` returns the layout as `restSkeleton` and orients by
it. A facet of the smoothed skeleton is a chord of the form: resting on
one would put the shell up to the chord's sag under the plate.

**Straight sides.** A wall ran down its face's normal, and a sub-face's
plane is its parent's. On a form the skin under a sub-face can lie far off
that plane, so the first build had every hole of a parent face drilled
parallel, at up to 70° to the skin on a dimpled icosahedron. The walls of
a sub-face now run down the form's normal at the middle of the face
(`outerNormal`); the lean in the status is measured against that. On the
same dimpled icosahedron the worst lean is 8.7°, as on the facets (8.1°).

**Through sides** keep the facets: section 15.4.

**Caches.** A build reads three skeletons (the shape, the same before
Smooth, the solid before Subdivide), so points and hulls keep four slots.

### 15.3 Measured (Ø100, Detail Normal unless swept)

A sweep of 320 random subdivided states with Smooth (13 bases, Once and
Twice, Radial and Grid, spikes and dimples on four in ten, all three kinds
of sides and closed, both wall modes, Rounding, Distort, Truncate, Dual,
Detail 4, 10 and 20), each built cold on this commit and on the one
before:

| | Before | Now |
|---|---|---|
| States that build | 279 | 280 |
| On the form | 0 | 204 |
| Of those 204: closed, no crossings (double and float32) | 184 | 203 |
| Of those 204: cross themselves | 16 | 1 |
| Of those 204: no mesh | 4 | 0 |
| Not on the form (69 Through, 7 with no form) | | 76, the bytes they had |
| Build time on the form, median / 90th / slowest | 28 / 115 / 739 ms | 94 / 351 / 857 ms |
| Triangles on the form, median / 90th / most | 50 k / 280 k / 1.92 M | 151 k / 512 k / 2.76 M |

Three states built before and do not now. Two have an Even wall thicker
than the flat layout's inner edges take (2.4 mm against 2.31, 1.4 against
0.02): the plain layout is checked before the form exists, as at Subdivide
None. One is the fault in 15.5. Four build now that did not.

Of the earlier sweeps' 2,480 states (Through 320, general 400, focus 400,
smooth 400, spiked 320, dimpled 320, straight 320), 36 are subdivided with
Smooth and other than Through sides, and all 36 changed. The other 2,444,
built cold on both commits, give the same mesh, warnings and metrics.
`npm test` passes (980), and acceptance passes on 150 STLs.

The size readout against the shell, resting on its default face:

| Shape | Readout (skeleton) | Shell |
|---|---|---|
| Icosahedron, Twice, Smooth 100 | 78.7 × 78.5 × 78.1 | 79.6 × 79.6 × 79.4 |
| Cube, Once, Smooth 30 | 57.7 × 57.7 × 57.7 | 57.7 × 57.7 × 57.7 |
| Dodecahedron, Once, Smooth 80 | 82.3 × 82.1 × 79.5 | 82.3 × 83.2 × 79.5 |
| Stella octangula, Once, Smooth 40 | 79.4 × 79.4 × 87.1 | 67.9 × 67.9 × 73.3 |

### 15.4 Decisions and their costs

- **The shape stays faceted, the print is curved.** Sheets cannot bend, and
  the app cuts them from the skeleton `compile` returns. A first version
  laid the shell out on the skeleton subdivided without Smooth and returned
  that one: sheets of a smoothed subdivided shape would have lost their
  Smooth, and every saved face number its meaning. The cost of keeping the
  skeleton is that the readouts measure facets, not the shell. On a convex
  shape the two stay close (table above). On a spiked one the skeleton's
  own rule makes them differ by a sixth.
- **Grid squares stay cut in two.** The skeleton cuts each bent square
  along its diagonal, and the print keeps that face list. Built on whole
  squares the print looks better (four curved squares to a cube's side at
  Once, not eight triangles), and it was built that way first; it needs
  print faces that are not the sheets' faces, with every count, face number
  and face metric mapped between them.
- **Through sides keep the facets.** A cutter runs down its face's plane
  normal. Tried on the form with the parent's normal, Smooth was held on 20
  of the sweep's Through states, often near nothing (at 3% for 20 asked, 4%
  for 5, 15% for 100), and no setting fitted 10 more: the holes of
  sub-faces either side of a parent edge run toward each other as the edge
  comes down. On the facets every hole runs down its own facet and Smooth
  goes as far as asked. The status says the facets are kept, since changing
  Sides changes the surface.
- **About three times the triangles and the build time** of the faceted
  shell. The curved skin needs rings where it bends, on every sub-face.
- **The Even wall's limit is the flat layout's.** It is checked before the
  form exists, though an inner form does not use the corner offsets it
  checks (section 6.2).

### 15.5 Not done

- **Through sides on a subdivided form.** Each cutter would run down the
  form's normal at its sub-face, with the outline its rim has where it
  lands.
- **Grid squares in the print** (15.4).
- **Readouts from the shell.** Size, resting height and print risk are
  read from a skeleton at every Subdivide. At Subdivide None they read the
  plain solid: a cube at Smooth 100 reads 57.7 mm across and its shell is
  48.8, standing 4.5 mm over the plate on the rim of its lowest opening.
- **A fault found by the sweep, also at Subdivide None.** A cube with
  Spike 1.3, Truncate 40, Smooth 40, Straight sides, Wall 0.8, Rounding
  1.5, Border 36%, Fillet 0, Detail 20 stops with "degenerate triangle".
  *Fixed in section 16, which also corrects the cause given here first (a
  narrow inner band beside a rounded rim): it is a crease in the form.*
- **One crossing in the sweep.** Octahedron (seed 2611), Twice, Grid,
  Smooth 20, Straight sides, Wall 1.4, Rounding 1.5, Distort 8 (Both),
  Border 50%, Fillet 1.5, Detail 20: two triangles of one rim's roundover
  cross. It builds clean at Detail 10, with Rounding 0.5 or with Tapered
  sides, and did not build at all before.
- **Part-spiked shapes, inner rims, slider limits**, as in sections 12.5
  and 13.5.


---

## 16. Creases in a spiked form, and the samples that crowded on them

Status: implemented on top of section 15, 2026-11-24. The sampler reads
every form blended from parts the way it read a dimpled one: beside its
creases, with a crossed crease counted once. A Straight face's inner band
leaves a ring out where it would land on a neighbouring spoke's in single
precision. The creases themselves are still in the form (16.5).

### 16.1 Why

Section 15.5 left a fault: a truncated, spiked cube with Straight sides
stopped with "degenerate triangle". It fails at Rounding 0 too, and three
things in a row cause it.

1. **The form has creases.** A truncated cube's octagon spikes meet over a
   ridge 10.8 mm long whose faces are 8.8° apart. That is no valley, so
   neither cone has a blend, and forms without a blend meet in creases
   (section 8). Each cone is also bounded by the valley planes of the
   other octagon's triangle neighbours, and those pass through the ridge's
   two ends. At Smooth 40 the ball (11.2 mm) cannot roll along the ridge
   between them: over the ridge each cone is the rounding of its own face
   and those two planes, and the two cones differ. They cross along the
   cube's mirror plane. The form's normal jumps there by up to 18.4°, from
   the middle of the ridge to 6° past its end (up the ridge of the
   triangle spike), and the skin lies under the ridge by 0.16 mm at its
   middle and 0.75 mm near its ends.
2. **On a crease the sampler read the normal of either side.** The two
   cones tie there and the last bits decide which is taken (section 8), so
   along an edge that runs in the mirror plane the normal flipped from one
   look to the next. A sample is spent on every facet's worth of turning:
   such an edge got 65 samples for its 27, the closest two 0.29 µm apart,
   and a ray that starts on the crease got two rings in its first 0.4%.
3. **A Straight face's inner band is a fan.** Its triangles join one
   point of the outline to several of the opening, and each side (a spoke)
   carries rings. Two spokes ran from one outline point to opening points
   0.35 µm apart, each with a ring at 0.17% of its length. The two ring
   vertices were 0.6 nm apart, one point in the STL's single precision,
   and the triangle between them had no area.

Tapered faces pair their rays one to one and have no fans, so the same
shape built with Tapered sides: on 421,590 triangles for the 268,224 it
needs, three pairs of them crossing in single precision.

### 16.2 How

- **The sampler** (`profile` in `smoothShaper`) reads every form blended
  from parts as it read a dimpled one (section 9.3): an edge a millionth
  of its length to one side, a ray from a millionth in, and a turn that
  six halvings have not spread out counts as one facet. A convex form is
  one part and is read as before.
- **The fan** (`zipInner`): a ring is left out of a spoke where the spokes
  to the neighbouring points are closer to it than a millionth of its
  distance from the centre (eight steps or more of single precision). The
  neighbours' rings there are left out by the same rule, so the fan's
  first triangles reach from the shared point to where the spokes have
  spread.

### 16.3 Measured (Ø100)

**The shape of 15.5 and sixteen variants** (Rounding 0, 0.5 and 1; Smooth
20, 50 and 100; Truncate 20; Border 20% and 50%; Tapered; Wall 1.4;
Detail 10; Scaled; Subdivide Once; Spike 1.1; Truncate 20 at Smooth 70):

| | Before | Sampler only | Fan only | Both |
|---|---|---|---|---|
| Build, of 17 | 8 | 17 | 17 | 17 |
| Cross | 1 | 1 | 1 | 1 |
| Cross in single precision only | 3 | 0 | 9 | 0 |

The one that crosses is Smooth 100 (16.5). The fan's rule alone builds
every one, on the crowded samples: the sampler's is what removes them.

**The sampler on that cube at Smooth 40:**

| | Before | After |
|---|---|---|
| Samples on an edge, mean / most | 31.6 / 65 | 23.4 / 27 |
| Closest two samples on an edge | 0.29 µm | 2.9 µm |
| First ring from a corner into a face | 12.5 µm | 243 µm |
| Triangles, Tapered sides | 421,590 | 268,224 |

**A sweep of 640 random spiked and dimpled states with Smooth** (13 bases,
Spike 0.4 to 2.5, Truncate on half, Dual, Distort, Subdivide Once on some,
every kind of sides, both wall modes, Rounding), against the commit before:

| | Before | After |
|---|---|---|
| Build | 441 | 447 |
| Refused by a limit | 190 | 190 |
| Stop with "degenerate triangle" | 8 | 2 |
| Stop with another fault | 1 | 1 |
| Cross | 20 | 22 |
| Cross in single precision only | 14 | 4 |

372 states differ: every state on a spiked form but four, and four of the
dimpled. Of the six that no longer stop, four are sound and two cross
(16.5). Eleven states lose
crossings (one of them all of its 6 in double precision), three gain some:
one sound state crosses once (a distorted octahedron with borders of 0.0
mm, Through sides; it crosses 65 times at Detail 10 before and 32 after),
and two that crossed cross more (18 to 40, 1 to 11). Of the 366 that
differ and build both ways, 236 keep their mesh's structure: their
vertices move by 0.06 µm at the median, by under 1 µm on 201, and by over
0.1 mm on 12 (5.1 mm at most). The other 130 change their triangle count, to 0.98 of it at the median and 0.55 at
the least. Build time is unchanged (117 ms at the median for 121).

**The 2,480 states of the earlier sweeps** (section 14.3), built cold by
both trees: 2,101 build the same bytes, warnings and metrics or are
refused the same way. The 379 that differ all built before and build now:
250 of the 320 in the spiked set, 86 of the Straight set's 320, 24 of the
Through set's 320, 18 of the Smooth set's 400, 1 of the dimpled set's 320
and none of the general and focus sets' 800. Of the 379, 369 are sound
both ways, six lose their crossings (two of them crossings in double
precision), four cross as they did (one of them 7 times for 6; in single
precision only, one 5 times for 14 and one twice for once), and none that
was sound crosses. Fourteen of the 379 are convex shapes with Straight
sides, where the fan's rule leaves rings out.

`npm test` passes (982), and acceptance passes on 150 STLs.

### 16.4 Decisions and their costs

- **The sampler's rule goes to every spiked form,** not only to those
  with a cone that has no blend: a truncated dodecahedron whose cones all
  have one has creases too (16.5). The cost is that every spiked shape's
  bytes change, most by a hair (above).
- **A crease is worth one facet,** and so is a real bend tighter than a
  facet's worth of turning within a sixty-fourth of the stretch between
  two looks.
- **Rings are left out, not shared.** Spokes that shared their first
  rings would keep them, with vertices owned by whichever spoke the walk
  round the band reached first. Left out, the band is flat from a spoke's
  end to its first ring left in: the first hundredths of a spoke where
  two opening points lie a micrometre apart. On the shape of 15.5 the
  sampler's rule leaves nothing for the fan's to do. In the sweep it acts
  on 19 of the 234 states with Straight faces on a form (13 spiked, 6
  dimpled), on 4% of a state's rings at most; the stretch left flat is
  under 0.3 mm on 14 of them and 2.2 mm at most (half a spoke, on a shape
  with outline points 0.03 µm apart).
- **Nothing is repaired afterwards.** Collapsing the edges whose ends are
  one point in the STL would cover every such case at once. Meshes here
  are right as built (`src/mesh.js`), and a fault that stops the build is
  how this one was found.
- **The form is as it was.**

### 16.5 Not done

- **The creases.** *Removed in section 17, but for a valley between two
  spikes with no blend.* Stepping 2·10⁻⁵ rad at random over a form, three
  million steps:

  | Solid (Truncate 40, Spike 1.3) | Smooth | Steps that jump | Most |
  |---|---|---|---|
  | Cube | 40 | 53 | 18.4° |
  | Dodecahedron | 40 | 16 | 5.6° |
  | Dodecahedron | 100 | 35 | 20.2° |
  | Icosahedron, Spike 2, no Truncate | 40 and 100 | 0 | |

  They are of two kinds. The cube's: cones with no blend that cross over
  the ridge they share (16.1). The dodecahedron's, where every cone has a
  blend (0.39 mm wide on the decagon spikes): a cone that still holds
  weight where its window ends, so the skin steps there, by up to 0.025
  mm at Smooth 40. Section 8 checks a window's edge along 48 directions
  and toward the spike's corners and edge middles.
- **Truncated spiked solids at high Smooth.** *Sound since section 17.*
  The cube of 15.5 at Smooth 100 crosses in 852 places with Straight sides (1,123 before) and 528
  with Tapered (870). The two sweep states that stopped and now cross are
  truncated spiked solids as well: on a dodecahedron (Truncate 40, Spike
  1.1, Smooth 100, Straight) rim roundovers come through the outer skin.
  At Smooth 40 that shape is sound.
- **Crossings on spiked and dimpled forms at large:** 22 of the sweep's
  447 builds, 20 of them before.
- **"degenerate triangle" on the fillet pass,** twice in the sweep (*the
  first of the two builds on a form since section 17*): three
  vertices of one triangle on a line, on shapes with no form (an
  octahedron, seed 4483, Truncate 40, Spike 1.3, Distort 20 Surface,
  Smooth 20, Straight, Wall 0.8, Rounding 1.5, Border 20%, Fillet 0,
  Detail 20) or built there after its form was given up (a cuboctahedron,
  seed 2190, Truncate 20, Spike 1.3, Distort 20 Both, Smooth 100,
  Straight, Wall 0.8, Rounding 1.5, Fillet 4.5).
- **A fault in the Through hold,** once in the sweep ("Cannot read
  properties of null"): `throughHold` asks `throughPlan` about a setting
  whose form could not be built. An icosahedron, seed 484, Spike √3,
  Distort 8 Surface, Smooth 100, Through sides, Scaled, Wall 0.8, Border
  20%, Fillet 1.5. *Fixed in the commit after: such a setting takes no
  holes, and the search passes over it. The shape builds on the fillet
  pass, as no setting's form takes its holes.*
- **The crossing of 15.5** is as it was.


---

## 17. The spiked form on solids whose spikes are of two kinds

Status: implemented on top of section 16, 2026-11-24. The creases of
section 16.5 are gone from every regular solid tried. Spikes that share a
ridge are one surface over it, a valley between a spike with no blend and
one with a blend has no crease under its fill, and a cone's window ends
where the cone holds no weight. Two things are left on irregular solids
(17.5).

### 17.1 Why

Section 16 left the creases in the form. A scan of 23 spiked shapes at
Smooth 40 and 100 (a million steps of 2·10⁻⁵ rad over each form) found
them on 11 (truncated solids, a distorted one and a random hull), with
the surface stepping by up to 1.4 mm at Smooth 100. Those steps are what
the meshes crossed along (16.5). Three things cause them. Call a spike
hard when one of its base edges is no valley: it gets no blend (section
8), so its cone is as hard as the body.

1. **Two hard cones that share a ridge were bounded differently round its
   ends** (16.1): each by the valley planes of the other's neighbours,
   which pass through the ridge's ends.
2. **Between a hard spike and one that blends, the body stood over the
   hard spike's face.** The valley is filled from that face, carried on
   under the blending spike. The body's plane there halved the valley, so
   on the far side of the valley line it stood over the face, and the two
   met in a crease along the line. It showed through the fill at half
   weight: 10° to 14° on the truncated cube at Smooth 20 to 40, along
   every edge between an octagon spike and a triangle one.
3. **A window could end where its cone still held weight.** Its edge was
   looked at along 48 directions and toward the spike's corners and edge
   middles, up to 7.5° apart, and a cone counted as resting on a
   neighbour's cone wherever that stood higher, whether the neighbour was
   asked there or not. Beside a shallow valley a cone holds weight on a
   stretch a degree or two long, and where a window ended on one the
   surface stepped: by 0.03 mm on a truncated dodecahedron (every cone
   blended) at Smooth 40 and 0.68 mm at 100.

### 17.2 How

All in `spikedForms`.

- **The body's plane at a valley between a hard spike and one that
  blends** lies 0.3 of the blend's width under the valley line
  (`VALLEY_UNDER`). The hard face carried under meets the plane where the
  blending spike stands 0.6 of its width over it: there that spike has
  all the weight, and the crease is under it. Where the body cannot be
  built that way, it keeps its planes on the valley lines.
- **What holds a third cone down at such a valley** is the body's plane
  there, moved in as before. One kind of cone is bounded by the hard
  spike's own face instead, as it stands: a hard cone whose spike shares
  a ridge with that spike (where the face clears the cone's tip and
  leaves its spike whole). Two cones that share a ridge are then bounded
  by the same faces round its ends, and the ball rolls along the ridge.
- **Windows.** They are found one after another. A cone rests on the body
  or on any cone that is asked there, as the windows stand so far; every
  cone is asked over its own spike from the start, and windows only widen.
  An edge that passes the first directions is looked at along 360 more.
  A cone found to hold weight is looked at again once every cone has a
  window.
- **A cone that holds weight at every size** gets the size at which the
  surface steps least, and the form reports that step (`windowStep`).
  Past 0.002 of the solid's size the form is refused, unless the cone
  passes the check the windows had before (17.4).

### 17.3 Measured (Ø100)

**The scan** (creases found in a million steps; in brackets the largest
jump of the normal, and of the surface where over a micrometre):

| | Smooth 40, before | after | Smooth 100, before | after |
|---|---|---|---|---|
| Cube, Truncate 40, Spike 1.3 | 17 (18.1°, 0.17 mm) | 0 | 23 (14.3°, 1.40 mm) | 0 |
| Cube, Truncate 20, Spike 1.3 | 14 (28.3°) | 0 | 12 (28.3°) | 0 |
| Cube, Truncate 40, Spike 1.1 | 17 (7.9°, 0.27 mm) | 0 | 23 (6.3°, 0.99 mm) | 0 |
| Cube, Truncate 40, Spike 2 | 0 | 0 | 2 (21.5°, 0.16 mm) | 0 |
| Dodecahedron, Truncate 40, Spike 1.3 | 9 (5.6°, 0.02 mm) | 0 | 15 (20.2°, 0.66 mm) | 0 |
| Dodecahedron, Truncate 40, Spike 1.1 | 41 (14.7°, 0.18 mm) | 0 | 31 (12.0°, 1.20 mm) | 0 |
| Dodecahedron, Truncate 15, Spike 1.5 | 0 | 0 | 2 (28.3°, 0.06 mm) | 0 |
| Tetrahedron, Truncate 20, Spike 1.1 | 7 (5.6°, 0.20 mm) | 0 | 0 | 0 |
| Cuboctahedron, Truncate 20, Spike 1.3 | 0 | 0 | 8 (27.9°, 1.40 mm) | 0 |
| Random hull, Spike 1.5 | 1 (1.4°, 0.002 mm) | 1 (1.4°, 0.002 mm) | 0 | 0 |
| Icosahedron, Distort 15 Both, Spike 1.1 | 25 (43.5°) | 21 (43.5°) | 7 (15.3°) | 11 (16.4°) |

The other twelve shapes have none either way (plain stars, a spiked
globe, a truncated octahedron and icosahedra, and others). The last two
rows are what 17.5 leaves.

**On the form itself**, at 0.4 and 0.99 of the largest radius:

| | Before | After |
|---|---|---|
| Cube, Truncate 40, Spike 1.3: jump across a ridge | 18.4°, 14.3° | under 0.001° |
| The same: jump across a valley beside a triangle spike | 13.6°, 0° | under 0.002° |
| The same: step where a window ends | 0.18, 1.42 mm | under 10⁻⁵ mm |
| The same at 0.4: the middle of a ridge under the solid's | 0.089 mm | 0.029 mm |
| Dodecahedron, Truncate 40, Spike 1.3: step | 0.03, 0.68 mm | under 10⁻⁵ mm |
| Dodecahedron, Truncate 40, Spike 1.1: jump across a ridge | 14.7°, 12.0° | under 0.001° |
| Cuboctahedron, Truncate 20, Spike 1.3: step | 0.005, 1.35 mm | under 10⁻⁵ mm |

0.029 mm is what a ball of 9.7 mm leaves over a ridge whose faces are
8.8° apart: it rolls along the ridge now.

**The cube of 15.5 at Smooth 100** crossed in 852 places with Straight
sides and 528 with Tapered. It builds sound with both, and so do its 16
variants (16.3).

**The sweep of 16.3** (640 random spiked and dimpled states), against the
commit before:

| | Before | After |
|---|---|---|
| Build | 448 | 449 |
| On a form | 402 | 407 |
| Stop with "degenerate triangle" | 2 | 1 |
| Cross | 22 | 19 |
| Cross in single precision only | 4 | 1 |

93 states differ, none for the worse: 83 are sound both ways, six lose
their crossings (the two truncated solids of 16.5 among them, 50 pairs
or more each), one that stopped builds, on a form (the fillet pass's
first "degenerate triangle" of 16.5), three cross as they did, and none
gains a crossing or loses its form. Four gain a form. No dimpled state
changes. Builds take 4% longer (140 ms at the median for 134): the forms
themselves take 70% longer to build (417 ms for 245 over the scan's 46),
most of it the 360 directions.

**The 2,480 states of the earlier sweeps** (section 14.3), built cold by
both trees: 2,385 build the same bytes, warnings and metrics or are
refused the same way. Of the 95 that differ, 54 are in the spiked set of
320, 16 each in the Smooth set of 400 and the Straight set of 320, 9 in
the Through set of 320, and none in the dimpled, general and focus sets.
One that stopped with "degenerate triangle" builds, sound, on a form; the
other 94 built before and build now. None loses its form, and three gain
one. 90 are sound both ways. One loses all 50 of its crossings with the
form it gains. Two cross as they did, one of them more: a distorted,
truncated cuboctahedron with Through sides gains a form, is held at
Smooth 4 by its holes, and crosses 35 times for 11. And one sound shape
has a pair crossing in single precision: a distorted, truncated
octahedron at Smooth 1 (not at Smooth 2, nor at Detail 4 or 20).

`npm test` passes (989), and acceptance passes on 150 STLs.

### 17.4 Decisions and their costs

- **The body sinks under such a valley; it does not take the hard face as
  its plane.** That was built first, and cleared the same creases. But
  the hard faces of a distorted solid are not in convex position, and the
  body bounded by them all sank: on a distorted icosahedron at Smooth 100
  a cone that had rested on it stood 4.8 mm over it, no longer dropped
  out of the blend, and the shape lost its form. Sunk by 0.3 of a blend,
  the body is where it was at Smooth 100, where the blends close.
- **Which cones a hard spike's valley face bounds.** Those of the hard
  spikes it shares a ridge with. Narrower (only along the valleys that
  start at an end of the shared ridge), a truncated dodecahedron kept
  creases of 5° at Smooth 100: there the blends have closed, the body's
  plane is on the valley line again, and a hard cone bounded by it stands
  over the face under the blending spike. Wider (every hard cone near
  the valley), a cone stood proud of the solid on a distorted
  cuboctahedron with flat spikes, and the shape lost its form. Wider
  still (all of a ridge neighbour's faces, tried with the first point),
  the distorted icosahedron lost its form at every Smooth.
- **Any cone that is asked may hold a window up,** not only the cones of
  spikes that share a corner. Each cone looks only at those whose windows
  can reach its own.
- **The body falls back to its old planes where the hull behind the sunk
  ones fails.** Near the largest radius the inset body is a fraction of a
  millimetre across, and the hull can fail on one set of planes and not
  on another a hair away. A truncated globe with 794 flat spikes failed
  at all four radii tried and lost its form. The blends have all but
  closed there, so the planes had under 0.12 mm to sink.
- **A stepping form still stands where the old check passes it.** Six of
  the sweep's 341 spiked forms at Subdivide None step where a window
  ends: by 0.2 to 0.6 mm on five, and by 1.1 mm on one random hull (2.9
  mm on its inner skin), measured across the edge. All six stepped
  before, unseen, by as much or more: one by 2.6 mm for 0.5 now, two by
  3.6 and 4.1 mm on the inner skin for 0.6 and 0.4. Refused, the four of
  them that had a form go to the fillet pass, where two cross (49 and 50
  pairs) and two cross in single precision. With their forms, five of
  the six build sound and one crosses 11 times, as it did. So the check
  that let them through still does, and the windows only make the step
  as small as it can be.
- **Every form with a hard spike changes,** and so does any whose window
  moved. In the sweep that is 93 of 407.

### 17.5 Not done

- **A valley between two hard spikes stays sharp.** A spike has one blend
  width, and it is none if any of its base edges is no valley. On a
  distorted icosahedron (Spike 1.1, Distort 15 Both, seed 3: 6 such
  valleys of 37) the normal jumps by up to 44° along them. The scan's
  regular solids have none. A width for each valley would blend them.
  *Done in section 19.*
- **The steps of 17.4,** on irregular hulls whose wide, flat spikes
  never drop out of the blend. Why they do not was not looked into. A
  likely cause is a bound such a cone does not get: a neighbour's plane
  counts only where, moved in, it clears the ball that rounds the cone's
  tip.
- **Crossings left in the sweep:** 19 of 449 builds, 11 of them on a form
  (10 with Straight sides, one with Through) and 8 on the fillet pass.
  *The ten with Straight sides are fixed in section 18.*
- **The other "degenerate triangle" on the fillet pass** (16.5), and the
  crossing of 15.5.

---

## 18. Straight sides: a face's opening against its own skins

Status: implemented on top of section 17, 2026-11-25. The ten sweep
states of 17.5 that crossed with Straight sides on a form build sound, and
all but 8 of the faces that crossed stay Straight. A face with a leaning
wall is now looked at as the mesh has it, and its inner band is cut so that
it lies on the form. Straight builds on a form take longer for it (18.4).

### 18.1 Why

Section 17.5 left ten sweep states with Straight sides crossing on a form.
One is a regular solid: a cuboctahedron with Spike 2, Smooth 70 and a
Scaled wall of 0.8 mm (72 pairs, on 24 of its 48 faces). In all ten, every
pair lies inside one face, between the pieces round its opening. Every face
that crosses has a leaning wall (the worst leans 30° to 83°); of the same
shapes' faces whose walls all run straight down, and of those that keep
Tapered sides, none does. Four kinds of pair (one state has two of them):

1. **The inner band through the wall** (5 states). On the cuboctahedron
   the rim turns a corner where it leaves a tight edge, and the band's fan
   there has a sliver: a spoke that runs 0.02 mm beside the rim for 1.6 mm.
   The ring on that spoke stands on the form, 0.014 mm off the line
   between the spoke's ends, which is nearly the sliver's width. The
   sliver's triangles tip up, into the wall that leans over them.
2. **The inner band through the rim's roundover** (3 states). A roundover
   comes in level with the inner skin, and a band triangle across a hollow
   of that skin stands a hundredth of a millimetre over it. On one state
   this is at walls that run straight down, on faces that lean elsewhere.
3. **The outer skin through the wall or the roundover** (2 states).
4. **The inner band through the outer skin** (1 state, 40 pairs, a wall of
   0.8 mm). The band bridged a valley's fill, a groove beside the face's
   edge 0.8 mm deep, for two reasons:
   - A spoke from a corner of the face got no ring in the groove. A spoke's
     turning is first looked at in quarters of its length, and its first
     ring came a third of the way along, past the groove: the looks at the
     start and at a quarter found nothing to follow between them. The
     spokes 0.3 mm to either side got six and seven rings there.
   - Between two spokes with different numbers of rings, the triangles
     joined them by their number, so a ring at 7% of one spoke was joined
     to rings at 32% and 48% of the next.

The limits of sections 10 and 11 (a wall rises at least 10° from either
skin, and stays inside the wall's thickness) are set on the form itself.
Kinds 1 to 3 are between facets, by hundredths of a millimetre, where the
form has nothing to find.

### 18.2 How

**The band lies on the form** (kind 4):

- **A spoke is looked at once more** between two first looks that find the
  normal unchanged, halfway (`probe`, in the shaper's `rings`). Only a
  spoke of a Straight face's band gets that: it has its own count of rings.
  In a band of rays the ray that turns most sets the count for all, and a
  ray whose looks miss a groove still gets rings across it.
- **The triangles between two spokes join rings that lie level.** The walk
  along the two steps to whichever ring comes first as a share of its own
  spoke's length, not as a share of its rings. Two spokes of a fan cross
  what lies along their shared end at the same share of their lengths.

**A face is looked at as built** (kinds 1 to 3, `straightCrossings` in
`src/solid/shell.js`):

- **When.** After the shell is on the form and its quads are cut in two.
- **Which faces.** Straight ones with a wall that leans by more than the
  1° the status reports.
- **What.** The triangles of the face's rim and wall (roundovers and wall)
  against each other, and against the triangles of its two bands that
  reach into the box round them, seen in the face's frame. The two bands
  are not scanned against each other.
- **With what.** The scan the tests use, now `src/geom/crossings.js`
  (`test/self-intersect.js` passes it on). It can take bystanders: later
  triangles that are tested against the first ones and stay out of its
  tree.
- **A face that crosses** is built again with the walls that crossed (both
  ends of each wall quad in a pair) turned all the way to the centre. The
  ramp of section 11 turns their neighbours part of the way. If it crosses
  again it keeps Tapered sides, under the status line for a wall that
  would lie along the smoothed surface.
- **The shell is built again as a whole,** twice at most. The other faces
  come out as they were and are not looked at again.

### 18.3 Measured (Ø100)

**The ten states** (all Spike 1.1 to 2.5; openings that do not keep
Tapered sides count as Straight):

| Sweep state | Pairs before | After | Straight openings before | After |
|---|---|---|---|---|
| Cuboctahedron, Spike 2, Smooth 70, Scaled 0.8 | 72 | 0 | 48 of 48 | 48 (lean up to 61.1° for 55.9°) |
| Octahedron dual, truncated and distorted, Smooth 20 | 15 | 0 | 123 of 132 | the same (73.4° for 68.1°) |
| Random hull, Spike 2.5, Smooth 100, Rounding 1.5 | 11 | 0 | 21 of 60 | the same |
| Sphere, Spike 2.5, Smooth 100 | 2 | 0 | 20 of 60 | the same |
| Cuboctahedron dual, distorted, Subdivide Once, Rounding 0.5 | 36 | 0 | 171 of 288 | 164 |
| Sphere, Truncate 40, Spike 1.5, Smooth 20 | 6 | 0 | 164 of 228 | the same |
| Dodecahedron dual, distorted, Smooth 10, Rounding 0.5 | 33 | 0 | 60 of 60 | 59 |
| Random hull, Spike 2.5, Smooth 50, Rounding 1.5 (kind 4) | 40 | 0 | 45 of 60 | the same |
| Globe, distorted, Smooth 10 | 67 | 0 | 307 of 360 | the same (79.9° for 78.1°) |
| Globe, distorted, Smooth 70, Scaled | 21 | 0 | 225 of 360 | the same |

About 70 faces crossed. Eight keep Tapered sides now (seven on the
subdivided shape, one on the dodecahedron); the rest stay Straight with
some walls turned. On each of the cuboctahedron's 24 faces that crossed,
three of the four walls that ran straight down turn (the rest of its 35
were drawn back from a tight edge already).

**The sweep of 16.3** (640 random spiked and dimpled states), against the
commit before:

| | Before | After |
|---|---|---|
| Build | 449 | 449 |
| On a form | 407 | 407 |
| Cross | 19 | 9 |
| Cross in single precision only | 1 | 1 |

197 states differ: the ten above, and 187 that are sound both ways (the
band's triangles are cut differently on every Straight face with rings).
None gains a crossing or loses its form. The nine that still cross: eight
on the fillet pass, and the one with Through sides.

**The 2,480 states of the earlier sweeps** (section 14.3), built cold by
both trees: 2,235 build the same bytes, warnings and metrics or are
refused the same way. The 245 that differ all have Straight sides on a
form: 205 of the Straight set's 320 and 40 of the Smooth set's 400. All
built before and build now, and none loses its form. 244 are sound both
ways. One crossed in 50 places or more and is sound in double precision
now, with one pair left in single precision: a random hull with dimples
at Smooth 100, two triangles of one face's inner band a micrometre apart
(18.5).

**Build time.** The sweep's 232 Straight states on a form that were sound
before, each tree in its own process, best of three: 27.9 s for all of
them before, 31.6 s now, 13% more. About 8.5 points of that are the
check, which scans the rim's and the wall's triangles (12% of a build's)
and a third of the bands', and 4 are the second look along the spokes.
The ten that crossed take twice as long (2.0 times at the median), for
the second build. Builds with other sides take what they took: in the
sweep the 165 other builds on a form and the 42 on the fillet pass changed
by 2% or less, and so did the earlier sets other than the Straight one
(8.7% more, with its unchanged states in it).

`npm test` passes (992), and acceptance passes on 151 STLs, one of them
new: the cuboctahedron above.

### 18.4 Decisions and their costs

- **The mesh is checked; no new limit is derived.** Each kind has its own
  cause in how a band or a rim is cut into triangles, and a limit on the
  form cannot see facets. The check costs time on every Straight build on
  a form with a leaning wall, whether it finds anything or not.
- **The whole shell is built again,** not the one face. A face is laid out
  on the plain solid and the form moves every vertex at the end, so by the
  time a crossing shows, the layout is gone. A shape that crosses takes
  about twice as long as before.
- **A wall that crossed turns all the way,** not by quarters: one more
  build shows whether that did it, not four.
- **A face whose walls all run straight down is not looked at.** None has
  crossed, in this sweep or the earlier ones. Kind 2 can sit at such a
  wall, so a face of that kind with no leaning wall anywhere would go
  unseen.
- **The two bands are not scanned against each other.** Kind 4 was that,
  and is cured where the band is cut.
- **Tried and dropped:**
  - Scanning only the stretches of rim whose walls lean. It cut the
    check's time by a third and missed kind 2 on the subdivided shape (8
    pairs left).
  - Taking only the band triangles near a stretch of the wall, by a box
    per four rim points: 31% of the bands' triangles for 35%, not worth
    the code.
  - Scanning every face whole: as long again as the build.
- **Every Straight band on a form with rings changes** (how its triangles
  are cut), and so does any spoke the second look finds a groove on.

### 18.5 Not done

- **Crossings left in the sweep:** 9 of 449 builds. Eight are on the
  fillet pass (shapes whose form is refused, or part spiked and part
  dimpled). One has Through sides on a form: a distorted octahedron with
  Spike 1.1, one pair.
- **The check's time.** It scans a third of the triangles of each face it
  looks at. A face's rim against only the band triangles next to it, found
  from how the band was cut, would be less.
- **Two band triangles of one face through each other,** which the check
  does not look for: one pair in single precision on the dimpled hull of
  18.3. Scanning the positions the STL holds was tried: it does not see
  that pair, and left four pairs in double precision on the subdivided
  shape.
- **A face rebuilt alone.** It needs the layout kept, or the form's move
  made per face.
- **The other "degenerate triangle" on the fillet pass** (16.5).

---

## 19. Valleys between two hard spikes

Status: implemented on top of section 18, 2026-11-25. A valley between two
hard spikes (17.5) has a blend of its own along its line. The creases round
the corners where hard spikes meet are another matter, and stay (19.5).

### 19.1 Why

A spike with a base edge that is no valley is hard: it has no blend, so
that it stays one surface with the neighbour it meets over that ridge
(section 17). A valley between two such spikes was a crease. On the
distorted icosahedron of 17.5 (Spike 1.1, Distort 15 Both, seed 3) 11 of
the 20 spikes are hard and 6 valleys lie between two of them, their faces'
normals up to 43.5° apart. At Smooth 40 each was sharp from one corner's
rounding to the other's, about half its 46 mm.

Regular solids have none. In the sweep of 640, 9 of the 344 spiked states
on a form have any (67 valleys), all of them distorted and most with Spike
1.1: low spikes on a distorted solid meet over a ridge at one base edge
and in a valley at the next. On one, a distorted octahedron, all eight
spikes are hard and none of its 12 valleys had a blend.

A hard cone cannot simply be given a width. Where it lies level with
another hard part, a width w raises the surface by w/8: all along a ridge
it shares, and wherever a neighbour's valley plane cuts it level with the
body.

### 19.2 How

All in `spikedForms` (`src/solid/form.js`), through the `field` that
`blendedForm` already has for dimpled forms (widths that change from ray
to ray).

- **A width for each valley:** twice the form's radius times tan² of half
  the angle between its two faces' normals, as a spike's blend is sized
  for its shallowest valley. Both cones have it, in a band along the
  valley's line, and nowhere else.
- **Across the valley** the width is whole out to 1.1 times where a cone
  stops holding weight (it lies half the width under the body's plane
  there; found from the two faces' tilt at the middle of the valley), and
  none from 1.4 times that. Between the two the cone holds no weight, so
  the width's fall shows nowhere.
- **Round each end** the blend is off, as far as:
  - the strips that the rounding of the two spikes' own ridges takes from
    the valley's faces cover its line (R·tan of half the ridge's angle,
    over the sine of the angle between ridge and valley, and a tenth
    more). Up to there the line is no crease between two flat faces;
  - the spikes' other base edges lie inside the band. The planes that
    bound a hard cone pass through them, and the cone is level with the
    body there.
- **From there it fades in** over four widths, or over half of what the
  two ends leave. Where they leave less than a tenth of the valley, the
  blend is narrower, or there is none.
- **A form that does not stand with these blends is built without them:**
  where it cannot be made, or `apply` refuses it. It stood before they
  existed. The check for a part standing proud of the solid allows half
  the widest such blend more.
- **Straight faces beside such a valley** are looked at as built (section
  18) whether a wall leans or not, and whole: both bands against each
  other as well.

### 19.3 Measured (Ø100)

**The icosahedron,** Smooth 40 (radius 11.3 mm): five of the six valleys
have a blend, 1.3 to 3.6 mm wide (the sixth is 1.3 mm long and rounded
from end to end). Across each valley's line the normal jumped by up to
43.5° from a quarter to three quarters of the way along; it jumps nowhere
on any base edge's line now. The fill is a quarter of the width deep at
its deepest (0.90 mm on the widest), is off for 13° to 17° of that
valley's 62° at each end and fades in over 15°.

Creases a scan meets in a million steps, by the edge nearest each:

| | Smooth 20 | Smooth 40 | Smooth 70 |
|---|---|---|---|
| All, before | 14 | 21 | 22 |
| All, after | 10 | 18 | 19 |
| At a valley between two hard spikes, before | 7 (43.5°) | 4 (43.5°) | 4 (21.8°) |
| The same, after | 3 (22.7°) | 1 (13.9°) | 1 (11.2°) |

Those left at such valleys lie round their ends (19.5). The others are at
valleys between a hard and a soft spike and at spikes' ridges, all near a
corner, and do not change.

**350 distorted, low-spiked states with such valleys** (3,695 valleys;
Spike 1.05 to 1.5, Distort 8 to 20, every kind of sides), built by the
commit before and by this one:

| | Before | After |
|---|---|---|
| Build | 239 | 239 |
| On a form | 207 | 208 |
| Sound | 196 | 196 |
| Cross | 37 | 36 |
| Cross in single precision only | 6 | 7 |

169 change. One that crossed is sound, with a form it gains. One that was
sound has 4 pairs in single precision: slivers 13 µm wide where a blend
starts (19.5). Three that crossed cross in more places (13 pairs for 16,
6 for 8, 33 for 50 or more). None loses its form. The 111 that do not
build are refused or fail as before (these shapes are hard on every
path).

**The sweep of 640:** 6 states change, five sound both ways and the one
with Through sides crossing as it did; 634 build the same bytes.
**The 2,480 states of the earlier sweeps:** 23 change (13 of the spiked
set, 8 of the Smooth set, one each of two others), 22 sound both ways and
one with its single-precision pair as before; none loses its form.

**Build time,** on the 207 of the 350 that are on a form both ways: 13%
more in all, 1.19 times at the median of the 168 that change, 1.6 times
at their 90th percentile. They have 1.3% more triangles at the median and
up to 1.7 times as many. Shapes with no such valley take what they took.

`npm test` passes (994), and acceptance passes on 152 STLs, one of them
new: the icosahedron above.

### 19.4 Decisions and their costs

- **A band along the valley, and no plane moved.** The planes that bound
  hard cones (section 17) are as they were, so a solid with no such
  valley has the form it had, byte for byte.
- **The blend stays out of the corners.** Between where the first face's
  rounded strip ends and where the second's does (1% to 3% of the valley,
  at each end) the line is still a crease, of half the angle: one face
  against the body.
- **Tried and dropped:**
  - A fade over one width, as a dimpled form's has. The fill stood across
    the valley like a dam, with folds fanning out from where it began.
  - Starting the blend where the first face's strip ends, to take that
    half-angle crease too. It left thin sharp folds round the corner.
  - A band as wide as the blend is at each place along the valley, so
    that it could begin nearer the corner. It began no nearer (the
    rounding sets the ends, not the band), and where a blend is narrow
    its band's edge bent the surface tightly: a solid with 27 such
    valleys had twice its triangles and crossed in single precision.
- **Costs:** the time and triangles above on shapes with such valleys;
  one sweep state with pairs in single precision; three that crossed
  already and cross in more places.

### 19.5 Not done

- **Creases round the corners where hard spikes meet.** On the
  icosahedron at Smooth 40, 17 of the 18 creases the scan still meets:
  near the ends of valleys between a hard and a soft spike (up to 28°),
  and beside spikes' ridges where they come down to a corner (up to
  27°). Each is a few millimetres long. The cones are hard there and
  cross one another. Taking them out means building a corner's parts
  another way: every spike blending except beside its own ridge edges,
  with the planes round it moved in as a soft cone's are.
- **The half-angle crease at a blended valley's ends** (19.4).
- **Slivers where a blend starts.** The fill is narrow there and bends
  tightly, and samples crowd on it, micrometres apart. A sampler that
  counted a bend under some width as a crease would not make them.
- **Even walls.** The inner skin's blend lies in the outer skin's band,
  by direction. The inner valley's line is a little to one side of it
  (the wall times the sine of the valley plane's tilt from the ray: a
  few tenths of a millimetre, against a band of several).

---

## 20. Corners where spikes that share a ridge meet

Status: implemented on top of section 19, 2026-11-25. Spikes that share a
ridge are one part of the blend, and that part blends with the body and
with its other neighbours as any spike does. The creases round the corners
where such spikes meet (19.5) are gone from the distorted icosahedron at
Smooth 40 and up; three small ones are left at Smooth 20. A form that does
not stand that way is built as it was (20.2). On low, distorted spikes the
form lies up to a millimetre lower beside some corners than it did (20.4).

### 20.1 Why

Section 19.5 left the creases round the corners where hard spikes meet.
On the icosahedron of 17.5 at Smooth 40 a scan of a million steps met 18,
up to 28°, each a few millimetres long. By the parts on top either side:

- **14 where the body and a hard cone swap the lead** (9 bare, 5 under a
  soft cone's blend).
- **4 where two hard cones do** (3 under a soft cone's blend, 1 bare).

A hard part has no width, so wherever two of them cross, the crossing is a
crease, and a soft neighbour's blend shows it at part weight. Section 17
kept hard parts from crossing along a shared ridge and round its ends. On
an irregular solid they still cross a little further out.

A hard cone cannot be given a width of its own (19.1): level with another
hard part, a width w raises the surface by w/8.

### 20.2 How

In `spikedForms` and `blendedForm`.

- **Clusters.** Spikes joined by ridges are one part of the blend, a
  cluster. Along a ray its cones are made one first: the highest of them,
  or, where two have a valley's own blend between them (section 19),
  blended over that width. The result then blends with the body and the
  other parts, with one width for the whole cluster.
- **The cluster's width** is what the shallowest valley between one of
  its spikes and a spike outside it allows. Per spike, a valley that
  would allow a tenth of what the spike's sharpest does, or less, is not
  counted (`FLAT_SHARE`): on the icosahedron 5 of the cluster's 28 such
  valleys are under a twentieth as sharp as the next, and with them the
  cluster's blend would be a hundredth of a millimetre wide. A spike on
  its own keeps the width it had, its shallowest valley's.
- **The body lies under a ridge** by 0.525 of the width, as a cone lies
  under a neighbour's valley: over the ridge the cluster is the surface
  alone.
- **Cones of one cluster are kept from crossing.** Two that share a ridge
  are bounded by each other's faces along the other's valleys, as they
  stand (as hard cones were, section 17). Three that ring a corner, or a
  small spike, are each bounded by the faces of all three ridges as they
  stand, where a cone was bounded by the third ridge's faces moved in.
- **The blends of section 19** are those of the valleys inside a cluster.
  A valley between a cluster's spike and a spike outside blends with the
  two parts' widths, like any valley.
- **A valley all but flat joins its spikes as a ridge does**: two faces
  within about a degree of one plane (`LEVEL_SHARP`). A blend across it
  would never end. And **two clusters with a nearly flat valley between
  them** (one that either spike's width leaves out) are one cluster, so
  that the valley has the blend it alone allows.
- **Round a small spike the radius has swallowed** (every base edge a
  valley with a cluster's spike, its rounded tip under those spikes'
  faces carried on over its axis) the body's planes lie 0.3 of its width
  under its valley lines (`VALLEY_UNDER`), by how far it is swallowed. On
  the lines they meet in a peak over the spike.
- **A window stops short of ground its cone has strayed onto.** Where a
  cone holds all the weight on the edge of a window, over a spike its own
  shares no corner with, and no cone of its own cluster stands as high,
  the window is not widened past that size. Only the spikes a cone
  shares a corner with give it the planes that hold it down.
- **A form that does not stand with clusters that blend is built with
  clusters that do not** (`blendClusters`). That is the form of section
  19: the cones of spikes with a ridge hard, every valley between two of
  them with its own blend, the body under every valley beside a spike
  that blends, and none of the rules above. It is tried before the one
  without valley blends (19), from the shaper where the windows refuse a
  form and from the shell where it stands proud or the inner skin comes
  through.
- **A spike on its own is bounded as it was.** The planes that hold its
  cone under the valleys beside a cluster are moved in as far as they
  were while that cluster was hard.

### 20.3 Measured (Ø100)

**The icosahedron** (11 of 20 spikes in one cluster). Creases a scan
meets in a million steps (worst jump of the normal), and the share of
random 0.1 mm steps over which the surface bends tighter than a tenth of
the radius:

| | Smooth 20 | Smooth 40 | Smooth 70 | Smooth 100 |
|---|---|---|---|---|
| Creases, before | 10 (28.7°) | 18 (28.1°) | 19 (27.5°) | 11 (16.4°) |
| Creases, after | 3 (2.2°) | 0 | 0 | 0 |
| Tighter than R/10, before | 0.23% | 0.37% | 0.46% | 0.12% |
| Tighter than R/10, after | 0.11% | 0.16% | 0.15% | 0.18% |

Of its 162 edges, 83 met a jump of over 10° in a thousandth of their
length; 7 do, at tight bends. A ray costs 1.45 µs for 1.24 at Smooth 40.

**A cube with Truncate 20 and Spike 1.3,** Smooth 40 (radius 6.3 mm): the
three octagon cones round each swallowed triangle spike stand at 38.379
mm over its axis, all three, and the form 0.21 mm over them: what is left
of the triangle spike in the wider blend, gone by Smooth 70. Before the
body went under those valley lines the form stood 0.9 mm over the cones
there, a bump at every corner of the cube.

**The scan of 17.3** (23 shapes at Smooth 40 and 100): the icosahedron as
above; the other 22 as they were (the random hull keeps its crease of
1.4°).

**The sweep of 640**, against the commit before:

| | Before | After |
|---|---|---|
| Build | 449 | 449 |
| On a form | 407 | 407 |
| Cross | 9 | 8 |
| Cross in single precision only | 1 | 1 |

43 states change: 42 sound both ways, and one that crossed is sound. 34
of the 288 spiked states on a form at Subdivide None have a cluster, and
in 5 of them the clusters do not blend. On 30 of the changed states the
two forms were compared along 60,000 rays: they differ by 0.02 mm at the
mean; on 21 the new one is nowhere more than 0.05 mm lower, on 5 it is
over 0.5 mm lower somewhere (20.4), and on 7 over 0.5 mm higher
somewhere (on the one looked at, a valley's blend 7 mm wide on a form
that had stood only without it).

**The 350 distorted, low-spiked states of 19.3** (every one has spikes
joined by ridges), built by the commit before and by this one:

| | Before | After |
|---|---|---|
| Build | 239 | 241 |
| On a form | 208 | 213 |
| Sound | 196 | 200 |
| Cross | 36 | 35 |
| Cross in single precision only | 7 | 6 |

Six that crossed or failed are sound: four that crossed (8 to 50 pairs or
more; three of them gain a form), one with pairs in single precision
only, and one that stopped with "degenerate triangle". Two that were
sound cross, both with Through sides, in 4 places and in 2. One that
stopped on a repeated vertex builds on a form and crosses in 50 places or
more. None loses its form, and five gain one.

**The 2,480 states of the earlier sweeps** (section 14.3), built cold by
both trees: 2,434 build the same bytes, warnings and metrics or are
refused the same way. The 46 that differ: 25 of the spiked set, 12 of the
Smooth set, 6 of the Straight set, 2 of the Through set and one of the
dimpled set. 41 are sound both ways. Three that crossed are sound (one
pair in single precision; 50 pairs or more on two, each with a form it
gains), and one that stopped with a manifold failure builds, sound, on a
form. One with Through sides crosses as it did, in 39 places for 35. None
loses its form, and four gain one.

**Build time,** each tree in turn in one process, best of three. The
sweep's 43 states that change: 22% more in all, 1.19 times at the median,
1.46 times at the 90th percentile, 1.79 at most. Every fourth of the 364
on a form that do not change: 1% more in all; the odd one takes up to 1.3
times as long (a form with blending clusters is tried, and the one
without is built). The 208 of the 350 on a form both ways: 10% more in
all, 1.06 times at the median.

`npm test` passes (996), and acceptance passes on 153 STLs, one of them
new: the cube above.

### 20.4 Decisions and their costs

- **One width for a cluster.** Its cones lie on one another and cannot
  blend at two widths where they do.
- **A cluster's cone drops out earlier than a hard one did.** It lies
  0.525 of the width under its neighbours' valleys, where a hard cone
  lay on them. On low spikes those planes are nearly level with the
  spike's own faces, and moved in they reach across them: beside some
  corners the form is up to a millimetre lower than it was (0.5 to 1.0
  mm somewhere on 4 of 30 changed sweep states, distorted solids with
  Spike 1.1 or 1.3; on a fifth, a random hull, the body under a ridge
  lies 1.5 mm lower where the form was already 1.2 mm under the solid).
- **Flat valleys are left out of a cluster's width only.** For a spike
  on its own the same rule was tried and dropped: on a cube with
  Truncate 20 and Spike 1.5 (octagons that meet in valleys a thirtieth
  as sharp as the triangles') every octagon blended 3 mm wide, its cone
  was cut 1.2 mm under its own face near each corner, and two sweep
  states lost their form.
- **Tried and dropped:**
  - A width per spike of a cluster. The windows refused the form, or the
    surface stepped where the leading cone changed.
  - A width per valley, as a field over the sphere. Dented corners.
  - The body under the valleys inside a cluster. A cone from outside
    could not get under it.
  - The faces of every ridge inside a cluster as they stand. Two creases
    on the icosahedron (8°): a cone came up level with its neighbour
    where only some of that one's faces bound it.
  - Stopping a window wherever its cone holds all the weight. Over a
    swallowed neighbour a cone does so in earnest: a truncated
    dodecahedron at Smooth 100 stepped by 1.9 mm.
  - The body under every valley between a cluster and a spike on its
    own. Four creases on the icosahedron (up to 15°): the body had been
    covering crossings of the cluster's cones near those corners.
  - A cluster's valley planes for a spike on its own, nearer the line
    than they were. A plane that had been left out for cutting into a
    tall spike's tip cleared it and cut the face 3.6 mm lower instead.
- **Every form with a cluster changes,** and so does its build time.

### 20.5 Not done

- **Three creases at Smooth 20** on the icosahedron (up to 2.2°): two
  cones that share a ridge cross near its end, where the other's face
  cannot bound one of them (it would cut that spike itself).
- **Tight bends beside a spike on its own.** One with a nearly flat
  valley beside sharp ones has a narrow blend, and the surface bends
  tightly along its sharp valleys.
- **The planes that hold a cone down, on low spikes** (20.4). A plane is
  left out only where it would cut the ball that rounds the tip. A test
  of how far it reaches across the spike's faces would keep the form up
  (section 21).
- **Forms whose clusters do not blend** (5 of the sweep's 34 with a
  cluster) keep the creases of 19.5.
- **A low swell along a nearly flat valley** between a cluster and a
  spike on its own: the cluster's blend is wider than that valley
  allows.
- **The half-angle crease at a blended valley's ends, and the slivers
  where a blend starts** (19.5).

---

## 21. The planes that hold a cluster's cone down

Status: implemented on top of section 20, 2026-11-26. A plane that would
lower the upper half of a cluster's cone is turned about its valley's line
until it leaves that half whole. That restores a spike's face on 4 of the
sweep's 29 forms with blending clusters (one stood 3.0 mm under its face).
Where the valley's line itself passes under the cone's upper half, no turn
will do, and the form is as section 20 left it (21.5).

### 21.1 Why

Section 20.4 left the form up to a millimetre lower beside some corners of
low spikes. Cone by cone, against the cone of the spike's own faces alone:

- **Most cones lie under it only near their base corners,** as meant: on
  the icosahedron at Smooth 40, by 0.3 to 0.45 mm at 0.8 of the way from
  the axis to a corner, and by nothing halfway.
- **A few lie under it from the tip down.** One of the icosahedron's 11
  (0.6 mm at a tenth of the way, 1.15 mm halfway), and one of the 12 on
  the sweep's distorted triacontahedron (0.8 mm at a tenth of the way).

A plane that holds a cone under a neighbouring valley is that valley's
plane, moved in by 0.525 of the blend's width, and it is left out only
where it would cut the ball on the axis that rounds the tip. Carried back
over a wide, low spike it can clear that ball and still lie under the
spike's faces most of the way up. The form of section 19 had the same cut,
shallower, with the plane on the valley's line: on one sweep state a face
stood 2.8 mm over the form a third of the way down from the tip, and 3.4
mm with a cluster that blends.

### 21.2 How

In `spikedForms`, for the cones of clusters that blend. The other forms
are as they were.

- **The upper part of a cone** (`coreOf`): the cone of the spike's own
  faces alone, rolled, along rays from the axis to half the way to each
  corner and to the middle of each base edge (`CORE`). What is kept are
  the centres of the balls that round it there.
- **A valley's plane that cuts one of those balls is turned** about the
  valley's line, moved in, by the least angle at which it cuts none
  (`sparing`), and by no more than 0.8 of the angle between the plane and
  the valley's faces. Along the valley it holds the cone as far under as
  before, and it stays inside the valley's wedge.
- **Where a ball lies on the line,** or no turn within that limit clears
  them all, the plane stays as it was.

### 21.3 Measured (Ø100)

**The sweep's 29 forms with blending clusters:** 4 change. How far the
form lies under the spike's face where it changes most:

| Sweep state | Section 19 | Section 20 | Now |
|---|---|---|---|
| Random hull, Spike 1.7, Smooth 10 | 1.8 mm | 3.0 mm | 0.1 mm |
| Octahedron, Truncate 40, Spike 1.3, distorted, Smooth 20 | 2.8 mm | 3.4 mm | 1.3 mm |
| Octahedron, Truncate 15, Spike 1.1, distorted, Smooth 70 | 0.31 mm | 0.40 mm | 0.11 mm |
| Octahedron dual, Truncate 40, Spike 1.1, distorted, Smooth 50 | 1.47 mm | 1.71 mm | 1.58 mm |

No form stands further over its solid than it did (30,000 rays each). The
icosahedron's creases are those of 20.3 (3, 0, 0 and 0).

**Creases across the sweep.** Section 20 measured creases on the
icosahedron alone. A scan of a million steps over each of the sweep's 34
forms that have a cluster (Subdivide None), creases met and the worst jump
of the normal:

| Sweep state | Section 19 | Section 20 | Now |
|---|---|---|---|
| All 34 | 109, on 13 | 51, on 10 | 50, on 10 |
| 15: octahedron, Truncate 40, Spike 1.3, distorted, Smooth 20 | 13 (72°) | 11 (56°) | 9 (56°) |
| 23: sphere hull, Spike 1.3, distorted, Smooth 10 | 0 | 2 (9°) | 2 (9°) |
| 27: sphere hull, Truncate 20, Spike 1.3, Smooth 70 | 4 (39°) | 0 | 0 |
| 59: dodecahedron, Truncate 15, Spike 1.1, Smooth 20 | 2 (10°) | 0 | 0 |
| 86: random hull, Spike 1.7, Smooth 10 | 1 (23°) | 1 (56°) | 1 (56°) |
| 124: octahedron, Truncate 20, Spike 1.1, distorted, Smooth 10 | 15 (76°) | 5 (39°) | 5 (39°) |
| 165: octahedron, Truncate 15, Spike 1.1, distorted, Smooth 70 | 10 (71°) | 12 (71°) | 12 (71°) |
| 175: dodecahedron, Truncate 15, Spike 1.1, distorted, Smooth 40 | 11 (39°) | 0 | 0 |
| 210: cuboctahedron, Spike 1.1, distorted, Smooth 5 | 2 (3°) | 1 (9°) | 1 (9°) |
| 349: tetrahedron, Truncate 20, Spike 1.3, distorted, Smooth 20 | 1 (1°) | 3 (36°) | 3 (36°) |
| 354: cube, Truncate 40, Spike 1.3, Smooth 50 | 7 (2°) | 0 | 0 |
| 454: rhombic dodecahedron, Truncate 40, Spike 1.1, distorted, Smooth 100 | 13 (43°) | 6 (41°) | 6 (41°) |
| 520: octahedron dual, Truncate 40, Spike 1.1, distorted, Smooth 50 | 12 (66°) | 6 (43°) | 7 (43°) |
| 611: rhombic triacontahedron, Spike 1.1, distorted, Smooth 40 | 18 (35°) | 4 (22°) | 4 (22°) |

The other 20 have none in any of the three. So the clusters of section 20
halve the creases across the sweep: gone from 4 forms, fewer on 6, as
many on one with a wider jump (state 86), and more on 3 (states 23, 165
and 349). On 5 of the 34 the clusters do not blend, and none of those has
a crease either way. This section changes two counts by one or two.

**The sweep of 640:** the 4 states above change against section 20's
commit, sound both ways; against section 19's the totals are those of
20.3. **The scan of 17.3** is as in 20.3. **The 2,480 states of the
earlier sweeps:** 8 of the 46 that differed from section 19's commit
differ from section 20's too; all are sound or cross as in 20.3, and none
loses its form.

**The 350 states of 19.3,** against section 19's commit: 199 sound for
196 (200 with section 20), 36 cross for 36 (35), 6 cross in single
precision only for 7, 213 on a form for 208. The one that is worse than
with section 20: a distorted cuboctahedron with Spike 1.1 and a wall of
0.8 mm. Its form with blending clusters was refused there (the inner
skin came through the outer one by 0.32 mm) and it was built, sound,
with the form of section 19. Now the two skins are 0.23 mm apart at that
place, just over the 0.2 mm under which a form is refused, the form
stands, and one opening's walls cross in 43 places.

**Build time,** as in 20.3: the 43 sweep states that changed with
section 20 take 1.4% longer than with it (1.11 times at most), and 23%
longer than with section 19's commit, for 22%.

`npm test` passes (997), and acceptance passes on 153 STLs.

### 21.4 Decisions and their costs

- **The plane turns; it is not moved out or left out.** Both were built.
  Left out, the cone had nothing to hold it under that valley: on the
  distorted octahedron above it stood 3.5 mm higher than the form of
  section 19 in one place, and the icosahedron had a crease of 9° at
  Smooth 70. Moved out as far as cleared the balls, the cone stood 1.1
  mm proud of the solid over the neighbouring valley, with the same
  crease.
- **Half the way out.** With 0.7 of the way protected and the planes
  moved out, a cone stood 2.1 mm proud.
- **Tried and dropped:** testing a plane against the corners of the
  spike's inset cone, the true centres of the balls that round the tip.
  On a low spike those corners lie far outside the spike (hundreds of
  millimetres on the icosahedron at Smooth 40), and nearly every plane
  fails: the icosahedron had 13 to 15 creases again, up to 46°.
- **Cost:** one small hull more for each spike of a blending cluster.

### 21.5 Not done

- **A valley line that passes under the cone's upper half.** No plane
  through it clears the balls. On the triacontahedron of 21.1 (a radius
  of 12.8 mm on spikes 4 mm high) the cone still lies 0.8 mm under its
  faces near the tip, and the form 0.96 mm under the form of section 19.
  The cone would have to leave the blend beyond its corners by some
  means other than a plane.
- **Creases across the sweep** (21.3) are where two cones of a cluster
  cross and the cluster holds weight. A small change in one cone's
  height moves such a crossing into sight or out of it. A blend between
  two cones of a cluster wherever they cross, as wide as the angle
  between them allows, would take them out.

## 22. Fillets between the cones of a cluster

Status: implemented on top of section 21, 2026-11-26. Two cones of one
cluster that cross have a fillet between them, as wide as the angle they
cross at allows. The creases of 21.5 are gone: over the sweep's 34 forms
with a cluster no scan finds one (50 before by the form's own normals, 33
on the surface itself at a smaller sample). The 24 of those forms whose
cones cross nowhere it shows are as they were, to the last digit. A
valley between two spikes of one cluster fills deeper than it did
(22.3).

### 22.1 Why

The 50 creases of 21.3, each looked at for the parts that hold weight
either side: every one is two cones of one cluster changing places as
the higher. In 38 the cluster's weight lies with those two; in 12 another
part leads and the two share the rest. By what the two cones leave
through there, three kinds:

- **The ends of a valley between two spikes of the cluster.** The
  valley's own blend (section 19) is off round each end, and the valley
  is a crease there, up to 55°.
- **Two faces carried on under a third spike.** Each of two cones runs
  on under the spike both have a valley with, and the two cross under it,
  where the cluster still shares weight with that spike.
- **The planes that hold cones down.** A cone is held under each valley
  it has no part in by that valley's plane, moved in. Two such planes
  cross, or one crosses the other cone's face: up to 71°.

The form's own normals did not show them all. Read from the surface
itself (differences of its exits a hair either side, taken clear of the
place), the same 300,000 steps on each form meet 33 creases on 10 forms
where the form's normals meet 16 on 7.

### 22.2 How

In `blendedForm` and `spikedForms`, for clusters that blend. A cluster
with no blend, and a sharp inner skin, are as they were.

- **Rolled** (`rollOver`). The cones are made one surface as a ball
  rolled over them would leave them, to first order. With exits a and
  unit directions n along a ray, the result is the lowest point of the
  upper envelope of one bowl per cone, a + r·|n − p|² over p. Two cones
  that cross at an angle θ get a fillet 4r·sin²(θ/2) wide, with r a
  quarter of the blend's constant times the radius: about what a valley
  with that angle between its faces has (that is tan², a little more).
  Up to four cones are solved together.
- **Only cones that cross** (`crossLines`, `crossingIn`). Two cones that
  lie on one another over a ridge and bend apart cross nowhere, and the
  higher is their surface, exactly as before. Which pairs cross is read
  off their bodies: the lines along which a face of one meets a face of
  the other on the surface of both. A pair counts where, on such a line
  moved out as the rounding moves it, both cones are asked, the two forms
  stand within reach of each other at a degree or more, and the cluster
  holds weight. Every set of cones that all cross one another is rolled
  together, and the highest of those sets and the single cones is the
  surface.
- **A cone's direction is read across a short span** (`spanNormal`,
  `ROLL_SPAN`, a twentieth of the radius either side of the ray). The
  cone's own normal turns a corner where a flat meets a rounded strip,
  and a fillet whose width followed that creased there.
- **The fillet narrows to nothing across the rim of a cone's window**
  (as far in as the window starts outside the spike's corners, and half
  of what it was widened by). On the window's edge a cone makes the
  difference it made before, and the windows are found as before.
- **Sized for the ball that rounds the parts.** An inner skin whose parts
  are rounded with a smaller ball has narrower fillets, and a sharp one
  none (it keeps the valleys' own blends of section 19).
- **The form's normal** has the terms for how each cone's direction and
  width change across rays. It is within 0.7° of the surface's on the
  sweep's forms (30,000 rays each; 3.2° before, at a crease).
- **The check that a form does not stand proud of its solid** allows what
  rolling raised along each ray (`rolled`), not a width for the whole
  form.

### 22.3 Measured (Ø100)

**Creases, over the sweep's 34 forms with a cluster** (29 blend):

| | Section 21 | Now |
|---|---|---|
| By the form's own normals, a million steps each | 50, on 10 forms | 0 |
| On the surface itself, 300,000 steps each | 33, on 10 forms | 0 |
| Steps in the surface itself met by that scan | 0 | 0 |

Eight more forms outside the sweep (the distorted icosahedron of 17.5 at
Smooth 20 to 100, three regular truncated solids, one distorted
octahedron): 20 creases on 4 of them on the surface itself, none now.

**Where the surface moved.** 10 of the 34 forms have pairs that cross
(102 pairs); the other 24 are identical. On the ten:

- **Fillets:** up to 0.004 to 0.37 mm over the higher cone on nine, and
  1.43 mm on the distorted triacontahedron of 21.1. That one is a valley
  of 60° between two spikes of one cluster at a radius of 12.75 mm, and
  the form now stands 1.43 mm over the valley's line where it stood 0.27.
  (A ball of that radius leaves 1.97.)
- **Two strays gone.** On two distorted octahedra a cone stood proud of
  the plain solid far from its own spike, by 2.4 mm and by 0.8 mm (about
  75° from its axis, in a window of 108° and 97°). Those windows were
  widened for the valleys' own blends, which the rolled cones do not
  have.
- **Where a cone's window ends:** forms on which the surface steps there
  by over a micrometre go from 4 to 2. The two left were there before:
  19 µm on a truncated cube, and a pit on one distorted dodecahedron
  (22.5).

**A valley between two spikes of one cluster** (the icosahedron of 17.5
at Smooth 40): the fillet along its line is 0.524 mm deep on the widest,
for 0.578 with the valley's own blend. It now runs the whole valley, to
the corners' rounding.

**The sweep of 640:** 14 states differ from section 21's commit, all
sound both ways; 407 on a form both ways. **The 2,480 states of the
earlier sweeps:** 32 differ. 30 are sound both ways; one Through state
crosses in 44 places for 39; one (a distorted octahedron at Smooth 1 with
a scaled wall of 2.4 mm) is sound in double precision and has one
crossing pair in single.

**The 350 states of 19.3:** 203 sound for 199, 34 cross for 36, 4 cross
in single precision only for 6, 213 on a form both ways. The cuboctahedron
of 21.3 that crossed in 43 places is sound. Of the Through states that
crossed before, one crosses in 10 places for 2 (its form now holds at a
radius of 13.96 mm for 10.39), one in 5 for 4, one in 3 for 4 (13 for 8
in single precision), one in 28 for 33.

**Build time:** the 14 sweep states that changed take 6.1% longer (1.69
times at most); the others 1.1%.

`npm test` passes (1,000), and acceptance passes on 153 STLs.

### 22.4 Decisions and their costs

- **sin², not tan².** The bowls need distances between directions that
  hold for any number of cones at once, and the chord between two unit
  normals does. A fillet at a right angle is half as wide as a valley's
  blend there, at 60° three quarters, at 30° 0.93.
- **Tried: the cone's own normal as its direction.** 26 creases stayed of
  32 on the nine worst forms, up to 37°: new ones, where a flat of one
  cone meets its rounded strip inside a fillet.
- **Tried: every cone of a cluster rolled, crossing or not.** A cone that
  runs on a little under another at an angle raised the surface over it
  (the fillet is that of the two carried on as planes, and such planes do
  cross), and builds took 36% longer, three times on a regular
  dodecahedron with low spikes.
- **Tried: fillets of full width up to the window's edge,** with windows
  widened until a cone made no difference there. Cones that run on beside
  another of their cluster never do, the windows grew to where the cone
  strays, and the surface stepped where they ended: by up to 0.05 mm, and
  1.1 mm on one form.
- **Tried: the width not narrowed near the largest radius.** Steps of
  half a millimetre where windows end, and 56 creases on the nine forms.
- **Cost:** per pair of cones of a cluster whose windows meet, the lines
  their bodies cross in, once; four more exits per cone where two that
  cross stand within reach.

### 22.5 Not done

- **A pit where two windows leave a gap.** *Closed in section 23.* On
  one sweep state (a distorted dodecahedron, Truncate 15, Spike 1.1,
  Smooth 40) two cones of a cluster lie on one another, and each window
  ends where the other cone is taken to hold the surface. Between the
  two edges is a sliver under 0.05 mm wide where neither is asked, and
  the surface is the body, 3.7 mm lower. The windows are checked along
  408 directions and miss it. It came in with section 20.
- **The valley line under a cone's upper half** (21.5) is as it was.
- **To first order.** The fillet is that of the cones carried on as
  planes from the ray. Where a cone that crosses another also runs on
  under it, the surface rises over the two there too.
- **Pairs are judged at 17 places along each line.** A crossing that
  shows only between two of them stays a crease.

## 23. The corners of a cone's window

Status: implemented on top of section 22, 2026-11-26. A cone's window is
fitted by its corners too: the places where its edge crosses the edge of
another cone's window and the cone rests on that other cone. The pit of
22.5 is closed, and two smaller gaps of the same kind with it (19 µm and
14 µm). Those three are the only states of the sweeps' 3,470 whose
windows change.

### 23.1 Why

A cone is asked only inside its window, and the window is widened until
the cone holds no weight on its edge (section 17). Resting on another
cone of its cluster that is asked there counts as holding none: the two
are one surface.

Three spikes that ring a corner of the solid have cones that are one
surface over it (section 20), so each one's window ends on the other
two. That is sound along each edge and fails where two edges cross. Past
such a corner neither cone is asked, and where the third cone's window
stops short of it, none of the three is. The surface there is the
body's.

On sweep state 175 (a distorted dodecahedron, Truncate 15, Spike 1.1,
Smooth 40) the three edges pass one another 0.03 mm apart, and in the
triangle between them the surface dropped 3.7 mm. A window's edge was
checked along 408 directions, 0.4 mm apart there. A gap 0.03 mm across
falls between two of them.

### 23.2 How

- **A corner** of two windows is one of the two directions that lie on
  both edges. The step a cone would make there is reckoned as along its
  edge, with the other cone taken as not asked.
- **Only where the cone rests on that other cone.** A corner with a cone
  it does not rest on is one more place on the edge.
- **After the windows are fitted** each cone's corners are looked at. A
  cone that steps at one by over a micrometre more than along its edge
  (on a 100 mm shape) is fitted again from the size it has, by its
  corners too.
- **The wider window is taken** where it leaves half the step or less,
  and the cone steps no more along its edge than it did, or no more than
  counts as none (section 17). The first cone round a gap to widen
  closes it, and the others stay as they were.
- **No form is refused for a corner.** A step that no size closes was
  there before, and a form refused goes to the fillet pass. It is told
  in the form's own estimate of its steps (`windowStep`).

### 23.3 Measured (Ø100)

**Every corner of two windows**, on the outer and inner forms of the
sweeps' states (1.1 million corners): the surface a hair into each of
the four quarters the two edges make. Forms that step at a corner by
over a micrometre more than the form's own estimate:

| | Forms of cones | Section 22 | Now |
|---|---|---|---|
| Sweep of 640 | 620 | 3 | 0 |
| The 350 states of 19.3 | 317 | 10 | 8 |
| The 2,480 earlier states | 1,074 | 4 | 4 |

- **Closed:** the pit (3.7 mm, on the outer and the inner form), 19 µm
  on a regular truncated cube (Truncate 20, Spike 1.3, Smooth 10), and
  14 µm and 39 µm on the two forms of a distorted icosidodecahedron
  (Spike 1.05, Smooth 10).
- **Windows widened:** one by 3.1° on the dodecahedron, five by 3.7° on
  the cube, one by 3.3° on the icosidodecahedron.
- **Left:** ten are cones that hold weight at every size their window
  could have (section 17), where a corner is one more place on the edge.
  Two are the globes of 23.5.
- **Told, not closed:** on a distorted icosahedron of the 350 no wider
  window closes a corner. Its form's estimate rises from 0.46 mm to 0.53
  (the scan measures 0.55).

**The sweep of 640:** 3 states' meshes differ from section 22's commit,
all sound both ways; 407 on a form both ways.

- On the pit's shape no vertex moves by a nanometre: the mesh never
  sampled the pit.
- On a regular octahedron no window changes, and the mesh differs in
  its last digits only.
- On the truncated cube 4,807 of 15,446 vertices move, along the surface
  and by up to 0.18 mm. The form itself differs on 0.01% of directions,
  by 18 µm at most, and the mesh is sampled differently round the gaps
  that closed.

**The 350 states of 19.3:** one differs (the icosidodecahedron), sound
both ways; 203 sound, 34 cross and 4 cross in single precision only, as
before. **The 2,480 earlier states:** none differs.

**Build time:** 0.5% longer over 101 of the sweep's states (1.22 times
at most).

`npm test` passes (1,001), and acceptance passes on 153 STLs.

### 23.4 Decisions and their costs

- **Tried: every corner counted, whether the cone rests on the other
  cone or not.** A window widened on one more form (a truncated sphere
  of the 2,480) over a step the surface does not have: 28 µm reckoned at
  a corner where the scan measures under a thousandth of a micrometre.
  What holds a cone is reckoned low: each other part by what it would
  hold alone, where several together hold it higher.
- **Tried: a corner's step counted like a step along the edge.** The
  shaper then refused a form it had made before, on one of the 2,480
  states: a corner that no size closes.
- **Tried: a twentieth of a micrometre as the least step that counts.**
  Windows widened on two more forms, for steps too small for the scan to
  measure.
- **Cost:** per cone, two corners with each cone round it, once per form
  and again after any window widens.

### 23.5 Not done

- **More than 12 cones of a cluster within reach along one ray.**
  *Closed in section 24.* The rolling of section 22 takes the first 12
  and leaves the rest out, whichever they are. On a globe with Spike 1
  (288 flat faces, one cluster) a fillet between two cones then comes
  and goes as the number of cones asked passes 12, and the surface steps
  where a window ends: 23 µm at Smooth 1 and 5.5 µm at Smooth 5 on two
  of the 2,480 states. Found by the corner scan, and not looked for
  elsewhere on an edge.
- **Cones that hold weight at every size** (section 17) are as they
  were. On two distorted octahedra of the 350 the scan measures more
  than the form's own estimate: 138 µm for 28, and 57 µm for 23.
- **Dimpled forms** fit the windows of their ridge pieces by other code
  (section 9), without corners. *Closed in section 25.* The scan finds
  steps at corners on 24 dimpled forms of the 2,480 and on one of the
  sweep's: over 0.1 mm on twelve, and 0.64 mm at most (the dual of a
  distorted rhombicosidodecahedron, Spike 0.6, Smooth 40).

## 24. A cluster's cones rolled together, however many

Status: implemented on top of section 23, 2026-11-27. All the cones of a
cluster within reach of one another along a ray are rolled, however many
they are. The steps of 23.5 on globes are closed (up to 60 µm). Of the
sweeps' 3,470 states only two change, both such globes.

### 24.1 Why

The rolling of section 22 took 12 cones at most along a ray: the first 12
within reach of the highest, in the cones' order. (The sets of cones that
all cross one another were found by trying every subset of them, 4,096
for 12 cones.)

Round a pole of a globe with flat faces (Spike 1) every face that meets
there is within reach: as many as the globe has meridians, 24 as it
starts and up to 36. A cone left out came in where another's window
ended and the number asked fell to 12. The fillet it makes came and went
with it, and the surface stepped along that window's edge.

### 24.2 How

- **All the cones within reach are taken** (a cone whose exit lies within
  four widths of the highest).
- **The sets are found by search** (`wholeSets`: Bron and Kerbosch's,
  with a pivot), not by trying every subset. 36 cones that all cross are
  one set to roll, where there would be 2³⁶ subsets to try.
- **Of two sets as high as one another the first in the cones' order
  stands**, as it did. With 12 cones or fewer the result is what it was.

### 24.3 Measured (Ø100)

**Steps across a window's edge** on globes with Spike 1 (2,880 places
round every cone's window, outer form), in µm, before and now:

| Meridians | Smooth 1 | Smooth 5 | Smooth 10 | Smooth 20 |
|---|---|---|---|---|
| 13 | 17 → 0 | 0 | 0 | 0 |
| 16 | 22 → 0 | 0 | 0 | 0 |
| 24 | 23 → 0 | 17 → 0 | 0 | 0 |
| 30 | 23 → 0 | 60 → 0 | 0 | 0 |
| 36 | 23 → 0 | 54 → 0 | 37 → 0 | 0 |

- **Within reach on one ray:** as many cones as the globe has meridians
  (36 at most). The most sets rolled for one ray is 90.
- **The form itself**, along 40,000 rays on each of those globes' forms:
  it differs from section 23's on 63 rays at most (0.16%), by up to
  49 µm, and its normal by up to 20°. On the globe with 12 meridians and
  on twisted globes (2 cones within reach at most) no ray differs.

**Those 20 globes, four more with 12 meridians and 12 twisted globes:**
all 36 build sound and on a form both ways. Nine meshes differ, the nine
of the table that stepped.

**The sweeps:** no mesh of the sweep's 640 states differs from section
23's commit, and none of the 350 of 19.3. Of the 2,480 earlier states
two differ, the globes of 23.5 (24 meridians, Smooth 1 and Smooth 5):
sound both ways, and the corner scan of 23.3 finds no step on them now
(23 µm and 5.5 µm before). Three of the 3,470 states have more than 12
cones within reach along some ray (of 20,000 on each form): those two,
and one more globe whose cones do not cross there.

**Build time:** the same over 102 of the sweep's states (0.0%). The nine
globes that differ build in 13% less (0.76 to 1.03 times), and the other
globes in 3% less.

`npm test` passes (1,002), and acceptance passes on 153 STLs.

### 24.4 Not done

- **Cones that hold weight at every size** are as 23.5 leaves them.
  **Dimpled forms** are taken up in section 25.

## 25. Dimpled forms: pieces that lifted a pit's faces

Status: implemented on top of section 24, 2026-11-27. In a pit, a piece
of another pit is no longer a floor under the pit's own pieces, and a
piece's window is checked along 720 more directions, among the pieces
that are sure to be asked there. No dimpled form of the 2,480 states
steps along a window's edge now (28 of 385 did, by up to 0.24 mm on an
outer skin and 1.7 mm on an inner one).

### 25.1 Why

**What showed.** A low raised patch on a flat face of a pit, beside a
valley, that ends in a sharp step where the window of a ridge's piece
ends. Outside the window the surface was the plain face to four
decimals. Inside it stood above the face by the step.

**How often** (2,880 places round every piece's window, on the 320
dimpled states of the 2,480): 28 of 385 forms stepped by over 0.3 µm, on
21 states. 25 stepped by over 10 µm and 14 by over 0.1 mm.

- **Outer skins:** 0.24 mm at most (two distorted cuboctahedra, Spike
  0.25 and 0.3, Smooth 5).
- **Inner skins:** 1.73 mm at most (the dual of a distorted
  rhombicosidodecahedron, Spike 0.6, Smooth 40).
- **Regular solids:** only the rhombicosidodecahedron, and at every
  setting tried: 60 of its 120 pieces, by 50 µm at Smooth 1 (Spike 0.6)
  and 93 µm at Smooth 5 (Spike 0.3).

(23.5 counted 24 forms and 0.64 mm from the corners of windows alone.)

**Cause 1, the blend.** Along a ray through a pit only the pit's own
ridges have a blend width (9.2). Every other piece has none, and the
blend of 7.2 takes a part with no width for a floor: it holds whatever
weight the others leave. A floor that lies level with a face, or within
half a width under it, takes weight from the face's own piece, and the
two together stand above the face: by an eighth of the width where they
are level (49.99 µm for a width of 0.39992 mm; 97.3 µm for 0.778 mm).

A piece lies exactly level with a face of a pit it does not border where
that pit's own two faces bound it: what 9.2 falls back on where the one
plane through the corner would pass nearer the centre than the nearest
face. That is so for 120 of the 480 pairs of a piece and such a pit on
every rhombicosidodecahedron tried, not on irregular hulls only.

**Cause 2, the windows.** A window was widened until its piece held no
weight on the edge, looking along 48 directions round the axis and those
toward its pits and their corners. A piece holds weight on stretches
between them, most of them 1° to 5° long and one 0.4°, and a window
could end on one.

The piece was also put among the pieces that share a pit or a corner
with it, and no others. On an edge that ran through a pit further off
nothing held it down, and it widened for nothing, sometimes all the way
to another ring of pits (9.2).

### 25.2 How

- **A piece with no width that is not a ridge of the ray's pit stands
  apart** (`apart` on the field of `blendedForm`). The others blend as
  if it were not there, and it is the surface only where it stands above
  that blend. Level with a face it changes nothing.
- **A ridge of the ray's own pit with no width is still a floor.**
  Inside the cap of an irregular peak the pit's other ridges have none,
  and their faces meet the peak's pieces in a valley, which the peak's
  width rounds as it did.
- **A piece that stands apart is ruled out unasked** where one of its
  planes lies under the highest exit so far. It no longer sets the level
  the others are ruled out by.
- **A window ends where the surface is the same without the piece**, to
  5 nm on a 100 mm shape (`PIECE_STEP_MOST`). That is the step the piece
  would leave, not its weight: a piece with a width holds a little weight
  far past where it moves the surface.
- **720 more directions** round the edge are looked along, after the
  first ones (`PIECE_SPOKES_FINE`).
- **The piece is also put among the ridges of the ray's own pit** whose
  first window holds the ray. A window only ever widens, so those are
  asked there whatever windows they end with. Every ray through a pit
  lies in the first window of the ridge whose face it crosses.
- **The others are asked one at a time**, the one that last showed the
  piece changes nothing first. Along most rays that one shows it again
  and the rest are not asked.

### 25.3 Measured (Ø100)

**Steps across a window's edge**, forms that step by more than:

| | 0.3 µm | 10 µm | 0.1 mm | Most |
|---|---|---|---|---|
| Section 24, outer skins (243) | 13 | 12 | 6 | 0.24 mm |
| Section 24, inner skins (142) | 15 | 13 | 8 | 1.73 mm |
| Now, outer (244) | 0 | 0 | 0 | 0.01 µm |
| Now, inner (143) | 0 | 0 | 0 | 0.11 µm |

(The 0.11 µm is on one inner skin of a globe, and was there before.)

**At the corners of two windows** (the scan of 23.3, 460,000 corners):
18 forms stepped by over 0.1 µm, by 0.24 mm at most. Three do now, by
0.17 µm at most.

**Windows:** of 21,435 pieces on the 375 forms that keep their radius,
35 have a wider window (on 16 forms, by 3° at the median of each form's
most) and 906 a narrower one (on 69 forms). On 33 forms the pieces are
bounded by fewer planes (fewer rings of pits), and on none by more. A
ray is put to 5.65 pieces on average (5.77).

**The form itself**, along 40,000 rays on each form whose mesh is on it
and whose radius is the same:

- **Outer skins:** 23 of 209 differ by over a micrometre somewhere, on
  0.7% of rays at the median and 14% at most, by 0.1 mm at the median of
  each form's most and 1.2 mm at most.
- **Lower** on 16 of them and nowhere higher: the patches.
- **Higher somewhere** on 7, all distorted or random hulls. No window
  of theirs has to reach past the first ring of pits now, so their
  pieces are bounded by fewer faces (by 6,507 planes in place of 10,448
  on one), and a piece bounded by fewer faces stands higher in places.
- **Inner skins:** 23 of 125 differ, by 1.7 mm at most.
- **A piece that stands apart is the surface** (by over 10 µm) on none
  of the 213 outer skins whose mesh is on the form, and on two of the
  128 inner ones, along 4 rays of 40,000. So no valley that was rounded
  is a crease now.

**Smooth held further out.** A dimpled form that costs too much is held
at a smaller radius (9.2). With narrower windows four of the 320 states
are held later: at 85% in place of 70, at 70% in place of 40, and twice
at 55% in place of 40. None is held earlier.

**The sweep of 640:** 18 states' meshes differ from section 24's commit,
all dimpled and all sound both ways. In 16 no vertex moves by a
nanometre (the last digits differ), and one is sampled differently
(0.1% fewer triangles).

- **One loses its form** (406 on a form, 407 before): the dual of a
  truncated cuboctahedron, Spike 0.6, Smooth 70. Its form at the radius
  asked for cost too much before and was held at 85% of it, where it
  stood. It is affordable now, stands proud of the solid, and the shape
  goes to the fillet pass (25.5).
- **Along that shape's Smooth slider:** the same radius up to 55. At 60
  and 65 it has the radius asked for, where it was held at 51% and 55%.
  At 70 and 75 it has no form, where it was held at 60% and 53%. From
  80 it had none before either.

**The 350 states of 19.3:** none differs.

**The 2,480 earlier states:** 227 differ, all dimpled shapes (179 with
Tapered sides, 39 Straight, 9 Through). 222 are sound both ways, four
cross in single precision only both ways, and one that did is sound now
(it is one of the four held later). None gains or loses its form.

- **In 175 no vertex moves by a nanometre.**
- **Of the 218 not cut Through, 33 are sampled differently** (other
  vertices in number, six of them at another radius).
- **In 14 more a vertex moves by over a nanometre:** by under 2 µm in
  seven, and by over 0.1 mm in five. The most on many vertices is
  0.24 mm, on 8,672 of 254,644 of a rhombicosidodecahedron (the patches
  on its inner skin). The most of all is 1.3 mm, on 9 vertices of a
  distorted cuboctahedron: its form differs by under a micrometre, so
  they moved along it.

**Build time**, dimpled states that build the same triangles both ways:
6.5% longer over 89 (every third of the 320), 0.50 to 1.73 times per
state. The slowest are shapes whose form is fitted at several radii
before one stands: 207 ms to 358 ms. On the 20 states that stepped: 4.5%
longer, 0.81 to 1.25 times. Shapes that are not dimpled build as before
(no mesh of theirs differs).

`npm test` passes (1,005), and acceptance passes on 153 STLs.

### 25.4 Decisions and their costs

- **Tried: every piece with no width stands apart**, a ridge of the
  ray's own pit too. On 13 of 213 outer skins a face of the pit then met
  the pieces of an irregular peak in a crease, inside the peak's cap,
  where the peak's width had rounded the valley. Dropped.
- **Tried: 720 directions with every piece asked along each.** Builds
  took 1.53 times as long over the 20 states that stepped (1.11 to 2.54
  times). Asking one piece at a time brought that to 1.05.
- **Tried: fewer directions.** With 360, two inner skins of the 387
  still step (76 µm, on a stretch of the edge 0.4° long); with 180, five
  (0.37 mm).
- **Tried: the piece put among those that share a pit or a corner with
  it only**, as before. Three states were held at a smaller radius whose
  windows had not stepped: along the 720 directions more edges ran
  through pits where nothing held the piece down.
- **Tried: the weight a piece holds as what ends a window.** One state
  was held at a smaller radius for a step of 0.2 nm: a window reached
  past the first ring of pits for the last of its piece's weight.
- **Tried: the directions alone, with the floor as it was.** 13 of the
  40 forms looked at still stepped: a piece that lies level with a face
  holds weight however far its window goes.
- **Cost:** per piece, 720 more looks along its window's edge each time
  a form is fitted, most of them the piece's own exit and one other's
  (1.1 to 1.4 others a look on six states). That is the 6.5%.

### 25.5 Not done

- **Pieces that stand proud of the solid** are as they were (9.2): a
  pit none of whose faces can bound a piece. On 14 of 31 outer skins
  whose form is refused for it, such a piece is the surface somewhere.
- **A form that stands proud is not tried at a smaller radius.** It goes
  to the fillet pass at the Smooth asked for, where one that costs too
  much is held. One state of the sweep does that now (25.3).
  *Closed in section 26.*
- **A window is still checked on its edge only**, along 776 directions
  or so. A stretch shorter than half a degree can fall between two, and
  a piece that changes nothing on the edge and stands in the blend
  further out would not be found.

## 26. Dimpled forms: a smaller radius where the form stands proud

Status: implemented on top of section 25, 2026-11-27. A dimpled form that
stands proud of its solid once the shell is on it is asked for again at a
smaller radius, down the shares of 9.2, and the status line says where
Smooth is held. It is asked only where the form at the smallest share no
longer stands proud at the place where the larger one did. One state of
the 3,120 gets its form back (the one of 25.3). 51 stand proud at any
radius and keep the fillet pass.

### 26.1 Why

Section 25 left one state of the sweep on the fillet pass (25.3, 25.5):
the dual of a truncated cuboctahedron, Spike 0.6. Its form at the radius
asked for had become affordable, and stood proud. A form that costs too
much is held at a smaller radius (9.2). One that stands proud was not.

**How often a form is refused once the shell is on it** (the 640 states
of the sweep and the 2,480 earlier ones, as section 25 built them): 70
of 3,120.

- **52 are dimpled**, of 521 dimpled states. All 52 stand proud on the
  outer skin (none is refused for its inner skin). 49 at the radius
  asked for, three at one already held for its cost.
- **18 are spiked** (17 stand proud, one is refused for its inner skin
  and stands on the form whose clusters of spikes do not blend).

### 26.2 How

- **Where it stands proud.** The shaper's `apply` names the plain point
  over which the outer skin first stood proud.
- **Asked again.** `buildShell` asks for the form again under the share
  of the radius it had, with that point, and lays the shell out on what
  comes back. Each further refusal adds its point.
- **Down the shares.** The shaper goes down 85, 70, 55, 40 and 25% of
  the radius asked for and takes the first at which the form does not
  stand proud at any of the points. That costs the form and one ray a
  point, not a layout.
- **The smallest share first.** If the form at 25% still stands proud at
  one of the points, no share is tried and the shape keeps the fillet
  pass (26.4 says why).
- **The status line** reads "Smooth is held at about N% on this shape —
  past that its form would bulge out past the shape's own faces".
- **Through sides:** a setting the Through hold moves to (section 13)
  starts from its own whole radius again.

### 26.3 Measured (Ø100)

**Going down the shares with a whole layout each** (the first version):
4 of the 52 dimpled states get a form. 48 stand proud at every share
they are tried at, 45 of them at all six. The 50 that build either way
took 3.8 times as long (0.84 to 5.53 times, 2.3 s to 9.1 s on the
slowest).

**How far the form rises over the plain solid**, along the rays of the
outer skin's vertices, against what `apply` allows (three quarters of
the widest blend):

| | Radius | Rises | Allowed |
|---|---|---|---|
| Dimpled tetrahedron, Truncate 20, Spike 0.4 | 2.14 mm | 33.4 mm | 2.7 mm |
| | 0.54 mm | 35.9 mm | 2.8 mm |
| Dimpled cube, Truncate 15, Spike 0.5 | 0.79 mm | 18.3 mm | 3.2 mm |
| | 0.20 mm | 18.3 mm | 1.1 mm |
| Dimpled cube, Truncate 40, Spike 0.563 | 11.30 mm | 10.0 mm | 6.2 mm |
| | 7.91 mm | 10.9 mm | 10.5 mm |
| | 6.21 mm | 11.7 mm | 12.7 mm |
| | 3.11 mm | 13.2 mm | 9.4 mm |
| | 0.78 mm | 14.5 mm | 2.4 mm |
| The state of 25.3 | 16.64 mm | 3.1 mm | 0.2 mm |
| | 12.27 mm | 7.5 mm | 5.8 mm |
| | 10.43 mm | 5.9 mm | 7.9 mm |
| | 7.22 mm | 6.3 mm | 8.5 mm |
| | 3.86 mm | 7.3 mm | 9.9 mm |

- **The first two** rise by the same amount whatever the radius: a piece
  that nothing bounds (9.2).
- **The truncated cube** rises 10 to 14 mm at every radius too. What is
  allowed grows with the blends, which are widest at a middle radius, and
  between about 4.7 and 6.8 mm the form passes. It is a blob that stands
  11 mm out of the faces (26.5).
- **The state of 25.3** rises 6 to 7.5 mm at every radius from 3.9 to
  12.3 mm, and is refused where the blends narrow toward the cap (9.2).

**As built** (the smallest share first):

- **One of the 52 gets a form:** the state of 25.3, held at 85% of its
  radius (Smooth "about 60%"), as section 24 had it.
- **51 end as before** after one refusal: the fillet pass (47), the
  message that their Through sides would come out through a neighbour
  (2), a throw on the fillet pass (2, "directed edge used twice").
- **The three truncated cubes** that passed at a middle radius keep the
  fillet pass.
- **Along that state's Smooth slider:** the radius asked for up to 65.
  From 70 to 100 the form is held between 9.2 and 11.5 mm (55 to 67%),
  where section 25 built the fillet pass with 280,000 to 320,000
  triangles. It takes about 300 to 345 ms there (210 to 320 ms before).
- **Build time on the 50 refused states that build** (one run each):
  1.20 times (0.81 to 1.70 times), 282 ms to 346 ms at the median,
  0.47 s more at most.

**The sweep of 640:** one state differs, the one of 25.3: sound both
ways, 65,376 triangles on the form where the fillet pass had 277,920.
407 states are on a form (406).

**The 350 states of 19.3:** none differs.

**The 2,480 earlier states:** none differs, in mesh, messages or
metrics.

`npm test` passes (1,007), and acceptance passes on 153 STLs.

### 26.4 Decisions and their costs

- **Tried: a whole layout at every share.** 3.8 times the build time on
  refused shapes, for forms that 48 of 52 cannot have. Now a share costs
  the form and a ray.
- **Tried: every share in turn, with no look at the smallest first.**
  Three dimpled cubes (Truncate 40, Spike 0.563) were then held at 55
  and 85% of their radius, on forms that rise 11.4 to 11.7 mm over their
  faces where 12.0 to 12.7 mm is allowed. At 25% the same forms rise
  14 mm where 2.4 mm is allowed, so the smallest share finds them.
- **Not tried at a smaller radius: spiked forms.** With a whole layout
  at every share, 8 of the 18 refused spiked states would get a form.
  Whether those forms are sound was not looked at.
- **Cost:** a refused dimpled shape builds one more form, at a quarter
  of its radius (the 1.20 times above), and a held one a form for every
  share it passes over.

### 26.5 Not done

- **What a form may rise is loose.** *Tightened for dimpled forms in
  section 27.* `apply` allows three quarters of
  the widest blend. A blend adds at most half its width, and of 678
  forms that stand in the sweep and three of the earlier sets (264
  dimpled, 414 spiked, blends over 0.1 mm), 677 rise by no more than
  0.87 of that half. The one that rises further is the state of 25.3,
  by 1.13 of it held and 1.10 to 1.41 of it at every Smooth from 20 to
  65. The truncated cube above is built as its blob at Smooth 20 and 30
  (at 30 it rises 11.6 mm, 1.40 of the half, where 12.5 mm is allowed)
  and on the fillet pass at 10 and 40. It has done so since dimpled
  forms came in (section 9).
- **The held radius goes up and down along the slider**, between 9.2
  and 11.5 mm on the state of 25.3: the shares are of the radius asked
  for, as for a form held for its cost.
- **A form refused for its inner skin** is not asked for again (none of
  the 52).

## 27. Dimpled forms: how far out of the solid a form may rise

Status: implemented on top of section 26, 2026-11-27. A dimpled form may
rise over the plain solid by six tenths of its widest blend, where three
quarters were allowed. The truncated cube of 26.5 keeps the fillet pass
at every Smooth. Along the Smooth slider 15 of 3,822 builds change,
on 6 of 521 dimpled shapes, and none of the 3,470 states of the sets.
Spiked forms are as they were.

### 27.1 Why

26.5: a dimpled cube (Truncate 40, Spike 0.563) was built as a blob that
stands 11.6 mm out of its faces at Smooth 20 and 30, because `apply`
allowed a form three quarters of its widest blend over the plain solid.

**What a blend can add.** The blend of 7.2 lifts $n$ forms that stand
level by $\tfrac12\kappa\,(1 - 1/n)$: a quarter of the width where two
cross, and never the whole half. So a form whose pieces lie inside the
solid rises over it by less than half its widest blend, along every ray.

**What the pieces do** (the highest piece along each ray of the outer
skin, against the plain solid, before any blend):

- **On a sound form** no piece ends past the plain solid: by 4e-12 mm at
  most on 962 of 967 forms of the sets (316 dimpled, and 651 spiked ones
  without clusters).
- **On 53 of 2,335 dimpled forms along the slider** (27.3), on 11
  shapes, a piece ends 0.07 to 12.4 mm past it. Nothing lies between:
  no form has a piece out by between 1e-9 and 0.07 mm.
- **Where:** at the bottom of a pit, where its valleys meet, on the two
  forms looked at closely where it is more than a few vertices. That is
  the pit none of whose faces bounds the piece (9.2). The pit is
  shallower by as much.
- **How much of the skin:** 39% of the outer vertices on the truncated
  cube, 8% on the state of 25.3, 2% on a truncated rhombic
  dodecahedron, 17 vertices of 41,783 on a random hull.

The rise of such a form is its pieces' own. With next to no blend the
truncated cube rises 11.7 mm at Smooth 30 and the state of 25.3 rises
6.4 mm at Smooth 40, as they do with their blends. A dimpled icosahedron
and icosidodecahedron with next to no blend rise 0.000 mm.

### 27.2 How

`proudSlack`, which `apply` and the asking again of section 26 share,
allows a dimpled form six tenths of its widest blend (and a millionth of
its size): a fifth over what a blend can add. A spiked form keeps three
quarters, and what its clusters add.

### 27.3 Measured (Ø100)

**Along the Smooth slider:** the 521 dimpled shapes of the 3,120 states,
each at Smooth 10, 20, 30, 40, 55, 70, 85 and 100 (less the setting it
was swept at): 3,822 builds, 2,335 of them on a dimpled form before.

- **Sound forms** (2,244 with a blend over 0.01 mm) rise by 0.917 of
  half the widest blend at most: a globe whose pits have twelve faces
  ($1 - 1/12$). Pits of five faces come to 0.80.
- **32 forms on 9 shapes rise by more than the half.** All have a piece
  out of the solid. They fall in two groups:

| Shape | Rise, in halves of the widest blend | A piece stands out by |
|---|---|---|
| The state of 25.3 | 1.09 to 1.16 (six settings) | 5.6 to 7.3 mm |
| Rhombic dodecahedron, Truncate 40, Spike 0.6 | 1.07 to 1.15 (seven) | 5.7 to 7.4 mm |
| Distorted dodecahedron, Truncate 40, Spike 0.7 | 1.00 to 1.10 (three) | 7.7 mm |
| Distorted rhombic triacontahedron, Spike 0.7 | 1.01 (one) | 1.4 mm |
| Cube, Truncate 40, Spike 0.563 (three states) | 1.29 to 1.46 (ten) | 11.3 to 12.4 mm |
| Distorted cuboctahedron, Spike 0.5 | 1.41 (one) | 9.7 mm |
| The distorted dodecahedron again | 1.37 to 1.45 (three) | 7.7 mm |
| Distorted icosidodecahedron, Spike 0.7 | 1.38 (one) | 5.7 mm |

**With six tenths** (1.2 halves), against section 26:

- **15 builds change, on 6 shapes.** The other 3,807 end as before.
- **12 end on the fillet pass**, sound before and after: every form of
  the three cubes (ten builds), the distorted cuboctahedron's one, and
  the distorted dodecahedron's at Smooth 55.
- **Two are held at a smaller radius** (section 26): the distorted
  dodecahedron at Smooth 70 and 85, at 39% and 34% where its cost had
  held it at 49% and 47%.
- **One throws on the fillet pass**: the distorted icosidodecahedron at
  Smooth 20 ("directed edge used twice", as it does at Smooth 10
  already).
- **The first group keeps its forms:** the state of 25.3 and the
  truncated rhombic dodecahedron at every setting, as section 26 built
  them.
- **Build time of the 15:** 1.33 times at the median (the fillet pass has
  more triangles).

**The sets** (the 640, the 350 of 19.3 and the 2,480 earlier states):
none differs, in mesh, messages or metrics. The state of 25.3 keeps the
form section 26 holds it on.

`npm test` passes (1,008), and acceptance passes on 153 STLs.

### 27.4 Decisions and their costs

- **Tried: half the widest blend**, which is what a blend can add. All
  32 forms are refused: 29 builds end on the fillet pass, two are held at
  a smaller radius (section 26) and one throws. The state of 25.3 and
  the truncated rhombic dodecahedron lose their form at every setting.
  Their forms show nothing to the eye (pits a few millimetres shallow),
  and the fillet pass does worse on them: up to five times the
  triangles on the state of 25.3 (201,312 for 63,408 at Smooth 60), and
  on the rhombic dodecahedron a mesh that crosses itself at Smooth 70,
  85 and 100. So the limit sits between the two groups above. It is a
  measured figure, not a derived one.
- **Tried: the pieces themselves held to the plain solid** (no piece
  may end past it along a vertex's ray, to a millionth of the form's
  size). It tells a sound form from the others with nothing between, and
  it refuses all 53 forms of the 11 shapes at every setting. Dropped for
  the same reason: 38 more forms go, on 7 shapes, than with six tenths.
  A truncated rhombic dodecahedron (Spike 0.7, Smooth 100) is a ball
  with openings whose triangle pits are 1.7 mm shallow, and the fillet
  pass builds it with 383,040 triangles in place of 66,768.
- **Spiked forms keep their three quarters.** Their rise has what the
  clusters' fillets and the valleys' blends add in it, and none was
  looked at for this. (A cone ends past the plain solid on 15 of
  2,148 spiked forms without clusters along the slider, on 8 shapes: by
  over 1 mm on five, and by under 0.1 mm on five.)
- **Cost:** none on shapes whose builds do not change.

### 27.5 Not done

- **A piece out of the solid still passes** where the form rises by no
  more than 1.2 halves of its widest blend: on 7 shapes of 521, by up
  to 7.7 mm at the bottom of a pit.
- **Some shapes change pass along the slider**: a form at some settings
  and the fillet pass at others, as the blends widen and narrow about
  the same piece. The distorted dodecahedron above does, and the asking
  again of section 26 holds it at a smaller radius at two more.
- **The throw on the fillet pass** ("directed edge used twice") is as
  it was: two dimpled states of the 2,480, and now the distorted
  icosidodecahedron at Smooth 20 as well as 10.
