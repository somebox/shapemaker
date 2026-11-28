<!-- google/gemini-4-carbon | cost 0.075932 | usage {"prompt_tokens": 4746, "completion_tokens": 6644, "total_tokens": 11390, "cost": 0.075932, "is_byok": false, "prompt_tokens_details": {"cached_tokens": 0, "cache_write_tokens": 0, "audio_tokens": 0, "video_tokens": 0}, "cost_details": {"upstream_inference_cost": 0.075932, "upstream_inference_prompt_cost": 0.009492, "upstream_inference_completions_cost": 0.06644}, "completion_tokens_details": {"reasoning_tokens": 0, "image_tokens": 0, "audio_tokens": 0}} -->

## 1. Verdict

The proposed move toward unified controls (D1, D4, D5) and replacing the 4,900-line convex-decomposition machinery is right, though D2 (morphological wrap) will still leave $G^1$ creases and flat faces while breaking star-shapedness on steep spikes. Replacing D2 with a $C^\infty$ implicit/SDF blur (D3) or spherical heat-kernel diffusion is the right way to get genuinely organic surfaces on every topology with zero fallbacks. The single biggest risk is **assuming the target surface is radial ($r(d)$) and projecting a flat-built shell onto it**: deep dimples and steep spikes smoothed in 3D can develop overhangs along origin rays, and pure radial projection stretches steep struts and pinches Euclidean wall thickness below printable limits.

---

## 2. Recommendations, ranked

### 1. Replace `form.js` with a Band-Limited SDF + Separable 3D Gaussian Blur (or Log-Sum-Exp Implicit)
* **What to change:** Delete the convex piece decomposition (`form.js`) and compute the softened outer surface as the 0.5-isosurface of a 3D Gaussian-blurred occupancy/SDF grid (or directly via a smooth signed distance field evaluated on a narrow-band grid).
* **Why:** Morphological wrap (D2) still leaves flat face interiors ($C^0$ curvature discontinuities) and caps $r_1$ at the local feature thickness. A 3D Gaussian blur of the SDF/occupancy is $C^\infty$, turns tips into round bumps, rounds valleys smoothly, handles convex/spiked/dimpled/mixed/distorted identically, and never needs a fallback.
* **How:** Rasterize the exact polyhedral skeleton SDF onto a $128^3$ or $160^3$ `Float32Array` grid (accelerated by a BVH over skeleton triangles—typically 50–1,000 triangles, taking ~15 ms in JS/Wasm). Apply 3 passes of 1D separable box/Gaussian blur ($\sigma = \text{Soften} \times 0.25 R_{\text{bbox}}$) in ~10 ms. Extract or query trilinearly with cubic Hermite / Catmull-Rom interpolation for smooth normals. Sits right after `scale to mm`, before `shell`.
* **Addresses:** Problems 1, 2, 3, 4.
* **Risk / cost:** Very thin spikes ($\text{width} \ll \sigma$) lose volume and retreat under pure occupancy blur. Mitigation: blur the *signed distance field* rather than binary occupancy, and re-normalize by $|\nabla f|$ (one step of Eikonal redistancing) or shift the iso-level so overall bounding box max-extent is preserved (solves Problem 5).
* **Quick test:** In 80 lines of JS, evaluate the exact SDF of a mixed spiked/dimpled distorted solid on $128^3$, run a separable Gaussian filter, extract with Surface Nets or raymarch from origin, and check build time + normal smoothness.

