// The shell laid out on the radius field's own samples (src/solid/fieldshell.js),
// the default layout under `smoothEngine: "field"`. See
// docs/research/surface-controls-review.md section 12.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_STATE } from "../src/schema.js";
import { runPipeline } from "../src/pipeline.js";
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

  it("keeps every opening the unsmoothed shell has, on a shape whose borders the field narrows", () => {
    const state = { base: "icosidodeca", spike: 0.6 };
    const plain = runPipeline({ ...DEFAULT_STATE, edgeDiv: 4, ...state, soften: 0 }).solid;
    const field = build({ ...state, soften: 50 });
    assert.equal(field.info.closedFaces, plain.info.closedFaces ?? 0);
    assert.ok(field.info.borderMm.min < plain.info.borderMm.min);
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
