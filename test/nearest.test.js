// Nearest places (src/geom/nearest.js): the closest point of a triangle,
// slivers included, and the least distance of a rim from an axis.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { closestOnTriangle, rimFromAxis } from "../src/geom/nearest.js";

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
