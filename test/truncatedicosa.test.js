/**
 * Truncated icosahedron — exact geometry lock (Archimedean 5.6.6).
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { truncatedIcosaPoints } from "../src/points/truncatedicosa.js";
import { icosahedronVerts, PHI } from "../src/points/platonic.js";
import { hullSkeletonForBase } from "../src/pipeline.js";
import { hullToSkeleton } from "../src/hull.js";
import { newell } from "../src/skeleton.js";

const at = (sk, i) => [0, 1, 2].map((k) => sk.positions[i * 3 + k]);
const lengths = (sk) => sk.edges.map(([a, b]) => {
  const p = at(sk, a), q = at(sk, b);
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
});

describe("truncated icosahedron", () => {
  const sk = hullToSkeleton(truncatedIcosaPoints());

  it("12 pentagons + 20 hexagons on 60 unit-radius verts", () => {
    assert.equal(sk.positions.length / 3, 60);
    assert.equal(sk.faces.filter((f) => f.length === 5).length, 12);
    assert.equal(sk.faces.filter((f) => f.length === 6).length, 20);
    assert.equal(sk.faces.length, 32);
    for (let i = 0; i < 60; i++) {
      const r = Math.hypot(...at(sk, i));
      assert.ok(Math.abs(r - 1) < 1e-12, `vertex radius ${r}`);
    }
  });

  it("90 equal edges of length 2/√(9φ+10)", () => {
    assert.equal(sk.edges.length, 90);
    const expected = 2 / Math.sqrt(9 * PHI + 10);
    for (const L of lengths(sk)) assert.ok(Math.abs(L - expected) < 1e-12, `edge ${L}`);
  });

  it("every vertex is one pentagon and two hexagons", () => {
    const touch = Array.from({ length: 60 }, () => []);
    for (const f of sk.faces) for (const v of f) touch[v].push(f.length);
    for (const t of touch) assert.deepEqual(t.sort((a, b) => a - b), [5, 6, 6]);
  });

  it("sits as the truncated icosahedron does: its pentagons face the icosahedron's vertices", () => {
    const axes = icosahedronVerts().map((v) => v.map((x) => x / Math.hypot(...v)));
    for (const f of sk.faces) {
      if (f.length !== 5) continue;
      const { normal } = newell(sk.positions, f);
      const best = Math.max(...axes.map((a) => a[0] * normal[0] + a[1] * normal[1] + a[2] * normal[2]));
      assert.ok(1 - best < 1e-9);
    }
  });

  it("is what Truncate only comes near: at 33% the icosahedron's sides differ by 3%", () => {
    const near = lengths(hullSkeletonForBase("icosahedron", { truncate: 33 }));
    const ratio = Math.max(...near) / Math.min(...near);
    assert.ok(Math.abs(ratio - 0.34 / 0.33) < 1e-9, `longest over shortest side ${ratio}`);
  });
});
