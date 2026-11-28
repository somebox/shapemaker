<!-- z-ai/glm-5.3 | cost 0.0516794136 | usage {"prompt_tokens": 4664, "completion_tokens": 36681, "total_tokens": 41345, "cost": 0.0516794136, "is_byok": false, "prompt_tokens_details": {"cached_tokens": 0, "cache_write_tokens": 0, "audio_tokens": 0, "video_tokens": 0}, "cost_details": {"upstream_inference_cost": 0.0516794136, "upstream_inference_prompt_cost": 0.0003260136, "upstream_inference_completions_cost": 0.0513534}, "completion_tokens_details": {"reasoning_tokens": 30328, "image_tokens": 0, "audio_tokens": 0}} -->

# Review: softening and rounding in ShapeMaker

## 1. Verdict

D2 and D3 point at the right operators but at the wrong stage of the pipeline: softening must become an operator on the skeleton's radial field *before* any shell layout, with blur for the organic look and "wrap" reduced to opening-per-convex-piece plus closed-form rolling-ball fillets on concave edges (D1 folded in as the radius rule). Keep the "lay out flat, then map along rays" architecture — it is not a workaround, it is the proof: a shell whose every point is identified by (direction, depth along the ray) cannot self-intersect, and stays watertight by index-sharing. The single biggest risk is computing morphological closing as a set operation or along rays — closing is *not* a per-ray operator, and attempting it exactly on non-convex unions will rebuild today's blend zoo; compute it only as per-edge fillet sweeps, which are closed form.

## 2. Recommendations, ranked

**R1 — Make the radial field the substrate; soften the skeleton, not the shell.**
*What:* new module `field.js`: exact piecewise `t(d)` (per face `h_f/(d·n_f)` with the ray-exit rule), operators consume `t`, shell maps (direction, depth) → radius. *Why:* two surface points coincide ⇒ same unit direction ⇒ same depth interval ⇒ same patch point: non-self-intersection becomes a theorem, not a check; openings are disjoint domain regions; wall and border can be measured in final mm. *How:* Float64Array over a fixed icosahedral grid; replace the "move vertices onto the form" stage; delete the fillet-pass fallback. *Addresses:* 1, 3, 4, 5. *Risk:* large deletion from `form.js`; opening semantics must be re-derived (R4). *Test:* 10-shape bench asserting `t_in > 0`, openings disjoint in domain, sag < 0.01 mm, and byte-identical output at Soften 0 / Fillet 0.

**R2 — Soften = angular blur of ln t (D3 on the field, never on a mesh).**
*What/How:* heat-kernel/Gaussian convolution on S², σ(s) = s·0.35 rad; icosahedral levels L6/L7/L8 (41k/164k/655k directions); 4 iterations of a precomputed 12–16-tap stencil (Int32Array tap indices + Float64Array geodesic weights — isotropic and deterministic). Blur ln t for scale invariance across part sizes. *Why:* Gaussian blur domes every flat interior, rounds tips, smooths valleys — no per-shape-class branches. *Addresses:* 1, 4. *Risk:* tips lose height ~O(σ·t); offer Keep-size (R6). *Test:* max dihedral fold over random triangle pairs < 15° at Soften ≥ 25%; record tip-loss % and valley-fill %.

**R3 — Fillet = wrap with proportional radii (D2+D1 merged).**
*What:* opening per convex piece (existing code, radius per piece ∝ piece inradius) **plus** closing as closed-form fillets: along each concave edge, ball centres on the bisector at distance r/sin(ψ/2), r varying linearly → a cone; corner ball r_v = min over incident edges. `r_e = f·min(inradius of the adjacent face at e, |e|, 0.7·clearance(e → opening outline))`, clamped by your κ = 2r·tan²(ψ/2). Smooth-max only in tiny corner windows. *Why:* closing of a polyhedron = faces ∪ edge-ball sweeps ∪ corner balls — all closed form; proportional radii kill the "one near face caps R for everything" failure (problem 2). *Addresses:* 2, 3, 6. *Risk:* variable-radius corners are fiddly; one radius per vertex tames it. *Test:* spiked, dimpled, mixed at f = 15/30/50 %: Hausdorff ≤ 0.1 mm vs offline 256³ grid-morphology ground truth (Node), < 50 ms.

