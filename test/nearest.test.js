// Nearest places (src/geom/nearest.js): the closest point of a triangle,
// slivers included, and the least distance of a rim from an axis.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { closestOnTriangle, leastEdgeGap, rimFromAxis, segmentGap2 } from "../src/geom/nearest.js";
import { leastWall } from "../src/solid/fieldshell.js";
import { wallUnder } from "../scripts/lib/sweep.mjs";
import { wallOf } from "../scripts/lib/shell-bench.mjs";

const distance = (p, X) => {
  const q = [0, 0, 0];
  closestOnTriangle(p[0], p[1], p[2], X, 0, 3, 6, q);
  return Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]);
};

describe("closest point of a triangle", () => {
  it("finds the corner, the side or the inside of a plain triangle", () => {
    const X = [0, 0, 0, 4, 0, 0, 0, 4, 0];
    assert.equal(distance([1, 1, 2], X), 2);
    assert.equal(distance([-3, -4, 0], X), 5);
    assert.ok(Math.abs(distance([2, -1, 0], X) - 1) < 1e-15);
    assert.ok(Math.abs(distance([3, 3, 0], X) - Math.SQRT2) < 1e-15);
  });

  it("measures a sliver as near as it is", () => {
    // 200 mm long, 1 µm to 1 nm high, away from the origin: Ericson's sums
    // cancel to rounding on it, and a point 0.01 mm over its inside came
    // out as much as 23 mm away.
    for (const h of [1e-3, 1e-4, 1e-5, 1e-6]) {
      for (const off of [0, 100, 1000]) {
        for (let s = 0.05; s < 1; s += 0.1) {
          for (let t = 0.1; t < 1; t += 0.2) {
            const X = [off, off, off, off + 200, off, off, off + 200 * t, off + h, off];
            const y = (s < t ? s / t : (1 - s) / (1 - t)) * h * 0.5;
            const d = distance([off + 200 * s, off + y, off + 0.01], X);
            assert.ok(Math.abs(d - 0.01) < 1e-9, `h ${h} off ${off} s ${s} t ${t}: ${d}`);
            // And beside it, off its long side.
            const beside = distance([off + 200 * s, off - 0.3, off], X);
            assert.ok(Math.abs(beside - 0.3) < 1e-9, `beside: ${beside}`);
          }
        }
      }
    }
  });
});

describe("rim from an axis", () => {
  it("is the least distance of the rim's straight sides, not only of its points", () => {
    // A square rim 2 across round the z axis, its points at the corners
    // only: they are √2 off the axis, its sides 1.
    const square = [[1, 1, 0], [-1, 1, 3], [-1, -1, 0], [1, -1, 3]];
    assert.ok(Math.abs(rimFromAxis(square, [0, 0, 1]) - 1) < 1e-15);
    // Along the axis it does not count: the rim is seen down the axis.
    const tilted = [[2, 0, 5], [0, 2, -5], [-2, 0, 5], [0, -2, -5]];
    assert.ok(Math.abs(rimFromAxis(tilted, [0, 0, 1]) - Math.SQRT2) < 1e-15);
  });
});

describe("the gap between two skins' edges", () => {
  // A triangle's edge along x, and another's along z 0.3 mm over it: no
  // corner of either is nearer the other than 2 mm.
  const P = [-2, 0, 0, 2, 0, 0, 0, -2, 0, 0, 0.3, -2, 0, 0.3, 2, 0, 2, 0];
  const I = [0, 1, 2, 3, 4, 5];

  it("is found where an edge passes another, by each wall measure", () => {
    const near = (x, want) => assert.ok(Math.abs(x - want) < 1e-12, `${x}`);
    near(leastEdgeGap(P, I, [0, 1], 5), 0.3);
    near(leastWall(P, I, [0, 0, 0, 1, 1, 1], 5), 0.3);
    const mesh = { positions64: Float64Array.from(P), indices: Uint32Array.from(I) };
    const tk = Uint8Array.from([0, 1]), vk = Uint8Array.from([0, 0, 0, 1, 1, 1]);
    near(wallUnder(mesh, tk, vk, 5).min, 0.3);
    const bench = wallOf(mesh, tk, vk, 5);
    near(bench.min, 0.3);
    assert.deepEqual(bench.at.map((x) => Math.round(x * 1e12) / 1e12), [0, 0, 0]);
    // Out of reach, or on one skin only: none.
    assert.equal(leastEdgeGap(P, I, [0, 1], 0.25), Infinity);
    assert.equal(leastEdgeGap(P, I, [0, 2], 5), Infinity);
  });

  it("is the least over every pair of edges", () => {
    // Random triangles on two skins against every pair of their edges.
    let seed = 7;
    const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 20 - 10;
    for (let trial = 0; trial < 20; trial++) {
      const n = 30, Q = [], J = [], skin = [];
      for (let t = 0; t < n; t++) {
        const [cx, cy, cz] = [rand(), rand(), rand()];
        for (let q = 0; q < 3; q++) Q.push(cx + rand() / 5, cy + rand() / 5, cz + rand() / 5);
        J.push(3 * t, 3 * t + 1, 3 * t + 2);
        skin.push(t % 2);
      }
      let want = Infinity;
      for (let a = 0; a < n; a += 2) for (let b = 1; b < n; b += 2) {
        for (let p = 0; p < 3; p++) for (let q = 0; q < 3; q++) {
          const d = Math.sqrt(segmentGap2(Q, (3 * a + p) * 3, (3 * a + (p + 1) % 3) * 3, (3 * b + q) * 3, (3 * b + (q + 1) % 3) * 3));
          want = Math.min(want, d);
        }
      }
      const reach = 3;
      const got = leastEdgeGap(Q, J, skin, reach);
      if (want < reach) assert.ok(Math.abs(got - want) < 1e-12, `trial ${trial}: ${got} vs ${want}`);
      else assert.equal(got, Infinity, `trial ${trial}`);
    }
  });

  it("measures segments that cross, are parallel or are points", () => {
    const X = [0, 0, 0, 1, 0, 0, 0.5, -1, 1, 0.5, 1, 1, 0, 2, 0, 1, 2, 0, 3, 0, 0, 3, 0, 0];
    const on = [0, 0, 0], other = [0, 0, 0, 0];
    assert.equal(segmentGap2(X, 0, 3, 6, 9, on, other), 1);
    // Halfway along both: (0.5, 0, 0) on the first, (0.5, 0, 1) on the second.
    assert.deepEqual([on, other], [[0.5, 0, 0], [0.5, 0, 1, 0.5]]);
    assert.equal(segmentGap2(X, 0, 3, 12, 15), 4);
    assert.equal(segmentGap2(X, 18, 21, 0, 3), 4);
    assert.equal(segmentGap2(X, 18, 21, 18, 21), 0);
  });
});
