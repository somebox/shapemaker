<!-- deepseek/deepseek-v4-pro-0813 | cost 0.05699507 | usage {"prompt_tokens": 4642, "completion_tokens": 12947, "total_tokens": 17589, "cost": 0.05699507, "is_byok": false, "prompt_tokens_details": {"cached_tokens": 0, "cache_write_tokens": 0, "audio_tokens": 0, "video_tokens": 0}, "cost_details": {"upstream_inference_cost": 0.05699507, "upstream_inference_prompt_cost": 0.00132297, "upstream_inference_completions_cost": 0.0556721}, "completion_tokens_details": {"reasoning_tokens": 9361, "image_tokens": 0, "audio_tokens": 0}} -->

## 1. Verdict

The D1–D5 direction is right in replacing per-case blends and separate fallbacks, but D2 exact morphological wrap is the wrong main path for a browser and D3 as a 3D mesh blur will not reliably preserve walls/openings. The single biggest risk is keeping the surface and the shell/openings as separate geometric ideas: once the outer surface is organic, the inner skin, side walls and opening edges become the actual failure point.

## 2. Recommendations, ranked

### R1. Build the outer surface as a radial heightfield on a fixed sphere mesh

Change from “make a form per shape, then map the shell” to a single representation:

```text
r(d) : S^2 -> (0, infinity)
outer surface vertex = r(d) * d
```

Use a cubed-sphere grid, e.g. six 96×96 or 128×128 patches, triangulated once. Store only `r` per vertex as `Float32Array`/`Float64Array`; compute normals and curvatures by central differences in the cube UV coordinates.

Why this is the right backbone:

- The skeleton is already star-shaped, so one radius per direction is sufficient for spikes, dimples, mixed and distorted shapes.
- A radial surface with `r > 0` cannot self-intersect.
- A fixed indexed sphere mesh is watertight by construction; there are no cracks after float32 rounding if you reuse the same integer indices.
- It directly supports the existing “move every vertex along its ray” shell method.

This addresses problems 1, 3, 4, 7, and the rebuild-time problem. It reduces a whole class of special cases to one scalar field.

Risk: it cannot represent undercuts or exact normal offsets if the inner skin moves off-ray. Test quickly by fitting a radial heightfield to a cube, a spike, and a dimpled solid and comparing silhouette/volume error.

### R2. Implement “soften” as local feature-relative filtering of `r(d)`, not as a 3D mesh blur or exact morphological wrap

Use a two-stage radial filter:

```text
r_filleted = local nonlinear min/max filter based on feature size
r_softened = Taubin-style / heat-kernel smoothing of r_filleted
```

Do not use Laplacian smoothing on the 3D mesh. It shrinks, changes topology of small openings, and can introduce self-intersections. Do not use exact morphological opening/closing as the primary browser algorithm; variable-radius offsets of non-convex polyhedra are too expensive and fragile.

A practical filter:

- Heat-kernel weights in angular space:

```text
w_j = exp(-0.5 * (theta_ij / sigma)^2)
```

- Truncate at `3 sigma`.
- Use one forward and one backward smoothing pass, Taubin-style, to reduce spherical shrinking.
- Set:

```text
sigma_soften = s * h_angle(d)
```

where `s` is the user Soften fraction and `h_angle(d)` is the local feature size divided by local radius, so small spikes and small faces soften proportionally.

This addresses problems 1, 2, 3, 4, 6 and 7. Risk: a plain Gaussian blur will overly shrink spikes and fill dimples. Test on a spike and a dimpled shape; if volume changes more than about 5–10%, add a volume/keep-size correction.

### R3. Compute one local feature size field `h(d)` and use it everywhere

For each skeleton edge and face, compute a scalar local feature size:

```text
h_edge = min(edge length, adjacent face inradius, clearance to opening)
```

Then interpolate/smooth this field onto the sphere mesh. Use the same `h` for:

- fillet radius,
- soften angular width,
- local sphere-mesh refinement,
- opening lip radius,
- minimum wall checks.

This is the single change that most directly fixes problem 2 and problem 6. Small features should round with small radii, large faces with large radii.

Risk: if `h` is too smoothed, fillets lose locality; if too noisy, the surface becomes bumpy. Test by coloring the shape with `h` and checking that it is stable across subdivisions.

### R4. Build the inner skin as a normal offset, not radial scaling

For each outer vertex with normal `n`:

```text
x_inner = x_outer - wall * n
```

Do not use radial scaling:

```text
x_inner = (1 - wall / r) * x_outer
```

Radial scaling makes wall thickness vary with surface slope and can become far too thin on steep dimple walls.

After computing the inner surface, check:

- minimum distance between outer and inner surfaces is at least about `0.9 * wall`;
- inner surface has no self-intersections;
- maximum normal curvature of the outer surface satisfies:

```text
wall < 1 / kappa_max
```

If the offset fails, reduce soften/fillet or increase the local feature size. Use a small safety margin, e.g. `wall + 0.2 mm`, before float32 export.