### 2. Compute the Inner Skin as an Exact 3D SDF Offset, Not a Ray-Scaled Copy
* **What to change:** Define the inner surface as the $(-\text{Wall})$ iso-surface of the *redistanced* outer SDF, rather than scaling $r(d)$ or shrinking convex balls.
* **Why:** Along a steep spike face at angle $\theta$ to the origin ray, moving inward along the ray by $w$ gives a true Euclidean wall thickness of $w \cos\theta$, which violates minimum wall thickness on tall spikes ($\theta \to 75^\circ \implies 0.26w$). True 3D offsetting guarantees Wall $\ge w_{\min}$ everywhere and self-cleans inner cusps automatically.
* **How:** After computing the smoothed outer field $\Phi(x)$, run Fast Sweeping (4-pass Gauss-Seidel Eikonal solver on $128^3$, ~20 ms in Wasm/JS) so $|\nabla \Phi| = 1$. The outer skin is $\Phi = 0$; the inner skin is $\Phi = -w$. Where a spike tip is thinner than $2w$, $\Phi = -w$ naturally retreats out of the tip, making the spike tip solid and printable instead of self-intersecting!
* **Addresses:** Problems 2, 3, 5, plus printable wall guarantee.
* **Risk / cost:** Inner topology can disconnect if a neck is narrower than $2w$. Check connected components on the $128^3$ grid (`Phi <= -w`) and warn or clamp $w$ locally if >1 cavity forms.
* **Quick test:** Slice a high-spike smoothed solid in X-Y plane on a 2D $256^2$ grid, compare ray-offset vs Eikonal $-\text{Wall}$ offset, measure minimum Euclidean distance between zero-crossings.

### 3. Map the Flat-Laid Lattice via Closest-Point + Normal Extrusion (or Monotone-Clamped Radial Map) Instead of Pure Origin Rays
* **What to change:** Keep the 2D face-frame topology for openings, but map outer vertices onto $\Phi = 0$ via damped Newton steps along blended ray/surface normals, and place inner vertices at $p_{\text{in}} = p_{\text{out}} - w \cdot \hat{n}_{\text{smooth}}(p_{\text{out}})$ clamped against the $\Phi = -w$ medial sheet.
* **Why:** Preserves your fast, clean polygon-with-hole mesh topology without mesh booleans, while preventing ray grazing on steep spikes and avoiding multi-valued ray intersections if 3D smoothing ever creates slight overhangs.
* **How:** Subdivide the flat 2D face rings adaptively before mapping (edge length $\le 1.5\text{ mm}$). Advect outer vertices from the skeleton onto $\Phi = 0$ along the gradient $\nabla \Phi$ (or origin ray when $\hat{d}\cdot\nabla\Phi > 0.3$). Place inner vertices by marching inward along $-\nabla\Phi$ until reaching $\Phi = -w$ (stopping early if $|\nabla\Phi| < 0.2$ near the medial axis, clamping with smooth min so opposite inner walls never cross). Run 2 iterations of tangential Laplacian smoothing on vertices *constrained to $\Phi=0$ and $\Phi=-w$* to relax strut distortion.
* **Addresses:** Problems 3, 4, 8.
* **Risk / cost:** Extreme spikes that melt completely flat can still compress inner vertices; clamping to the medial sheet ($\Phi = -w$) keeps them valid, though degenerate zero-area triangles must be snapped/welded before float32 export.
* **Quick test:** Map a spiked icosahedron shell onto a blurred SDF using ray-projection vs gradient-projection; check triangle aspect ratios and self-intersections in `manifold-3d`.

