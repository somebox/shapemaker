// Walls and openings on the radius field (src/solid/fieldshaper.js), the
// prototype behind `smoothEngine: "field"`. Not wired into the app; see
// docs/research/surface-controls-review.md section 11.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_STATE } from "../src/schema.js";
import { runPipeline, hullSkeletonForBase, scaleSkeleton } from "../src/pipeline.js";
import { selfIntersections } from "../src/geom/crossings.js";
import { clearFieldCache, fieldEdgeMm, fieldSkins, fieldWall } from "../src/solid/fieldshaper.js";
import { FIELD_EDGE_MM } from "../src/solid/field.js";
import { faceFrames } from "../src/faceframe.js";
import { PRINTABLE_BORDER_MM } from "../src/limits.js";
import { limitsForState } from "../src/compile.js";

const build = (state) => runPipeline({ ...DEFAULT_STATE, edgeDiv: 4, ...state }).solid;
const reach = (mesh) => {
  let m = 0;
  for (let i = 0; i < mesh.positions64.length; i += 3) {
    m = Math.max(m, Math.hypot(mesh.positions64[i], mesh.positions64[i + 1], mesh.positions64[i + 2]));
  }
  return m;
};

describe("field shaper", () => {
  it("leaves Smooth 0 to the plain shell, byte for byte", () => {
    for (const state of [{ base: "cube" }, { base: "icosahedron", spike: 2 }]) {
      const plain = build({ ...state, soften: 0 });
      const field = build({ ...state, soften: 0, smoothEngine: "field" });
      assert.deepEqual(Array.from(field.mesh.positions64), Array.from(plain.mesh.positions64));
      assert.deepEqual(Array.from(field.mesh.indices), Array.from(plain.mesh.indices));
      assert.equal(field.info.field, null);
    }
  });

  for (const [label, state] of [
    ["cube", { base: "cube" }],
    ["spiked icosahedron", { base: "icosahedron", spike: 2 }],
    ["dimpled cube", { base: "cube", spike: 0.35 }],
    ["mixed cuboctahedron", { base: "cuboctahedron", spike: 0.76 }],
    ["subdivided spiked cube", { base: "cube", spike: 1.2, subdiv: 1 }],
  ]) {
    it(`builds a closed shell at Size with no crossings (${label})`, () => {
      for (const soften of [25, 100]) {
        const solid = build({ ...state, soften, smoothEngine: "field" });
        assert.ok(solid.info.watertight);
        assert.ok(Math.abs(reach(solid.mesh) - 50) < 0.01, `${label} ${soften}: reach ${reach(solid.mesh)}`);
        assert.equal(selfIntersections({ positions: solid.mesh.positions64, indices: solid.mesh.indices }, 1).length, 0);
        assert.equal(selfIntersections({ positions: solid.mesh.positions, indices: solid.mesh.indices }, 1).length, 0);
        // At the field's samples never under the wall. On the finished
        // shell, read between them, a little under it at most (to 1.347 of
        // 1.4 mm on the dimpled cube at 25).
        const { sampleWall } = solid.info.field;
        assert.ok(sampleWall.min >= DEFAULT_STATE.wallMm - 1e-9, `${label} ${soften}: wall at the samples ${sampleWall.min}`);
        assert.ok(solid.info.wall.min > 0.95 * DEFAULT_STATE.wallMm, `${label} ${soften}: wall ${solid.info.wall.min}`);
      }
    });
  }

  it("turns Straight and Through sides Tapered above Smooth 0", () => {
    const tapered = build({ base: "dodecahedron", soften: 40, smoothEngine: "field" });
    for (const openingAxis of ["normal", "through"]) {
      const solid = build({ base: "dodecahedron", soften: 40, smoothEngine: "field", openingAxis });
      assert.deepEqual(Array.from(solid.mesh.indices), Array.from(tapered.mesh.indices));
    }
  });

  it("only measures a border the field makes thin, unless asked to widen it", () => {
    const state = { base: "icosidodeca", spike: 0.6, soften: 50, smoothEngine: "field" };
    const measured = build(state);
    const widened = build({ ...state, fieldBorderRule: "widen" });
    const f = widened.info.field;
    assert.ok(f.widenedFaces + f.narrowClosedFaces > 0);
    assert.ok(widened.info.borderMm.min > measured.info.borderMm.min);
    assert.equal(measured.info.field.widenedFaces, 0);
  });

  it("closes a face it cannot widen without closing its opening", () => {
    // At Border 50 % the field leaves these 60 borders 1.03 mm wide, where
    // 2.45 mm is wanted: no opening is left at the border that would take.
    const borderFraction = 0.5;
    const run = runPipeline({
      ...DEFAULT_STATE, edgeDiv: 4, base: "icosidodeca", spike: 0.6, soften: 50,
      borderFraction, borderMm: null, smoothEngine: "field", fieldBorderRule: "widen",
    });
    const frames = faceFrames(run.layout ?? run.skeleton);
    const { info } = run.solid;
    const want = (fi) => 0.98 * Math.min(borderFraction * frames[fi].edgeDistMin, PRINTABLE_BORDER_MM);
    const thin = info.faceMetrics.filter((f) => f.openingMinDiameterMm > 0 && f.borderMinMm < want(f.faceIndex));
    assert.deepEqual(thin.map((f) => f.faceIndex), []);
    assert.equal(info.field.narrowClosedFaces, 60);
    // Closed for what only the build tells: out of the Fillet ceiling.
    assert.equal(info.closedAtInnerEnd.length, 60);
  });

  it("gives the limits of the sides and wall it builds, whatever was asked", () => {
    // Above Smooth 0 the field builds Tapered sides and a Scaled wall.
    const base = { base: "dodecahedron", truncate: 30, soften: 40, smoothEngine: "field" };
    const built = limitsForState({ ...base, wallMode: "scaled", openingAxis: "center" });
    for (const asked of [{ wallMode: "even" }, { openingAxis: "through" }, { wallMode: "even", openingAxis: "normal" }]) {
      assert.deepEqual(limitsForState({ ...base, ...asked }), built, JSON.stringify(asked));
    }
    // At Smooth 0 an Even wall keeps its own ceiling (12.7 mm, not 37.8).
    const even = limitsForState({ ...base, soften: 0, wallMode: "even" }).wallMmMax;
    assert.ok(even < 0.5 * limitsForState({ ...base, soften: 0, wallMode: "scaled" }).wallMmMax, `${even}`);
  });

  it("keeps a field for the solid it was made of, not another with the same fingerprint", () => {
    // Two tetrahedra whose 32-bit fingerprints are the same: the second
    // took the first's field, and came out its size (149.57, not 185.00).
    const tetra = (s) => ({ positions: Float64Array.from([s, s, s, s, -s, -s, -s, s, -s, -s, -s, s]), faces: [[0, 1, 2], [0, 3, 1], [0, 2, 3], [1, 3, 2]] });
    clearFieldCache();
    for (const s of [86.35628638975322, 106.80941708106548, 86.35628638975322]) {
      const { outer } = fieldSkins(tetra(s), 0.3);
      assert.ok(Math.abs(outer.rMax - s * Math.sqrt(3)) < 1e-9, `${s}: ${outer.rMax}`);
    }
  });

  it("keeps a large shape's field to its samples: a longer edge, not more of them", () => {
    // The samples grow with the square of Size, and were only counted after
    // the first field was made: the dimpled icosidodecahedron took 23,000
    // at 100 mm, 184,000 at 300 and 1.47 million at 1000 (53 s, 2.7 GB).
    const dimpled = (size) => scaleSkeleton(hullSkeletonForBase("icosidodeca", { spike: 0.35 }), size / 2);
    assert.equal(fieldEdgeMm(dimpled(100)), FIELD_EDGE_MM);
    for (const size of [300, 1000]) {
      const { field } = fieldSkins(dimpled(size), 0.4, []);
      assert.ok(field.count <= 50000, `${size} mm: ${field.count} samples`);
    }
  });

  it("keeps a plane a plane and a ball within its samples", () => {
    const cube = scaleSkeleton(hullSkeletonForBase("cube", {}), 50);
    const made = fieldSkins(cube, 1e-6, []);
    const h = 50 / Math.sqrt(3);
    for (let k = 0; k < 2000; k++) {
      const u = Math.sin(k * 1.7) * 0.8, v = Math.cos(k * 2.3) * 0.8;
      const l = Math.hypot(1, u, v);
      assert.ok(Math.abs(made.outer.exit(1 / l, u / l, v / l) - h * l) < 1e-9);
    }
    const globe = fieldSkins(scaleSkeleton(hullSkeletonForBase("globe", {}), 50), 1, []);
    let lo = Infinity, hi = 0;
    for (const r of globe.outer.r) { lo = Math.min(lo, r); hi = Math.max(hi, r); }
    for (let k = 0; k < 2000; k++) {
      const d = [Math.sin(k * 0.37), Math.cos(k * 0.91), Math.sin(k * 1.31 + 0.5)];
      const l = Math.hypot(...d);
      const r = globe.outer.exit(d[0] / l, d[1] / l, d[2] / l);
      assert.ok(r > lo - 0.01 && r < hi + 0.01, `${r} outside ${lo}–${hi}`);
    }
  });

  it("is smooth across the edges of its triangles", () => {
    const made = fieldSkins(scaleSkeleton(hullSkeletonForBase("icosahedron", { spike: 2 }), 50), 0.5, []);
    const { outer } = made;
    const { tris, dirs } = outer.geo;
    // Across the middle of an edge: the radius from either side, and its slope.
    let worstJump = 0, worstKink = 0;
    for (let t = 0; t < tris.length / 3; t += 37) {
      const a = tris[t * 3], b = tris[t * 3 + 1];
      const m = [0, 1, 2].map((c) => dirs[a * 3 + c] + dirs[b * 3 + c]);
      const ml = Math.hypot(...m);
      const mid = m.map((x) => x / ml);
      const along = [0, 1, 2].map((c) => dirs[b * 3 + c] - dirs[a * 3 + c]);
      const across = [mid[1] * along[2] - mid[2] * along[1], mid[2] * along[0] - mid[0] * along[2], mid[0] * along[1] - mid[1] * along[0]];
      const al = Math.hypot(...across);
      const at = (s) => {
        const d = mid.map((x, i) => x + (s * across[i]) / al);
        const l = Math.hypot(...d);
        return outer.exit(d[0] / l, d[1] / l, d[2] / l);
      };
      // The change of slope across the edge over steps of h and of 2h. Where
      // the radius only curves it doubles with the step; a kink keeps it. So
      // 2·k1 − k2 is the kink alone.
      const h = 1e-5;
      const r0 = at(0);
      const k1 = (at(2 * h) - at(h) - (at(-h) - at(-2 * h))) / h;
      const k2 = (at(4 * h) - at(2 * h) - (at(-2 * h) - at(-4 * h))) / (2 * h);
      const slope = Math.abs(at(h) - at(-h)) / (2 * h);
      worstJump = Math.max(worstJump, Math.abs(at(1e-9) - at(-1e-9)));
      worstKink = Math.max(worstKink, Math.abs(2 * k1 - k2) / Math.max(1, slope));
      assert.ok(Number.isFinite(r0));
    }
    assert.ok(worstJump < 1e-6, `value jump ${worstJump}`);
    assert.ok(worstKink < 1e-3, `slope jump ${worstKink}`);
  });

  it("keeps an inner skin a wall under the outer one", () => {
    const made = fieldSkins(scaleSkeleton(hullSkeletonForBase("icosahedron", { spike: 2 }), 50), 0.25, []);
    const wall = fieldWall(made, 1.4);
    assert.ok(wall.wallMinMm >= 1.4 - 1e-9 && wall.wallMinMm < 1.42, `least ${wall.wallMinMm}`);
    for (let i = 0; i < made.outer.r.length; i++) assert.ok(wall.skin.r[i] < made.outer.r[i] - 0.7);
  });
});
