// Form-first Smooth: the rolling-ball form, its ray solver, and the shell
// that is laid out plain and then moved onto it.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { BASES } from "../src/bases.js";
import { hullToSkeleton } from "../src/hull.js";
import { faceFrames } from "../src/faceframe.js";
import { compile } from "../src/compile.js";
import { clearPipelineCache, hullSkeletonForBase } from "../src/pipeline.js";
import { DEFAULT_STATE } from "../src/schema.js";
import { spikeSkeleton } from "../src/solid/spike.js";
import { ballForm, insetBody, isConvexSkeleton, smoothShaper } from "../src/solid/form.js";
import { selfIntersections } from "./self-intersect.js";

const unit = (base) => hullToSkeleton(BASES[base].points({}));
const planesOf = (sk) => faceFrames(sk).map((f) => ({ n: f.normal, d: f.inradius }));

/** Deterministic directions over the sphere, plus the skeleton's own corners, edge middles and face normals. */
function directions(sk, count = 4000) {
  const out = [];
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < count; i++) {
    const z = 2 * rnd() - 1, a = 2 * Math.PI * rnd(), s = Math.sqrt(1 - z * z);
    out.push([s * Math.cos(a), s * Math.sin(a), z]);
  }
  const P = sk.positions;
  const norm = (p) => {
    const l = Math.hypot(p[0], p[1], p[2]);
    return [p[0] / l, p[1] / l, p[2] / l];
  };
  for (let i = 0; i < P.length; i += 3) out.push(norm([P[i], P[i + 1], P[i + 2]]));
  for (const [a, b] of sk.edges) {
    out.push(norm([P[a * 3] + P[b * 3], P[a * 3 + 1] + P[b * 3 + 1], P[a * 3 + 2] + P[b * 3 + 2]]));
  }
  for (const f of faceFrames(sk)) out.push(f.normal);
  return out;
}

/** Distance from p to the cube |x|,|y|,|z| ≤ h. */
const distToCube = (p, h) => Math.hypot(
  Math.max(0, Math.abs(p[0]) - h), Math.max(0, Math.abs(p[1]) - h), Math.max(0, Math.abs(p[2]) - h),
);