### 4. Replace `edgeround.js` Corner Caps with Intrinsic Strut-Space Edge Rounding (or Dual-Contouring Lip Chamfers)
* **What to change:** Separate *macro shape softening* (Soften %) from *printable edge/lip rounding* (Lip Fillet %), and compute lip/strut fillets either in SDF space on the final shell or as intrinsic sweep profiles around each opening loop.
* **Why:** Variable-radius rolling-ball blends at $n$-valent polyhedral vertices with mixed convex/concave edges are notoriously brittle in CAD kernels (setback vertex blends fail when setback > half edge length). You already have `manifold-3d` and fast grid math—analytic corner sphere trimming (`edgeround.js`) is high-maintenance dead weight if Soften handles the skeleton ridges/valleys.
* **How:** Let Soften % smooth skeleton ridges and valleys globally (even Soften = 3–5% rounds all convex and concave skeleton edges proportionally if scaled locally, or uniformly). Change the second control to **Lip / Strut Round %** (0–100% of $\min(\frac{1}{2}\text{Wall}, \frac{1}{2}\text{Border width})$): apply a 2D circular/superelliptic cross-section profile around each opening's Tapered rim loop! Because an opening rim is a simple closed loop (valence-2 around the hole), sweeping a proportional roundover cross-section along the loop has **no multi-edge corners** at all.
* **Addresses:** Problems 3, 6, 7.
* **Risk / cost:** If a user wants sharp flat polyhedron faces, sharp openings, *and* variable-radius fillets on the outer polyhedral edges with Soften = 0%, lip-only rounding wouldn't round the outer polyhedral edges. If outer polyhedral fillets at Soften = 0% are strictly required, see Q4 for the implicit setback blend formula.
* **Quick test:** Prototype cross-sectional superellipse rim profiles on the bridge between outer and inner opening loops; verify zero corner special cases and 100% manifoldness.

### 5. Rescale Post-Soften Geometry to Preserve Bounding Radius (Exact Size Readout)
* **What to change:** Measure the bounding sphere or max XYZ box of the softened outer surface *before* building walls and openings, and uniformly scale $\Phi$ so the part matches the requested target mm size.
* **Why:** Both rolling-ball and Gaussian/Laplacian smoothing shrink convex hulls and pull in spikes. Rescaling the outer field $\Phi(x) \leftarrow s \cdot \Phi(x / s)$ before applying Wall (mm) and Opening Fillet (mm) ensures physical dimensions, wall thickness, and minimum 0.2 mm opening clearances are exact in final millimetres.
* **How:** Find $\max |p|$ over outer surface vertices (takes < 0.5 ms), compute $s = R_{\text{target}} / R_{\text{actual}}$, scale the SDF coordinate transform, *then* offset inward by `Wall` mm.
* **Addresses:** Problem 5.
* **Risk / cost:** Spikes melt faster than the body, so preserving max radius swells the central body slightly as Soften approaches 100% (at 100%, a 100 mm spiked star becomes a 100 mm sphere). This is visually intuitive and matches user expectations.
* **Quick test:** Animate Soften 0 $\to$ 100% with max-extent normalization vs volume normalization; check visual stability in `three.js`.

### 6. Float32 Snap-Rounding & Self-Intersection Sanitizer via `manifold-3d`
* **What to change:** Quantize vertex coordinates to the float32 grid *before* final validation, and pass `Through`-mode or high-distortion meshes through `manifold-3d` (which you already ship!).
* **Why:** Double-precision valid meshes can develop zero-area slivers or micro-intersections when cast to `Float32Array` for binary STL export, especially along heavily curved inner spike valleys.
* **How:** Round all coordinates to integer multiples of $2^{-14}\text{ mm} \approx 6.1 \times 10^{-5}\text{ mm}$ (exact in IEEE 754 float32 for coordinates up to $\pm 1024\text{ mm}$, since float32 has 24 mantissa bits $\implies 2^{10} \times 2^{-14}$ is bit-exact!). Merge coincident vertices, drop degenerate faces, and run `new Manifold(meshGL)` in debug/Through mode or when min jacobian $< 0.05$.
* **Addresses:** Watertightness and float32 self-intersection requirements.
* **Risk / cost:** Running full `Manifold` boolean self-union on a 100k-triangle mesh takes ~80–200 ms in Wasm; skip the boolean when local edge/dihedral checks pass, using exact power-of-two float32 quantization always (< 2 ms).
* **Quick test:** Quantize 3,470 sweep outputs to $2^{-14}\text{ mm}$, export binary float32 STL, reload and check self-intersections.

---

## 3. Answers to Questions Q1–Q9

