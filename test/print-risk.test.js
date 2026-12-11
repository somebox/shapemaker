import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile } from "../src/compile.js";
import { clearPipelineCache } from "../src/pipeline.js";
import { computePrintRisk, FLAT_TILT_RAD, OVERHANG_NZ } from "../src/metrics.js";
import { transformPoint } from "../src/orient.js";

describe("print risk (metrics.printRisk)", () => {
  it("resting cube: bed geometry is supported, not risk", () => {
    clearPipelineCache();
    const result = compile({ base: "cube", faceIndex: 0 });
    assert.equal(result.validation.ok, true);
    const risk = result.metrics.printRisk;
    // Bottom rests on the plate, sides are vertical, top faces up — nothing
    // overhangs. (The old scan flagged the bed face itself.)
    assert.deepEqual(risk.overhangFaceIndices, []);
    // Flat-bridge edges: the four top edges only; the four bed-contact
    // edges are first-layer geometry, not bridges.
    assert.equal(risk.flatEdgeIndices.length, 4);
    const { positions, edges } = result.skeleton;
    const M = result.orientation.matrix;
    for (const ei of risk.flatEdgeIndices) {
      for (const vi of edges[ei]) {
        const [, , z] = transformPoint(
          M,
          positions[vi * 3],
          positions[vi * 3 + 1],
          positions[vi * 3 + 2],
        );
        assert.ok(z > 1, `flagged edge touches the bed (z=${z})`);
      }
    }
  });

  it("resting tetrahedron: no risk at all", () => {
    clearPipelineCache();
    const result = compile({ base: "tetrahedron", faceIndex: 0 });
    const risk = result.metrics.printRisk;
    // Bed face excluded; the three sides lean inward-up (nz > 0); the three
    // rising edges are steep, the three bed edges are supported.
    assert.deepEqual(risk.overhangFaceIndices, []);
    assert.deepEqual(risk.flatEdgeIndices, []);
  });

  it("icosahedron: flags leaning lower faces but never the resting face", () => {
    clearPipelineCache();
    const result = compile({ base: "icosahedron" });
    const risk = result.metrics.printRisk;
    assert.ok(risk.overhangFaceIndices.length >= 1, "lower faces overhang");
    assert.ok(
      !risk.overhangFaceIndices.includes(result.state.faceIndex),
      "resting face is supported by the plate",
    );
  });

  it("standalone computePrintRisk matches the compiled metrics", () => {
    clearPipelineCache();
    const result = compile({ base: "icosahedron" });
    const again = computePrintRisk(result.skeleton, result.orientation.matrix);
    assert.deepEqual(again, result.metrics.printRisk);
  });

  it("a print on Smooth's form: the face it rests on is supported, and only the flat runs of its curved edges are bridges", () => {
    for (const soften of [60, 100]) {
      clearPipelineCache();
      const result = compile({ base: "cube", soften });
      assert.equal(result.validation.ok, true);
      const { printSkeleton: printed, mesh, orientation } = result;
      const M = orientation.matrix;
      const risk = result.metrics.printRisk;
      // Its corners stand above the bed, its middle is on it.
      assert.ok(!risk.overhangFaceIndices.includes(result.state.faceIndex), `Smooth ${soften}: resting face marked as an overhang`);
      // Each flagged run lies along its edge's path, every piece of it
      // within the tilt and off the bed, and is shorter than the edge:
      // the edge curves, and its ends standing level does not make it flat.
      const { offsets, points: Q, edgeOf } = risk.flatPaths;
      assert.ok(edgeOf.length > 0);
      assert.deepEqual([...new Set(edgeOf)], risk.flatEdgeIndices);
      const P = printed.edgePaths;
      const placedZ = (A, k) => transformPoint(M, A[k * 3], A[k * 3 + 1], A[k * 3 + 2])[2];
      const lengthOf = (A, from, to) => {
        let L = 0;
        for (let k = from; k + 1 < to; k++) L += Math.hypot(A[k * 3 + 3] - A[k * 3], A[k * 3 + 4] - A[k * 3 + 1], A[k * 3 + 5] - A[k * 3 + 2]);
        return L;
      };
      for (let s = 0; s < edgeOf.length; s++) {
        const e = edgeOf[s];
        const onPath = (k) => {
          for (let j = P.offsets[e]; j < P.offsets[e + 1]; j++) {
            if (Q[k * 3] === P.points[j * 3] && Q[k * 3 + 1] === P.points[j * 3 + 1] && Q[k * 3 + 2] === P.points[j * 3 + 2]) return true;
          }
          return false;
        };
        for (let k = offsets[s]; k < offsets[s + 1]; k++) assert.ok(onPath(k), `run ${s} leaves edge ${e}'s path`);
        for (let k = offsets[s]; k + 1 < offsets[s + 1]; k++) {
          const L = lengthOf(Q, k, k + 2);
          assert.ok(Math.abs(placedZ(Q, k + 1) - placedZ(Q, k)) <= L * Math.sin(FLAT_TILT_RAD) + 1e-9, "a piece of the run is steeper than the tilt");
          assert.ok(Math.max(placedZ(Q, k), placedZ(Q, k + 1)) > 0.01, "a piece of the run is on the bed");
        }
        assert.ok(lengthOf(Q, offsets[s], offsets[s + 1]) < 0.75 * lengthOf(P.points, P.offsets[e], P.offsets[e + 1]), `Smooth ${soften}: edge ${e} flagged nearly whole`);
      }
      assert.ok(result.metrics.longestHorizontalMm < 0.75 * result.metrics.edgeMm.max);
      // The face remap's scan is the same.
      assert.deepEqual(computePrintRisk(printed, M, mesh), risk);
    }
  });

  it("shared thresholds are exported from metrics", () => {
    assert.ok(FLAT_TILT_RAD > 0);
    assert.ok(OVERHANG_NZ < 0);
  });
});
