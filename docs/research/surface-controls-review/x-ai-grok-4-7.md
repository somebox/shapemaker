<!-- x-ai/grok-4.7 | cost 0.210292 | usage {"prompt_tokens": 5837, "completion_tokens": 33391, "total_tokens": 39228, "cost": 0.210292, "is_byok": false, "prompt_tokens_details": {"cached_tokens": 1152, "cache_write_tokens": 0, "audio_tokens": 0, "video_tokens": 0}, "cost_details": {"upstream_inference_cost": 0.210292, "upstream_inference_prompt_cost": 0.009946, "upstream_inference_completions_cost": 0.200346}, "completion_tokens_details": {"reasoning_tokens": 29626, "image_tokens": 0, "audio_tokens": 0}} -->

1. **Verdict**

D3, D4 and D5 are the right direction; D2 is the wrong operator for an organic surface, and D1 must not become a second macro-shape path. Keep the star-shaped ray shell, delete the valley-blend machinery, and replace the form with one mesh-independent diffusion of the radial function. The biggest risk is shipping another special-case fillet or wrap beside that diffusion: you will again have two looks, a fallback, and a corner solver that fails on mixed spikes.

2. **Recommendations, ranked**

**1. Soften = implicit diffusion of ρ, not a rolling ball or a wrap.**
Problems 1–4. A morphological opening or closing is piecewise plane, cylinder and sphere, so face interiors stay flat until they are eaten; that is today’s “rounded box”, and as the closing radius grows you get the convex hull, still flat-faced. Exact quadric arrangements will not fit in 500 ms; a voxel closing fine enough for a 1 mm fillet (~0.2 mm over 100 mm) does not fit in memory.

After spike, the solid is a radial function ρ(d) on S². Refine the **unsubdivided** skeleton (edges kept, faces split to a max edge of about 3 mm or R/40, cap ~12k vertices). Store ρ₀ at those vertices. Solve one implicit heat step on that mesh,

(M − t K) ρ = M ρ₀,

with K a **positive-weight** graph Laplacian (edge weight 1/ℓ₃D, negative cotangents clamped to 0). Positive weights give the maximum principle, so min ρ₀ ≤ ρ ≤ max ρ₀ and the result stays star-shaped. Cotangent weights on a sharp spike are the failure case: an obtuse tip makes a negative weight, the solve overshoots, and a needle appears. Time step t = σ² with σ = (s/100) · 0.45 · R_mean (R_mean = mean of ρ₀). On a sphere, mode ℓ decays as exp(−t ℓ(ℓ+1)/R²): at 20 % (σ ≈ 0.09 R) edges round and faces barely dome; at 100 % (t ≈ 0.2 R²) ℓ = 2 is strongly damped and the shape is nearly spherical. Laplacian on ρ, not mean-curvature flow (nonlinear, can pinch, can leave the ray).

Do this **after spike, before subdivide and before the shell**. Subdivide must not change the silhouette: openings only sample the finished ρ. At s = 0 the solve is the identity, so the mesh sits on the planes and there is no second look and no pop.

Risk: discrete Laplacian is slightly mesh-dependent. Cost: one sparse CG, a few tens of ms at 12k. Test: cube, t = 3 spike, t = 0.5 dimple, mixed t, distorted cuboctahedron, geodesic. At s = 0, max deviation from the planes is 0. At s = 0.2, max dihedral of the output mesh drops and face sagitta is > 0. At s = 1, ρ_max/ρ_min < 1.15 before rescale. A sharp spike must not exceed max ρ₀.

**2. Rescale after diffusion so Size is the outer radius of the thing you print.**
Problem 5. Diffusion lowers tips and raises pits, then

ρ ← ρ · R_target / max ρ

restores the bounding sphere without restoring angles (uniform scale). Readouts and slider limits use this radius, not the pre-soften skeleton. Risk: a single tall spike dominates max ρ, so the body grows when the tip is restored; that is the right “keep size” behaviour. Test: bounding radius equals the Size control ±0.05 mm at every s.

**3. Keep “layout in angle, then move along the ray”; do not build an SDF and cut holes.**
Problems 4 and 8. The shell mesh is the opening layout on the skeleton faces. Each vertex has a direction d fixed by the flat face; position is ρ(d) d, with ρ interpolated from the diffusion mesh (on an edge, interpolate that edge only, so both faces agree). Shared indices, not coordinate welding, keep it watertight. Float32-round at export only.

You lose true Euclidean isotropy and any non-star-shaped result. You keep one body, no boolean, determinism, and openings that cannot overlap in angle. An SDF-first surface loses the ray correspondence: walls and rims stop being a shared topology, and Through-style cuts come back. Test: weld count equals index count; every edge has two faces; STL hash stable across two builds.

**4. Compensated radial wall, one correction, no Even/Scaled choice.**
A pure scale makes thickness proportional to ρ. A pure ρ − w is thin where the surface is edge-on to the ray: Euclidean thickness ≈ δ (n · u), and n · u = ρ / sqrt(ρ² + |∇ρ|²). Set