This addresses problem 5 and printability. Risk: normal offset is not always a radial graph, so the existing ray-based rim construction may need a new small helper. Test with a deep dimple and a tall spike at large wall values.

### R5. Keep openings in the sphere/UV domain; do not preserve Straight/Through under softening

Keep the face layout as 2D charts on the original polyhedron. Each face’s border, opening polygon and lip are laid out in UV, then mapped through the radial surface. This preserves face identity and avoids boolean cutters for every opening.

Under `Soften > 0` or `Round > 0`:

- `Tapered`/ruled side walls are safe.
- `Straight` should become a ruled surface between outer and inner opening boundaries using the average face normal of the original face, not the current geometry.
- `Through` should be hidden or marked experimental. A straight prism cutter on a warped organic surface is the source of much of the current complexity and fallback behavior.

After mapping, measure:

- opening edge stretch ratio,
- minimum opening diameter,
- minimum strut width.

Reject or hold the setting if stretch is too high or any opening drops below the printable minimum.

This addresses problems 4, 8, and the Straight/Through complexity.

### R6. Use two independent user controls, both dimensionless

Recommend:

```text
Soften    0–100 %, default 0
Round     0–100 %, default 0
```

`Round` means feature-relative fillet strength:

```text
edge radius = (Round / 100) * h_edge
```

`Soften` means organic smoothing strength:

```text
angular sigma = (Soften / 100) * h_angle
```

Do not expose “Smooth %” and “Rounding mm” separately. Their current overlap is confusing.

Old designs can map as:

```text
Soften_new = Smooth_old
Round_new = Rounding_mm / median_h * 100
```

where `median_h` is the median local feature size of that shape. For a typical 100 mm part, `median_h` might be around 8–15 mm, so old `Rounding = 1 mm` maps to roughly `Round = 7–12%`.

This addresses problem 7 and makes saved links forward-compatible.

### R7. Put a fail-fast benchmark around the radial field before adding openings or controls

Start with a small fixed set:

- cube,
- spiked tetrahedron/cube,
- dimpled cube,
- mixed spike/dimple,
- distorted cuboctahedron,
- subdivided globe.

For each, measure:

- max dihedral angle between neighboring triangles after softening,
- volume change,
- minimum radius of curvature,
- inner-offset validity,
- minimum opening size after mapping,
- build time,
- whether float32 export stays watertight.

Use this to reject D2 exact wrap quickly if it cannot meet the budget. Use it to reject plain spherical blur quickly if it shrinks too much or makes walls invalid.

This addresses problem 1, 4, and the “no fallback” goal.

## 3. Answers to the questions

### Q1. Architecture

For this product, the “lay out flat, then move vertices along rays” architecture is correct if the final outer surface is a radial plane/sphere heightfield. It is simpler, fast, and preserves the face/opening layout.

Building an implicit surface or SDF first would be better for general non-star-shaped shapes and exact offsets, but it would lose the stable face/UV correspondence and make openings slower to place. For star-shaped skeletons, the radial heightfield is the lower-risk choice.

What you lose: exact normal offsets, undercuts, and the ability to make the surface locally non-star-shaped. That is acceptable for most lamp-shade/diffuser/enclosure shapes.

### Q2. The operator for soften

Use a radial heat-kernel / Taubin-style smoothing of `r(d)`, with local angular width derived from local feature size.

Reasons:

- Pure Laplacian/Taubin on the 3D mesh shrinks and can self-intersect.
- Catmull-Clark/Loop on the skeleton does not give a predictable rolling-ball-like roundness.
- Exact morphological opening/closing is too expensive and still has discontinuities at blends.
- Blurring the signed distance field is a reasonable fallback, but it is 3D and more expensive; it is not needed while the shape is star-shaped.

Radial blur always produces a smooth surface, works on spikes, dimples, mixed shapes and distorted shapes, and cannot create self-intersections if `r` stays positive.

### Q3. Browser computation

Use a sampled radial field, not exact offset surfaces.

Practical numbers:

- Cubed-sphere grid: 6 × 96 × 96 ≈ 55k vertices.
- Triangulate once and reuse indices.
- Smoothing as 5–10 local weighted passes in UV space.
- Use `Float64Array` during computation; convert to `Float32Array` only at export.
- Keep all shared vertices welded; do not add T-junctions.

This should build in well under 500 ms in plain JavaScript or WebAssembly.

Error control:

- Angular resolution should be small enough that chord sag on the outer surface is below about 0.01 mm.
- For a 50 mm radius surface, a sphere-triangle angular step of about 2° gives roughly 0.03 mm sag; 1–1.5° is safer near small features.
- Refine locally where `h/r` is small.

Watertightness is guaranteed by the fixed indexed sphere grid. Self-intersection is avoided because `r(d) > 0` for every direction.

### Q4. Proportional fillets

Use:

```text
r_e = (Round / 100) * min(edge length, adjacent face inradius, border clearance)
```

