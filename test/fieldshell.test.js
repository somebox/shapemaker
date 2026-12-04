// The shell laid out on the radius field's own samples (src/solid/fieldshell.js),
// the default layout under `smoothEngine: "field"`. See
// docs/research/surface-controls-review.md section 12.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_STATE } from "../src/schema.js";
import { runPipeline, hullSkeletonForBase, scaleSkeleton } from "../src/pipeline.js";
import { firstStellationT } from "../src/solid/spike.js";
import { fieldSkins, fieldWall, refineRounds } from "../src/solid/fieldshaper.js";
import { meshTopology } from "../src/mesh.js";
import { selfIntersections } from "../src/geom/crossings.js";

const build = (state) => runPipeline({ ...DEFAULT_STATE, edgeDiv: 4, smoothEngine: "field", ...state }).solid;

describe("field shell on the samples", () => {
  for (const [label, state] of [
    ["cube", { base: "cube" }],
    ["spiked icosahedron", { base: "icosahedron", spike: 2 }],
    ["dimpled cube", { base: "cube", spike: 0.35 }],
    ["subdivided spiked cube", { base: "cube", spike: 1.2, subdiv: 1 }],
    ["jittered cuboctahedron", { base: "cuboctahedron", jitter: 0.35 }],
  ]) {
    it(`is one closed body with a hole per opening, crossing nothing (${label})`, () => {
      for (const soften of [25, 100]) {
        const solid = build({ ...state, soften });
        assert.equal(solid.info.field.layout, "samples");
        assert.ok(solid.info.watertight);
        const open = solid.info.faceMetrics.filter((f) => !f.closed).length;
        const { bodies, genus } = meshTopology(solid.mesh.indices, solid.mesh.positions64.length / 3);
        assert.equal(bodies, 1);
        assert.equal(genus, open - 1, `${label} ${soften}: genus ${genus} with ${open} openings`);
        assert.equal(selfIntersections({ positions: solid.mesh.positions64, indices: solid.mesh.indices }, 1).length, 0);
        assert.equal(selfIntersections({ positions: solid.mesh.positions, indices: solid.mesh.indices }, 1).length, 0);
      }
    });
  }

  // Openings smaller than the field's samples, from the random sweep
  // (section 15): thinned to two points, their outlines came back out
  // and back on themselves.
  for (const [label, state] of [
    ["r1-23", { base: "icosahedron", spike: 2.94, jitter: 11, jitterMode: "radial", subdivStyle: "grid", borderFraction: 0.2, wallMode: "scaled", soften: 15 }],
    ["r1-106", { base: "globe", circumdiameterMm: 60, points: 36, seed: 73409, separation: 0.44, truncate: 42, jitterMode: "both", subdivStyle: "grid", borderFraction: 0.35, filletMm: 1.7, soften: 56 }],
  ]) {
    it(`keeps an opening smaller than the samples a polygon (${label})`, () => {
      const solid = build({ edgeDiv: 10, ...state });
      assert.ok(solid.info.watertight);
      const open = solid.info.faceMetrics.filter((f) => !f.closed).length;
      const { bodies, genus } = meshTopology(solid.mesh.indices, solid.mesh.positions64.length / 3);
      assert.equal(bodies, 1);
      assert.equal(genus, open - 1);
    });
  }

  it("builds a jittered shape whose hull leaves corners on no face (r1-416)", () => {
    // Jitter moves some of the twisted globe's points inside the hull: the
    // skeleton keeps them, on no face; the field has them on no triangle.
    for (const soften of [15, 100]) {
      const solid = build({ base: "twistedglobe", seed: 76646, jitter: 19, jitterMode: "both", openings: false, soften });
      assert.ok(solid.info.watertight);
      assert.ok(solid.info.wall.min > 0.95 * DEFAULT_STATE.wallMm, JSON.stringify(solid.info.wall));
      // At Size, over the points of its triangles (the corners on no face keep
      // their own radius, and at 100 % stand over the softened surface).
      const R = DEFAULT_STATE.circumdiameterMm / 2, Q = solid.mesh.positions64;
      let reach = 0;
      for (const v of solid.mesh.indices) reach = Math.max(reach, Math.hypot(Q[v * 3], Q[v * 3 + 1], Q[v * 3 + 2]));
      assert.ok(Math.abs(reach - R) < 0.001, `${soften}: reach ${reach}`);
    }
  });

  it("keeps the inner skin under the outer on a tall spike at low Smooth (r1-803)", () => {
    // Read between samples on a steep inner flank, the inner skin swung out
    // to 56 mm on a ray where the outer skin is at 27 (section 15).
    const solid = build({ edgeDiv: 10, base: "rhombicosidodeca", spike: 2.64, jitter: 0.5, borderFraction: 0.19, filletMm: 1.7, openingAxis: "normal", soften: 4 });
    const Q = solid.mesh.positions64, P = Q.length / 6;
    let over = 0;
    for (let i = 0; i < P; i++) {
      const ro = Math.hypot(Q[i * 3], Q[i * 3 + 1], Q[i * 3 + 2]), ri = Math.hypot(Q[(P + i) * 3], Q[(P + i) * 3 + 1], Q[(P + i) * 3 + 2]);
      if (ri > ro - 0.25 * DEFAULT_STATE.wallMm) over++;
    }
    assert.equal(over, 0);
  });

  it("turns Through sides Tapered on a subdivided shape too, laid out on the samples", () => {
    const solid = build({ base: "icosahedron", subdiv: 1, soften: 40, openingAxis: "through" });
    assert.ok(!solid.info.formFallback);
    assert.equal(solid.info.field.layout, "samples");
  });

  it("keeps every opening the unsmoothed shell has, on a shape whose borders the field narrows", () => {
    const state = { base: "icosidodeca", spike: 0.6 };
    const plain = runPipeline({ ...DEFAULT_STATE, edgeDiv: 4, ...state, soften: 0 }).solid;
    const field = build({ ...state, soften: 50 });
    assert.equal(field.info.closedFaces, plain.info.closedFaces ?? 0);
    assert.ok(field.info.borderMm.min < plain.info.borderMm.min);
  });

  it("measures its wall between the skins' triangles and mends it, by no more than half a wall", () => {
    const stella = firstStellationT(hullSkeletonForBase("octahedron", {}));
    for (const [base, extra] of [["octahedron", { spike: stella }], ["cube", { spike: 0.35 }]]) {
      for (const soften of [10, 25]) {
        const solid = build({ base, ...extra, soften, openings: false });
        const held = solid.info.field.wallHeld;
        assert.ok(held.measured > 0 && held.moved > 0);
        // Under a sharp valley at low Smooth a point can stay a little short, never by much.
        assert.ok(held.min > 0.95 * DEFAULT_STATE.wallMm, `${base} ${soften}: ${held.min}`);
        // No inner point is more than half a wall under the field's inner skin on its ray.
        const sk = scaleSkeleton(hullSkeletonForBase(base, extra), 50);
        const inner = fieldWall(fieldSkins(sk, soften / 100, refineRounds(4)), DEFAULT_STATE.wallMm).skin;
        const Q = solid.mesh.positions64, P = Q.length / 6;
        let deepest = 0;
        for (let i = P; i < 2 * P; i++) {
          const l = Math.hypot(Q[i * 3], Q[i * 3 + 1], Q[i * 3 + 2]);
          deepest = Math.max(deepest, inner.exit(Q[i * 3] / l, Q[i * 3 + 1] / l, Q[i * 3 + 2] / l) - l);
        }
        assert.ok(deepest <= 0.5 * DEFAULT_STATE.wallMm + 1e-9, `${base} ${soften}: ${deepest}`);
      }
    }
  });

  it("builds a closed shell without openings, and a solid one", () => {
    const closed = build({ base: "dodecahedron", spike: 1.4, soften: 40, openings: false });
    assert.equal(meshTopology(closed.mesh.indices, closed.mesh.positions64.length / 3).genus, 0);
    const solid = build({ base: "dodecahedron", spike: 1.4, soften: 40, openings: false, depth: "solid" });
    assert.ok(solid.info.watertight);
    assert.ok(solid.mesh.indices.length < closed.mesh.indices.length / 1.9);
  });

  it("leaves the ring layout to Rounding, widened borders and fieldLayout: rings", () => {
    assert.notEqual(build({ base: "cube", soften: 40, roundingMm: 1 }).info.field.layout, "samples");
    assert.notEqual(build({ base: "cube", soften: 40, fieldBorderRule: "widen" }).info.field.layout, "samples");
    assert.notEqual(build({ base: "cube", soften: 40, fieldLayout: "rings" }).info.field.layout, "samples");
  });
});
