// The distance from a point inside a rounded shell to its outer surface.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { outerClearance } from "../src/solid/clearance.js";

/**
 * A 10 mm square face in the plane z = 0, and one strip that leaves its
 * front edge (y = 0) at 45° downwards, 3 mm out and 3 mm down.
 */
const verts = [
  [0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0],
  [10, -3, -3], [0, -3, -3],
];
const rounding = {
  quads: [[0, 1, 4, 5, 0]],
  tris: [],
  faceRings: new Map([[0, [0, 1, 2, 3]]]),
};
const frames = [{ origin: [5, 5, 0], u: [1, 0, 0], w: [0, 1, 0], normal: [0, 0, 1] }];
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);

describe("outerClearance", () => {
  const wall = outerClearance(verts, rounding, frames);

  it("is the depth under a face, inside the face's ring", () => {
    near(wall([5, 5, -2], 4), 2);
    near(wall([1, 9, -0.25], 4), 0.25);
  });

  it("is the distance to a strip where the point lies under one", () => {
    // Under the strip's plane y = z, and outside the face's ring.
    near(wall([5, -1, -2], 4), Math.SQRT1_2);
  });

  it("is the distance to a strip's edge past its end", () => {
    near(wall([12, -1, -2], 4), Math.hypot(2, Math.SQRT1_2));
  });

  it("takes the nearer of a face and a strip", () => {
    // 0.5 under the face, 0.5 / √2 from the strip.
    near(wall([5, 0, -0.5], 4), 0.5 * Math.SQRT1_2);
  });

  it("gives the limit where the surface is no nearer than that", () => {
    assert.equal(wall([5, 5, -20], 1.5), 1.5);
    assert.equal(wall([5, -40, -2], 1.5), 1.5);
    assert.equal(wall([5, 5, -2], 2), 2);
    assert.equal(wall([5, 5, -2], 0.7), 0.7);
  });

  it("does not count a face past its ring", () => {
    // Beside the face and 1 mm under its plane. A ring's edges belong to
    // the strips along them, and this corner of the face has none.
    assert.equal(wall([12, 12, -1], 4), 4);
  });

  it("has no surface to measure to without a rounding", () => {
    const none = outerClearance([], { quads: [], tris: [], faceRings: new Map() }, []);
    assert.equal(none([0, 0, 0], 3), 3);
  });

  it("agrees with a search of every triangle on a large surface", () => {
    // A sphere of 1,280 triangles with noise, some of them slivers.
    let seed = 7;
    const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const ball = [];
    const N = 16, M = 40;
    for (let i = 0; i <= N; i++) {
      for (let j = 0; j < M; j++) {
        const lat = (Math.PI * i) / N, lon = (2 * Math.PI * j) / M + (i % 2 ? 1e-4 : 0);
        const r = 20 + rand();
        ball.push([r * Math.sin(lat) * Math.cos(lon), r * Math.sin(lat) * Math.sin(lon), r * Math.cos(lat)]);
      }
    }
    const quads = [];
    for (let i = 0; i < N; i++) {
      for (let j = 0; j < M; j++) {
        quads.push([i * M + j, i * M + ((j + 1) % M), (i + 1) * M + ((j + 1) % M), (i + 1) * M + j, 0]);
      }
    }
    const lookup = outerClearance(ball, { quads, tris: [], faceRings: new Map() }, []);

    // Another way to the same distance: the nearest of the triangle's
    // plane, where the point lies over the triangle, and its three sides.
    const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const toSide = (p, a, b) => {
      const ab = sub(b, a);
      const len2 = dot(ab, ab);
      const t = len2 > 0 ? Math.min(1, Math.max(0, dot(sub(p, a), ab) / len2)) : 0;
      return Math.hypot(...sub(p, [a[0] + t * ab[0], a[1] + t * ab[1], a[2] + t * ab[2]]));
    };
    const toTriangle = (p, a, b, c) => {
      let best = Math.min(toSide(p, a, b), toSide(p, b, c), toSide(p, c, a));
      const normal = cross(sub(b, a), sub(c, a));
      const len = Math.hypot(...normal);
      if (len > 0) {
        const over = [[a, b], [b, c], [c, a]].every(([s, e]) => dot(cross(sub(e, s), sub(p, s)), normal) >= 0);
        if (over) best = Math.min(best, Math.abs(dot(sub(p, a), normal)) / len);
      }
      return best;
    };
    const every = (p, limit) => {
      let best = limit;
      for (const [a, b, c, d] of quads) {
        best = Math.min(best, toTriangle(p, ball[a], ball[b], ball[c]), toTriangle(p, ball[a], ball[c], ball[d]));
      }
      return best;
    };

    let under = 0;
    for (let k = 0; k < 400; k++) {
      // Inside the sphere, most within reach of its surface.
      const r = 15 + 5.5 * rand(), lat = Math.PI * rand(), lon = 2 * Math.PI * rand();
      const p = [r * Math.sin(lat) * Math.cos(lon), r * Math.sin(lat) * Math.sin(lon), r * Math.cos(lat)];
      const limit = k % 2 ? 2.4 : 0.7;
      const want = every(p, limit);
      near(lookup(p, limit), want);
      if (want < limit) under++;
    }
    assert.ok(under > 100, `only ${under} points were within reach`);
  });
});
