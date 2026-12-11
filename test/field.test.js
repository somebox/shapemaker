// Radius-field Smooth prototype (src/solid/field.js): the invariants the
// bench relies on. Not wired into the app; see
// docs/research/surface-controls-review.md section 10.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { hullSkeletonForBase, scaleSkeleton } from "../src/pipeline.js";
import { faceFrames } from "../src/faceframe.js";
import {
  fieldChecks, fieldGradient, fieldPositions, radiusField, softenRadius,
} from "../src/solid/field.js";

const solid = (base, state = {}) => scaleSkeleton(hullSkeletonForBase(base, state), 50);
const range = (r) => [Math.min(...r), Math.max(...r)];

describe("radius field", () => {
  it("samples lie on the solid, in the face of their triangle", () => {
    const sk = solid("icosahedron", { spike: 2 });
    const f = radiusField(sk, { edgeMm: 6 });
    const frames = faceFrames(sk);
    for (let t = 0; t < f.tris.length / 3; t++) {
      const { normal, inradius } = frames[f.triFace[t]];
      for (let q = 0; q < 3; q++) {
        const v = f.tris[t * 3 + q];
        const h = normal[0] * f.positions[v * 3] + normal[1] * f.positions[v * 3 + 1] + normal[2] * f.positions[v * 3 + 2];
        assert.ok(Math.abs(h - inradius) < 1e-9, `triangle ${t} corner ${v} is ${h - inradius} mm off its face`);
      }
    }
    assert.ok(Math.abs(f.cover - 1) < 1e-12);
  });

  it("keeps every edge under the sample length, and the surface closed", () => {
    const f = radiusField(solid("dodecahedron", { spike: 0.55 }), { edgeMm: 6 });
    for (let t = 0; t < f.tris.length / 3; t++) {
      for (let q = 0; q < 3; q++) {
        const a = f.tris[t * 3 + q], b = f.tris[t * 3 + ((q + 1) % 3)];
        const l = Math.hypot(f.positions[a * 3] - f.positions[b * 3], f.positions[a * 3 + 1] - f.positions[b * 3 + 1], f.positions[a * 3 + 2] - f.positions[b * 3 + 2]);
        assert.ok(l <= 6 * 1.5, `edge ${a}-${b} is ${l} mm`);
      }
    }
    const c = fieldChecks(f, f.positions);
    assert.ok(c.watertight && c.starShaped && c.starShaped32);
  });

  it("Smooth 0 is the solid itself", () => {
    const f = radiusField(solid("cube", { spike: 1.2 }), { edgeMm: 6 });
    const { r, iterations } = softenRadius(f, 0);
    assert.equal(iterations, 0);
    assert.deepEqual(Array.from(r), Array.from(f.r0));
    const { positions, scale } = fieldPositions(f, r, 100);
    assert.equal(scale, 1);
    for (let i = 0; i < positions.length; i++) assert.ok(Math.abs(positions[i] - f.positions[i]) < 1e-12);
  });

  for (const metric of ["surface", "sphere"]) {
    it(`stays between the solid's least and greatest radius (${metric})`, () => {
      for (const [base, state] of [["octahedron", { spike: Math.sqrt(3) }], ["icosidodeca", { spike: 0.6 }], ["cuboctahedron", { spike: 0.76 }]]) {
        const f = radiusField(solid(base, state), { edgeMm: 6, metric });
        for (const s of [0.25, 1]) {
          const { r, residual } = softenRadius(f, s);
          assert.ok(residual < 1e-10, `${base} at ${s}: residual ${residual}`);
          const [lo, hi] = range(r);
          assert.ok(lo >= f.rMin - 1e-9 && hi <= f.rMax + 1e-9, `${base} at ${s}: ${lo}–${hi} outside ${f.rMin}–${f.rMax}`);
          assert.ok(hi < f.rMax, `${base} at ${s}: the tips should come in`);
          const c = fieldChecks(f, fieldPositions(f, r, 100).positions);
          assert.ok(c.watertight && c.starShaped && c.starShaped32, `${base} at ${s}: ${JSON.stringify(c)}`);
        }
      }
    });
  }

  it("rescales so that the largest radius is half the size", () => {
    const f = radiusField(solid("icosahedron", { spike: 2 }), { edgeMm: 6, metric: "sphere" });
    const { r } = softenRadius(f, 0.5);
    const { positions, scale } = fieldPositions(f, r, 100);
    let m = 0;
    for (let i = 0; i < f.count; i++) m = Math.max(m, Math.hypot(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]));
    assert.ok(Math.abs(m - 50) < 1e-9);
    assert.ok(scale > 1);
  });

  it("solves a jittered shape whose corners nearly coincide", () => {
    const f = radiusField(solid("cuboctahedron", { jitter: 0.35 }), { edgeMm: 6 });
    assert.ok(f.nodes < f.count, "the near-duplicate corners share an unknown");
    const { residual, iterations } = softenRadius(f, 0.5);
    assert.ok(residual < 1e-10 && iterations < 1000, `${iterations} iterations, residual ${residual}`);
  });

  it("leaves a corner on no face out of the solve", () => {
    // Jitter can leave a point inside the hull: a corner of the skeleton
    // on no face (r1-86 of the sweep, section 15).
    const sk = solid("cube");
    const p = Array.from(sk.positions);
    const extra = p.length / 3;
    p.push(p[0] * 0.9, p[1] * 0.9, p[2] * 0.9);
    const f = radiusField({ ...sk, positions: Float64Array.from(p) }, { edgeMm: 6 });
    const { r, residual } = softenRadius(f, 0.5);
    assert.ok(residual < 1e-10, `residual ${residual}`);
    assert.ok(r.every(Number.isFinite));
    assert.equal(r[extra], f.r0[extra]);
    // Closed all the same: Euler's count is over the points on triangles.
    assert.ok(fieldChecks(f, f.positions).watertight);
  });

  it("scales to Size by the samples on its surface, not a corner on no face", () => {
    // A corner outside the hull, on no face, keeps its radius (1.5 of the
    // cube's): the surface still reaches half of Size.
    const sk = solid("cube");
    const p = Array.from(sk.positions);
    const extra = p.length / 3;
    p.push(p[0] * 1.5, p[1] * 1.5, p[2] * 1.5);
    const f = radiusField({ ...sk, positions: Float64Array.from(p) }, { edgeMm: 6 });
    const { r } = softenRadius(f, 0.5);
    assert.ok(r[extra] > Math.max(...Array.from(f.tris, (i) => r[i])));
    const { positions } = fieldPositions(f, r, 100);
    let reach = 0;
    for (const i of f.tris) reach = Math.max(reach, Math.hypot(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]));
    assert.ok(Math.abs(reach - 50) < 1e-9, `${reach}`);
  });

  it("gives the exact slope inside a face of the plain solid", () => {
    const f = radiusField(solid("cube"), { edgeMm: 6 });
    const { slope } = fieldGradient(f, f.positions);
    // A cube's face centre faces the centre; a sample inside a face has tan θ = |in-face offset| / inradius.
    const h = 50 / Math.sqrt(3);
    let checked = 0;
    for (let i = f.corners; i < f.count; i++) {
      const p = [f.positions[i * 3], f.positions[i * 3 + 1], f.positions[i * 3 + 2]];
      const ax = p.map(Math.abs);
      const onFace = ax.filter((x) => Math.abs(x - h) < 1e-9).length === 1;
      if (!onFace || Math.max(...ax) - h > 1e-9) continue;
      const k = ax.findIndex((x) => Math.abs(x - h) < 1e-9);
      const off = Math.hypot(...p.filter((_, j) => j !== k));
      // Only well inside the face, where the vertex normal is the face's.
      if (Math.max(...ax.filter((_, j) => j !== k)) > h - 7) continue;
      assert.ok(Math.abs(slope[i] - off / h) < 1e-9, `sample ${i}: ${slope[i]} vs ${off / h}`);
      checked++;
    }
    assert.ok(checked > 50, `only ${checked} samples checked`);
  });
});