At a corner where three unequal edge radii meet, do not attempt exact variable-radius B-rep blends. Instead:

- Store a scalar edge radius field on the skeleton.
- Bake it into the radial field as a local angular min/filter with support proportional to `r_e / r`.
- Let the later radial soften pass blend the transitions naturally.

If exact CAD-like fillets are required, use rolling-ball blends of the skeleton edges, but this is expensive and should not be the default browser path.

### Q5. Inner skin and wall thickness

Use normal offset:

```text
x_inner = x_outer - wall * n
```

This gives true wall thickness in the normal direction. Radial scaling is only a fallback for very steep rounded shapes where normal offset fails.

Guarantee the minimum wall by:

- offsetting by `wall + tolerance`,
- checking the minimum distance between outer and inner surfaces,
- rejecting settings where `wall > 1 / kappa_max`,
- re-checking after float32 rounding.

### Q6. Openings on a warped surface

Keep openings in face UV space and map them onto the organic outer surface. This lets them ride along with the geometry without booleans.

For printable openings:

- measure minimum opening diameter after mapping,
- reject if below about 0.2 mm,
- measure distortion; reject if local stretch is too high,
- use `Tapered`/ruled side walls.

`Straight` can remain as a ruled surface using the original face normal. `Through` should be disabled or marked experimental under softening because straight prism cutters do not behave predictably on warped surfaces.

### Q7. Order of operations

Recommended order:

```text
base points -> jitter -> convex hull -> dual -> truncate -> spike
-> build radial field r0(d)
-> compute local feature size h(d)
-> apply feature-relative round/fillet
-> apply radial soften
-> build outer surface
-> build inner offset
-> lay out openings from face UV
-> build rims/sides
-> checks
```

Subdivision should affect face/opening layout only, not the underlying radial field. Softening belongs before shell construction, not as a post-process on the finished shell.

### Q8. Controls

Keep it to:

```text
Soften     0–100 %, default 0
Round      0–100 %, default 0
Wall       0.4–20 mm
Border     0–1 face fraction
Lip        0–100 % of border/wall, default 0
Sides      Tapered / Straight / Through
```

Recommended defaults: `Soften = 0`, `Round = 0`, `Wall = 2 mm`, `Border = 0.15`, `Lip = 0`, `Sides = Tapered`.

Old links:

```text
Soften_new = Smooth_old
Round_new = Rounding_mm / median_h * 100
```

If old `Rounding` was also added to Smooth on the form path, the new `Round` should be applied before `Soften`, which visually matches that old behavior closely enough.

### Q9. First experiments

Run these first:

1. Radial heat-kernel blur on a sharp spike and a deep dimple.
2. Radial feature-relative min/filter on a cube, with known exact rolling-ball result for comparison.
3. Normal inner offset on a blurred spiked shape with `Wall = 3 mm`.
4. Opening mapping on a dimpled shape with `Border = 0.15`.

Metrics:

- volume change,
- max dihedral angle,
- minimum radius of curvature,
- minimum wall distance,
- minimum opening diameter,
- build time,
- watertightness after float32 export.

Reject any candidate that cannot hold the wall, drops below the opening minimum, or takes more than about 500 ms at Normal quality.

## 4. Our plan

Drop exact D2 morphological wrap as a main browser experiment.

Merge D1 and D3 into one radial-field pipeline:

- `Round` becomes a local feature-relative nonlinear radial filter.
- `Soften` becomes feature-relative radial diffusion.

Reordered plan:

1. Build the radial heightfield prototype first.
2. Test on cube, spike, dimple, mixed, distorted, subdivided.
3. Add local feature size and fillet filtering.
4. Add inner normal offset.
5. Add opening UV mapping.
6. Then decide controls and old-link mapping.

Do not spend Phase 1 on three separate parallel pipelines. That will produce three different looks and still leave the shell/openings problem unsolved.

## 5. References

Confident these exist and are usable:

- Taubin, G. “Curve and surface smoothing without shrinkage.” ICCV 1995.
- Desbrun, M., Meyer, M., Schröder, P., Barr, A. H. “Implicit fairing of irregular meshes using diffusion and curvature flow.” SIGGRAPH 1999.
- Osher, S., Sethian, J. A. “Fronts propagating with curvature-dependent speed.” J. Computational Physics 1988.
- Rossignac, J. R., Requicha, A. A. G. “Offsetting operations in solid modelling.” Computer Aided Geometric Design 1986. Commonly used for rolling-ball/offset blends.
- Amenta, N., Bern, M., Eppstein, D. “The crust and the beta-skeleton.” Surface reconstruction/Voronoi filtering/local feature size background.
- Lorensen, W. E., Cline, H. E. “Marching Cubes.” SIGGRAPH 1987.
- `manifold-3d` — WebAssembly mesh booleans, likely offset support; confirm exact offset capability before relying on it.
- `three.js` — view only.
- `quickhull3d` — hulls.
- `earcut` — polygon triangulation.