**R4 — Lay out openings in final millimetres; drop Straight and Through.**
*What:* map each face outline through the field once, measure the mapped patch, rescale the domain layout by 1/|J| per face (one Newton step); floor kept openings at ≥ 0.25 mm, else close them. *Why:* mm borders laid out on flat faces are wrong after doming; Straight walls and prism cutters are not radial, so they break the R1 proof, and Through puts booleans in the slider path. *Addresses:* 8 (and printability). *Test:* subdivided geodesic at Soften 100: min opening, stretch ≤ 4.

**R5 — One wall law; delete Even/Scaled.**
*How:* `t_in(d) = t_out(d) − w·√(1 + |∇_S t_out|²/t_out²)` — the exact inward normal offset of a radial graph (check: on a plane it yields the inset plane). Scaled fails on spikes (wall ∝ radius, thin at tips); naive radial `t − w` undercuts on slopes (wall = w·cos α). *Guard:* where bump curvature radius < w the offset folds and the wall thins — sampled distance check ≥ w − 0.05 mm, else raise σ or warn. *Addresses:* 7, printability. *Test:* sampled min wall over 20 designs × settings.

**R6 — Sizes and old links read from the new field.**
*What:* readouts, slider limits, scale-to-mm *after* softening; "Keep size" rescales t so max radius matches the plain skeleton (default off, matching today's shrink behaviour). Map old links: Smooth % → Soften % one-to-one; Rounding r mm → Fillet % = 100·r / median(size(e)), clamped to [0, 60]; its lip radius → an opening-fillet %. *Addresses:* 5, 7. *Test:* replay the 3,470-design sweep; assert no NaNs and stable hashes.

**R7 — Performance plan: no voxels, no booleans in the rebuild path.**
*How:* field evaluation via an octahedral direction-bucket index (≈ 8 faces per direction), 30 ms; blur 20 ms; fillets 40 ms; shell + rings 150 ms; export 50 ms — plain JS typed arrays suffice; WASM only if rings dominate. Quality = grid level only. *Why sampled SDF/voxel softening fails: 0.2 mm openings on a 100 mm part need ~512³ ≈ 0.5 GB and seconds. *Addresses:* the 0.5 s budget. *Test:* time the heaviest design (subdivided geodesic).

## 3. Questions

**Q1 Architecture.** Keep it. Build-first (implicit/SDF/remesh-then-cut) loses per-face lattice semantics, the exact-wall construction, determinism, and the time budget — and buys nothing, since your skeletons are star-shaped and stay so under field operators. What you lose by staying: no overhangs w.r.t. the origin, ever; mm semantics distort where |∇_S ln t| is large (fix by R4, and cap σ); openings can never be arbitrary 3D features.

**Q2 Operator.** Blur of the radial field for Soften; wrap (opening + closed-form closing fillets) for Fillet. Reject: Laplacian/Taubin on a remesh (shrinkage, no size control, needs a dense mesh you don't have); Catmull-Clark/Loop on the skeleton (changes face count and topology, ignores walls); SDF-grid blur (resolution); spherical harmonics (ringing, cost). R-function smooth-max: keep, but only in corner windows.

**Q3 Browser, 0.5 s.** Exact piecewise evaluation, sampled only where the operator needs neighbourhoods. Fixed icosahedral grid → deterministic vertex order → same bytes. Level from the sag bound R(1 − cos Δθ) < 0.005 mm: L6 (≈1° edges) already gives 0.001 mm sag at 60 mm radius. Watertight by shared indices (unchanged); non-self-intersecting by the R1 theorem plus `t_in > 0`; float32 rounding at 50 mm is ~6×10⁻⁶ mm against ≥ 0.2 mm features — safe, but keep the float32 checker in CI.

**Q4 Proportional fillets.** size(e) = min(face inradius, edge length, clearance to the opening outline); r_e = f·size(e). Corners with unequal radii: vertex ball of radius min over incident edges, incident edges taper to it as cones (ball centre on the bisector, radius proportional to distance to the planes — exactly a cone, tangent to both faces by construction). Junctions blended by smooth-max in windows ≤ 0.2·r_v.

**Q5 Inner skin.** Normal offset via the R5 formula — not scale (thin at tips), not plain radial (undercuts on slopes). Minimum wall = w by construction except at medial folds; detect by sampled minimum distance, not by construction.

**Q6 Openings.** Yes to D4, with metric-corrected layout (R4) and per-face size floors. Drop Straight (non-radial, meaningless on domed faces) and Through. If SLS powder-escape is ever a concern, cut one cached drain hole at export with manifold, outside the slider path.

**Q7 Order.** …spike → subdivide → **Fillet (wrap)** → **Soften (blur)** → Keep size → scale to mm → shell → export. Yes: it acts on the skeleton, as a field. Fillet before Soften so fillets keep their designed size and the blur then melts everything uniformly; never soften the built shell — that inversion is what produced the held/refused fallbacks.

**Q8 Controls.** Soften % (0–100, default 20), Fillet % (0–60, default 0), Wall mm (0.4–20, default 2), Border % (unchanged), Opening fillet "Auto" = min(35 % border, 0.45·wall), Quality {Draft L6, Normal L7, Fine L8}, Keep size (default off). Remove Smooth, Rounding, Inner wall, Sides. Interactions are independent by construction: Fillet radii are relative to skeleton features, Soften shrinks (rescaled only if Keep size), Wall is an offset on the final field. Mapping per R6.

**Q9 First experiments.** (1) Blur-only bench, 2 days: 10 shapes × Soften {25, 50, 100}; gate: fold < 30° at 50, tip loss < 40 %. (2) Closing ground truth: 3 shapes, offline 256³ grid morphology; gate: fillet construction within 0.1 mm Hausdorff. (3) Opening-stretch study: max |∇_S ln t| per shape × σ; gate: stretch ≤ 4 after metric correction. (4) Wall sampling over 20 designs. Kill any route needing a voxel grid or a boolean during rebuild.

## 4. Our plan (on section 8)

- **Drop Phase 1A as a separate track:** D1 is the radius rule inside the wrap, not a rival.
- **Restrict C** to the angular blur; strike the SH, mesh-fairing, and SDF variants before they start.
- **Merge B and C into one track:** they share the field module and run in sequence anyway.
- **Move Phase 3 to the front.** The URL hash is your compatibility contract; fix names, units, and the old-link mapping before building operators.
- **Amend Phase 0:** the plug-in point should expose `t(d)` **and** `∇_S t(d)` (the gradient drives wall and layout); add the star-shape/disjoint-domain assertions; add an explicit deletion plan for the 27-section blend machinery and its tests — acceptance for Phase 2 is "no fallback path exists".

## 5. References

- Rossignac & Requicha, *Constant-radius blending in solid modeling* (1984) — rolling-ball fillets, tangency conditions. Confident it exists; classic.
- Serra / Matheron, *mathematical morphology* — opening/closing, and the characterization closing = complement of opening of the complement (which is why closing is not per-ray). Confident.
- R-functions / smooth maxima: the Rvachev school as popularized in geometric modelling by Pasko and Savchenko (early 1990s). Fairly confident; you already use this machinery.
- Taubin, *Curve and surface smoothing without shrinkage* (1995); Catmull–Clark (1978); Loop (1987) — all exist; all rejected here.
- Amenta, Bern & Eppstein, *The crust and the β-skeleton* (1998) — local feature size, the idea behind size(e). Confident.
- Heat kernel on the sphere: I believe there is an early-2000s paper by T. Bülow on spherical diffusion, but I am not sure of the exact citation; the discrete stencil does not need it.
- Variable-radius blending surveys (e.g., by Várady): unsure of exact references; the cone construction above is standard enough to implement without one.
- Libraries already in use and kept: **manifold** (WASM booleans, export-only paths), quickhull3d, earcut, three.js. SHTns (Schaeffer, C/WASM-able spherical-harmonic transforms) exists, but is not needed if the stencil works.