δ(d) = w / max(n · u, cos 70°),

place the inner skin on the **same** rays, then measure inner-vertex distance to the outer triangles. If t_min < w, multiply δ by w/t_min once. If that pushes ρ_in through a core clearance (max(2 mm, 0.3 min ρ)), clamp and show a status; do not emit a thin wall. Sharp concave edges (s = 0) still want a miter: angle-weighted normals are enough if the measured distance passes. Risk: the 70° cap under-thickens grazing faces until the iteration; the iteration can fail on a distorted solid with a face almost through the origin. Test: distorted cuboctahedron, wall 1.2 mm, s = 0 and s = 0.5; histogram of thickness, minimum ≥ wall.

**5. Openings ride in angle; lip after placement; delete Straight and Through.**
Problems 7 and 8. Border and opening polygons stay in the face’s 2D frame, then ride d. Pits fill and tips sink, but the hole’s directions stay in that face’s spherical polygon, so a filled dimple does not swallow the opening (a closing would). Apply the lip **after** ρ is known, as a quarter-circle in the wall’s cross-section, radius = lip · min(w, strut)/2, so the millimetre value survives the warp. If the mapped opening is < 0.2 mm or the strut < the wall, widen Border for that face and say so.

Straight needs a face normal; a domed face has none. Through is why Smooth is held back. Both go. Sides is no longer a control: the wall is the ray between the two skins. Risk: stretch on a spike face shrinks a hole that was legal in the plane. Test: dimpled and spiked solids, Border 0.1, report min opening, min strut, and stretch (new length / planar length) at s = 0, 0.5, 1.

**6. One silhouette control. Do not build variable-radius analytic fillets.**
Problems 6 and 7. Soften % and a macro Fillet % both edit the same edges; that is the overlap you are trying to escape, and a fillet that changes meaning when Soften > 0 is not predictable. Uniform σ as a fraction of R_mean also fixes problem 2: the nearest face no longer caps the whole part. It does **not** make a 5 mm face and a 40 mm face change by the same fraction. That wish fights the organic one: feature-scaled time τ(v) = (s Λ(v))² with Λ = face inradius leaves spike tips sharp (their Λ is tiny) and domes big faces first. Points-become-bumps wins. Ship uniform millimetre diffusion.

If a flat-face CAD fillet is still required, it is Soften = 0 only, and it is not a second slider in the same build. Size of an edge: perpendicular face width (distance from the edge to the nearest other edge of that face), not inradius and not edge length. r_e = f · min(w_perp₁, w_perp₂, distance to the opening). At a vertex, r_v = min incident r_e, and the edge radius tapers from r_v at the corner to r_e at mid-edge, so one sphere fits and unequal radii never meet. Mixed convex/concave vertices are saddles; the sphere construction does not apply. That case is why this stays out of v1. Risk of building it now: another 27 sections. Test, only if you insist: one convex cube and one mixed spike, f = 0.3, check G0, min angle, and that no face is consumed (r_e ≤ 0.45 w_perp).

**7. Version the URL. Do not promise byte-identical old STLs.**
Problem 7. Old Smooth % and Rounding mm cannot map onto a different surface and still hash equal. New links store version, Soften, Lip. Old links: Soften from the old combined radius, Lip from Rounding against Wall, then the new operator only.

σ_old = smooth/100 · r_in + rounding_mm, s = clamp(100 · σ_old / (0.45 R_mean), 0, 100), lip = clamp(rounding_mm / wall, 0, 1).

Calibrate the 0.45 on a cube so old Rounding 2 mm, Smooth 0, matches edge roundness, not Hausdorff. Risk: existing shared links change look. Keeping form.js behind an invisible fallback recreates problem 4. Test: Smooth 0, Rounding 0 reproduces the unsmoothed STL; a 20-design subset of the 3470 has finite s and a valid mesh.

3. **Answers**

**Q1.** Ray layout is the right architecture. The invariant you want (one hit per ray) is the one spike already gives you; diffusion preserves it by the maximum principle. Build the radial surface, then place openings in angle and move them out. SDF or remesh-first is how you lose watertight-by-index, the half-second budget, and deterministic holes. You give up millimetre-isotropic curvature and any non-star result; you do not have the second, and the first is acceptable on parts whose radius varies by about 2×.

**Q2.** Implicit Laplacian diffusion of ρ (Desbrun-style), positive weights, length scale a fraction of R_mean. Not wrap (flats remain), not an SDF blur (128³ is ~0.8 mm and still a preview; 500³ does not fit), not Taubin on positions (the tangential move is discarded the moment you project back to the ray), not Loop or Catmull–Clark (a spike stays a spike; strength is not a continuous melt), not convolution surfaces (they cannot sit on the sharp polyhedron at s = 0). Bilaplacian fairing looks smoother and can overshoot; skip it.

