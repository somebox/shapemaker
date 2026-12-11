// Constrained Delaunay triangulation (src/geom/cdt.js): the shell lays a
// face out with it under the radius field (src/solid/fieldshell.js).

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { constrainedTriangles, triangulation } from "../src/geom/cdt.js";

/** A square outline of side 2s with k points a side, then a hole, then points inside: xy, segments, and the area to cover. */
function frame(k, seed, { hole = true, extra = 300 } = {}) {
  const xy = [], segs = [];
  const loop = (pts) => {
    const start = xy.length / 2;
    for (const [x, y] of pts) xy.push(x, y);
    for (let i = 0; i < pts.length; i++) segs.push(start + i, start + ((i + 1) % pts.length));
  };
  const square = (s, n, ccw) => {
    const pts = [];
    for (let side = 0; side < 4; side++) {
      for (let i = 0; i < n; i++) {
        const t = -s + (2 * s * i) / n;
        pts.push([[t, -s], [s, t], [-t, s], [-s, -t]][side]);
      }
    }
    return ccw ? pts : pts.reverse();
  };
  loop(square(10, k, true));
  // A round hole, off centre.
  if (hole) {
    const pts = [];
    for (let i = 0; i < 40; i++) pts.push([1 + 4 * Math.cos((-i * Math.PI) / 20), 0.5 + 3 * Math.sin((-i * Math.PI) / 20)]);
    loop(pts);
  }
  // mulberry32
  let r = seed >>> 0;
  const rand = () => {
    r = (r + 0x6d2b79f5) >>> 0;
    let z = r;
    z = Math.imul(z ^ (z >>> 15), z | 1);
    z ^= z + Math.imul(z ^ (z >>> 7), z | 61);
    return ((z ^ (z >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = 0; i < extra; i++) {
    const x = -9.5 + 19 * rand(), y = -9.5 + 19 * rand();
    // Away from the hole's outline.
    const e = ((x - 1) / 4) ** 2 + ((y - 0.5) / 3) ** 2;
    if (hole && e < 1.15 && e > 0.85) continue;
    if (hole && e <= 0.85) continue;
    xy.push(x, y);
  }
  const holeArea = hole ? 40 * 0.5 * 4 * 3 * Math.sin(Math.PI / 20) : 0;
  return { xy: Float64Array.from(xy), segs: Uint32Array.from(segs), area: 400 - holeArea };
}

const areaOf = (xy, T) => {
  let sum = 0, least = Infinity;
  for (let t = 0; t < T.length; t += 3) {
    const [a, b, c] = [T[t], T[t + 1], T[t + 2]];
    const ar = ((xy[b * 2] - xy[a * 2]) * (xy[c * 2 + 1] - xy[a * 2 + 1]) - (xy[b * 2 + 1] - xy[a * 2 + 1]) * (xy[c * 2] - xy[a * 2])) / 2;
    sum += ar;
    least = Math.min(least, ar);
  }
  return { sum, least };
};

const hasEdges = (T, segs) => {
  const e = new Set();
  for (let t = 0; t < T.length; t += 3) for (let q = 0; q < 3; q++) e.add(`${T[t + q]},${T[t + ((q + 1) % 3)]}`);
  for (let s = 0; s < segs.length; s += 2) if (!e.has(`${segs[s]},${segs[s + 1]}`)) return false;
  return true;
};

describe("constrained triangles", () => {
  for (const [k, seed] of [[3, 1], [12, 2], [40, 3], [5, 4]]) {
    it(`covers a square with a hole exactly (${k} a side)`, () => {
      const { xy, segs, area } = frame(k, seed);
      const T = constrainedTriangles(xy, segs, { check: true });
      const { sum, least } = areaOf(xy, T);
      assert.ok(Math.abs(sum - area) < 1e-9 * area, `area ${sum} vs ${area}`);
      assert.ok(least > 0, `a triangle is not counter-clockwise: ${least}`);
      // Every segment is an edge, in its own direction (the region on its left).
      assert.ok(hasEdges(T, segs));
    });
  }

  it("covers a square without a hole, many points on its straight sides", () => {
    const { xy, segs, area } = frame(60, 9, { hole: false, extra: 500 });
    const T = constrainedTriangles(xy, segs, { check: true });
    const { sum, least } = areaOf(xy, T);
    assert.ok(Math.abs(sum - area) < 1e-9 * area && least > 0);
    assert.ok(hasEdges(T, segs));
  });

  it("takes a point given twice as one", () => {
    const xy = Float64Array.from([0, 0, 4, 0, 4, 4, 0, 4, 1, 1, 1, 1, 3, 2]);
    const T = constrainedTriangles(xy, [0, 1, 1, 2, 2, 3, 3, 0], { check: true });
    const { sum, least } = areaOf(xy, T);
    assert.ok(Math.abs(sum - 16) < 1e-12 && least > 0);
    assert.ok(!Array.from(T).includes(5));
  });

  it("splits a segment at a given point that lies on it", () => {
    // (1, 0) on the bottom side, given before the segments; and two on the
    // left side, and one beside a segment's start (the walk's first step).
    for (const extra of [[1, 0], [0, 0.5, 0, 1.5], [1.999, 0, 0.7, 0.9]]) {
      const xy = Float64Array.from([0, 0, 2, 0, 2, 2, 0, 2, ...extra]);
      const T = constrainedTriangles(xy, [0, 1, 1, 2, 2, 3, 3, 0], { check: true });
      const { sum, least } = areaOf(xy, T);
      assert.ok(Math.abs(sum - 4) < 1e-12 && least > 0, `${extra}: area ${sum}, least ${least}`);
      const used = new Set(T);
      for (let i = 4; i < xy.length / 2; i++) assert.ok(used.has(i), `${extra}: point ${i} is a corner`);
    }
  });

  it("takes points afterwards: inside, and on a segment, which it splits", () => {
    const { xy, segs, area } = frame(12, 5);
    const tri = triangulation(xy, segs, { check: true });
    const n = xy.length / 2;
    const all = Array.from(xy);
    // A point inside, and the middles of a side's segment and of the hole's.
    const added = [[3, -7], [(xy[segs[0] * 2] + xy[segs[1] * 2]) / 2, (xy[segs[0] * 2 + 1] + xy[segs[1] * 2 + 1]) / 2]];
    const h = segs.length - 2;
    added.push([(xy[segs[h] * 2] + xy[segs[h + 1] * 2]) / 2, (xy[segs[h] * 2 + 1] + xy[segs[h + 1] * 2 + 1]) / 2]);
    for (const [x, y] of added) {
      const k = tri.insert(x, y);
      assert.ok(k >= n + 3, "a new point is numbered after the three extra ones");
      while (all.length < k * 2) all.push(NaN, NaN);
      all[k * 2] = x;
      all[k * 2 + 1] = y;
    }
    const T = tri.triangles();
    const { sum, least } = areaOf(all, T);
    assert.ok(Math.abs(sum - area) < 1e-9 * area && least > 0);
    // The split segments' halves are edges: the region keeps its outline.
    const used = new Set(T);
    assert.ok(used.has(n + 3) && used.has(n + 4) && used.has(n + 5));
  });

  it("recovers a segment that crosses many Delaunay edges", () => {
    // A long thin hole across a grid of points.
    const xy = [], segs = [];
    const outer = [[-10, -10], [10, -10], [10, 10], [-10, 10]];
    for (const [x, y] of outer) xy.push(x, y);
    segs.push(0, 1, 1, 2, 2, 3, 3, 0);
    const slot = [[-8, 0.05], [8, -0.05], [8, 0.2], [-8, 0.3]].reverse();
    for (const [x, y] of slot) xy.push(x, y);
    segs.push(4, 5, 5, 6, 6, 7, 7, 4);
    for (let i = -9; i <= 9; i++) for (let j = -9; j <= 9; j++) if (Math.abs(j) > 0) xy.push(i + 0.13, j + 0.07);
    const T = constrainedTriangles(Float64Array.from(xy), segs, { check: true });
    const { sum, least } = areaOf(xy, T);
    const slotArea = 0.5 * Math.abs((8 + 8) * (0.2 - 0.05 + 0.3 + 0.05)); // trapezoid-ish, checked loosely below
    assert.ok(least > 0);
    assert.ok(sum < 400 && sum > 400 - 2 * slotArea);
    assert.ok(hasEdges(T, segs));
  });
});