* **Q1 Architecture:** **Build the smooth outer/inner implicit surfaces first, lay out the 2D lattice topology on the skeleton, and advect/map the lattice onto the implicit surfaces.**
  * *Pure ray-projection of a flat shell* loses Euclidean wall thickness on steep spikes and breaks if smoothing ever creates non-star-shaped overhangs.
  * *Pure 3D surface-first + 3D boolean cutters* (like `Through` everywhere) loses clean quad-strip rims, rounded opening lips, and sub-500 ms speed on 200-face globes.
  * *Hybrid (Implicit field + parametric lattice projection)* gives you exact 3D wall thickness, $C^\infty$ organic shapes, clean loop topology for lip rounding, and < 250 ms rebuilds.

* **Q2 Operator for "Soften":** **3D SDF Gaussian Blur + 4-pass Eikonal Redistancing** (primary choice), or **Spherical Heat-Kernel Diffusion on $r(d)$** if you want zero volumetric grids.
  * *Why not morphological wrap (D2)?* Opening + closing still leaves flat planes on faces, sharp curvature jumps ($G^1$, not $G^2$) where balls meet planes, and shrinks thin spikes to zero when $r_1$ exceeds spike half-width (causing disconnected islands!).
  * *Why not Catmull-Clark/Loop on the skeleton?* Polyhedral skeletons after `truncate` and `dual` have arbitrary polygon faces ($n$-gons) and extraordinary vertices of valence 3 to 20, causing pinched ripples ("extraordinary vertex artifacts") and shrinking proportional to face size rather than physical mm.
  * *Why SDF Blur?* Topology-agnostic, handles convex, spiked, dimpled, and mixed identically, isotropic in physical mm, $C^\infty$ smooth, tends cleanly to a sphere. (If memory/speed on Draft needs to be < 30 ms, **Spherical Harmonics / Heat Kernel $\exp(-t \Delta_{S^2}) r(d)$** on an octahedral $256\times 256$ sphere map is an ultra-fast fallback-free runner-up, though it blurs angularly rather than Euclideanly, softening tips faster than deep narrow pits.)

* **Q3 Browser compute in ~500 ms:** **Sampled narrow-band / coarse-to-fine 3D SDF in JS or C/Rust Wasm.**
  * *Grid:* $128^3$ float32 = 8 MB RAM (`Float32Array(2097152)`). At 100 mm part size with 10% padding, voxel pitch $h \approx 0.86\text{ mm}$.
  * *Error control:* Because a blurred SDF is band-limited ($\sigma \ge 1.5h$), **tricubic (Catmull-Rom) interpolation** of $\Phi$ and $\nabla\Phi$ achieves $< 0.005\text{ mm}$ sub-voxel surface accuracy on a $128^3$ grid! (For tiny Soften < 2% where $\sigma < 1.5h$, blend linearly between exact skeleton positions $p_{\text{skel}}$ and smoothed positions $p_{\text{sdf}}$ so $0\%$ is bit-exact sharp.)
  * *Timing budget:* BVH build (< 2 ms) + coarse $32^3$ sign/distance init + exact distance near surface + Fast Sweeping ($128^3$, ~35 ms in Wasm, ~90 ms in typed-array JS) + 3-axis 1D Gaussian blur (~15 ms) + Fast Sweeping redistance (~35 ms) + parametric shell projection & adaptive subdivision (~40 ms) = **~130–200 ms total**.
  * *Watertightness:* Guaranteed by construction because the projected shell shares exact topological edge indices from the watertight polyhedral face-loop graph; prevent self-intersection by clamping inner skin projection to $\Phi \le -\min(w, \Phi_{\text{medial}} - \epsilon)$ and testing triangle orientation flips.