**Q3.** Sampled, not exact. Diffusion mesh capped at about 12k vertices for the live path, 40k for Fine; openings evaluated by barycentric lookup, boundary samples every 0.5 mm. CG, ~30 iterations, Jacobi preconditioner; no boolean in the hot path. Error: at s = 0, vertices on the planes; for s > 0, chord sag 0.05 mm and spherical edge ≲ 3°. Watertight by shared indices. Non-self-intersection: every triangle must have (v₁ × v₂) · v₃ > 0, and any triangle with ρ_max/ρ_min > 1.3 or normal turn > 15° is split before export. Heat flow does not add extrema, so the dangerous mesh is the s = 0 refinement, not the blurred one. Float32: round coordinates once at export; never weld by distance. Check self-intersection in the test suite (manifold self-union volume), not per slider. Expect well under 100 ms typical, under 500 ms at the cap, if Through is gone.

**Q4.** See recommendation 6. Perpendicular face width, min of the two faces, further min with opening clearance. Common vertex radius = min incident, taper along the edge, one sphere. Do not implement a general variable-radius vertex blend.

**Q5.** Neither global scale nor a constant radial subtract. Compensated radial inset on the same rays, plus one measured correction, as in recommendation 4. That is what guarantees the minimum. A true normal offset breaks the shared-ray rim. Drop the Even/Scaled control.

**Q6.** Angular Border, measured after the map, clamp when the hole or the strut goes below the printable minimum. Straight and Through should not be available. The printable wall is the radial slab between ρ_out and ρ_in; a prism cutter is what made Smooth conditional.

**Q7.** Spike (solid is star-shaped) → diffusion mesh and solve → rescale to Size → subdivide/openings sample ρ → inner skin → lip profile → export. Soften the skeleton, never the thickened shell (that thins walls and melts lips). Subdivide is an opening-density operator and must not feed the Laplacian.

**Q8.** Soften % (default 0), Size mm (outer radius after rescale), Wall mm (minimum material), Border (fraction of the face), Lip % of min(wall, strut) (default 0). Quality may stay as the vertex cap. No Smooth, no Rounding, no Inner wall, no Sides. They do not stack: Soften does not change Size, Lip does not change the silhouette, Wall does not change the outer surface. Show a readout “soften length ≈ σ mm”, computed, not stored. Old hashes as in recommendation 7; do not also add Rounding into Lip and into Soften and expect the old picture.

**Q9.** In order, stop at the first failure. (1) Diffusion prototype, five shapes, s = 0, 0.2, 0.5, 1: sagitta of each original face, max dihedral, ρ_max/ρ_min, bounding radius, time. Kill it if faces are still planar at s = 0.5 or a spike overshoots max ρ₀. (2) Half a day of 128³ voxel closing on a spiked cube, only to photograph that flats and spherical fillets remain; then drop D2. Do not write an exact offset. (3) Opening stretch and strut width on a dimple and a spike. (4) Thickness histogram on the distorted cuboctahedron. (5) Only then a 20-design slice of the 3470, against the kill lines: one code path, zero holds, p95 < 500 ms, min wall ≥ set, min opening ≥ 0.2 mm, manifold self-union volume equal to mesh volume, float32 STL hash stable. Feature-scaled diffusion is an optional side render in (1); expect sharp tips and reject it unless you prefer that look to the brief.

4. **Our plan**

Drop the three-way phase 1. Wrap is a kill-shot render, not an implementation. Proportional fillets are not parallel to soften; building them now recreates `form.js`. Keep phase 0’s fixed set and the “ρ and normal per direction” plug-in: that interface is the product boundary, and the diffusion mesh is the only provider. Do not plug the old rolling-ball form in beside it. Move controls (your phase 3) up against the prototype: if Soften, Size, Wall, Border and Lip cannot be explained on one slide, the operator is wrong. Delete the blend, window, cluster and holding-plane code only after the 20-design slice passes; until then leave it unused, not as a runtime fallback. Quality stays a density cap, not a third smoother.

5. **References**

Desbrun, Meyer, Schröder, Barr, “Implicit Fairing of Irregular Meshes using Diffusion and Curvature Flow”, SIGGRAPH 1999 — the linear solve to implement. Meyer, Desbrun, Schröder, Barr, “Discrete Differential-Geometry Operators for Triangulated 2-Manifolds”, 2003 — cotangent weights; clamp them. Taubin, “A Signal Processing Approach to Fair Surface Design”, SIGGRAPH 1995 — why a low-pass works, and why not to fair positions you will only reproject. Crane, Weischedel, Wardetzky, “The Heat Method for Distance Computation”, 2013 — only if you later need distance-to-edge; geometry-central has it in C++, and I am not aware of a maintained browser build. Vida, Martin, Varady, “A survey of blending methods that use parametric surfaces”, Computer-Aided Design 1994 — variable-radius vertex blends are a known swamp. Lorensen and Cline, marching cubes, 1987 — only for the throwaway voxel photo. You already have the right libraries: manifold-3d for the offline intersection check, earcut for the strut triangulation, quickhull3d for the hull. Recent manifold-3d builds expose a mesh smooth/refine; verify the binding in yours and use it only as a picture, not as the shell. I would not take a dependency on CGAL’s alpha wrap or on a spherical-harmonic library for this; the positive-weight heat step is small enough to write and is deterministic.