/** Largest fold toward the inside between neighbouring outer-skin triangles, in degrees. */
function deepestDentDeg(mesh) {
  const P = mesh.positions64, I = mesh.indices;
  const n = I.length / 3;
  const N = [], C = [];
  for (let t = 0; t < n; t++) {
    const a = [0, 1, 2].map((k) => P[I[t * 3] * 3 + k]);
    const b = [0, 1, 2].map((k) => P[I[t * 3 + 1] * 3 + k]);
    const c = [0, 1, 2].map((k) => P[I[t * 3 + 2] * 3 + k]);
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const x = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const l = Math.hypot(x[0], x[1], x[2]);
    N.push([x[0] / l, x[1] / l, x[2] / l]);
    C.push([(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3]);
  }
  const across = new Map();
  let worst = 0;
  for (let t = 0; t < n; t++) {
    for (let s = 0; s < 3; s++) {
      const u = I[t * 3 + s], w = I[t * 3 + ((s + 1) % 3)];
      const key = u < w ? u * 1e7 + w : w * 1e7 + u;
      const o = across.get(key);
      if (o === undefined) {
        across.set(key, t);
        continue;
      }
      const d = N[t][0] * N[o][0] + N[t][1] * N[o][1] + N[t][2] * N[o][2];
      const toward = N[o][0] * (C[t][0] - C[o][0]) + N[o][1] * (C[t][1] - C[o][1]) + N[o][2] * (C[t][2] - C[o][2]);
      if (toward > 1e-9) worst = Math.max(worst, (Math.acos(Math.max(-1, Math.min(1, d))) * 180) / Math.PI);
    }
  }
  return worst;
}

describe("rolling-ball form", () => {
  it("rounds a cube exactly: flat faces, cylinder edges, sphere corners", () => {
    const sk = unit("cube");
    const planes = planesOf(sk);
    const h = planes[0].d; // half the cube's side
    const R = 0.3 * h;
    const form = ballForm(insetBody(planes, R), R);
    // Face centre, edge middle and corner.
    assert.ok(Math.abs(form.exit(1, 0, 0, form.hintFor(0)) - h) < 1e-12);
    const e = Math.SQRT1_2;
    assert.ok(Math.abs(form.exit(e, e, 0, 0) - ((h - R) * Math.SQRT2 + R)) < 1e-12);
    const c = 1 / Math.sqrt(3);
    assert.ok(Math.abs(form.exit(c, c, c, 0) - ((h - R) * Math.sqrt(3) + R)) < 1e-12);
    // Every exit point is exactly R from the inset cube, and inside the cube.
    for (const d of directions(sk)) {
      const t = form.exit(d[0], d[1], d[2], form.last);
      const p = [t * d[0], t * d[1], t * d[2]];
      assert.ok(Math.abs(distToCube(p, h - R) - R) < 1e-12);
      assert.ok(Math.max(Math.abs(p[0]), Math.abs(p[1]), Math.abs(p[2])) <= h + 1e-12);
    }
  });

  it("the walk from a hint agrees with the search over every piece", () => {
    // Corners of 3, 4 and 5 faces, mixed face distances, and an unmerged hull.
    for (const base of ["tetrahedron", "octahedron", "icosahedron", "cuboctahedron", "icosidodeca", "random"]) {
      const sk = hullToSkeleton(
        BASES[base].points({ points: 24, seed: 1337, separation: 0.5 }),
        BASES[base].merge === false ? { merge: false } : {},
      );
      const planes = planesOf(sk);
      const rEnd = Math.min(...planes.map((p) => p.d));
      for (const s of [0.02, 0.3, 0.7, 0.99]) {
        const K = insetBody(planes, s * rEnd);
        const form = ballForm(K, s * rEnd);
        const ref = ballForm(K, s * rEnd);
        for (const d of directions(sk, 1500)) {
          const t = form.exit(d[0], d[1], d[2], form.last);
          assert.ok(Math.abs(t - ref.search(d[0], d[1], d[2])) < 1e-9, `${base} s=${s}`);
          // The reported normal is a unit vector facing out along the ray.
          const nd = form.nx * d[0] + form.ny * d[1] + form.nz * d[2];
          assert.ok(Math.abs(Math.hypot(form.nx, form.ny, form.nz) - 1) < 1e-9 && nd > 0);
        }
      }
    }
  });

  it("follows the inset body when faces drop out of it", () => {
    // The cuboctahedron's triangles are farther out than its squares, so a
    // deep inset leaves a cube: eight corners, and the form still closes.
    const sk = unit("cuboctahedron");
    const planes = planesOf(sk);
    const rEnd = Math.min(...planes.map((p) => p.d));
    const K = insetBody(planes, 0.9 * rEnd);
    assert.equal(K.V, 8);
    const form = ballForm(K, 0.9 * rEnd);
    for (let f = 0; f < planes.length; f++) {
      const n = planes[f].n;
      const t = form.exit(n[0], n[1], n[2], form.hintFor(f));
      assert.ok(t > 0 && t <= planes[f].d + 1e-12);
    }
  });

  it("with no ball it is the inset body itself", () => {
    const planes = planesOf(unit("dodecahedron"));
    const form = ballForm(insetBody(planes, 0.1), 0);
    assert.ok(Math.abs(form.exit(...planes[3].n, 0) - (planes[3].d - 0.1)) < 1e-12);
  });

  it("tells convex shapes from spiked ones", () => {
    const cube = unit("cube");
    assert.equal(isConvexSkeleton(cube, faceFrames(cube)), true);
    const star = spikeSkeleton(unit("octahedron"), Math.sqrt(3));
    assert.equal(isConvexSkeleton(star, faceFrames(star)), false);
    assert.equal(
      smoothShaper(star, faceFrames(star), {
        smoothFrac: 0.5, roundingMm: 0, edgeDiv: 10, hollow: false, even: false, wallMm: 1, scale: null,
      }),
      null,
    );
  });
});

describe("Smooth as a form (convex shapes)", () => {
  const cubeHalf = 50 / Math.sqrt(3);

  it("puts every vertex of a solid cube on the rounded cube, faces still flat", () => {
    for (const soften of [10, 50, 90]) {
      clearPipelineCache();
      const r = compile({ base: "cube", depth: "solid", openings: false, soften });
      assert.equal(r.validation.ok, true, r.validation.errors[0]?.message);
      const R = (soften / 100) * cubeHalf;
      assert.ok(Math.abs(r.metrics.formRadiusMm - R) < 1e-9);
      const P = r.mesh.positions64;
      let onFace = 0;
      for (let i = 0; i < P.length; i += 3) {
        const p = [P[i], P[i + 1], P[i + 2]];
        assert.ok(Math.abs(distToCube(p, cubeHalf - R) - R) < 1e-9, `soften ${soften}`);
        if (Math.abs(Math.max(Math.abs(p[0]), Math.abs(p[1]), Math.abs(p[2])) - cubeHalf) < 1e-9) onFace++;
      }
      assert.ok(onFace >= 6, "each face keeps vertices in its own plane");
    }
  });

  it("leaves no dents at corners where four or five faces meet", () => {
    // These corners have no single ball tangent to all their faces; the
    // fillet path stitched a blend there and folded up to 36°.
    for (const base of ["cuboctahedron", "icosidodeca", "octahedron", "icosahedron"]) {
      for (const soften of [30, 100]) {
        clearPipelineCache();
        const r = compile({ base, depth: "solid", openings: false, soften });
        assert.equal(r.validation.ok, true, r.validation.errors[0]?.message);
        const dent = deepestDentDeg(r.mesh);
        assert.ok(dent < 10, `${base} Smooth ${soften}: deepest dent ${dent.toFixed(1)}°`);
      }
    }
  });

  it("builds closed with no crossings, open and closed, both wall modes", () => {
    const patches = [
      { wallMode: "even" }, { wallMode: "scaled" }, { wallMode: "even", wallMm: 4, roundingMm: 1.5 },
      { openings: false }, { openingStyle: "ellipse", roundingMm: 0.5 },
    ];
    const cases = [];
    for (const patch of patches) {
      for (const soften of [3, 45, 100]) cases.push({ base: "cuboctahedron", soften, ...patch });
      cases.push({ base: "cube", soften: 70, ...patch }, { base: "icosidodeca", soften: 25, ...patch });
    }
    cases.push({ base: "random", soften: 40 }, { base: "random", soften: 100, wallMode: "scaled" });
    for (const state of cases) {
      clearPipelineCache();
      const r = compile(state);
      const label = JSON.stringify(state);
      assert.equal(r.validation.ok, true, `${label}: ${r.validation.errors[0]?.message}`);
      assert.equal(r.metrics.watertight, true, label);
      assert.notEqual(r.metrics.formRadiusMm, null, label);
      assert.equal(
        selfIntersections({ positions: r.mesh.positions64, indices: r.mesh.indices }, 1).length, 0, label,
      );
    }
  });

  it("keeps an even wall inside the form", () => {
    // Form radius above the wall: the inner skin is the same inset body
    // with a smaller ball, exactly one wall inside the outer skin.
    clearPipelineCache();
    const wallMm = 3;
    const deep = compile({ base: "cube", openings: false, wallMm, soften: 60 });
    const R = 0.6 * cubeHalf;
    let outer = 0, inner = 0;
    const P = deep.mesh.positions64;
    for (let i = 0; i < P.length; i += 3) {
      const d = distToCube([P[i], P[i + 1], P[i + 2]], cubeHalf - R);
      if (Math.abs(d - R) < 1e-9) outer++;
      else if (Math.abs(d - (R - wallMm)) < 1e-9) inner++;
      else assert.fail(`vertex ${i / 3} is ${d.toFixed(6)} mm from the inset cube`);
    }
    assert.ok(outer > 0 && inner > 0);

    // Form radius below the wall: the inner skin keeps its sharp edges.
    clearPipelineCache();
    const shallow = compile({ base: "cube", openings: false, wallMm, soften: 5 });
    const Q = shallow.mesh.positions64;
    const r5 = 0.05 * cubeHalf;
    let sharp = 0;
    for (let i = 0; i < Q.length; i += 3) {
      const p = [Q[i], Q[i + 1], Q[i + 2]];
      if (Math.abs(distToCube(p, cubeHalf - r5) - r5) < 1e-9) continue;
      assert.ok(Math.abs(Math.max(Math.abs(p[0]), Math.abs(p[1]), Math.abs(p[2])) - (cubeHalf - wallMm)) < 1e-9);
      sharp++;
    }
    assert.ok(sharp > 0);
  });

  it("Rounding adds to the form radius and still rounds the rims", () => {
    clearPipelineCache();
    const smooth = compile({ base: "cube", wallMm: 3, soften: 50 });
    const both = compile({ base: "cube", wallMm: 3, soften: 50, roundingMm: 1.2 });
    assert.ok(Math.abs(both.metrics.formRadiusMm - smooth.metrics.formRadiusMm - 1.2) < 1e-9);
    assert.ok(both.metrics.volumeMm3 < smooth.metrics.volumeMm3);
    assert.ok(Math.abs(both.metrics.roundingMm.max - 1.2) < 1e-9);
    assert.ok(both.metrics.faceMetrics.every((f) => f.roundingUsedMm > 0.5));
    assert.equal(smooth.metrics.faceMetrics.every((f) => f.roundingUsedMm === 0), true);
  });

  it("moves openings with the surface: same layout, smaller in millimetres", () => {
    clearPipelineCache();
    const plain = compile({ base: "cube", soften: 0 });
    const formed = compile({ base: "cube", soften: 80 });
    // The border is laid out on the plain face and reported as laid out.
    assert.ok(Math.abs(formed.metrics.borderMm.min - plain.metrics.borderMm.min) < 1e-9);
    // The rim follows the surface in toward the centre.
    assert.ok(formed.metrics.openingMinDiameterMm < plain.metrics.openingMinDiameterMm - 1);
    assert.ok(formed.metrics.openingMinDiameterMm > 0.7 * plain.metrics.openingMinDiameterMm);
  });

  it("moves vertices only along their rays from the centre", () => {
    const sk = unit("icosidodeca");
    const mm = { ...sk, positions: sk.positions.map((x) => x * 50) };
    const frames = faceFrames(mm);
    const shaper = smoothShaper(mm, frames, {
      smoothFrac: 0.4, roundingMm: 0, edgeDiv: 10, hollow: true, even: true, wallMm: 1.4, scale: null,
    });
    const pts = directions(sk, 300).map((d, i) => d.map((x) => x * (30 + (i % 17))));
    const moved = pts.map((p) => p.slice());
    shaper.apply(moved, pts.map(() => 0), pts.map(() => 0), pts.map(() => 0));
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = moved[i];
      const x = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
      assert.ok(Math.hypot(x[0], x[1], x[2]) < 1e-9);
      assert.ok(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] > 0);
    }
  });

  it("a rim roundover stays between the skins where an Even wall runs deep", () => {
    // Distort leaves corners whose inner faces sit deeper than the wall. A
    // roundover placed by the nominal wall came out under the inner skin.
    clearPipelineCache();
    const r = compile({
      base: "random", points: 12, seed: 1937, jitter: 20, jitterMode: "both",
      wallMm: 0.8, filletMm: 0, roundingMm: 1.5, soften: 40,
    });
    assert.equal(r.validation.ok, true, r.validation.errors[0]?.message);
    assert.notEqual(r.metrics.formRadiusMm, null);
    assert.equal(selfIntersections({ positions: r.mesh.positions64, indices: r.mesh.indices }, 1).length, 0);
  });

  it("an Even wall's inner skin does not fold where a face is narrower than the wall", () => {
    // The corner offsets turn the inner copy of a narrow face over, in its
    // own plane or against its neighbours. Moved onto the inner form, that
    // fold became a crossing. Under an inner form the inner skin is laid
    // out on the outer skin's rays, which cannot fold.
    for (const patch of [
      { base: "random", seed: 1378, wallMm: 4, roundingMm: 0, jitter: 8, jitterMode: "both",
        truncate: 40, borderFraction: 0.2, filletMm: 0, soften: 50 },
      { base: "random", seed: 1047, wallMm: 2.4, roundingMm: 1.5, jitter: 8, jitterMode: "radial",
        borderFraction: 0.36, filletMm: 1.5, edgeDiv: 4, soften: 20 },
      // This one crosses at Smooth 0 too: the form no longer inherits that.
      { base: "twistedglobe", seed: 586, wallMm: 4, roundingMm: 3, jitter: 8, jitterMode: "radial",
        borderFraction: 0.2, filletMm: 0, edgeDiv: 4, soften: 50 },
    ]) {
      clearPipelineCache();
      const r = compile(patch);
      const label = `${patch.base} seed ${patch.seed}`;
      assert.equal(r.validation.ok, true, `${label}: ${r.validation.errors[0]?.message}`);
      assert.notEqual(r.metrics.formRadiusMm, null, label);
      assert.ok(r.metrics.formRadiusMm > patch.wallMm, `${label}: the inner skin has a form`);
      assert.equal(selfIntersections({ positions: r.mesh.positions64, indices: r.mesh.indices }, 1).length, 0, label);
      assert.equal(selfIntersections(r.mesh, 1).length, 0, `${label} (float32)`);
    }
  });

  it("under an inner form, an Even wall's inner skin shares the outer skin's rays", () => {
    // On a distorted shape the corner offsets carry a corner's inner copy
    // off the corner's own ray. Under an inner form it stays on it.
    // (Distort has to move the faces in and out: with every face the same
    // distance from the centre the two layouts are the same.)
    const patch = { base: "cube", jitter: 20, jitterMode: "both", seed: 5, wallMm: 3 };
    const onCornerRays = (soften) => {
      clearPipelineCache();
      const r = compile({ ...patch, soften });
      assert.equal(r.validation.ok, true, r.validation.errors[0]?.message);
      const P = r.mesh.positions64, C = r.skeleton.positions;
      let both = 0;
      for (let c = 0; c < C.length; c += 3) {
        const cl = Math.hypot(C[c], C[c + 1], C[c + 2]);
        let min = Infinity, max = -Infinity;
        for (let i = 0; i < P.length; i += 3) {
          const l = Math.hypot(P[i], P[i + 1], P[i + 2]);
          const cos = (P[i] * C[c] + P[i + 1] * C[c + 1] + P[i + 2] * C[c + 2]) / (l * cl);
          if (cos > 1 - 1e-12) {
            min = Math.min(min, l);
            max = Math.max(max, l);
          }
        }
        if (max - min > 0.9 * patch.wallMm) both++;
      }
      return { both, corners: C.length / 3, form: r.metrics.formRadiusMm };
    };
    const deep = onCornerRays(60);
    assert.ok(deep.form > patch.wallMm);
    assert.equal(deep.both, deep.corners, "every corner ray carries both skins");
    // Below the wall's own radius the inner skin keeps its plain layout.
    const shallow = onCornerRays(2);
    assert.ok(shallow.form < patch.wallMm);
    assert.ok(shallow.both < shallow.corners);
  });

  it("places rim roundovers without rays when the centre lies inside the wall", () => {
    // The centre is 1.3 mm under one face and the wall is 4 mm: a ray
    // through a vertex inside that wall leaves the shape on the far side.
    clearPipelineCache();
    const r = compile({
      base: "random", seed: 4976, points: 12, wallMm: 4, roundingMm: 3, jitter: 20, jitterMode: "surface",
      borderFraction: 0.6, filletMm: 1.5, edgeDiv: 4, soften: 80,
    });
    assert.equal(r.validation.ok, true, r.validation.errors[0]?.message);
    assert.notEqual(r.metrics.formRadiusMm, null);
    assert.ok(r.metrics.formRadiusMm < 4, "the inner skin stays plain");
    assert.equal(selfIntersections({ positions: r.mesh.positions64, indices: r.mesh.indices }, 1).length, 0);
    assert.equal(selfIntersections(r.mesh, 1).length, 0, "float32");
  });

  it("finds a form on a globe at radii where the first hull does not close", () => {
    const sk = hullSkeletonForBase("globe", { ...DEFAULT_STATE, base: "globe", points: 40, seed: 1650 });
    const mm = { ...sk, positions: sk.positions.map((x) => x * 50) };
    const frames = faceFrames(mm);
    for (const smoothFrac of [0.9, 0.93, 0.95]) {
      const shaper = smoothShaper(mm, frames, {
        smoothFrac, roundingMm: 0, edgeDiv: 10, hollow: true, even: true, wallMm: 1.4, scale: null,
      });
      assert.notEqual(shaper, null, `Smooth ${smoothFrac}`);
      const rEnd = Math.min(...frames.map((f) => f.inradius));
      assert.ok(shaper.radiusMm > 0.99 * smoothFrac * rEnd && shaper.radiusMm <= smoothFrac * rEnd + 1e-9);
    }
  });

  it("spiked shapes and Straight or Through openings keep the fillet path", async () => {
    const { loadCsg } = await import("../src/solid/csg.js");
    await loadCsg();
    for (const patch of [
      { base: "octahedron", spike: Math.sqrt(3), depth: "solid", openings: false },
      { base: "cube", openingAxis: "normal" },
      { base: "cube", openingAxis: "through" },
      { base: "cube", subdiv: 1 },
    ]) {
      clearPipelineCache();
      const r = compile({ ...patch, soften: 40 });
      assert.equal(r.validation.ok, true, `${JSON.stringify(patch)}: ${r.validation.errors[0]?.message}`);
      assert.equal(r.metrics.formRadiusMm, null, JSON.stringify(patch));
    }
  });
});