* **Q4 Proportional fillets:**
  * *Size measure:* Measure per **face** first: $s(F) = \text{inradius}(F) \cdot (1 - \text{openingRatio}(F))$, i.e., actual physical strut width on face $F$ (or plain polygon inradius if closed). Then for edge $e = (F_i, F_j)$, set $r_e = f \cdot \min(s(F_i), s(F_j)) \cdot \tan(\omega_e / 2)$, where $\omega_e \in (0, \pi)$ is the interior dihedral angle across $e$ (for concave valleys, use exterior dihedral angle). That $\tan(\omega_e/2)$ factor guarantees the tangent strip setback $r_e \cot(\omega_e/2) = f \cdot \min(s(F_i), s(F_j))$ never overruns the strut!
  * *Unequal radii & concave edges at corners:* Do **not** trim cylinders and stitch spherical patches analytically. Instead, evaluate **local implicit vertex/edge blends** along each skeleton face ring: within each convex/concave wedge, replace `edgeround.js` with an R-function / Ricci smooth min-max over face half-spaces weighted by per-edge $r_e(x)$ interpolated smoothly along edges (Blinn/Rockwood superelliptic blend, $d_{\text{smooth}} = -\bar{r}(x) \ln \sum \exp(-d_i / \bar{r}(x))$ locally per cluster), *or* unify skeleton edge rounding into low-$\sigma$ local SDF filtering weighted by local feature size $s(x)$! Even simpler: as noted in Rec 4, restrict explicit filleting to the **2D cross-section of each strut loop** (swept tube/chamfer around each face's opening border), which naturally scales with strut width and has zero vertex-blend corners when combined with slight Soften.

* **Q5 Inner skin & minimum wall:**
  * Drop `Scaled` as the default; make **3D SDF Offset ($\Phi_{\text{in}} = \Phi_{\text{out}} - w$)** the primary mode (`Even`).
  * Why: Radial scaling (`Scaled`) thins steep spike walls by $\cos\theta$.
  * Guaranteeing minimum wall: When redistanced ($|\nabla\Phi| = 1$), the exact Euclidean distance from any point on $\Phi = 0$ to $\Phi = -w$ is $\ge w$ everywhere (equality on smooth sheets; strictly $> w$ at convex outer tips where inner cusps annihilate). If an inner opening loop maps into a region where $\Phi_{\text{max\_depth}} > -w$ (a solid spike tip thinner than $2w$), automatically close/collapse that face's inner hole into a blind dimple or shrink the opening until its ring sits where $\Phi \le -w$ (or warn and auto-clamp Border).

* **Q6 Openings on a warped surface:**
  * *Keeping struts/openings printable:* Define opening inset in **geodesic / arc-length mm (or fraction of post-soften projected face area)** rather than pre-soften flat coordinates! Concretely: project the skeleton face vertices $V_F$ onto $\Phi = 0$ *first*, fit a best-fit tangent frame (or discrete harmonic parameterization) to the projected boundary loop, check the projected polygon's 2D inradius $r_F'$, and compute the opening loop there. If $2 r_F' \cdot (1 - \text{Border}) < 0.2\text{ mm}$, smoothly omit that opening (solid face) rather than failing.
  * *Sides:*
    * **Normal (replaces Tapered):** Rim connects outer loop to inner loop along $-\nabla\Phi$ (perpendicular to the organic surface—looks much cleaner than origin rays on off-center spikes!).
    * **Straight:** Keep! Extrude opening loop inward parallel to the face's mean outer normal $\bar{n}_F$, intersected against $\Phi = -w$.
    * **Through:** Keep via `manifold-3d` boolean difference of prism cutters from the closed hollow shell ($\Phi \in [-w, 0]$ extracted via Surface Nets / Dual Contouring!), with **zero "hold Smooth back" logic**. Let holes merge organically if they cross—`manifold-3d` handles overlapping prism cutters cleanly!

* **Q7 Order of operations:**
  ```text
  base points -> jitter -> hull -> dual -> truncate -> spike -> subdivide
    -> scale to rough mm
    -> [1. Build 3D SDF of skeleton & Soften (blur + redistance)]
    -> [2. Rescale SDF so outer surface matches exact target mm]
    -> [3. Offset SDF inward by Wall mm for inner skin]
    -> [4. Project face frames onto outer/inner skins & lay out Openings]
    -> [5. Build Strut/Lip Roundovers on opening rims]
    -> [6. Quantize to float32 grid & orient/export]
  ```
  *Crucial change vs today:* **Subdivide** must behave cleanly: flat subdivision shouldn't change the macro shape, which SDF Soften automatically guarantees (since coplanar split faces produce the exact same polyhedral SDF!), while giving finer openings per parent face. Softening **must** act on the skeleton's solid volume *before* openings and walls are built.

* **Q8 Controls & migration:**
  Keep controls orthogonal, on appropriate tabs, with zero hidden holds:
  1. **Soften** (Shape tab, `0 to 100 %`, default `0 %`): Controls $\sigma$ of the 3D SDF blur ($\sigma = (\text{Soften}/100)^2 \times 0.35 R_{\text{part}}$, quadratic curve so 0–30% gives subtle edge/valley softening and 100% approaches an organic blob/sphere).
  2. **Lip Round** (or **Fillet**, Build tab, `0 to 100 %`, default `0 %`): Rounds the cross-section of struts / opening rims proportionally to $\min(\frac{1}{2}\text{Wall}, \frac{1}{2}\text{StrutWidth})$. Never eats small struts; never overlaps with Soften.
  3. **Wall** (Build tab, `0.4 to 20 mm`): Exact 3D minimum wall thickness.
  4. **Sides** (Build tab: `Normal` [was Tapered], `Straight`, `Through`). Drop `Inner wall: Even/Scaled` from UI (always true 3D Even offset, except keep legacy `Scaled` hidden for URL v1 back-compat if needed, or migrate).
  * **URL Hash Migration (version bump `v=2`):**
    * Keep old parser reading `smooth` and `rounding`. If no `v=2` flag: map `Soften % = clamp(100 * sqrt((smooth/100 * r_in + rounding) / (0.35 * R_part)), 0, 100)` and `Lip Round % = clamp(rounding / (0.5 * wall) * 100, 0, 100)`. (Or if deterministic byte-for-byte reproduction of old URLs is only required for *same code version*, bump schema version; if old links only need to open cleanly into printable lookalike shapes, this formula maps both controls smoothly.)

* **Q9 First experiments & metrics:**
  1. **Exp 1 (Day 1–2): 3D SDF Blur + Eikonal Offset prototype** on 10 torture shapes (lopsided cuboctahedron, deep dimpled star, high-aspect spike, mixed spiked-dimpled, globe-200). *Kill criterion:* $> 300\text{ ms}$ at $128^3$ in JS/Wasm, or ripples $> 0.02\text{ mm}$ on flat faces at low Soften.
  2. **Exp 2 (Day 3–4): Post-soften lattice projection vs Dual-Contoured boolean openings.** Project skeleton face loops onto $\Phi=0$ and $\Phi=-w$ along $-\nabla\Phi$. *Metrics:* Min Euclidean wall thickness (must be $\ge 0.98 \times \text{Wall}$), min triangle angle ($> 5^\circ$), zero self-intersections after float32 quantization, opening stretch ratio.
  3. **Exp 3 (Day 5): Cross-sectional strut/lip rounding.** Sweep rounded rim profiles between $\Phi=0$ and $\Phi=-w$ opening loops. *Metrics:* Max dihedral angle between adjacent triangles across lip/face seam ($< 15^\circ$ at Normal quality), zero failures across all 3,470 sweep designs.

---

## 4. Critique of Your Section 8 Plan

1. **Change Phase 0's plug-in interface immediately:** `"radius and normal for each direction"` hard-bakes the **star-shaped origin-ray assumption** into your test harness! A smoothed deep pit near a grazing angle or a true 3D inner wall offset is *not* well-parameterized by origin rays $r(d)$. Change the plug-in signature to an **implicit field query**: `sampleSurface(p) -> { signedDistOuter, signedDistInner, grad }` plus `projectSkeletonPoint(p, skin)`. Any radial function $r(d)$ trivially implements this, while 3D SDFs aren't crippled by ray grazing.
2. **Drop Experiment B (D2: Morphological Wrap) or time-box it to a 2-hour 2D slice test:** A 2D slice of opening+closing on a spiked/dimpled star will immediately show you two fatal flaws: (a) flat facets remain everywhere so it still looks mechanical, not organic (fails Problem 1), and (b) when $r_1$ exceeds half the width of *one* narrow spike on a distorted shape, the eroded core vanishes locally, either severing the spike into a floating island or forcing the exact same radius cap you hate today (fails Problem 2). Don't spend days building a 3D wrap engine.
3. **Merge D1 (Proportional Fillets) with Opening Rim Profiles, after D3 (Blur) works:** Once 3D SDF Soften works at small radii (2–10%), test whether users even *need* sharp-face variable-radius polyhedral rolling-ball edge fillets (`edgeround.js`), or whether **Soften % (macro body)** + **Strut/Lip Round % (cross-section of struts)** covers 100% of aesthetic and functional needs with 1/10th the code. Run Phase 3's control check *before* investing weeks into variable-radius polyhedral corner patches.

---

## 5. References

* **Fast 3D Distance Transforms & Eikonal Solvers:**
  * Zhao, H. (2005), *"A fast sweeping method for Eikonal equations"*, Mathematics of Computation — 8 alternating-direction Gauss-Seidel passes over a 3D array; ~60 lines of JS/C, $O(N^3)$, unconditionally stable for redistancing blurred SDFs.
  * Felzenszwalb, P. & Huttenlocher, D. (2012), *"Distance Transforms of Sampled Functions"*, Theory of Computing — exact separable $O(N^3)$ squared Euclidean distance transform in 3 passes of 1D lower-envelope parabolas (if rasterizing binary occupancy first; `edt` npm package implements this in fast JS).
* **Smooth Implicit Blending & Variable Fillets:**
  * Quilez, I., *"Smooth Minimum (smin)"* articles — polynomial cubic/quartic smooth-min with exact blend radius control (note: simpler than water-filling $\tau$, though water-filling is a valid multi-way generalization; 3D SDF convolution avoids decomposition altogether).
  * Rvachev, V. L. / Pasko, A. et al. (1995), *"Function Representation in Geometric Modeling"* (R-functions) and Ricci, A. (1973), *"A constructive geometry for computer graphics"* — constructive implicit blends without creases.
* **Isosurface Extraction & Mesh Sanitization (JS / Wasm):**
  * **Surface Nets** — Gibson, S. (1998), *"Using Distance Maps for Accurate Surface Representation in Sampled Volumes"*; Mikola Lysenko's `isosurface` (JS) reference implementation. Dual to Marching Cubes, places vertices smoothly inside cells, ideal if you use `manifold-3d` for `Through` mode.
  * **`manifold-3d`** (Emmett Lalish, Wasm, already in your stack) — guaranteed manifold mesh booleans and `Manifold.ofMesh` topological validation.
  * **`three-mesh-bvh`** (Garrett Johnson, plain JS ES module) — fast BVH over `three.js` geometries with `closestPointToPoint` for sub-20 ms exact triangle-mesh SDF evaluation in JS if you prefer not to write a custom BVH. *(Verify bundle-free ES module import path for your zero-build setup, or write a 120-line flat AABB tree over skeleton triangles directly.)*
* **Spherical Diffusion (if testing 2D-on-$S^2$ radial blur):**
  * Kazhdan, M. et al. — Spherical Harmonics / Heat Kernel smoothing on $S^2$; or discrete cotangent-Laplacian backward-Euler step $(I - t M^{-1} L) r_{\text{next}} = r_0$ on a subdivided icosphere (~40k vertices, solvable in ~15 ms via 15 iterations of Conjugate Gradient in plain JS).
