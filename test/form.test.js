// Form-first Smooth: the rolling-ball form, its ray solver, and the shell
// that is laid out plain and then moved onto it.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { BASES } from "../src/bases.js";
import { hullToSkeleton } from "../src/hull.js";
import { faceFrames } from "../src/faceframe.js";
import { compile, compileShapeView, faceSkeletons } from "../src/compile.js";
import { followFace, shellOrientation } from "../src/orient.js";
import { clearPipelineCache, hullSkeletonForBase, runPipeline, scaleSkeleton, shellSkeletonForBase } from "../src/pipeline.js";
import { DEFAULT_STATE } from "../src/schema.js";
import { spikeSkeleton } from "../src/solid/spike.js";
import {
  ballForm, blendedForm, dimpledForms, dimpleParts, insetBody, isConvexSkeleton, smoothShaper, spikedForms,
  spikeParts,
} from "../src/solid/form.js";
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

/** Where face f of the first of a pair of skeletons lands on the second. */
const follow = ([from, to], f) => followFace(from, f, to);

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

  it("a walk that starts far from the ray still finds the exit, rarely by the search", () => {
    for (const base of ["cube", "icosahedron", "icosidodeca", "random"]) {
      const sk = hullToSkeleton(
        BASES[base].points({ points: 24, seed: 1337, separation: 0.5 }),
        BASES[base].merge === false ? { merge: false } : {},
      );
      const planes = planesOf(sk);
      const rEnd = Math.min(...planes.map((p) => p.d));
      for (const s of [0.05, 0.5, 0.95]) {
        const K = insetBody(planes, s * rEnd);
        const form = ballForm(K, s * rEnd);
        const ref = ballForm(K, s * rEnd);
        const pieces = K.U + K.E + K.V;
        let asked = 0;
        for (const d of directions(sk, 300)) {
          const want = ref.search(d[0], d[1], d[2]);
          // Every piece as the hint, the far side of the form included.
          for (let hint = 0; hint < pieces; hint += 3) {
            asked++;
            const t = form.exit(d[0], d[1], d[2], hint);
            assert.ok(Math.abs(t - want) < 1e-9, `${base} s=${s} from piece ${hint}: ${t} for ${want}`);
          }
        }
        assert.ok(form.searches <= asked / 100, `${base} s=${s}: ${form.searches} searches in ${asked} rays`);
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
    const opts = { smoothFrac: 0.5, roundingMm: 0, edgeDiv: 10, hollow: false, even: false, wallMm: 1, scale: null };
    assert.equal(smoothShaper(cube, faceFrames(cube), opts).spiked, false);
    assert.equal(smoothShaper(star, faceFrames(star), opts).spiked, true);
    // A shape that is neither (no record of where its spikes are) gets no form.
    const bare = { positions: star.positions, faces: star.faces, edges: star.edges };
    assert.equal(smoothShaper(bare, faceFrames(bare), opts), null);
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

  it("a part-spiked shape keeps the fillet path", () => {
    // Spike between the squares' distance and the triangles': spikes on one, dimples on the other.
    clearPipelineCache();
    const r = compile({ base: "cuboctahedron", spike: 0.76, depth: "solid", openings: false, soften: 40 });
    assert.equal(r.validation.ok, true, r.validation.errors[0]?.message);
    assert.equal(r.metrics.formRadiusMm, null);
  });
});

describe("Smooth as a form (spiked shapes)", () => {
  const STELLA = { base: "octahedron", spike: Math.sqrt(3) };
  /** Skeleton in mm, its frames and its spikes, as the shell sees them. */
  const spiked = (patch) => {
    clearPipelineCache();
    const { skeleton } = runPipeline({ ...DEFAULT_STATE, ...patch });
    const frames = faceFrames(skeleton);
    return { skeleton, frames, parts: spikeParts(skeleton, frames) };
  };
  const at = (sk, v) => [sk.positions[v * 3], sk.positions[v * 3 + 1], sk.positions[v * 3 + 2]];
  const unitOf = (p) => {
    const l = Math.hypot(p[0], p[1], p[2]);
    return [p[0] / l, p[1] / l, p[2] / l];
  };
  const radii = (mesh) => {
    const P = mesh.positions64;
    let min = Infinity, max = 0;
    for (let i = 0; i < P.length; i += 3) {
      const l = Math.hypot(P[i], P[i + 1], P[i + 2]);
      min = Math.min(min, l);
      max = Math.max(max, l);
    }
    return { min, max };
  };

  it("reads a spiked solid as its spikes", () => {
    const { skeleton, parts } = spiked(STELLA);
    assert.equal(parts.spikes.length, 8);
    assert.equal(parts.edges.length, 12);
    for (const e of parts.edges) {
      assert.equal(e.valley, true);
      // The stella's valleys: face normals 70.53° apart, tan²(35.26°) = ½.
      assert.ok(Math.abs(e.sharp - 0.5) < 1e-9, `tan² ${e.sharp}`);
      // The plane that halves a valley stands square to the ray to the edge's middle.
      const a = at(skeleton, e.a), b = at(skeleton, e.b);
      const mid = unitOf([a[0] + b[0], a[1] + b[1], a[2] + b[2]]);
      assert.ok(Math.abs(e.n[0] * mid[0] + e.n[1] * mid[1] + e.n[2] * mid[2] - 1) < 1e-9);
    }
    for (const s of parts.spikes) {
      assert.equal(s.faces.length, 3);
      assert.equal(s.near.size, 6, "every spike but the one opposite shares a corner");
    }
    // Dimples (apex inside the face) and shapes with no record of their apexes are not read.
    assert.equal(spiked({ base: "icosahedron", spike: 0.5 }).parts, null);
    const { skeleton: sk2, frames: fr2 } = spiked(STELLA);
    assert.equal(spikeParts({ positions: sk2.positions, faces: sk2.faces }, fr2), null);
  });

  it("rounds a spike's tip and ridges with the rolling ball and leaves its faces flat", () => {
    const { skeleton, frames, parts } = spiked(STELLA);
    const R = 5;
    const form = spikedForms(parts, frames, R).form(R);
    const s = parts.spikes[0];
    const apex = at(skeleton, s.apex);
    // A tetrahedral spike's faces lean a third of the way from its axis:
    // the ball sits 3R down the axis and the tip is R above that.
    assert.ok(Math.abs(s.slope - 1 / 3) < 1e-9);
    const tip = form.exit(...unitOf(apex));
    assert.ok(Math.abs(tip - (Math.hypot(...apex) - 2 * R)) < 1e-9, `tip ${tip}`);
    assert.ok(Math.abs(form.nx * s.axis[0] + form.ny * s.axis[1] + form.nz * s.axis[2] - 1) < 1e-9);
    // The middle of a face: exactly the face, with the face's normal.
    const f = s.faces[0], ring = skeleton.faces[f].map((v) => at(skeleton, v));
    const mid = [0, 1, 2].map((k) => (ring[0][k] + ring[1][k] + ring[2][k]) / 3);
    const t = form.exit(...unitOf(mid));
    assert.ok(Math.abs(t - Math.hypot(...mid)) < 1e-9, `face ${t} against ${Math.hypot(...mid)}`);
    assert.ok(form.nx * frames[f].normal[0] + form.ny * frames[f].normal[1] + form.nz * frames[f].normal[2] > 1 - 1e-12);
  });

  it("fills a valley with a smooth fillet and nothing sharp remains", () => {
    const { skeleton, frames, parts } = spiked(STELLA);
    const R = 5;
    const form = spikedForms(parts, frames, R).form(R);
    const e = parts.edges[0];
    const a = at(skeleton, e.a), b = at(skeleton, e.b);
    const mid = [0, 1, 2].map((k) => 0.5 * (a[k] + b[k]));
    // Blend width κ = 2·R·tan² = R here: a fillet about κ/4 deep at the valley line.
    const rise = form.exit(...unitOf(mid)) - Math.hypot(...mid);
    assert.ok(rise > 0.2 * R && rise < 0.3 * R, `rise ${rise}`);
    // Across the valley, and from the valley over a ridge to a tip, the normal never jumps.
    const apex = at(skeleton, parts.spikes[e.spikes[0]].apex), other = at(skeleton, parts.spikes[e.spikes[1]].apex);
    for (const [from, to] of [[apex, other], [a, apex], [mid, apex]]) {
      let prev = null, worst = 0;
      const N = 4000;
      for (let i = 0; i <= N; i++) {
        const u = i / N;
        form.exit(...unitOf([0, 1, 2].map((k) => from[k] + u * (to[k] - from[k]))));
        const n = [form.nx, form.ny, form.nz];
        if (prev) worst = Math.max(worst, Math.acos(Math.min(1, n[0] * prev[0] + n[1] * prev[1] + n[2] * prev[2])));
        prev = n;
      }
      assert.ok(worst < (1.5 * Math.PI) / 180, `normal turns ${(worst * 180) / Math.PI}° between neighbouring samples`);
    }
  });

  it("a cone has dropped out of the blend by the edge of its window", () => {
    for (const patch of [STELLA, { base: "icosahedron", spike: 2 }, { base: "dodecahedron", spike: 1.3 },
      { base: "cube", spike: 1.2 }, { base: "random", spike: 1.5 }]) {
      const { frames, parts } = spiked(patch);
      let rEnd = Infinity;
      for (const fr of frames) rEnd = Math.min(rEnd, fr.inradius);
      for (const share of [0.1, 0.4, 0.8]) {
        const R = share * rEnd;
        const form = spikedForms(parts, frames, R).form(R);
        form.cones.forEach((c, ci) => {
          const u = unitOf([c.axis[1], -c.axis[0], 0].some((x) => Math.abs(x) > 1e-6)
            ? [c.axis[1], -c.axis[0], 0] : [0, c.axis[2], -c.axis[1]]);
          const w = [c.axis[1] * u[2] - c.axis[2] * u[1], c.axis[2] * u[0] - c.axis[0] * u[2], c.axis[0] * u[1] - c.axis[1] * u[0]];
          const sin = Math.sqrt(1 - c.cosWindow * c.cosWindow);
          for (let k = 0; k < 360; k++) {
            const az = (2 * Math.PI * k) / 360;
            const d = [0, 1, 2].map((q) => c.cosWindow * c.axis[q] + sin * (Math.cos(az) * u[q] + Math.sin(az) * w[q]));
            const brim = c.form.exit(d[0], d[1], d[2], c.form.last) + 0.5 * c.kappa;
            let level = form.body.exit(d[0], d[1], d[2], form.body.last);
            form.cones.forEach((g, gi) => {
              if (gi !== ci) level = Math.max(level, g.form.exit(d[0], d[1], d[2], g.form.last) - 0.5 * g.kappa);
            });
            assert.ok(brim <= level + 1e-9, `${patch.base} at ${share}: cone ${ci} holds weight on its window's edge (${brim - level})`);
          }
        });
      }
    }
  });

  it("leaves out the cones that hold no weight, and the blend is the same", () => {
    for (const patch of [STELLA, { base: "icosahedron", spike: 2 }, { base: "dodecahedron", spike: 1.3 },
      { base: "icosidodeca", spike: 1.6 }, { base: "random", spike: 1.5 }]) {
      const { skeleton, frames, parts } = spiked(patch);
      let rEnd = Infinity;
      for (const fr of frames) rEnd = Math.min(rEnd, fr.inradius);
      for (const share of [0.1, 0.4, 0.8]) {
        const R = share * rEnd;
        const form = spikedForms(parts, frames, R).form(R);
        // The same parts with every cone in every window asked: a form that
        // reports no flat pieces is never ruled out by one of its planes.
        const again = spikedForms(parts, frames, R).form(R);
        const all = blendedForm(
          again.body,
          again.cones.map((c) => ({ ...c, form: Object.assign(Object.create(c.form), { flats: 0 }) })),
          R,
        );
        let inWindow = 0;
        for (const d of directions(skeleton, 3000)) {
          for (const c of form.cones) {
            if (d[0] * c.axis[0] + d[1] * c.axis[1] + d[2] * c.axis[2] >= c.cosWindow) inWindow++;
          }
          const t = form.exit(d[0], d[1], d[2]);
          const n = [form.nx, form.ny, form.nz];
          const want = all.exit(d[0], d[1], d[2]);
          assert.ok(Math.abs(t - want) < 1e-9, `${patch.base} at ${share}: ${t} for ${want}`);
          const turn = Math.hypot(n[0] - all.nx, n[1] - all.ny, n[2] - all.nz);
          assert.ok(turn < 1e-6, `${patch.base} at ${share}: normal off by ${turn}`);
        }
        // Every cone whose window holds a ray was either asked or ruled out...
        assert.equal(form.asked + form.ruled, inWindow, `${patch.base} at ${share}`);
        assert.equal(all.asked, inWindow);
        assert.equal(all.ruled, 0);
        // ... and on a star with many spikes some were ruled out, even
        // along rays in no order.
        if (patch.base !== "octahedron") assert.ok(form.ruled > 0, `${patch.base} at ${share}: none of ${inWindow}`);
      }
    }
  });

  it("brings long spikes all the way in", () => {
    // The fillet pass left this star's tips at 44.8 mm at Smooth 40 and 36.7 mm at 100.
    const tips = [0, 10, 40, 70, 100].map((soften) => {
      clearPipelineCache();
      const r = compile({ base: "icosahedron", spike: 2, depth: "solid", openings: false, soften });
      assert.equal(r.validation.ok, true, r.validation.errors[0]?.message);
      return radii(r.mesh);
    });
    assert.ok(Math.abs(tips[0].max - 50) < 1e-9);
    for (let i = 1; i < tips.length; i++) assert.ok(tips[i].max < tips[i - 1].max - 0.1, `tips ${tips.map((t) => t.max.toFixed(1))}`);
    assert.ok(tips[2].max < 36, `tip at Smooth 40: ${tips[2].max}`);
    // At 100 it is close to a ball.
    assert.ok(tips[4].max < 1.12 * tips[4].min, `Smooth 100: ${tips[4].min} to ${tips[4].max}`);
  });

  it("builds stars closed with no crossings: open and closed, both wall modes, with Rounding", () => {
    const shapes = [
      STELLA, { base: "cube", spike: 2.5 }, { base: "dodecahedron", spike: 2.2 },
      { base: "icosahedron", spike: 2 }, { base: "cuboctahedron", spike: 1.3 },
    ];
    const builds = [
      { depth: "solid", openings: false },
      {},
      { wallMode: "scaled", roundingMm: 1.5 },
      { openings: false, roundingMm: 1 },
    ];
    for (const shape of shapes) {
      for (const [bi, build] of builds.entries()) {
        const soften = [5, 40, 90, 60][bi];
        clearPipelineCache();
        const state = { ...shape, ...build, soften };
        const r = compile(state);
        const label = JSON.stringify(state);
        assert.equal(r.validation.ok, true, `${label}: ${r.validation.errors[0]?.message}`);
        assert.notEqual(r.metrics.formRadiusMm, null, label);
        assert.equal(selfIntersections({ positions: r.mesh.positions64, indices: r.mesh.indices }, 1).length, 0, label);
      }
    }
  });

  it("an Even wall inside a spiked form is never thinner than set", () => {
    // Below the wall's own radius too: a thin spike's rounded tip would
    // otherwise come down through a plain inner skin.
    for (const [patch, wallMm] of [[{ ...STELLA, soften: 5 }, 1.4], [{ ...STELLA, soften: 50 }, 1.4],
      [{ base: "dodecahedron", spike: 2.2, soften: 35 }, 2.4]]) {
      clearPipelineCache();
      const r = compile({ ...patch, wallMm });
      assert.equal(r.validation.ok, true, r.validation.errors[0]?.message);
      assert.equal(r.metrics.wallMm.min, wallMm);
      assert.ok(r.metrics.wallMm.max > wallMm && r.metrics.wallMm.max < 2.5 * wallMm, `wall up to ${r.metrics.wallMm.max}`);
      assert.equal(selfIntersections({ positions: r.mesh.positions64, indices: r.mesh.indices }, 1).length, 0);
    }
  });

  it("builds irregular spiked hulls the fillet pass could not", () => {
    // A spiked random hull crossed itself under the fillet pass, and this
    // distorted icosahedron failed to build ("directed edge used twice").
    for (const patch of [
      { base: "random", spike: 1.5, soften: 30 },
      { base: "icosahedron", spike: 1.1, jitter: 15, jitterMode: "both", seed: 3, soften: 40 },
    ]) {
      clearPipelineCache();
      const r = compile(patch);
      const label = JSON.stringify(patch);
      assert.equal(r.validation.ok, true, `${label}: ${r.validation.errors[0]?.message}`);
      assert.notEqual(r.metrics.formRadiusMm, null, label);
      assert.equal(selfIntersections({ positions: r.mesh.positions64, indices: r.mesh.indices }, 1).length, 0, label);
    }
  });

  /** Base edges by kind (ridge, or a valley between hard and soft spikes), and a look across each. */
  const acrossEdges = (skeleton, parts, form, each) => {
    const hard = parts.spikes.map((sp) => sp.edges.some((ei) => !parts.edges[ei].valley));
    const normalAt = (d) => {
      form.exit(...unitOf(d));
      return [form.nx, form.ny, form.nz];
    };
    for (const e of parts.edges) {
      const [p, q] = e.spikes;
      const kind = !e.valley ? "ridge" : hard[p] && hard[q] ? "hard" : hard[p] || hard[q] ? "mixed" : "soft";
      const a = at(skeleton, e.a), b = at(skeleton, e.b);
      // Along the edge, and a little past its two ends.
      for (let k = -1; k <= 9; k++) {
        const on = [0, 1, 2].map((c) => a[c] + (k / 8) * (b[c] - a[c]));
        const side = unitOf([
          (b[1] - a[1]) * on[2] - (b[2] - a[2]) * on[1],
          (b[2] - a[2]) * on[0] - (b[0] - a[0]) * on[2],
          (b[0] - a[0]) * on[1] - (b[1] - a[1]) * on[0],
        ]);
        const h = 1e-6 * Math.hypot(...on);
        const one = normalAt(on.map((x, c) => x + h * side[c])), other = normalAt(on.map((x, c) => x - h * side[c]));
        const turn = Math.acos(Math.min(1, one[0] * other[0] + one[1] * other[1] + one[2] * other[2]));
        each(kind, (turn * 180) / Math.PI, e, k);
      }
    }
  };
  /** The least distance of the planes a spiked form's radius is measured against. */
  const nearestPlane = (frames, parts) => {
    let rEnd = Infinity;
    for (const fr of frames) rEnd = Math.min(rEnd, fr.inradius);
    for (const e of parts.edges) if (e.valley) rEnd = Math.min(rEnd, e.d);
    return rEnd;
  };

  it("leaves no crease on a truncated solid, whose spikes are of two kinds", () => {
    // The spikes on the larger faces meet over ridges and get no blend;
    // those on the cut corners stand in valleys. Before, the cones of two
    // spikes that share a ridge crossed along it (18° on the cube), the
    // body stood over a hard spike's face along its valleys (18° again,
    // under the fill), and windows ended where their cones still held
    // weight (a step of 1.4 mm on the cube at the largest radius).
    for (const patch of [
      { base: "cube", truncate: 40, spike: 1.3 }, { base: "dodecahedron", truncate: 40, spike: 1.1 },
      { base: "dodecahedron", truncate: 40, spike: 1.3 }, { base: "cuboctahedron", truncate: 20, spike: 1.3 },
    ]) {
      const { skeleton, frames, parts } = spiked(patch);
      for (const share of [0.4, 0.99]) {
        const R = share * nearestPlane(frames, parts);
        const form = spikedForms(parts, frames, R).form(R);
        const label = `${JSON.stringify(patch)} at ${share}`;
        acrossEdges(skeleton, parts, form, (kind, turn) => {
          assert.ok(turn < 0.1, `${label}: the normal jumps ${turn}° across a ${kind} base edge`);
        });
        assert.equal(form.windowStep, 0, label);
        // The surface either side of every window's edge.
        for (const c of form.cones) {
          const u = unitOf(Math.abs(c.axis[0]) < 0.7 ? [0, c.axis[2], -c.axis[1]] : [c.axis[2], 0, -c.axis[0]]);
          const w = [c.axis[1] * u[2] - c.axis[2] * u[1], c.axis[2] * u[0] - c.axis[0] * u[2], c.axis[0] * u[1] - c.axis[1] * u[0]];
          const edge = Math.acos(c.cosWindow);
          for (let k = 0; k < 720; k++) {
            const az = (2 * Math.PI * k) / 720;
            const along = (a) => form.exit(...[0, 1, 2].map((q) => Math.cos(a) * c.axis[q] + Math.sin(a) * (Math.cos(az) * u[q] + Math.sin(az) * w[q])));
            const step = Math.abs(along(edge - 1e-7) - along(edge + 1e-7));
            assert.ok(step < 1e-4, `${label}: the surface steps ${step} mm where a window ends`);
          }
        }
      }
    }
  });

  it("rolls the ball along a ridge two spikes share", () => {
    // The cube's octagon spikes meet over ridges 10.8 mm long. Each cone
    // was bounded by valley planes of the other's neighbours through the
    // ridge's two ends, which kept a ball of 9.7 mm from rolling along it:
    // the middle of the ridge lay 0.09 mm under the solid's for 0.03.
    const { skeleton, frames, parts } = spiked({ base: "cube", truncate: 40, spike: 1.3 });
    const R = 0.4 * nearestPlane(frames, parts);
    const form = spikedForms(parts, frames, R).form(R);
    let ridges = 0;
    for (const e of parts.edges) {
      if (e.valley) continue;
      ridges++;
      const a = at(skeleton, e.a), b = at(skeleton, e.b);
      const mid = [0, 1, 2].map((k) => 0.5 * (a[k] + b[k]));
      const n = frames[e.faces[0]].normal, o = frames[e.faces[1]].normal;
      const half = 0.5 * Math.acos(n[0] * o[0] + n[1] * o[1] + n[2] * o[2]);
      const under = Math.hypot(...mid) - form.exit(...unitOf(mid));
      // (Along the ray, which leans from the ridge's own normal by nothing here.)
      assert.ok(Math.abs(under - R * (1 / Math.cos(half) - 1)) < 1e-3, `the ridge's middle lies ${under} mm under`);
    }
    assert.equal(ridges, 12);
  });

  it("bounds a cone by a hard neighbour's face only where the two share a ridge", () => {
    // On this distorted cuboctahedron with flat spikes, a hard cone bounded
    // by the face of every hard spike near it stood proud of the solid,
    // and the shape lost its form.
    clearPipelineCache();
    const r = compile({
      base: "cuboctahedron", seed: 2287, spike: 1, truncate: 15, jitter: 8, jitterMode: "both", soften: 100,
      wallMode: "scaled", wallMm: 0.8, openings: false, depth: "solid",
    });
    assert.equal(r.validation.ok, true, r.validation.errors[0]?.message);
    assert.notEqual(r.metrics.formRadiusMm, null);
    assert.equal(selfIntersections({ positions: r.mesh.positions64, indices: r.mesh.indices }, 1).length, 0);
  });

  it("keeps the body where its planes sunk under the valleys cannot be hulled", () => {
    // At the largest radius this globe's inset body is half a millimetre
    // across. With its planes sunk under the valleys between hard spikes
    // and blending ones (by next to nothing there) the hull behind it
    // failed at every radius tried, and the shape lost its form.
    // (The skeleton alone: the shell of 2,382 faces is not built.)
    const skeleton = scaleSkeleton(hullSkeletonForBase("globe", { ...DEFAULT_STATE, base: "globe", seed: 2870, spike: 1, truncate: 40 }), 50);
    const frames = faceFrames(skeleton), parts = spikeParts(skeleton, frames);
    assert.equal(parts.spikes.length, 794);
    const R = 0.99 * nearestPlane(frames, parts);
    const form = spikedForms(parts, frames, R).form(R);
    assert.ok(form.windowStep < 0.1, `steps ${form.windowStep} mm`);
  });

  it("says how far the surface steps where an irregular solid's cone cannot drop out", () => {
    // A wide, flat spike of this hull stands a little into the blend just
    // outside its own corners at every window size. It keeps the size that
    // steps least. (The windows were checked along too few directions to
    // see it, and the step was there unseen.)
    const { frames, parts } = spiked({ base: "random", spike: 1.5 });
    for (const share of [0.1, 0.4]) {
      const R = share * nearestPlane(frames, parts);
      const { windowStep } = spikedForms(parts, frames, R).form(R);
      assert.ok(windowStep > 0 && windowStep < 0.05, `steps ${windowStep} mm at ${share}`);
    }
  });

  it("fillets a valley between two spikes of one cluster along its line", () => {
    // Spikes that share a ridge are one part of the blend, and a valley
    // between two such spikes was a crease from one corner's rounding to
    // the other's (43.5° on this solid, over half the valley's length).
    // The two cones roll among themselves, and have a fillet there.
    const { skeleton, frames, parts } = spiked({ base: "icosahedron", spike: 1.1, jitter: 15, jitterMode: "both", seed: 3 });
    const shaper = smoothShaper(skeleton, frames, {
      smoothFrac: 0.4, roundingMm: 0, edgeDiv: 20, hollow: true, even: true, wallMm: 0.8, scale: null,
    });
    assert.equal(shaper.blendClusters, true);
    const form = shaper.outer;
    // No base edge of any kind has a crease along its line.
    const valleys = new Set();
    acrossEdges(skeleton, parts, form, (kind, turn, e, k) => {
      if (kind === "hard") valleys.add(e);
      assert.ok(turn < 1, `a ${kind} base edge, ${k} eighths along: the normal jumps ${turn}°`);
    });
    assert.equal(valleys.size, 6);
    for (const e of valleys) {
      const a = unitOf(at(skeleton, e.a)), b = unitOf(at(skeleton, e.b));
      // As wide as the angle between the valley's two faces allows: twice
      // the radius times sin² of half the angle between their normals
      // (`sharp` is tan² of it).
      const w = (2 * shaper.radiusMm * e.sharp) / (1 + e.sharp);
      if (w < 0.1) continue;
      // Along the valley's line the fillet rises from nothing to a quarter
      // of that width and falls again, with no step: round each end the
      // corner's rounding has the valley.
      let most = 0, last = 0, steepest = 0;
      for (let i = 0; i <= 400; i++) {
        const d = unitOf([0, 1, 2].map((c) => a[c] + (i / 400) * (b[c] - a[c])));
        const depth = form.exit(...d) - e.d / (e.n[0] * d[0] + e.n[1] * d[1] + e.n[2] * d[2]);
        if (i > 0) steepest = Math.max(steepest, Math.abs(depth - last));
        last = depth;
        most = Math.max(most, depth);
      }
      assert.ok(Math.abs(most - w / 4) < 0.03 * w, `the fillet is ${most} mm deep, for a width of ${w}`);
      assert.ok(steepest < 0.05 * w, `the fillet rises ${steepest} mm in a 400th of the valley`);
    }
    // Where the cones do not roll (a cluster with no blend, or a sharp
    // inner skin), five of the six have a blend of their own in a band
    // along the valley's line (the sixth is 1.3 mm long: its corners'
    // rounding covers it), each as wide as its own valley allows: twice
    // the radius times tan² of half the angle between the two faces'
    // normals.
    const made = spikedForms(parts, frames, shaper.radiusMm);
    assert.equal(made.fills.length, 5);
    const widths = [...valleys].map((e) => 2 * shaper.radiusMm * e.sharp).sort((x, y) => x - y).slice(1);
    assert.deepEqual(made.fills.map((f) => f.w).sort((x, y) => x - y).map((w) => w.toFixed(9)), widths.map((w) => w.toFixed(9)));
    assert.ok(made.widest >= widths[4]);
    const hard = spikedForms(parts, frames, shaper.radiusMm, shaper.radiusMm, true, false).form(shaper.radiusMm);
    for (const e of valleys) {
      const a = unitOf(at(skeleton, e.a)), b = unitOf(at(skeleton, e.b));
      const w = 2 * shaper.radiusMm * e.sharp;
      if (w < 0.1) continue;
      let most = 0, last = 0, steepest = 0;
      for (let i = 0; i <= 400; i++) {
        const d = unitOf([0, 1, 2].map((c) => a[c] + (i / 400) * (b[c] - a[c])));
        const depth = hard.exit(...d) - e.d / (e.n[0] * d[0] + e.n[1] * d[1] + e.n[2] * d[2]);
        if (i > 0) steepest = Math.max(steepest, Math.abs(depth - last));
        last = depth;
        most = Math.max(most, depth);
      }
      assert.ok(Math.abs(most - w / 4) < 0.02 * w, `the fill is ${most} mm deep, for a width of ${w}`);
      assert.ok(steepest < 0.05 * w, `the fill rises ${steepest} mm in a 400th of the valley`);
    }
    // At the largest radius the corners' rounding covers these valleys
    // all but whole, and every blend has narrowed to next to nothing.
    const whole = smoothShaper(skeleton, frames, {
      smoothFrac: 1, roundingMm: 0, edgeDiv: 20, hollow: true, even: true, wallMm: 0.8, scale: null,
    });
    for (const f of spikedForms(parts, frames, whole.radiusMm).fills) assert.ok(f.w < 0.2, `a blend ${f.w} mm wide`);
    // A solid with no such valley has no blend of this kind, and its form is as it was.
    const cube = spiked({ base: "cube", truncate: 40, spike: 1.3 });
    assert.equal(spikedForms(cube.parts, cube.frames, 4).fills.length, 0);
  });

  it("builds solids with such valleys closed with no crossings", () => {
    const icosa = { base: "icosahedron", spike: 1.1, jitter: 15, jitterMode: "both", seed: 3 };
    for (const [patch, both] of [
      [{ ...icosa, soften: 40 }, true],
      [{ ...icosa, soften: 40, openingAxis: "normal" }, true],
      [{ ...icosa, soften: 20, wallMode: "scaled", roundingMm: 1 }, true],
      // The form stood 1.75 mm proud of this solid in places with the
      // blends, and 1.33 without: a blend may add half its width. And with
      // clusters that blend, one cone's window widened to 98° to end where
      // the cone held no weight, across a spike it shares no corner with,
      // where it stood 1.5 mm proud: a window stays short of such ground.
      [{
        base: "octahedron", seed: 2204, spike: 1.2, jitter: 15, jitterMode: "surface", truncate: 15, soften: 5,
        wallMode: "scaled", roundingMm: 1.5, borderFraction: 0.2,
      }, true],
      // With the blends the inner skin of this one's Even wall comes
      // through the outer skin. Its form is built without them, as it was
      // (the fillet pass, which it went to at first, cannot build it). Its
      // spikes are 2 mm high, and with clusters that blend, the planes that
      // hold a cone 1.2 mm under its neighbours' valleys cut across the
      // spikes themselves, and no cone drops out of the blend: its
      // clusters do not blend.
      [{
        base: "octahedron", seed: 4717, spike: 1.05, jitter: 20, jitterMode: "surface", truncate: 20, soften: 40,
        borderFraction: 0.2, filletMm: 1.5, openings: false,
      }, true],
      // Straight faces beside a blended valley. On one, none of whose
      // walls leans, the inner band came through a wall where the blend
      // fades in; on another it came through the outer skin, 0.8 mm away
      // (76 pairs). Such a face is looked at as built, whole, and three
      // of these keep Tapered sides.
      [{
        base: "icosahedron", seed: 2698, spike: 1.05, jitter: 8, jitterMode: "both", soften: 70, openingAxis: "normal",
        wallMm: 0.8, borderFraction: 0.5,
      }, true],
    ]) {
      clearPipelineCache();
      const r = compile(patch);
      const label = JSON.stringify(patch);
      assert.equal(r.validation.ok, true, `${label}: ${r.validation.errors[0]?.message}`);
      assert.notEqual(r.metrics.formRadiusMm, null, label);
      assert.equal(r.metrics.watertight, true, label);
      assert.equal(selfIntersections({ positions: r.mesh.positions64, indices: r.mesh.indices }, 1).length, 0, label);
      if (both) assert.equal(selfIntersections(r.mesh, 1).length, 0, `${label} in single precision`);
    }
  });

  /** How many of a skeleton's edges meet a jump of the form's normal of over 10° in a thousandth of their length. */
  const creasedEdges = (skeleton, form) => {
    let creased = 0;
    for (const [a, b] of skeleton.edges) {
      const p = at(skeleton, a), q = at(skeleton, b);
      let before = null, jump = 0;
      for (let i = 0; i <= 1000; i++) {
        form.exit(...unitOf([0, 1, 2].map((c) => p[c] + (i / 1000) * (q[c] - p[c]))));
        const n = [form.nx, form.ny, form.nz];
        if (before) jump = Math.max(jump, Math.acos(Math.min(1, n[0] * before[0] + n[1] * before[1] + n[2] * before[2])));
        before = n;
      }
      if (jump > (10 * Math.PI) / 180) creased++;
    }
    return creased;
  };

  it("blends spikes that share a ridge as one part, with no crease where they meet at a corner", () => {
    // Eleven of this solid's twenty spikes are joined by ridges. As parts
    // of their own with no blend, their cones crossed one another round
    // every corner where they meet, and 83 of the 162 edges met a crease
    // (up to 28° under a neighbour's blend). As one part that blends, the
    // few that still meet one meet a tight bend.
    const { skeleton, frames, parts } = spiked({ base: "icosahedron", spike: 1.1, jitter: 15, jitterMode: "both", seed: 3 });
    const opts = { smoothFrac: 0.4, roundingMm: 0, edgeDiv: 20, hollow: true, even: true, wallMm: 0.8, scale: null };
    const shaper = smoothShaper(skeleton, frames, opts);
    assert.equal(shaper.blendClusters, true);
    const creased = creasedEdges(skeleton, shaper.outer);
    assert.ok(creased <= 10, `${creased} of ${skeleton.edges.length} edges meet a crease`);
    // Every cone of the cluster has the cluster's one width: what the
    // shallowest valley to a spike outside it allows, not counting the
    // nearly flat ones (five of 28, under a twentieth as sharp).
    const made = spikedForms(parts, frames, shaper.radiusMm);
    const joined = parts.spikes.map((sp) => sp.edges.some((ei) => !parts.edges[ei].valley));
    assert.equal(joined.filter(Boolean).length, 11);
    const form = made.form(shaper.radiusMm);
    const widths = new Set(form.cones.filter((_, i) => joined[i]).map((c) => c.kappa.toFixed(9)));
    assert.equal(widths.size, 1);
    const open = parts.edges.filter((e) => e.valley && joined[e.spikes[0]] !== joined[e.spikes[1]]).map((e) => e.sharp).sort((x, y) => x - y);
    assert.equal(open.length, 28);
    assert.ok(open[4] < 0.05 * open[5]);
    assert.equal([...widths][0], (2 * shaper.radiusMm * open[5]).toFixed(9));
    // The form without: its clusters do not blend.
    const hard = smoothShaper(skeleton, frames, { ...opts, blendClusters: false });
    assert.equal(hard.blendClusters, false);
    const before = creasedEdges(skeleton, hard.outer);
    assert.ok(before > 40, `${before} of ${skeleton.edges.length} edges meet a crease`);
  });

  it("carries a cluster's cones on as one surface over a small spike the radius has swallowed", () => {
    // A lightly truncated cube: six octagon spikes joined by ridges, and
    // eight thin triangle spikes that a radius of 6 mm rounds away. Over
    // each, the three octagon cones round it are one surface, bounded by
    // the faces of all three ridges. (Each cut by the one ridge it has no
    // part in, they crossed there, and creased by 2° to 4° under the
    // body.) The body lies under its valley lines there. (On them, its
    // planes met in a peak 0.7 mm over those cones, and the form had a
    // bump of 0.9 mm at every corner of the cube.)
    const { frames, parts } = spiked({ base: "cube", truncate: 20, spike: 1.3 });
    const R = 0.4 * nearestPlane(frames, parts);
    const form = spikedForms(parts, frames, R).form(R);
    const small = parts.spikes.map((sp, si) => ({ sp, si })).filter(({ sp }) => sp.edges.length === 3);
    assert.equal(small.length, 8);
    for (const { sp, si } of small) {
      const d = sp.axis;
      const round = sp.near;
      assert.equal(round.size, 3);
      const exits = [...round].map((g) => form.cones[g].form.exit(d[0], d[1], d[2], form.cones[g].form.last));
      assert.ok(Math.max(...exits) - Math.min(...exits) < 1e-9, `the cones round spike ${si} stand at ${exits}`);
      const own = form.cones[si].form.exit(d[0], d[1], d[2], form.cones[si].form.last);
      assert.ok(own < exits[0] - 1, `spike ${si}'s own cone at ${own}, under ${exits[0]}`);
      const body = form.body.exit(d[0], d[1], d[2], form.body.last);
      assert.ok(body < exits[0], `the body at ${body}, over ${exits[0]}`);
      const rise = form.exit(d[0], d[1], d[2]) - exits[0];
      assert.ok(rise >= 0 && rise < 0.3, `the form stands ${rise} mm over the cones`);
      // Round the axis the normal turns evenly: no crease on the three
      // planes where two of the cones would swap the lead.
      const u = unitOf([d[1], -d[0], 0]), v = [d[1] * u[2] - d[2] * u[1], d[2] * u[0] - d[0] * u[2], d[0] * u[1] - d[1] * u[0]];
      let before = null, jump = 0;
      for (let k = 0; k <= 3600; k++) {
        const a = (2 * Math.PI * k) / 3600, c = 0.03 * Math.cos(a), sn = 0.03 * Math.sin(a);
        form.exit(...unitOf([d[0] + c * u[0] + sn * v[0], d[1] + c * u[1] + sn * v[1], d[2] + c * u[2] + sn * v[2]]));
        const n = [form.nx, form.ny, form.nz];
        if (before) jump = Math.max(jump, Math.acos(Math.min(1, n[0] * before[0] + n[1] * before[1] + n[2] * before[2])));
        before = n;
      }
      assert.ok(jump < (0.5 * Math.PI) / 180, `the normal jumps ${(jump * 180) / Math.PI}° round spike ${si}`);
    }
  });

  it("turns a plane that holds a cluster's cone down away from the upper part of its spike", () => {
    // A wide, low spike of this distorted solid stands beside two small
    // ones, and the plane of the valley between those, carried back over
    // it, lies under its own face most of the way up: the cone came out
    // 3.4 mm under the face a third of the way down from the tip (2.8 mm
    // while its cluster had no blend, with the plane on the valley's
    // line). Turned about that line the plane leaves the upper half whole.
    const { frames, parts } = spiked({
      base: "octahedron", seed: 4483, spike: 1.3, truncate: 40, jitter: 20, jitterMode: "surface",
    });
    const R = 0.2 * nearestPlane(frames, parts) + 1.5;
    const d = unitOf([0.3111, -0.2374, 0.9203]);
    // The ray leaves the solid through a face of a spike with a ridge.
    let solid = 0, through = -1;
    parts.spikes.forEach((sp, si) => {
      const corners = sp.edges.map((ei) => parts.edges[ei]);
      const inside = corners.every((e) => {
        const a = [0, 1, 2].map((k) => parts.points[e.a * 3 + k]), b = [0, 1, 2].map((k) => parts.points[e.b * 3 + k]);
        const m = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
        const side = m[0] * sp.points[0][0] + m[1] * sp.points[0][1] + m[2] * sp.points[0][2];
        return (m[0] * d[0] + m[1] * d[1] + m[2] * d[2]) * side >= 0;
      });
      if (!inside) return;
      through = si;
      for (const fi of sp.faces) {
        const fr = frames[fi];
        const t = fr.inradius / (fr.normal[0] * d[0] + fr.normal[1] * d[1] + fr.normal[2] * d[2]);
        if (t > 0 && (solid === 0 || t < solid)) solid = t;
      }
    });
    assert.ok(through >= 0 && parts.spikes[through].edges.some((ei) => !parts.edges[ei].valley));
    const form = spikedForms(parts, frames, R).form(R);
    const cone = form.cones[through].form;
    const under = solid - cone.exit(d[0], d[1], d[2], cone.last);
    assert.ok(under > 0 && under < 1.5, `the cone lies ${under} mm under the spike's face`);
    assert.ok(solid - form.exit(d[0], d[1], d[2]) < 1.5);
    // With clusters that do not blend the form is as it was.
    const hard = spikedForms(parts, frames, R, R, true, false).form(R);
    assert.ok(solid - hard.exit(d[0], d[1], d[2]) > 2.5);
  });

  /** A form's normal along a ray, from the surface itself: differences of its exits a hair either side. */
  const surfaceNormal = (form, d) => {
    const u = unitOf(Math.abs(d[2]) < 0.9 ? [-d[1], d[0], 0] : [0, -d[2], d[1]]);
    const v = [d[1] * u[2] - d[2] * u[1], d[2] * u[0] - d[0] * u[2], d[0] * u[1] - d[1] * u[0]];
    const H = 2e-7;
    const out = (a, b) => form.exit(...unitOf([0, 1, 2].map((k) => d[k] + a * u[k] + b * v[k])));
    const rho = out(0, 0), ru = (out(H, 0) - out(-H, 0)) / (2 * H), rv = (out(0, H) - out(0, -H)) / (2 * H);
    return unitOf([0, 1, 2].map((k) => d[k] - (ru * u[k] + rv * v[k]) / rho));
  };
  const degreesBetween = (p, q) => (Math.acos(Math.max(-1, Math.min(1, p[0] * q[0] + p[1] * q[1] + p[2] * q[2]))) * 180) / Math.PI;

  it("rolls the cones of a cluster among themselves where they cross", () => {
    // Inside a cluster the highest cone was the surface, and two cones
    // creased wherever they crossed while the cluster held weight: at the
    // end of a valley between two of its spikes, where two faces are
    // carried on under a third spike, where two planes that hold cones
    // down meet. On this distorted solid the surface's normal jumped 55°,
    // 20°, 46° and 19° at these four places. The cones have a fillet
    // between them there now.
    const { frames, parts } = spiked({
      base: "octahedron", seed: 4483, spike: 1.3, truncate: 40, jitter: 20, jitterMode: "surface",
    });
    const R = 0.2 * nearestPlane(frames, parts) + 1.5;
    const form = spikedForms(parts, frames, R).form(R);
    for (const place of [
      [-0.00891, -0.78559, -0.61868], [-0.00896, -0.59485, 0.80379], [0.77263, 0.00954, -0.63478], [-0.80235, -0.01204, -0.59673],
    ]) {
      const d = unitOf(place);
      const u = unitOf(Math.abs(d[2]) < 0.9 ? [-d[1], d[0], 0] : [0, -d[2], d[1]]);
      const v = [d[1] * u[2] - d[2] * u[1], d[2] * u[0] - d[0] * u[2], d[0] * u[1] - d[1] * u[0]];
      let turn = 0, off = 0, raised = 0;
      // Along six lines through the place, 100 steps of half a micrometre each way.
      for (let k = 0; k < 6; k++) {
        const a = (Math.PI * k) / 6, t = [0, 1, 2].map((q) => Math.cos(a) * u[q] + Math.sin(a) * v[q]);
        let last = null;
        for (let i = -100; i <= 100; i++) {
          const ray = unitOf([0, 1, 2].map((q) => d[q] + i * 1e-5 * t[q]));
          const n = surfaceNormal(form, ray);
          if (last) turn = Math.max(turn, degreesBetween(last, n));
          last = n;
          form.exit(...ray);
          off = Math.max(off, degreesBetween(n, [form.nx, form.ny, form.nz]));
          raised = Math.max(raised, form.rolled);
        }
      }
      assert.ok(turn < 0.5, `at ${place}: the surface's normal turns ${turn}° in half a micrometre`);
      // The normal the form gives is the surface's, in the fillet too.
      assert.ok(off < 0.5, `at ${place}: the form's normal is ${off}° off the surface's`);
      assert.ok(raised > 0.1 && raised < 0.5, `at ${place}: the fillet stands ${raised} mm over the higher cone`);
    }
    // With clusters that do not blend the form is as it was, creases and all.
    const hard = spikedForms(parts, frames, R, R, true, false).form(R);
    hard.exit(...unitOf([-0.00891, -0.78559, -0.61868]));
    assert.equal(hard.rolled, 0);
  });

  it("leaves cones of a cluster that lie on one another as they are", () => {
    // Spikes that share a ridge have cones that lie on one another over
    // it and bend apart, and on a regular solid no two cross where it
    // shows: no pair is rolled, and the highest cone is the surface, as it
    // was. (All of them rolled, cones that lay close under others at an
    // angle raised the surface over them, and builds took a third longer.)
    for (const patch of [
      { base: "cube", truncate: 40, spike: 1.3 }, { base: "dodecahedron", truncate: 40, spike: 1.1 }, { base: "dodecahedron", spike: 1.1 },
    ]) {
      const { frames, parts } = spiked(patch);
      const R = 0.4 * nearestPlane(frames, parts);
      const made = spikedForms(parts, frames, R), form = made.form(R);
      assert.equal(made.clustered, true);
      assert.equal(form.crossings, 0, JSON.stringify(patch));
      let seed = 123456789;
      const rnd = () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 4294967296;
      };
      for (let i = 0; i < 20000; i++) {
        const z = 2 * rnd() - 1, t = 2 * Math.PI * rnd(), r = Math.sqrt(1 - z * z);
        form.exit(r * Math.cos(t), r * Math.sin(t), z);
        assert.equal(form.rolled, 0);
      }
    }
    // The distorted solid above has 14 pairs that do.
    const { frames, parts } = spiked({
      base: "octahedron", seed: 4483, spike: 1.3, truncate: 40, jitter: 20, jitterMode: "surface",
    });
    const R = 0.2 * nearestPlane(frames, parts) + 1.5;
    assert.equal(spikedForms(parts, frames, R).form(R).crossings, 14);
  });

  it("narrows a cone's fillets to nothing where its window ends", () => {
    // A cone is asked only inside its window, and on the window's edge it
    // must make no difference. On this solid a cone runs on under another
    // of its cluster, 0.3 mm lower and at an angle, well past its window:
    // with fillets of full width up to the edge the surface stepped 0.05
    // mm there. Across the rim of its window a cone's fillets narrow to
    // nothing.
    const { frames, parts } = spiked({ base: "icosahedron", spike: 1.1, jitter: 15, jitterMode: "both", seed: 3 });
    const R = 0.2 * nearestPlane(frames, parts);
    const form = spikedForms(parts, frames, R).form(R);
    assert.equal(form.windowStep, 0);
    let rolledAtAll = 0;
    for (const c of form.cones) {
      const u = unitOf(Math.abs(c.axis[0]) < 0.7 ? [0, c.axis[2], -c.axis[1]] : [c.axis[2], 0, -c.axis[0]]);
      const w = [c.axis[1] * u[2] - c.axis[2] * u[1], c.axis[2] * u[0] - c.axis[0] * u[2], c.axis[0] * u[1] - c.axis[1] * u[0]];
      const edge = Math.acos(c.cosWindow);
      for (let k = 0; k < 720; k++) {
        const az = (2 * Math.PI * (k + 0.37)) / 720;
        const along = (a) => form.exit(...[0, 1, 2].map((q) => Math.cos(a) * c.axis[q] + Math.sin(a) * (Math.cos(az) * u[q] + Math.sin(az) * w[q])));
        const step = Math.abs(along(edge - 1e-7) - along(edge + 1e-7));
        assert.ok(step < 1e-4, `the surface steps ${step} mm where a window ends`);
        // (Just inside the rim the cones do roll.)
        along(edge - c.rim);
        rolledAtAll = Math.max(rolledAtAll, form.rolled);
      }
    }
    assert.ok(rolledAtAll > 0.05, `rolling raises the surface ${rolledAtAll} mm at most just inside a rim`);
  });

  it("leaves no gap where the edges of two cones' windows cross", () => {
    // Three cones that ring a corner of the solid are one surface over it,
    // and each one's window ends on the other two. On the first of these
    // solids the three edges passed one another 0.03 mm apart: none of the
    // three cones was asked in between, and the surface dropped 3.7 mm to
    // the body, in a pit too small for any row of directions along an edge
    // to find. On the second a gap of the same kind stepped 0.02 mm. A
    // window is now fitted by its corners too.
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    for (const { patch, opts } of [
      {
        patch: { base: "dodecahedron", seed: 3404, spike: 1.1, truncate: 15, jitter: 8, jitterMode: "surface" },
        opts: { smoothFrac: 0.4, roundingMm: 1.5, hollow: true, even: true },
      },
      { patch: { base: "cube", spike: 1.3, truncate: 20 }, opts: { smoothFrac: 0.1, roundingMm: 0, hollow: false, even: false } },
    ]) {
      const { skeleton, frames } = spiked(patch);
      const form = smoothShaper(skeleton, frames, { ...opts, edgeDiv: DEFAULT_STATE.edgeDiv, wallMm: 2.4, scale: null }).outer;
      const label = JSON.stringify(patch), cs = form.cones;
      assert.equal(form.windowStep, 0, label);
      let corners = 0, most = 0;
      for (let a = 0; a < cs.length; a++) {
        for (let b = a + 1; b < cs.length; b++) {
          // The two directions that lie on both windows' edges.
          const A = cs[a].axis, B = cs[b].axis, along = dot(A, B), across = 1 - along * along;
          if (across < 1e-12) continue;
          const p = (cs[a].cosWindow - along * cs[b].cosWindow) / across, q = (cs[b].cosWindow - along * cs[a].cosWindow) / across;
          const up2 = (1 - (p * p + q * q + 2 * p * q * along)) / across;
          if (!(up2 > 0)) continue;
          const n = [A[1] * B[2] - A[2] * B[1], A[2] * B[0] - A[0] * B[2], A[0] * B[1] - A[1] * B[0]];
          for (const side of [-1, 1]) {
            const X = [0, 1, 2].map((k) => p * A[k] + q * B[k] + side * Math.sqrt(up2) * n[k]);
            // The surface a hair into each of the four quarters the edges make there.
            const outA = unitOf(X.map((x, k) => x * dot(X, A) - A[k])), outB = unitOf(X.map((x, k) => x * dot(X, B) - B[k]));
            const lean = dot(outA, outB), room = 1 - lean * lean;
            if (room < 1e-6) continue;
            let low = Infinity, high = -Infinity;
            for (const [sa, sb] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
              const ca = (sa - sb * lean) / room, cb = (sb - sa * lean) / room;
              const exit = form.exit(...unitOf(X.map((x, k) => x + 2e-9 * (ca * outA[k] + cb * outB[k]))));
              low = Math.min(low, exit);
              high = Math.max(high, exit);
            }
            corners++;
            most = Math.max(most, high - low);
          }
        }
      }
      assert.ok(corners > 50, `${label}: ${corners} corners`);
      assert.ok(most < 1e-4, `${label}: the surface steps ${most} mm at a corner of two windows`);
    }
  });

  it("makes one surface of a cluster's cones however many stand within reach", () => {
    // Round a pole of a globe with flat faces, 24 cones of one cluster
    // stand within reach of one another along a ray. Only the first 12
    // were rolled together, whichever they were: a fillet came and went as
    // the number of cones asked passed 12, and the surface stepped where a
    // window ended (by 0.023 mm at Smooth 1, and 0.017 mm at Smooth 5).
    const { skeleton, frames } = spiked({ base: "globe", spike: 1 });
    for (const smoothFrac of [0.01, 0.05]) {
      const form = smoothShaper(skeleton, frames, {
        smoothFrac, roundingMm: 0, edgeDiv: DEFAULT_STATE.edgeDiv, hollow: false, even: false, wallMm: 2.4, scale: null,
      }).outer;
      // The cones whose windows hold the pole.
      const round = form.cones.filter((c) => c.axis[2] >= c.cosWindow);
      assert.equal(round.length, 24, `Smooth ${smoothFrac}`);
      let most = 0;
      for (const c of round) {
        const A = c.axis, edge = Math.acos(c.cosWindow);
        const u = unitOf([0, A[2], -A[1]]);
        const w = [A[1] * u[2] - A[2] * u[1], A[2] * u[0] - A[0] * u[2], A[0] * u[1] - A[1] * u[0]];
        for (let k = 0; k < 720; k++) {
          const turn = (2 * Math.PI * (k + 0.37)) / 720, cu = Math.cos(turn), cw = Math.sin(turn);
          const exit = (a) => form.exit(...A.map((x, q) => Math.cos(a) * x + Math.sin(a) * (cu * u[q] + cw * w[q])));
          // The step across the window's edge, less what the slopes either side give.
          const h = 1e-7;
          const in2 = exit(edge - 3 * h), in1 = exit(edge - h), out1 = exit(edge + h), out2 = exit(edge + 3 * h);
          most = Math.max(most, Math.abs(out1 - in1 - 0.5 * (in1 - in2 + out2 - out1)));
        }
      }
      assert.ok(most < 1e-4, `Smooth ${smoothFrac}: the surface steps ${most} mm where a window ends`);
    }
  });

  it("asks for one sample at a crease, not a crowd of them", () => {
    // With clusters that do not blend, this solid's form has creases round
    // the corners where their cones cross one another. Most of its edges
    // meet one near an end.
    const { skeleton, frames } = spiked({ base: "icosahedron", spike: 1.1, jitter: 15, jitterMode: "both", seed: 3 });
    const shaper = smoothShaper(skeleton, frames, {
      smoothFrac: 0.4, roundingMm: 0, edgeDiv: 20, hollow: true, even: true, wallMm: 0.8, scale: null, blendClusters: false,
    });
    const creased = creasedEdges(skeleton, shaper.outer);
    assert.ok(creased > 40, `${creased} of ${skeleton.edges.length} edges meet a crease`);
    // On a crease the normal is either side's from one look to the next.
    // Read on it, an edge got 73 samples for its 42.
    let most = 0;
    for (const [a, b] of skeleton.edges) most = Math.max(most, shaper.edgeFractions(at(skeleton, a), at(skeleton, b)).length + 1);
    assert.ok(most <= 55, `an edge gets ${most} samples`);
  });

  it("builds a truncated solid's spikes with no crossings up to the largest radius", () => {
    // At Smooth 100 this cube crossed itself in 852 places with Straight
    // sides and 528 with Tapered, along the steps where windows ended.
    for (const patch of [{ openingAxis: "normal", roundingMm: 1.5 }, { soften: 70 }, {}]) {
      clearPipelineCache();
      const state = { base: "cube", truncate: 40, spike: 1.3, soften: 100, wallMm: 0.8, ...patch };
      const r = compile(state);
      const label = JSON.stringify(state);
      assert.equal(r.validation.ok, true, `${label}: ${r.validation.errors[0]?.message}`);
      assert.notEqual(r.metrics.formRadiusMm, null, label);
      assert.equal(selfIntersections({ positions: r.mesh.positions64, indices: r.mesh.indices }, 1).length, 0, label);
      assert.equal(selfIntersections(r.mesh, 1).length, 0, `${label} in single precision`);
    }
  });
});

describe("Smooth as a form (dimpled shapes)", () => {
  const ICOSA = { base: "icosahedron", spike: 0.5 };
  const CUBE = { base: "cube", spike: 0.3 };
  /** Skeleton in mm, its frames and its ridges, as the shell sees them. */
  const dimpled = (patch) => {
    clearPipelineCache();
    const { skeleton } = runPipeline({ ...DEFAULT_STATE, wallMm: 0.6, ...patch });
    const frames = faceFrames(skeleton);
    let rEnd = Infinity;
    for (const fr of frames) rEnd = Math.min(rEnd, fr.inradius);
    return { skeleton, frames, rEnd, parts: dimpleParts(skeleton, frames) };
  };
  const at = (sk, v) => [sk.positions[v * 3], sk.positions[v * 3 + 1], sk.positions[v * 3 + 2]];
  const unitOf = (p) => {
    const l = Math.hypot(p[0], p[1], p[2]);
    return [p[0] / l, p[1] / l, p[2] / l];
  };
  const dotOf = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const radii = (mesh) => {
    const P = mesh.positions64;
    let min = Infinity, max = 0;
    for (let i = 0; i < P.length; i += 3) {
      const l = Math.hypot(P[i], P[i + 1], P[i + 2]);
      min = Math.min(min, l);
      max = Math.max(max, l);
    }
    return { min, max };
  };
  /** Where the ray along d leaves the plain solid: the lowest pit, each pit the highest of its faces. */
  const plainExit = (parts, frames, d) => {
    let best = Infinity;
    for (const pit of parts.pits) {
      let top = -Infinity;
      for (const f of pit.faces) {
        const nd = dotOf(frames[f].normal, d);
        top = Math.max(top, nd > 1e-12 ? frames[f].inradius / nd : Infinity);
      }
      best = Math.min(best, top);
    }
    return best;
  };

  it("reads a dimpled solid as its pits, ridges and peaks", () => {
    const { parts } = dimpled(ICOSA);
    assert.equal(parts.pits.length, 20);
    assert.equal(parts.ridges.length, 30);
    assert.equal(parts.corners.length, 12);
    for (const pit of parts.pits) {
      assert.equal(pit.faces.length, 3);
      assert.equal(pit.ridges.length, 3);
      assert.equal(pit.sides.length, 3);
      // The direction to the apex lies inside every side of the pit.
      for (const m of pit.sides) assert.ok(dotOf(m, pit.dir) > 0.1);
      assert.ok(pit.sharp > 0.5 && pit.sharp < 0.6, `tan² ${pit.sharp}`);
    }
    for (const c of parts.corners) {
      assert.equal(c.ridges.length, 5);
      assert.equal(c.valleys.length, 5);
      // One ball rests on all ten faces of a peak: its centre lies straight down from the corner.
      assert.ok(c.ball && dotOf(c.ball.dir, c.dir) > 1 - 1e-9);
    }
    for (const g of parts.ridges) {
      assert.equal(g.faces.length, 2);
      assert.notEqual(g.pits[0], g.pits[1]);
      // At each end the three pits that are not its own bound the piece with one plane each.
      assert.equal(g.tangents.length, 6);
      assert.ok(g.planes.length > 0);
      assert.ok(g.far > g.own);
    }
    // Spiked, convex and part-spiked shapes, and ones with no record of their apexes, are not read.
    assert.equal(dimpled({ base: "octahedron", spike: Math.sqrt(3) }).parts, null);
    assert.equal(dimpled({ base: "cube" }).parts, null);
    assert.equal(dimpled({ base: "cuboctahedron", spike: 0.76 }).parts, null);
    const { skeleton, frames } = dimpled(ICOSA);
    assert.equal(dimpleParts({ positions: skeleton.positions, faces: skeleton.faces }, frames), null);
  });

  it("with no ball its pieces make up the solid exactly", () => {
    for (const patch of [CUBE, ICOSA, { base: "dodecahedron", spike: 0.4, jitter: 15, jitterMode: "both", seed: 4 },
      { base: "cuboctahedron", spike: 0.4 }, { base: "rhombicosidodeca", spike: 0.5 }]) {
      const { skeleton, frames, parts } = dimpled(patch);
      assert.notEqual(parts, null, JSON.stringify(patch));
      const form = dimpledForms(parts, frames, 0).form(0);
      for (const d of directions(skeleton, 1500)) {
        const want = plainExit(parts, frames, d);
        const got = form.exit(d[0], d[1], d[2]);
        assert.ok(Math.abs(got - want) < 1e-9 * want, `${patch.base}: ${got} against ${want}`);
      }
    }
  });

  it("rounds a ridge with the rolling ball, leaves the faces flat and stays inside the solid", () => {
    const { skeleton, frames, parts, rEnd } = dimpled(ICOSA);
    const R = 0.15 * rEnd;
    const made = dimpledForms(parts, frames, R);
    const form = made.form(R);
    for (const g of parts.ridges.slice(0, 6)) {
      const a = at(skeleton, g.a), b = at(skeleton, g.b);
      const mid = [0, 1, 2].map((k) => 0.5 * (a[k] + b[k]));
      // The crest: the ball's centre sits R·√(1 + bend²) under the edge, and the crest R above that.
      const crest = form.exit(...g.axis);
      assert.ok(Math.abs(crest - (g.reach - R * (Math.sqrt(1 + g.bend * g.bend) - 1))) < 1e-9, `crest ${crest}`);
      assert.ok(dotOf([form.nx, form.ny, form.nz], g.axis) > 1 - 1e-12);
      // A face past the strip the ball rounds off it, and well short of its valleys: untouched.
      for (const [k, f] of g.faces.entries()) {
        const apex = parts.pits[g.pits[k]].point;
        const down = unitOf([0, 1, 2].map((q) => apex[q] - mid[q]));
        const p = [0, 1, 2].map((q) => mid[q] + 1.6 * R * g.bend * down[q]);
        const t = form.exit(...unitOf(p));
        assert.ok(Math.abs(t - Math.hypot(...p)) < 1e-9, `face ${t} against ${Math.hypot(...p)}`);
        assert.ok(dotOf([form.nx, form.ny, form.nz], frames[f].normal) > 1 - 1e-12);
      }
    }
    // Nowhere above the solid by more than the blend can add, and under it at every ridge and peak.
    for (const d of directions(skeleton, 3000)) {
      const over = form.exit(d[0], d[1], d[2]) - plainExit(parts, frames, d);
      assert.ok(over < 0.5 * made.widest + 1e-9, `stands ${over} over the solid`);
    }
    for (const c of parts.corners) assert.ok(form.exit(...c.dir) < Math.hypot(...c.point) - R);
  });

  it("rests one ball in each peak of a regular solid, shared by every piece there", () => {
    for (const patch of [CUBE, ICOSA, { base: "dodecahedron", spike: 0.4 }, { base: "octahedron", spike: 0.3 }]) {
      const { frames, parts, rEnd } = dimpled(patch);
      const R = 0.2 * rEnd;
      const made = dimpledForms(parts, frames, R);
      const form = made.form(R);
      for (const [ci, c] of parts.corners.entries()) {
        // No blend between the pieces: they agree.
        assert.equal(made.caps[ci].kappa, 0, patch.base);
        // The ball touches the faces from R / sine down the corner's ray; its top is R above that.
        const want = Math.hypot(...c.point) - R / c.ball.sine + R;
        const got = form.exit(...c.dir);
        assert.ok(Math.abs(got - want) < 1e-9, `${patch.base}: peak ${got} against ${want}`);
        assert.ok(dotOf([form.nx, form.ny, form.nz], c.dir) > 1 - 1e-12);
        for (const ri of c.ridges) {
          const piece = form.cones[ri].form;
          assert.ok(Math.abs(piece.exit(c.dir[0], c.dir[1], c.dir[2], piece.last) - want) < 1e-9);
        }
      }
    }
  });

  it("fills a pit's valleys, tapering the fill out toward the peaks", () => {
    const { frames, parts, rEnd } = dimpled(ICOSA);
    const R = 0.25 * rEnd;
    const made = dimpledForms(parts, frames, R);
    const form = made.form(R);
    const c = parts.corners[0], ci = 0;
    const val = c.valleys[0], pit = parts.pits[val.pit];
    const kappa = 2 * R * pit.sharp;
    let before = -1;
    const fills = [];
    for (const share of [0.05, 0.2, 0.4, 0.6, 0.8, 1]) {
      const p = [0, 1, 2].map((k) => c.point[k] + share * val.length * val.dir[k]);
      const d = unitOf(p);
      const t = form.exit(...d);
      // The fill: how far the form stands over the highest of its pieces there.
      let top = 0;
      for (const cone of form.cones) top = Math.max(top, cone.form.exit(d[0], d[1], d[2], cone.form.last));
      const fill = t - top;
      fills.push(fill);
      const angle = Math.acos(Math.min(1, dotOf(d, c.dir)));
      // None inside the peak's cap, and the blended normal points up the valley's middle.
      if (angle <= made.caps[ci].rho0) assert.ok(Math.abs(fill) < 1e-9, `fill ${fill} inside the cap`);
      assert.ok(fill >= before - 1e-9, `fill shrinks down the valley: ${fills}`);
      before = fill;
    }
    // Whole at the pit's bottom, where three valleys meet: more than a single valley's quarter width.
    assert.ok(fills[fills.length - 1] > 0.25 * kappa && fills[fills.length - 1] < 0.5 * kappa, `fills ${fills}, κ ${kappa}`);
    assert.ok(fills[0] < 1e-9 && fills[2] > 0, `fills ${fills}`);
  });

  it("reports the normal of the surface it is, where blend widths change too", () => {
    // The normal against the surface itself, from exits a hair apart.
    const check = (form, d, label, tol = 0.2) => {
      const t0 = form.exit(d[0], d[1], d[2]);
      const n = [form.nx, form.ny, form.nz];
      const u = unitOf(Math.abs(d[0]) < 0.7 ? [0, d[2], -d[1]] : [-d[2], 0, d[0]]);
      const w = [d[1] * u[2] - d[2] * u[1], d[2] * u[0] - d[0] * u[2], d[0] * u[1] - d[1] * u[0]];
      const h = 2e-5;
      const pt = (e) => {
        const dd = unitOf(e);
        const t = form.exit(dd[0], dd[1], dd[2]);
        return [t * dd[0], t * dd[1], t * dd[2]];
      };
      const pu = pt([0, 1, 2].map((k) => d[k] + h * u[k])), mu = pt([0, 1, 2].map((k) => d[k] - h * u[k]));
      const pw = pt([0, 1, 2].map((k) => d[k] + h * w[k])), mw = pt([0, 1, 2].map((k) => d[k] - h * w[k]));
      const a = [pu[0] - mu[0], pu[1] - mu[1], pu[2] - mu[2]], b = [pw[0] - mw[0], pw[1] - mw[1], pw[2] - mw[2]];
      const m = unitOf([a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]);
      const off = (Math.acos(Math.min(1, Math.abs(dotOf(m, n)))) * 180) / Math.PI;
      assert.ok(off < tol, `${label}: normal ${off}° off the surface at radius ${t0}`);
    };
    for (const patch of [ICOSA, { base: "icosidodeca", spike: 0.5 }, { base: "cube", spike: 0.3, jitter: 15, jitterMode: "both", seed: 5 }]) {
      const { frames, parts, rEnd } = dimpled(patch);
      const R = 0.3 * rEnd;
      const made = dimpledForms(parts, frames, R);
      const form = made.form(R);
      let checked = 0;
      for (const [ci, c] of parts.corners.entries()) {
        const cap = made.caps[ci];
        for (const val of c.valleys.slice(0, 2)) {
          // Down a valley, a little to one side of its line: through the
          // peak's own blend (an irregular peak's) and through the stretch
          // where the pit's blend fades in.
          const side = unitOf([c.dir[1] * val.dir[2] - c.dir[2] * val.dir[1], c.dir[2] * val.dir[0] - c.dir[0] * val.dir[2], c.dir[0] * val.dir[1] - c.dir[1] * val.dir[0]]);
          for (const share of [0.5, 0.9, 1.3, 1.8, 2.5]) {
            const ang = share * cap.rho0;
            const down = unitOf([0, 1, 2].map((k) => val.dir[k] - dotOf(val.dir, c.dir) * c.dir[k]));
            const d = unitOf([0, 1, 2].map((k) => Math.cos(ang) * c.dir[k] + Math.sin(ang) * (down[k] + 0.3 * side[k])));
            check(form, d, `${patch.base}, ${share} caps out`);
            checked++;
          }
        }
        if (ci >= 3) break;
      }
      assert.ok(checked > 20);
    }
  });

  it("blends the pieces round an irregular peak as far as their balls stand apart", () => {
    // An icosidodecahedron's peaks join triangles' pits and pentagons': no one ball touches all eight faces.
    const { frames, parts, rEnd } = dimpled({ base: "icosidodeca", spike: 0.5 });
    const R = 0.3 * rEnd;
    const made = dimpledForms(parts, frames, R);
    const form = made.form(R);
    const c = parts.corners[0], cap = made.caps[0];
    assert.ok(cap.kappa > 0.2 * R && cap.kappa <= 2 * R, `κ ${cap.kappa} at R ${R}`);
    // Round the peak the surface has no step and no crease.
    const u = unitOf(Math.abs(c.dir[0]) < 0.7 ? [0, c.dir[2], -c.dir[1]] : [-c.dir[2], 0, c.dir[0]]);
    const w = [c.dir[1] * u[2] - c.dir[2] * u[1], c.dir[2] * u[0] - c.dir[0] * u[2], c.dir[0] * u[1] - c.dir[1] * u[0]];
    for (const share of [0.3, 0.7, 1, 1.4]) {
      const ang = share * cap.rho0, N = 6000;
      let prev = null, step = 0, turn = 0;
      for (let i = 0; i <= N; i++) {
        const az = (2 * Math.PI * i) / N;
        const d = [0, 1, 2].map((k) => Math.cos(ang) * c.dir[k] + Math.sin(ang) * (Math.cos(az) * u[k] + Math.sin(az) * w[k]));
        const t = form.exit(d[0], d[1], d[2]);
        const n = [form.nx, form.ny, form.nz];
        if (prev) {
          step = Math.max(step, Math.abs(t - prev.t));
          turn = Math.max(turn, Math.acos(Math.min(1, dotOf(n, prev.n))));
        }
        prev = { t, n };
      }
      // (The knob's sides are steep as seen from the centre: up to a few times the spacing.)
      const spacing = (2 * Math.PI * Math.sin(ang) * Math.hypot(...c.point)) / N;
      assert.ok(step < 8 * spacing, `radius steps ${step} mm between samples ${spacing} mm apart at ${share} caps`);
      assert.ok(turn < (3 * Math.PI) / 180, `normal turns ${(turn * 180) / Math.PI}° between neighbouring samples at ${share} caps`);
    }
  });

  it("a piece holds no weight beyond its window", () => {
    for (const patch of [CUBE, ICOSA, { base: "icosidodeca", spike: 0.5 }, { base: "dodecahedron", spike: 0.4, jitter: 15, jitterMode: "both", seed: 4 }]) {
      const { skeleton, frames, parts, rEnd } = dimpled(patch);
      for (const share of [0.1, 0.4, 0.8]) {
        const R = share * rEnd;
        const made = dimpledForms(parts, frames, R);
        // The same pieces asked over wider windows give the same surface.
        let form, wide;
        try {
          form = made.form(R);
          wide = made.form(R, 1.3);
        } catch (err) {
          // At a large radius an irregular solid's pieces reach too far
          // round it and the form is refused: never at the smaller two.
          assert.ok(err.formRefused && share === 0.8, `${patch.base} at ${share}: ${err.message}`);
          continue;
        }
        for (const d of directions(skeleton, 1200)) {
          const a = form.exit(d[0], d[1], d[2]), b = wide.exit(d[0], d[1], d[2]);
          assert.ok(Math.abs(a - b) < 1e-9, `${patch.base} at ${share}: ${a} against ${b}`);
        }
      }
    }
  });

  it("takes a piece that stands apart for the surface only where it stands above the others' blend", () => {
    // Two blocks with flat tops, the second's `drop` under the first's.
    const block = (top) => ballForm(insetBody([
      { n: [0, 0, 1], d: top }, { n: [0, 0, -1], d: 20 },
      { n: [1, 0, 0], d: 20 }, { n: [-1, 0, 0], d: 20 }, { n: [0, 1, 0], d: 20 }, { n: [0, -1, 0], d: 20 },
    ], 0.01), 0.01);
    const kappa = 0.8;
    const top = (drop, widths, apart) => {
      const form = blendedForm(
        null,
        [10, 10 - drop].map((t) => ({ form: block(t), kappa: 0, axis: [0, 0, 1], cosWindow: -1 })),
        0.01,
        { at() {}, kappa: (i) => widths[i], apart: () => apart, slope() {} },
      );
      return form.exit(0, 0, 1);
    };
    // Apart, and level with the first's top or a little under it, the
    // second changes nothing.
    for (const drop of [0, 0.1, 0.3, 1]) assert.ok(Math.abs(top(drop, [kappa, 0], true) - 10) < 1e-12, `${top(drop, [kappa, 0], true)} with the second ${drop} under`);
    // Above it, it is the surface.
    assert.ok(Math.abs(top(-0.2, [kappa, 0], true) - 10.2) < 1e-12);
    assert.ok(Math.abs(top(-0.2, [0, 0], true) - 10.2) < 1e-12);
    // Not apart, it is a floor, as any part with no width was: level, it
    // takes half the weight and the two stand κ/8 up.
    assert.ok(Math.abs(top(0, [kappa, 0], false) - (10 + 0.125 * kappa)) < 1e-12, `${top(0, [kappa, 0], false)}`);
    assert.ok(Math.abs(top(1, [kappa, 0], false) - 10) < 1e-12);
    // Two that both have a width blend whatever `apart` says: a quarter of the width up where level.
    for (const apart of [false, true]) assert.ok(Math.abs(top(0, [kappa, kappa], apart) - (10 + 0.25 * kappa)) < 1e-12, `${top(0, [kappa, kappa], apart)}`);
  });

  /** The most the surface steps across the edge of any piece's window, at `places` places round each (mm). */
  const stepAtEdges = (form, places) => {
    let worst = 0;
    for (const c of form.cones) {
      const edge = Math.acos(c.cosWindow);
      if (edge >= Math.PI - 1e-6) continue;
      const A = c.axis, u = unitOf(Math.abs(A[0]) < 0.7 ? [0, A[2], -A[1]] : [A[2], 0, -A[0]]);
      const w = [A[1] * u[2] - A[2] * u[1], A[2] * u[0] - A[0] * u[2], A[0] * u[1] - A[1] * u[0]];
      for (let q = 0; q < places; q++) {
        const az = (2 * Math.PI * (q + 0.37)) / places;
        const along = (a) => form.exit(...[0, 1, 2].map((t) => Math.cos(a) * A[t] + Math.sin(a) * (Math.cos(az) * u[t] + Math.sin(az) * w[t])));
        // Two looks either side of the edge: the jump across it, less the slope.
        const h = 1e-7;
        const a0 = along(edge - 3 * h), a1 = along(edge - h), b1 = along(edge + h), b0 = along(edge + 3 * h);
        worst = Math.max(worst, Math.abs((b1 - a1) - 0.5 * ((a1 - a0) + (b0 - b1))));
      }
    }
    return worst;
  };

  it("has no step in the surface where a piece's window ends", () => {
    // On a rhombicosidodecahedron half the ridges' pieces lie along a face
    // of a pit they do not border (no one plane bounds them there): as
    // floors they lifted it by κ/8 as far as their windows went, and the
    // surface stepped by 0.05 to 0.15 mm where those ended (none at the
    // largest radius here). On the distorted cuboctahedron it stepped by
    // 0.02 to 0.23 mm.
    for (const patch of [{ base: "rhombicosidodeca", spike: 0.6 }, { base: "cuboctahedron", spike: 0.5, jitter: 10, jitterMode: "both", seed: 3 }]) {
      const { frames, parts, rEnd } = dimpled(patch);
      for (const share of [0.01, 0.03, 0.1, 0.3]) {
        const R = share * rEnd;
        const step = stepAtEdges(dimpledForms(parts, frames, R).form(R), 360);
        assert.ok(step < 1e-6, `${patch.base} at ${share}: steps ${step} mm`);
      }
    }
  });

  it("rules a piece out by one of its planes only where it changes nothing", () => {
    for (const patch of [ICOSA, { base: "icosidodeca", spike: 0.5 }, { base: "rhombicosidodeca", spike: 0.6 }, { base: "cuboctahedron", spike: 0.5, jitter: 10, jitterMode: "both", seed: 3 }]) {
      const { skeleton, frames, parts, rEnd } = dimpled(patch);
      for (const share of [0.03, 0.3]) {
        const R = share * rEnd;
        const form = dimpledForms(parts, frames, R).form(R);
        // The same pieces and windows with every piece asked: one that
        // reports no flat pieces is never ruled out.
        const again = dimpledForms(parts, frames, R).form(R);
        const all = blendedForm(null, again.cones.map((c) => ({ ...c, form: Object.assign(Object.create(c.form), { flats: 0 }) })), R, again.field);
        for (const d of directions(skeleton, 3000)) {
          const t = form.exit(d[0], d[1], d[2]);
          const n = [form.nx, form.ny, form.nz];
          const want = all.exit(d[0], d[1], d[2]);
          assert.ok(Math.abs(t - want) < 1e-9, `${patch.base} at ${share}: ${t} for ${want}`);
          const turn = Math.hypot(n[0] - all.nx, n[1] - all.ny, n[2] - all.nz);
          assert.ok(turn < 1e-6, `${patch.base} at ${share}: normal off by ${turn}`);
        }
        assert.ok(form.ruled > 0 && all.ruled === 0, `${patch.base} at ${share}: ruled ${form.ruled} and ${all.ruled}`);
      }
    }
  });

  it("brings a dimpled shape's peaks all the way in", () => {
    // The fillet pass left these peaks at 46.6 mm at Smooth 25 and 42.2 mm at 100.
    const peaks = [0, 10, 25, 60, 100].map((soften) => {
      clearPipelineCache();
      const r = compile({ ...ICOSA, depth: "solid", openings: false, soften });
      assert.equal(r.validation.ok, true, r.validation.errors[0]?.message);
      if (soften > 0) assert.notEqual(r.metrics.formRadiusMm, null);
      return radii(r.mesh);
    });
    assert.ok(Math.abs(peaks[0].max - 50) < 1e-9);
    for (let i = 1; i < peaks.length; i++) assert.ok(peaks[i].max < peaks[i - 1].max - 0.1, `peaks ${peaks.map((t) => t.max.toFixed(1))}`);
    assert.ok(peaks[2].max < 43, `peak at Smooth 25: ${peaks[2].max}`);
    // At 100 it is a ball.
    assert.ok(peaks[4].max < 1.02 * peaks[4].min, `Smooth 100: ${peaks[4].min} to ${peaks[4].max}`);
  });

  it("builds dimpled shapes closed with no crossings: open and closed, both wall modes, with Rounding", () => {
    const shapes = [
      CUBE, ICOSA, { base: "dodecahedron", spike: 0.4 }, { base: "octahedron", spike: 0.3 },
      { base: "cuboctahedron", spike: 0.4 }, { base: "icosidodeca", spike: 0.5, edgeDiv: 5 },
      // (The great dodecahedron: an icosahedron dimpled until its faces line up in twelve planes.)
      { base: "icosahedron", spike: 0.5627778 },
    ];
    const builds = [
      { depth: "solid", openings: false },
      {},
      { wallMode: "scaled", roundingMm: 1.5 },
      { openings: false, roundingMm: 1 },
    ];
    for (const shape of shapes) {
      for (const [bi, build] of builds.entries()) {
        const soften = [5, 40, 90, 60][bi];
        clearPipelineCache();
        const state = { ...shape, ...build, soften };
        const r = compile(state);
        const label = JSON.stringify(state);
        assert.equal(r.validation.ok, true, `${label}: ${r.validation.errors[0]?.message}`);
        assert.notEqual(r.metrics.formRadiusMm, null, label);
        assert.equal(r.metrics.watertight, true, label);
        assert.equal(selfIntersections({ positions: r.mesh.positions64, indices: r.mesh.indices }, 1).length, 0, label);
      }
    }
  });

  it("holds Smooth back, and says so, where an irregular solid's form would cost too much", () => {
    // A rhombicosidodecahedron's 120 pieces count halfway round it at eight tenths of the full radius.
    const shape = { base: "rhombicosidodeca", spike: 0.5, depth: "solid", openings: false, edgeDiv: 4 };
    clearPipelineCache();
    const held = compile({ ...shape, soften: 80 });
    assert.equal(held.validation.ok, true, held.validation.errors[0]?.message);
    const note = held.validation.warnings.find((w) => w.key === "soften");
    assert.match(note?.message ?? "", /^Smooth is held at about \d+% on this shape/);
    clearPipelineCache();
    const lower = compile({ ...shape, soften: 40 });
    assert.equal(lower.validation.warnings.some((w) => w.key === "soften"), false);
    // Held, the form is still a form, and further on than at a lower setting that needed no holding.
    assert.notEqual(held.metrics.formRadiusMm, null);
    assert.ok(held.metrics.formRadiusMm > lower.metrics.formRadiusMm, `${held.metrics.formRadiusMm} against ${lower.metrics.formRadiusMm}`);
    // A regular solid is never held: its pieces agree where they overlap.
    clearPipelineCache();
    const ball = compile({ ...ICOSA, soften: 100, depth: "solid", openings: false });
    assert.equal(ball.validation.warnings.some((w) => w.key === "soften"), false);
  });

  it("asks for a form again under the share at which it stood proud, down the same shares", () => {
    const { skeleton, frames } = dimpled(ICOSA);
    const opts = { smoothFrac: 0.6, roundingMm: 0, edgeDiv: 10, hollow: false, even: false, wallMm: 1.4, scale: null };
    const whole = smoothShaper(skeleton, frames, opts);
    assert.equal(whole.share, 1);
    assert.equal(whole.heldProud, false);
    let last = whole;
    for (const share of [0.85, 0.7, 0.55, 0.4, 0.25]) {
      const next = smoothShaper(skeleton, frames, { ...opts, shareUnder: last.share });
      assert.ok(Math.abs(next.share - share) < 1e-9, `${next.share} under ${last.share}`);
      assert.ok(Math.abs(next.radiusMm - share * whole.radiusMm) < 1e-9);
      assert.equal(next.heldProud, true);
      last = next;
    }
    // Under the last of them there is no form: the caller builds the shape another way.
    assert.equal(smoothShaper(skeleton, frames, { ...opts, shareUnder: last.share }), null);
    // Places the form stood proud over come along (`proudAt`). One it clears at
    // the next share changes nothing.
    const next = smoothShaper(skeleton, frames, { ...opts, shareUnder: 1, proudAt: [at(skeleton, 0)] });
    assert.ok(Math.abs(next.share - 0.85) < 1e-9);
    // One it stands proud over even at the smallest share (here a point
    // deep inside the solid) ends the asking: no share is tried.
    const centre = frames[0].origin, deep = centre.map((x) => 0.2 * x);
    assert.equal(smoothShaper(skeleton, frames, { ...opts, shareUnder: 1, proudAt: [deep] }), null);
  });

  it("holds a dimpled form to what its blends can add over the plain solid", () => {
    /** The most a form rises over the plain solid, along rays through a grid on every face, and half its widest blend. */
    const riseOf = (shape, share) => {
      const { skeleton, frames, rEnd, parts } = dimpled(shape);
      const R = share * rEnd;
      const set = dimpledForms(parts, frames, R);
      const form = set.form(R);
      let most = -Infinity;
      const N = 8;
      for (const face of skeleton.faces) {
        const c = [0, 0, 0];
        for (const v of face) at(skeleton, v).forEach((x, k) => { c[k] += x / face.length; });
        for (let e = 0; e < face.length; e++) {
          const a = at(skeleton, face[e]), b = at(skeleton, face[(e + 1) % face.length]);
          for (let i = 0; i <= N; i++) {
            for (let j = 0; i + j <= N; j++) {
              const u = i / N, v = j / N, w = 1 - u - v;
              const q = [0, 1, 2].map((k) => u * a[k] + v * b[k] + w * c[k]);
              const l = Math.hypot(q[0], q[1], q[2]);
              most = Math.max(most, form.exit(q[0] / l, q[1] / l, q[2] / l, form.last) - l);
            }
          }
        }
      }
      return { most, half: 0.5 * set.widest };
    };
    // A blend of n forms that stand level adds 1 - 1/n of half its width: never the whole half.
    for (const shape of [ICOSA, CUBE, { base: "dodecahedron", spike: 0.4 }, { base: "icosidodeca", spike: 0.5 }]) {
      for (const share of [0.2, 0.5]) {
        const { most, half } = riseOf(shape, share);
        assert.ok(most > 0 && most < 0.9 * half, `${shape.base} at ${share}: rises ${most} of ${half}`);
      }
    }
    // A cube truncated to octagons and triangles, with deep dimples: no face
    // of some pits bounds a piece, and it stands 12 mm out of the solid.
    const out = riseOf({ base: "cube", truncate: 40, spike: 0.5627778 }, 0.3);
    assert.ok(out.most > 1.2 * out.half && out.most > 10, `rises ${out.most} of ${out.half}`);
    // Three quarters of the widest blend let that form through as a blob at
    // Smooth 20 and 30. Six tenths do not: the fillet pass builds the shape.
    for (const soften of [20, 30]) {
      clearPipelineCache();
      const r = compile({
        base: "cube", truncate: 40, spike: 0.5627778, depth: "solid", openings: false, roundingMm: 1.5, edgeDiv: 4, soften,
      });
      assert.equal(r.validation.ok, true, r.validation.errors[0]?.message);
      assert.equal(r.metrics.formRadiusMm, null, `Smooth ${soften}`);
      assert.equal(r.metrics.watertight, true);
    }
  });

  it("says the Smooth it is held at as the slider reads it, with Rounding on too", () => {
    // The share it is held at is of Smooth's and Rounding's radius together:
    // Smooth 80 times it said 44%, which is held again when set. The Smooth
    // it names builds the held form, and is not held.
    const shape = { base: "rhombicosidodeca", spike: 0.5, depth: "solid", openings: false, edgeDiv: 4, roundingMm: 1.5 };
    clearPipelineCache();
    const held = compile({ ...shape, soften: 80 });
    const n = Number(/^Smooth is held at about (\d+)% /.exec(held.validation.warnings.find((w) => w.key === "soften")?.message ?? "")?.[1]);
    assert.ok(n > 0 && n < 80, `held at ${n}`);
    clearPipelineCache();
    const at = compile({ ...shape, soften: n });
    assert.equal(at.validation.warnings.some((w) => w.key === "soften"), false, `Smooth ${n} is held too`);
    assert.ok(Math.abs(at.metrics.formRadiusMm - held.metrics.formRadiusMm) < 0.05, `${at.metrics.formRadiusMm} vs ${held.metrics.formRadiusMm}`);
  });

  it("holds Smooth back, and says so, where a dimpled form would stand proud of its shape", () => {
    // A distorted dodecahedron truncated to triangles and decagons, dimpled.
    // Its form at Smooth 85 rises further over its pits than its blends
    // can add, and at Smooth 30 does not.
    const shape = {
      base: "dodecahedron", truncate: 40, jitter: 20, jitterMode: "surface", seed: 2045, spike: 0.7, wallMm: 0.6,
      roundingMm: 0, borderFraction: 0.2, filletMm: 4.5,
    };
    const build = (soften) => {
      clearPipelineCache();
      const r = compile({ ...shape, soften });
      assert.equal(r.validation.ok, true, r.validation.errors[0]?.message);
      return r;
    };
    const free = build(30);
    assert.notEqual(free.metrics.formRadiusMm, null);
    assert.equal(free.validation.warnings.some((w) => w.key === "soften"), false);
    const held = build(85);
    assert.notEqual(held.metrics.formRadiusMm, null);
    const note = held.validation.warnings.find((w) => w.key === "soften");
    assert.match(note?.message ?? "", /^Smooth is held at about \d+% on this shape — past that its form would bulge out/);
    // Held, it is further on than the setting that needed no holding.
    assert.ok(held.metrics.formRadiusMm > free.metrics.formRadiusMm, `${held.metrics.formRadiusMm}`);
    assert.equal(held.metrics.watertight, true);
    assert.equal(selfIntersections({ positions: held.mesh.positions64, indices: held.mesh.indices }, 1).length, 0);
    // Where the form stands proud at a quarter of its radius too, no smaller
    // one is tried: the fillet pass builds the shape.
    assert.equal(build(50).metrics.formRadiusMm, null);
  });

  it("an Even wall inside a dimpled form is never thinner than set", () => {
    for (const [patch, wallMm] of [[{ ...CUBE, soften: 5 }, 1.4], [{ ...ICOSA, soften: 40 }, 1.4],
      [{ base: "dodecahedron", spike: 0.4, soften: 60 }, 2.4]]) {
      clearPipelineCache();
      const r = compile({ ...patch, wallMm });
      assert.equal(r.validation.ok, true, r.validation.errors[0]?.message);
      assert.notEqual(r.metrics.formRadiusMm, null);
      assert.equal(r.metrics.wallMm.min, wallMm);
      assert.ok(r.metrics.wallMm.max >= wallMm && r.metrics.wallMm.max < 2.5 * wallMm, `wall up to ${r.metrics.wallMm.max}`);
      assert.equal(selfIntersections({ positions: r.mesh.positions64, indices: r.mesh.indices }, 1).length, 0);
    }
  });

  it("gives each ray of a face the rings its own turning asks for", () => {
    const { skeleton, frames } = dimpled(ICOSA);
    const shaper = smoothShaper(skeleton, frames, {
      smoothFrac: 0.25, roundingMm: 0, edgeDiv: 10, hollow: false, even: false, wallMm: 1.4, scale: null,
    });
    assert.equal(shaper.dimpled, true);
    const first = skeleton.apexStart;
    const ring = skeleton.faces[0], centre = frames[0].origin;
    const apex = at(skeleton, ring.find((v) => v >= first));
    const [a, b] = ring.filter((v) => v < first).map((v) => at(skeleton, v));
    // From a corner, from the middle of the ridge and from the middle of a valley.
    const starts = [a, [0, 1, 2].map((k) => 0.5 * (a[k] + b[k])), [0, 1, 2].map((k) => 0.5 * (a[k] + apex[k]))];
    const { n, frac } = shaper.rings(starts, starts.map(() => centre));
    const distinct = starts.map((_, k) => new Set(frac.slice(k * (n - 1), (k + 1) * (n - 1))).size);
    assert.equal(distinct[0], n - 1, "the ray from the peak sets the band's count");
    assert.ok(distinct[1] < distinct[0] && distinct[2] < distinct[0], `rings ${distinct} of ${n - 1}`);
    for (let k = 0; k < starts.length; k++) {
      for (let j = 1; j < n - 1; j++) assert.ok(frac[k * (n - 1) + j] >= frac[k * (n - 1) + j - 1]);
    }
    // In the mesh, rings that share a place share a vertex: no triangle is flat.
    clearPipelineCache();
    const r = compile({ ...ICOSA, depth: "solid", openings: false, soften: 25 });
    const P = r.mesh.positions64, I = r.mesh.indices;
    for (let t = 0; t < I.length; t += 3) {
      assert.ok(I[t] !== I[t + 1] && I[t + 1] !== I[t + 2] && I[t] !== I[t + 2]);
    }
    assert.ok(I.length / 3 < 60000, `triangles ${I.length / 3}`);
    assert.ok(P.length > 0);
  });

  it("builds irregular dimpled hulls the fillet pass could not", () => {
    // Both crossed themselves under the fillet pass.
    for (const patch of [
      { base: "random", seed: 3, spike: 0.6, soften: 30, wallMm: 0.6, edgeDiv: 5 },
      { base: "sphere", spike: 0.5, soften: 30, wallMm: 0.8, edgeDiv: 5 },
    ]) {
      clearPipelineCache();
      const r = compile(patch);
      const label = JSON.stringify(patch);
      assert.equal(r.validation.ok, true, `${label}: ${r.validation.errors[0]?.message}`);
      assert.notEqual(r.metrics.formRadiusMm, null, label);
      assert.equal(selfIntersections({ positions: r.mesh.positions64, indices: r.mesh.indices }, 1).length, 0, label);
    }
  });
});

describe("Smooth as a form (Straight openings)", () => {
  /**
   * Per face of the built mesh: how many edges run exactly down the face's
   * normal (the walls of a straight opening, one per rim point).
   */
  const straightEdges = (state) => {
    clearPipelineCache();
    const r = compile(state);
    assert.equal(r.validation.ok, true, `${JSON.stringify(state)}: ${r.validation.errors[0]?.message}`);
    const { skeleton } = runPipeline({ ...DEFAULT_STATE, ...state });
    const frames = faceFrames(skeleton);
    const { positions64: P, indices: I, faceId } = r.mesh;
    const count = new Array(frames.length).fill(0);
    for (let t = 0; t < I.length; t += 3) {
      const n = frames[faceId[t / 3]].normal;
      for (let e = 0; e < 3; e++) {
        const a = I[t + e], b = I[t + ((e + 1) % 3)];
        const d = [P[b * 3] - P[a * 3], P[b * 3 + 1] - P[a * 3 + 1], P[b * 3 + 2] - P[a * 3 + 2]];
        const l = Math.hypot(d[0], d[1], d[2]);
        if (l > 0.3 && 1 - Math.abs(d[0] * n[0] + d[1] * n[1] + d[2] * n[2]) / l < 1e-10) count[faceId[t / 3]]++;
      }
    }
    // (Every wall edge belongs to two triangles of its face.)
    return { r, perFace: count.map((c) => c / 2) };
  };

  it("keeps a convex shape's walls straight down each face's normal at every setting", () => {
    for (const shape of [{ base: "cube" }, { base: "dodecahedron", wallMode: "scaled" }, { base: "icosahedron" },
      { base: "random", seed: 1337 }]) {
      for (const soften of [2, 30, 70, 100]) {
        const state = { ...shape, openingAxis: "normal", soften };
        const { r, perFace } = straightEdges(state);
        const label = JSON.stringify(state);
        assert.notEqual(r.metrics.formRadiusMm, null, label);
        // A wall under every point of every rim (a rim has dozens).
        assert.ok(Math.min(...perFace) >= 30, `${label}: straight walls per face ${perFace}`);
        assert.equal(r.validation.warnings.some((w) => w.key === "openingAxis"), false, label);
        assert.equal(selfIntersections({ positions: r.mesh.positions64, indices: r.mesh.indices }, 1).length, 0, label);
        // Centre sides on the same form lean with the rays: none straight.
        if (soften === 30) {
          const centre = straightEdges({ ...state, openingAxis: "center" });
          assert.equal(Math.max(...centre.perFace), 0, label);
        }
      }
    }
  });

  it("finds where a wall straight down from the outer skin meets the inner skin", () => {
    for (const [patch, opts] of [
      [{ base: "cube" }, { hollow: true, even: true, wallMm: 1.4, scale: null }],
      [{ base: "dodecahedron" }, { hollow: true, even: false, wallMm: 1.4, scale: 0.96 }],
      [{ base: "octahedron", spike: Math.sqrt(3) }, { hollow: true, even: true, wallMm: 1.4, scale: null }],
    ]) {
      clearPipelineCache();
      const { skeleton } = runPipeline({ ...DEFAULT_STATE, ...patch });
      const frames = faceFrames(skeleton);
      const shaper = smoothShaper(skeleton, frames, { smoothFrac: 0.4, roundingMm: 0, edgeDiv: 10, ...opts });
      const f = frames[0], n = f.normal;
      let met = 0;
      // From points of the face, a little off its middle toward each corner.
      for (const v of skeleton.faces[0]) {
        const c = [skeleton.positions[v * 3], skeleton.positions[v * 3 + 1], skeleton.positions[v * 3 + 2]];
        const q = shaper.outerPoint([0, 1, 2].map((k) => f.origin[k] + 0.3 * (c[k] - f.origin[k])));
        const at = shaper.below(q, n, 5 * opts.wallMm);
        if (!at) continue;
        met++;
        // Straight down the normal from q ...
        const d = [q[0] - at[0], q[1] - at[1], q[2] - at[2]], l = Math.hypot(d[0], d[1], d[2]);
        assert.ok(l > 0.5 * opts.wallMm && l < 5 * opts.wallMm, `${patch.base}: wall ${l}`);
        assert.ok(1 - (d[0] * n[0] + d[1] * n[1] + d[2] * n[2]) / l < 1e-12);
        // ... and on the inner skin: a point laid out on its ray lands there.
        const lands = shaper.innerPoint([at[0] * 0.9, at[1] * 0.9, at[2] * 0.9]);
        assert.ok(Math.hypot(lands[0] - at[0], lands[1] - at[1], lands[2] - at[2]) < 1e-8, patch.base);
      }
      assert.ok(met >= 3, `${patch.base}: ${met} walls met the inner skin`);
    }
    // Where the inner skin stays plain (Even walls thicker than the form's radius on a convex solid) there is no form to meet.
    clearPipelineCache();
    const { skeleton } = runPipeline({ ...DEFAULT_STATE, base: "cube" });
    const frames = faceFrames(skeleton);
    const thin = smoothShaper(skeleton, frames, { smoothFrac: 0.02, roundingMm: 0, edgeDiv: 10, hollow: true, even: true, wallMm: 1.4, scale: null });
    assert.equal(thin.inner, null);
    assert.equal(thin.below(thin.outerPoint(frames[0].origin), frames[0].normal, 5), null);
  });

  it("keeps most of a spiked or dimpled shape's walls straight and says how far the rest lean", () => {
    // A face seen nearly edge on has tight edges: beside them a wall leans to keep an inner rim, as on plain faces.
    for (const [shape, soften, most] of [
      [{ base: "octahedron", spike: Math.sqrt(3) }, 40, 12],
      [{ base: "icosahedron", spike: 2 }, 40, 50],
      [{ base: "icosahedron", spike: 0.5 }, 5, 50],
      [{ base: "cube", spike: 0.3 }, 20, 55],
    ]) {
      const state = { ...shape, openingAxis: "normal", soften };
      const { r, perFace } = straightEdges(state);
      const label = JSON.stringify(state);
      assert.notEqual(r.metrics.formRadiusMm, null, label);
      assert.ok(Math.min(...perFace) >= 25, `${label}: straight walls per face ${perFace.slice(0, 6)}`);
      const { info } = runPipeline({ ...DEFAULT_STATE, ...state }).solid;
      assert.equal(info.axisCentreFaces, 0, label);
      assert.ok(info.axisTiltMaxDeg <= most, `${label}: leans ${info.axisTiltMaxDeg}°`);
      assert.equal(selfIntersections({ positions: r.mesh.positions64, indices: r.mesh.indices }, 1).length, 0, label);
    }
  });

  it("turns only the walls that would lie along a skin, and keeps the rest of the face straight", () => {
    // Beside a tight edge a wall is drawn back and leans, and on a bent
    // skin it can come to lie along it. Those walls turn toward the centre;
    // the others still run down the face's normal.
    for (const [shape, soften, least] of [
      [{ base: "icosahedron", spike: 2.5 }, 60, 12],
      [{ base: "cuboctahedron", spike: 0.4 }, 60, 18],
      [{ base: "icosahedron", spike: 0.2 }, 20, 6],
    ]) {
      const state = { ...shape, openingAxis: "normal", soften };
      const { r, perFace } = straightEdges(state);
      const label = JSON.stringify(state);
      assert.notEqual(r.metrics.formRadiusMm, null, label);
      const { info } = runPipeline({ ...DEFAULT_STATE, ...state }).solid;
      assert.equal(info.axisCentreFaces, 0, label);
      assert.ok(Math.min(...perFace) >= least, `${label}: straight walls per face ${perFace.slice(0, 6)}`);
      assert.match(r.validation.warnings.find((w) => w.key === "openingAxis").message, /openings tilt up to \d/, label);
      assert.equal(r.metrics.watertight, true, label);
      assert.equal(selfIntersections({ positions: r.mesh.positions64, indices: r.mesh.indices }, 1).length, 0, label);
      assert.equal(selfIntersections(r.mesh, 1).length, 0, label);
    }
    // With a rounded rim a wall has to stand steeper, and more of them turn.
    clearPipelineCache();
    const rounded = { base: "dodecahedron", spike: 0.4, openingAxis: "normal", soften: 40, roundingMm: 1 };
    const r = compile(rounded);
    assert.equal(r.validation.ok, true);
    assert.equal(runPipeline({ ...DEFAULT_STATE, ...rounded }).solid.info.axisCentreFaces, 0);
    assert.equal(r.metrics.watertight, true);
    assert.equal(selfIntersections({ positions: r.mesh.positions64, indices: r.mesh.indices }, 1).length, 0);
    assert.equal(selfIntersections(r.mesh, 1).length, 0);
  });

  it("keeps Tapered sides on a face where turning single walls does not do, and says so", () => {
    // Deep, steep dimples: the turned rim folds over itself, however gently
    // its walls are ramped.
    clearPipelineCache();
    const steep = { base: "octahedron", spike: 0.2, openingAxis: "normal", soften: 20 };
    let r = compile(steep);
    assert.equal(r.validation.ok, true);
    assert.notEqual(r.metrics.formRadiusMm, null);
    let { info } = runPipeline({ ...DEFAULT_STATE, ...steep }).solid;
    assert.equal(info.axisCentreFaces, 24);
    assert.equal(info.axisFlatFaces, 24);
    assert.match(
      r.validation.warnings.find((w) => w.key === "openingAxis").message,
      /24 of 24 openings follow the centre because a straight wall would lie along the smoothed surface/,
    );
    assert.equal(r.metrics.watertight, true);
    assert.equal(selfIntersections({ positions: r.mesh.positions64, indices: r.mesh.indices }, 1).length, 0);
    // A rounded rim whose walls lie nearly flat as they are laid out (its
    // roundover is a hairpin there) turns no single walls.
    clearPipelineCache();
    const hairpin = { base: "icosahedron", spike: 0.5, openingAxis: "normal", soften: 30, roundingMm: 1 };
    r = compile(hairpin);
    ({ info } = runPipeline({ ...DEFAULT_STATE, ...hairpin }).solid);
    assert.equal(info.axisFlatFaces, 60);
    assert.equal(runPipeline({ ...DEFAULT_STATE, ...hairpin, roundingMm: 0 }).solid.info.axisFlatFaces, 0);
    assert.equal(selfIntersections({ positions: r.mesh.positions64, indices: r.mesh.indices }, 1).length, 0);
    // A face no straight hole reaches the inner skin under keeps the plain shape's remark.
    clearPipelineCache();
    const deep = { base: "cube", spike: 0.3, openingAxis: "normal", soften: 80 };
    r = compile(deep);
    ({ info } = runPipeline({ ...DEFAULT_STATE, ...deep }).solid);
    assert.equal(info.axisCentreFaces, 24);
    assert.equal(info.axisFlatFaces, 0);
    assert.match(r.validation.warnings.find((w) => w.key === "openingAxis").message, /24 of 24 openings follow the centre because a straight hole misses their inner face/);
  });

  it("builds closed with no crossings: both wall modes, with Rounding, thin and deep forms", () => {
    const shapes = [
      { base: "cube" }, { base: "cuboctahedron" }, { base: "random", seed: 1337 },
      { base: "octahedron", spike: Math.sqrt(3) }, { base: "dodecahedron", spike: 0.4 },
    ];
    const builds = [
      { soften: 3 },
      { soften: 40, roundingMm: 1 },
      { soften: 90, wallMode: "scaled", roundingMm: 1.5 },
      { soften: 60, wallMm: 2.4 },
    ];
    for (const shape of shapes) {
      for (const build of builds) {
        clearPipelineCache();
        const state = { ...shape, ...build, openingAxis: "normal" };
        const r = compile(state);
        const label = JSON.stringify(state);
        assert.equal(r.validation.ok, true, `${label}: ${r.validation.errors[0]?.message}`);
        assert.notEqual(r.metrics.formRadiusMm, null, label);
        assert.equal(r.metrics.watertight, true, label);
        assert.equal(selfIntersections({ positions: r.mesh.positions64, indices: r.mesh.indices }, 1).length, 0, label);
      }
    }
  });

  it("builds a band whose spokes run together, as the printer will read it", () => {
    // These failed with "degenerate triangle". A Straight face's inner band
    // fans from one point of its outline to several of its opening. Where
    // two of those lay a micrometre apart, the rings on the two spokes to
    // them were one point in the STL's single precision near the point the
    // spokes share. On the cube, samples crowded at a crease its form had
    // then. The dimpled octahedron has rings in the first thousandth of a
    // spoke: there the ring is left out.
    const crease = { base: "cube", truncate: 40, spike: 1.3, soften: 40, openingAxis: "normal", wallMm: 0.8, borderFraction: 0.36, filletMm: 0, edgeDiv: 20 };
    const dimpled = { base: "octahedron", spike: 0.6, truncate: 15, soften: 100, openingAxis: "normal", wallMm: 1.4, roundingMm: 1.5, borderFraction: 0.5, filletMm: 1.5 };
    for (const state of [{ ...crease, roundingMm: 1.5 }, { ...crease, roundingMm: 0, truncate: 20 }, dimpled]) {
      clearPipelineCache();
      const r = compile(state);
      const label = JSON.stringify(state);
      assert.equal(r.validation.ok, true, `${label}: ${r.validation.errors[0]?.message}`);
      assert.notEqual(r.metrics.formRadiusMm, null, label);
      assert.equal(r.metrics.watertight, true, label);
      assert.equal(selfIntersections({ positions: r.mesh.positions64, indices: r.mesh.indices }, 1).length, 0, label);
      assert.equal(selfIntersections(r.mesh, 1).length, 0, `${label} in single precision`);
    }
  });

  it("turns the walls that pass through a skin's facets, and keeps the face Straight", () => {
    // The limits on a leaning wall are measured on the form. The mesh has
    // facets: here a sliver of the inner band beside a corner of the rim
    // stood a hundredth of a millimetre over the rim's chord, through the
    // wall that leans over it (72 pairs on 24 of the 48 faces). A face is
    // looked at once it stands on the form, and built again with the walls
    // that crossed turned to the centre.
    clearPipelineCache();
    const state = {
      base: "cuboctahedron", spike: 2, soften: 70, openingAxis: "normal", wallMode: "scaled", wallMm: 0.8,
      borderFraction: 0.2, filletMm: 1.5,
    };
    const { r, perFace } = straightEdges(state);
    assert.notEqual(r.metrics.formRadiusMm, null);
    assert.equal(r.metrics.watertight, true);
    assert.equal(selfIntersections({ positions: r.mesh.positions64, indices: r.mesh.indices }, 1).length, 0);
    assert.equal(selfIntersections(r.mesh, 1).length, 0);
    const { info } = runPipeline({ ...DEFAULT_STATE, ...state }).solid;
    assert.equal(info.axisCentreFaces, 0);
    assert.equal(info.axisLeanFaces, 48);
    // (Most of this shape's walls are drawn back from a tight edge. Of the
    // four that ran straight down on each face that crossed, three turned.)
    assert.deepEqual([...new Set(perFace)].sort((a, b) => a - b), [1, 12]);
  });

  it("keeps Tapered sides on a face that crosses again with those walls turned", () => {
    // A distorted shape with rounded rims: on one face the rim's roundover
    // and the inner band still pass through each other with the walls
    // turned. That face keeps Tapered sides, the other 59 stay Straight.
    clearPipelineCache();
    const state = {
      base: "dodecahedron", seed: 2560, spike: Math.sqrt(3), dual: true, jitter: 20, jitterMode: "both", soften: 10,
      openingAxis: "normal", wallMm: 2.4, roundingMm: 0.5, borderFraction: 0.36, filletMm: 0,
    };
    const r = compile(state);
    assert.equal(r.validation.ok, true, r.validation.errors[0]?.message);
    assert.notEqual(r.metrics.formRadiusMm, null);
    assert.equal(selfIntersections({ positions: r.mesh.positions64, indices: r.mesh.indices }, 1).length, 0);
    assert.equal(selfIntersections(r.mesh, 1).length, 0);
    const { info } = runPipeline({ ...DEFAULT_STATE, ...state }).solid;
    assert.equal(info.axisCentreFaces, 1);
    assert.equal(info.axisFlatFaces, 1);
    assert.match(
      r.validation.warnings.find((w) => w.key === "openingAxis").message,
      /59 of 60 openings tilt up to .*1 of 60 openings follow the centre because a straight wall would lie along the smoothed surface/,
    );
  });

  it("lays no triangle of the inner band across a groove", () => {
    // A valley's fill is a groove beside the face's edge. A spoke of the
    // band from a corner of the face found the normal the same at its
    // first two looks, either side of the groove, and got no ring in it;
    // and where one spoke has more rings than the next, the triangles
    // between them joined rings at different depths of the groove. Both
    // bridged it, through the outer skin 0.8 mm above (40 pairs).
    clearPipelineCache();
    const state = {
      base: "random", seed: 2648, spike: 2.5, soften: 50, openingAxis: "normal", wallMm: 0.8, roundingMm: 1.5,
      borderFraction: 0.5, filletMm: 1.5,
    };
    const r = compile(state);
    assert.equal(r.validation.ok, true, r.validation.errors[0]?.message);
    assert.notEqual(r.metrics.formRadiusMm, null);
    assert.equal(r.metrics.watertight, true);
    assert.equal(selfIntersections({ positions: r.mesh.positions64, indices: r.mesh.indices }, 1).length, 0);
    assert.equal(selfIntersections(r.mesh, 1).length, 0);
  });
});

describe("Smooth as a form (subdivided shapes)", () => {
  /** A state built from nothing kept, with its parent solid's form as Subdivide None has it. */
  const built = (state) => {
    clearPipelineCache();
    const r = compile(state);
    assert.equal(r.validation.ok, true, `${JSON.stringify(state)}: ${r.validation.errors[0]?.message}`);
    return r;
  };
  const formOf = (state) => {
    const parent = runPipeline({ ...DEFAULT_STATE, ...state, subdiv: 0, soften: 0 }).skeleton;
    return smoothShaper(parent, faceFrames(parent), {
      smoothFrac: state.soften / 100, roundingMm: 0, edgeDiv: state.edgeDiv ?? 10, hollow: false, even: false, wallMm: 1.4, scale: null,
    });
  };

  it("leaves the shape's skeleton alone and lays the shell out on the same faces, flat", () => {
    for (const patch of [{ base: "cube" }, { base: "cube", subdivStyle: "grid" }, { base: "icosahedron", subdiv: 2 },
      { base: "octahedron", spike: Math.sqrt(3) }]) {
      const state = { subdiv: 1, ...patch, soften: 40 };
      const r = built(state);
      const label = JSON.stringify(state);
      assert.notEqual(r.metrics.formRadiusMm, null, label);
      // The shape is the one Smooth has always made of a subdivided solid: sheets are cut from it.
      const shape = hullSkeletonForBase(state.base, { ...DEFAULT_STATE, ...state });
      assert.deepEqual(r.skeleton.faces, shape.faces, label);
      assert.deepEqual(Array.from(r.skeleton.positions), Array.from(shape.positions, (x) => x * 50), label);
      // The shell's layout: those faces, each flat in the face it was cut from.
      assert.deepEqual(r.restSkeleton.faces, r.skeleton.faces, label);
      const parent = faceFrames(runPipeline({ ...DEFAULT_STATE, ...state, subdiv: 0, soften: 0 }).skeleton);
      const laid = faceFrames(r.restSkeleton);
      laid.forEach((f, i) => {
        const n = parent[r.restSkeleton.macroFaceId[i]];
        assert.ok(f.normal[0] * n.normal[0] + f.normal[1] * n.normal[1] + f.normal[2] * n.normal[2] > 1 - 1e-12, label);
        assert.ok(Math.abs(f.inradius - n.inradius) < 1e-9, label);
      });
      // Without Smooth there is one skeleton.
      const plain = built({ ...state, soften: 0 });
      assert.equal(plain.restSkeleton, plain.skeleton, label);
    }
  });

  it("moves the shell onto the form of the solid it was cut from: the surface Subdivide None has", () => {
    for (const patch of [{ base: "cube" }, { base: "cube", subdiv: 2, subdivStyle: "grid" },
      { base: "octahedron", spike: Math.sqrt(3) }, { base: "cube", spike: 0.3 }]) {
      for (const soften of [10, 100]) {
        const state = { subdiv: 1, ...patch, soften, depth: "solid", openings: false, edgeDiv: 4 };
        const r = built(state);
        const label = JSON.stringify(state);
        const shaper = formOf(state);
        assert.ok(Math.abs(r.metrics.formRadiusMm - shaper.radiusMm) < 1e-9, label);
        const P = r.mesh.positions64;
        let off = 0;
        for (let i = 0; i < P.length; i += 3) {
          const l = Math.hypot(P[i], P[i + 1], P[i + 2]);
          off = Math.max(off, Math.abs(l - shaper.outer.exit(P[i] / l, P[i + 1] / l, P[i + 2] / l, shaper.outer.last)));
        }
        // (A blended form finds its surface by search: to a millionth of a millimetre.)
        assert.ok(off < 1e-6, `${label}: ${off} mm off the form`);
        assert.equal(r.metrics.watertight, true, label);
      }
    }
    // At 100 an icosahedron cut twice is a ball, with no facet left to see.
    const ball = built({ base: "icosahedron", subdiv: 2, soften: 100, depth: "solid", openings: false, edgeDiv: 4 });
    const P = ball.mesh.positions64;
    let lo = Infinity, hi = 0;
    for (let i = 0; i < P.length; i += 3) {
      const l = Math.hypot(P[i], P[i + 1], P[i + 2]);
      lo = Math.min(lo, l);
      hi = Math.max(hi, l);
    }
    // (The form stops at 99% of the way: a hundredth of the icosahedron is left in it.)
    assert.ok(hi - lo < 0.005 * hi, `radii ${lo} to ${hi}`);
  });

  it("rests on the face a sub-face was cut from", () => {
    for (const state of [{ base: "cube", subdiv: 1, soften: 60 }, { base: "dodecahedron", subdiv: 1, soften: 30, faceIndex: 7, edgeDiv: 4 }]) {
      const r = built(state);
      const M = r.orientation.matrix, P = r.mesh.positions64;
      let low = Infinity;
      for (let i = 0; i < P.length; i += 3) low = Math.min(low, M[2] * P[i] + M[6] * P[i + 1] + M[10] * P[i + 2] + M[14]);
      // (A facet of the smoothed skeleton cuts under the form: resting on one would sink the shell.)
      assert.ok(Math.abs(low) < 1e-9, `${JSON.stringify(state)}: lowest point at ${low}`);
    }
  });

  it("reads limits from the facets of a shape cut from a solid no form is made of, as the build lays it out", () => {
    // A cuboctahedron spiked this far is spiked on some faces and dimpled on
    // others: the build keeps the facets, and the limits come from them.
    const state = { ...DEFAULT_STATE, base: "cuboctahedron", spike: 0.76, subdiv: 1, soften: 40 };
    clearPipelineCache();
    const r = runPipeline(state);
    assert.equal(r.layout, null);
    assert.equal(r.solid.info.formFallback, "facets");
    assert.equal(shellSkeletonForBase(state.base, state), hullSkeletonForBase(state.base, state));
    // One the form holds on is laid out flat, and read there.
    const held = { ...DEFAULT_STATE, base: "icosahedron", subdiv: 1, soften: 60 };
    assert.notEqual(runPipeline(held).layout, null);
    assert.notEqual(shellSkeletonForBase(held.base, held), hullSkeletonForBase(held.base, held));
  });

  it("puts a print on Smooth's form down on the bed, measures it, and marks its print risk where it is", () => {
    // A spiked form lies far inside the faces the shell was laid out on
    // (these floated 19 and 11.7 mm placed by them), a ball between the
    // corners of the faces it rests on (0.27 mm), and an opening takes the
    // flat middle of a convex form's face away (1.1 mm). The radius field
    // can stand out past them (0.42 mm under the bed).
    for (const state of [
      { base: "icosahedron", spike: 0.5, subdiv: 1, soften: 60 }, { base: "icosahedron", subdiv: 1, soften: 100 },
      { base: "icosahedron", spike: 0.5, soften: 60 }, { base: "icosahedron", spike: 2, soften: 40, depth: "solid", openings: false },
      { base: "cube", soften: 60 }, { base: "icosahedron", spike: 2, soften: 40, smoothEngine: "field" },
    ]) {
      const r = compile(state);
      const label = JSON.stringify(state);
      assert.ok(r.validation.ok, label);
      const M = r.orientation.matrix;
      const heights = (P) => {
        let low = Infinity, top = -Infinity;
        for (let i = 0; i < P.length; i += 3) {
          const z = M[2] * P[i] + M[6] * P[i + 1] + M[10] * P[i + 2] + M[14];
          low = Math.min(low, z);
          top = Math.max(top, z);
        }
        return [low, top];
      };
      const [low, top] = heights(r.mesh.positions64);
      assert.ok(Math.abs(low) < 1e-9, `${label}: lowest point at ${low}`);
      // Its size is the mesh's, and the corners the risk is read at and
      // drawn on are the print's, on the form: none under the bed.
      assert.ok(Math.abs(r.metrics.heightMm - top) < 1e-9, `${label}: height ${r.metrics.heightMm} of ${top}`);
      assert.ok(heights(r.printSkeleton.positions)[0] > -1e-6, label);
    }
    // Smooth 0 rests on its skeleton as ever.
    const plain = compile({ base: "cube" });
    assert.equal(plain.printSkeleton, plain.skeleton);
  });

  it("keeps the face a print rests on when switching to Cut or Fold and back", () => {
    // The print rests on its flat layout; Cut and Fold show the curved
    // shape. Carried between those two, most faces would land on another.
    clearPipelineCache();
    const print = compile({ base: "cube", subdiv: 2, soften: 100 });
    assert.ok(print.validation.ok);
    assert.notEqual(print.restSkeleton, print.skeleton, "the print is laid out");
    const shape = compileShapeView(print.state);
    const n = print.skeleton.faces.length;
    let movedOnLayout = 0;
    for (let f = 0; f < n; f++) {
      assert.equal(follow(faceSkeletons(print, shape), f), f, `face ${f}, Print to Cut`);
      assert.equal(follow(faceSkeletons(shape, print), f), f, `face ${f}, Cut to Print`);
      if (followFace(print.restSkeleton, f, shape.skeleton) !== f) movedOnLayout++;
    }
    assert.ok(movedOnLayout > n / 2, "the layout against the shape moves most faces");
    // Two prints on layouts are carried across those.
    const [from, to] = faceSkeletons(print, print);
    assert.equal(from, print.restSkeleton);
    assert.equal(to, print.restSkeleton);
  });

  it("keeps the face a print rests on when Smooth moves up from 0 and back", () => {
    // At Smooth 0 the print rests on the shape's own flat faces; above it,
    // on its layout, whose corners are the same but whose faces are listed
    // in another order. Carried against the curved shape instead, most
    // faces would land on another.
    clearPipelineCache();
    const flat = compile({ base: "cube", subdiv: 2, soften: 0 });
    const curved = compile({ base: "cube", subdiv: 2, soften: 100 });
    assert.ok(flat.validation.ok && curved.validation.ok);
    assert.equal(flat.restSkeleton, flat.skeleton);
    assert.notEqual(curved.restSkeleton, curved.skeleton);
    /** The corners of face f of a print, which is the same face on both. */
    const corners = (r, f) => [...r.restSkeleton.faces[f]].sort((x, y) => x - y).join(" ");
    const n = flat.skeleton.faces.length;
    let movedOnShapes = 0;
    for (let f = 0; f < n; f++) {
      assert.equal(corners(curved, follow(faceSkeletons(flat, curved), f)), corners(flat, f), `face ${f}, Smooth 0 to 100`);
      assert.equal(corners(flat, follow(faceSkeletons(curved, flat), f)), corners(curved, f), `face ${f}, Smooth 100 to 0`);
      if (corners(curved, followFace(flat.skeleton, f, curved.skeleton)) !== corners(flat, f)) movedOnShapes++;
    }
    assert.ok(movedOnShapes > n / 2, "the flat faces against the curved shape move most faces");
  });

  it("closes an opening that curving onto the form brings under the 0.2 mm floor", () => {
    // Laid out on the flat faces each opening is 0.22 mm across; on this
    // tightly curved form it would be 0.17 mm.
    const state = {
      base: "cube", circumdiameterMm: 4, subdiv: 1, subdivStyle: "grid", soften: 100,
      borderFraction: 0.6, filletMm: 0, wallMm: 0.1, wallMode: "scaled",
    };
    clearPipelineCache();
    const flat = compile({ ...state, soften: 0 });
    assert.ok(flat.metrics.openingMinDiameterMm >= 0.2);
    clearPipelineCache();
    const r = compile(state);
    assert.ok(r.validation.ok, JSON.stringify(r.validation.errors));
    assert.ok(r.printSkeleton?.edgePaths, "the print is on the form");
    for (const f of r.metrics.faceMetrics) {
      assert.ok(f.openingMinDiameterMm === 0 || f.openingMinDiameterMm >= 0.2, `face ${f.faceIndex}: ${f.openingMinDiameterMm} mm`);
    }
    assert.ok(r.metrics.faceMetrics.some((f) => f.openingMinDiameterMm === 0), "a face stays closed");
    assert.ok(
      r.validation.warnings.some((w) => /too thin for an opening and stay closed/.test(w.message ?? w)),
      "and says so",
    );
  });

  it("measures an opening on a form along its rim's sides, at any edge detail", () => {
    // The rim's points sit on rays from the face's middle, and between them
    // its straight sides pass nearer it. Measured at the points alone, this
    // cube's openings came out 0.218 mm at edge detail 1 and 0.237 at 2.
    const state = {
      base: "cube", circumdiameterMm: 4, subdiv: 1, subdivStyle: "grid", soften: 100,
      filletMm: 0, wallMm: 0.1, wallMode: "scaled",
    };
    const at = (edgeDiv, borderFraction) => {
      clearPipelineCache();
      return compile({ ...state, edgeDiv, borderFraction }).metrics;
    };
    const widths = [1, 2, 4].map((edgeDiv) => at(edgeDiv, 0.5).openingMinDiameterMm);
    assert.ok(Math.max(...widths) / Math.min(...widths) < 1.005, widths.join(" "));
    // Over the floor at the points (0.210 mm at detail 2), under it along
    // the sides: every face closes, at every detail. And a face closed on
    // the form has no say in the Fillet slider's ceiling: with all 48
    // closed there is none.
    for (const edgeDiv of [1, 2, 4]) {
      const m = at(edgeDiv, 0.555);
      assert.equal(m.openingMinDiameterMm, 0, `detail ${edgeDiv}`);
      assert.equal(m.limits.filletMmMax, null, `detail ${edgeDiv}`);
    }
  });

  it("traces each edge of a print on a form along the form, not across it", () => {
    // A cube at Smooth 100: the straight line between two corners runs 5 mm
    // inside the surface at its middle. Tight bends (a spike's tip) take
    // more points than gentle ones.
    for (const state of [{ base: "cube", soften: 100 }, { base: "icosahedron", spike: 0.5, subdiv: 1, soften: 60 },
      { base: "icosahedron", spike: 2, soften: 40, smoothEngine: "field" }]) {
      const r = compile(state);
      const label = JSON.stringify(state);
      const { offsets, points } = r.printSkeleton.edgePaths;
      const C = r.printSkeleton.positions;
      assert.equal(offsets.length, r.skeleton.edges.length + 1, label);
      let off = 0, fewest = Infinity, most = 0;
      r.skeleton.edges.forEach(([a, b], e) => {
        const first = offsets[e] * 3, last = (offsets[e + 1] - 1) * 3;
        for (let c = 0; c < 3; c++) {
          assert.ok(Math.abs(points[first + c] - C[a * 3 + c]) < 1e-9, label);
          assert.ok(Math.abs(points[last + c] - C[b * 3 + c]) < 1e-9, label);
        }
        const n = offsets[e + 1] - offsets[e];
        fewest = Math.min(fewest, n);
        most = Math.max(most, n);
        // How far the path stands off the straight line between the corners.
        for (let p = first; p <= last; p += 3) {
          const ab = [0, 1, 2].map((c) => C[b * 3 + c] - C[a * 3 + c]);
          const ap = [0, 1, 2].map((c) => points[p + c] - C[a * 3 + c]);
          const t = (ab[0] * ap[0] + ab[1] * ap[1] + ab[2] * ap[2]) / (ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2);
          off = Math.max(off, Math.hypot(...[0, 1, 2].map((c) => ap[c] - t * ab[c])));
        }
      });
      assert.ok(fewest >= 5, `${label}: ${fewest} points on an edge`);
      if (state.base === "cube") assert.ok(off > 5, `${label}: the curve stands ${off} mm off the chord`);
      if (state.spike === 2) assert.ok(most > fewest, `${label}: every edge has ${most} points`);
    }
  });

  it("sets a print down on the points its triangles use", () => {
    // A buffer can keep a point no triangle uses; one under the print does not lift it.
    const r = compile({ base: "cube", soften: 60 });
    const P = r.mesh.positions64;
    const a = shellOrientation(r.restSkeleton, r.state.faceIndex, r.mesh).matrix;
    const z = (x, y, w) => a[2] * x + a[6] * y + a[10] * w + a[14];
    let at = 0;
    for (let i = 3; i < P.length; i += 3) if (z(P[i], P[i + 1], P[i + 2]) < z(P[at], P[at + 1], P[at + 2])) at = i;
    const extra = [P[at] * 3, P[at + 1] * 3, P[at + 2] * 3];
    assert.ok(z(...extra) < -10, "this test needs a point under the print");
    const low = Float64Array.from([...P, ...extra]);
    const padded = { positions64: low, positions: Float32Array.from(low), indices: r.mesh.indices };
    const b = shellOrientation(r.restSkeleton, r.state.faceIndex, padded).matrix;
    assert.deepEqual(b, a);
  });

  it("says which way the outer skin faces", () => {
    const shaper = formOf({ base: "cube", soften: 40 });
    const h = 50 / Math.sqrt(3);
    const near = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 1e-9;
    // The middle of a face, an edge and a corner of a cube.
    assert.ok(near(shaper.outerNormal([h, 2, -3]), [1, 0, 0]));
    assert.ok(near(shaper.outerNormal([h, h, 0]), [Math.SQRT1_2, Math.SQRT1_2, 0]));
    assert.ok(near(shaper.outerNormal([h, h, h]), [1, 1, 1].map((x) => x / Math.sqrt(3))));
  });

  it("runs Straight walls down the form's own normal at the middle of each sub-face", () => {
    for (const state of [{ base: "cube", subdiv: 1, subdivStyle: "grid", soften: 100 }, { base: "icosahedron", subdiv: 1, soften: 100 },
      { base: "cube", subdiv: 1, soften: 30 }]) {
      const r = built({ ...state, openingAxis: "normal" });
      const label = JSON.stringify(state);
      const shaper = formOf(state);
      const laid = faceFrames(r.restSkeleton);
      const axes = laid.map((f) => shaper.outerNormal(f.origin));
      const { positions64: P, indices: I, faceId } = r.mesh;
      const count = new Array(laid.length).fill(0);
      for (let t = 0; t < I.length; t += 3) {
        const n = axes[faceId[t / 3]];
        for (let e = 0; e < 3; e++) {
          const a = I[t + e], b = I[t + ((e + 1) % 3)];
          const d = [P[b * 3] - P[a * 3], P[b * 3 + 1] - P[a * 3 + 1], P[b * 3 + 2] - P[a * 3 + 2]];
          const l = Math.hypot(d[0], d[1], d[2]);
          if (l > 0.3 && 1 - Math.abs(d[0] * n[0] + d[1] * n[1] + d[2] * n[2]) / l < 1e-9) count[faceId[t / 3]]++;
        }
      }
      // A wall under every point of every rim (each belongs to two triangles of its face).
      assert.ok(Math.min(...count) / 2 >= 20, `${label}: straight walls per face ${count.map((c) => c / 2)}`);
      assert.equal(r.validation.warnings.some((w) => w.key === "openingAxis"), false, label);
      assert.equal(selfIntersections({ positions: r.mesh.positions64, indices: r.mesh.indices }, 1).length, 0, label);
      // On a ball those normals lie far off the plane a sub-face was cut from.
      const tilt = Math.max(...laid.map((f, i) => Math.acos(Math.min(1, f.normal[0] * axes[i][0] + f.normal[1] * axes[i][1] + f.normal[2] * axes[i][2]))));
      if (state.soften === 100) assert.ok(tilt > 0.3, `${label}: axes within ${tilt} of their planes`);
    }
  });

  it("keeps flat facets where the solid has no form", () => {
    // Spiked on its triangles and dimpled on its squares.
    const r = built({ base: "cuboctahedron", spike: 0.76, subdiv: 1, soften: 40, depth: "solid", openings: false });
    assert.equal(r.metrics.formRadiusMm, null);
    assert.equal(r.restSkeleton, r.skeleton);
    assert.equal(r.validation.warnings.some((w) => w.key === "soften"), false);
  });

  it("builds closed with no crossings: both patterns and levels, spikes and dimples, both wall modes, with Rounding", () => {
    const shapes = [
      { base: "cube", subdiv: 2, subdivStyle: "grid" }, { base: "cuboctahedron", subdiv: 1 },
      { base: "octahedron", spike: Math.sqrt(3), subdiv: 1 }, { base: "cube", spike: 0.3, subdiv: 1, subdivStyle: "grid" },
    ];
    const builds = [
      { soften: 3, edgeDiv: 4 },
      { soften: 40, roundingMm: 1, openingAxis: "normal", edgeDiv: 4 },
      { soften: 90, wallMode: "scaled", roundingMm: 1.5, edgeDiv: 4 },
    ];
    for (const shape of shapes) {
      for (const build of builds) {
        const state = { ...shape, ...build };
        const r = built(state);
        const label = JSON.stringify(state);
        assert.notEqual(r.metrics.formRadiusMm, null, label);
        assert.equal(r.metrics.watertight, true, label);
        assert.equal(selfIntersections({ positions: r.mesh.positions64, indices: r.mesh.indices }, 1).length, 0, label);
      }
    }
  });
});
