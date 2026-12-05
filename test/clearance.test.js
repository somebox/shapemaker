// A rounded shell's outer surface: the distance to it from a point inside,
// and whether the way between two points leaves the shell through it.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { outerSurface } from "../src/solid/clearance.js";

/**
 * A 10 mm square face in the plane z = 0, and one strip that leaves its
 * front edge (y = 0) at 45° downwards, 3 mm out and 3 mm down. The shell is
 * under them.
 */
const verts = [
  [0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0],
  [10, -3, -3], [0, -3, -3],
];
const rounding = {
  quads: [[1, 0, 5, 4, 0]],
  tris: [],
  faceRings: new Map([[0, [0, 1, 2, 3]]]),
};
const frames = [{ origin: [5, 5, 0], u: [1, 0, 0], w: [0, 1, 0], normal: [0, 0, 1] }];
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);

/**
 * Two 10 mm faces that meet in a right-angled valley along the x axis, with
 * no strip between them: one in z = 0 (y from 0 to 10) and one in y = 0
 * (z from 0 to 10). The solid is all but the quarter y > 0, z > 0.
 */
const valley = {
  verts: [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0], [10, 0, 10], [0, 0, 10]],
  rounding: { quads: [], tris: [], faceRings: new Map([[0, [0, 1, 2, 3]], [1, [0, 5, 4, 1]]]) },
  frames: [
    { origin: [5, 5, 0], u: [1, 0, 0], w: [0, 1, 0], normal: [0, 0, 1] },
    { origin: [5, 0, 5], u: [1, 0, 0], w: [0, 0, 1], normal: [0, 1, 0] },
  ],
};

/**
 * A 2 mm cube about the origin: six faces with nothing between them, so
 * every side and corner is one that faces share as it is.
 */
const cube = (() => {
  const corners = [];
  for (let k = 0; k < 8; k++) corners.push([k & 1 ? 1 : -1, k & 2 ? 1 : -1, k & 4 ? 1 : -1]);
  const faces = [
    [[1, 3, 7, 5], [1, 0, 0], [0, 1, 0], [0, 0, 1]], [[0, 4, 6, 2], [-1, 0, 0], [0, 1, 0], [0, 0, 1]],
    [[2, 6, 7, 3], [0, 1, 0], [1, 0, 0], [0, 0, 1]], [[0, 1, 5, 4], [0, -1, 0], [1, 0, 0], [0, 0, 1]],
    [[4, 5, 7, 6], [0, 0, 1], [1, 0, 0], [0, 1, 0]], [[0, 2, 3, 1], [0, 0, -1], [1, 0, 0], [0, 1, 0]],
  ];
  return {
    corners,
    // The middle of each of the 12 sides: one coordinate 0, the others ±1.
    sides: [0, 1, 2].flatMap((axis) => [[-1, -1], [-1, 1], [1, -1], [1, 1]].map(([p, q]) => {
      const m = [p, q];
      m.splice(axis, 0, 0);
      return m;
    })),
    outer: outerSurface(
      corners,
      { quads: [], tris: [], faceRings: new Map(faces.map(([ring], fi) => [fi, ring])) },
      faces.map(([, normal, u, w]) => ({ origin: normal, u, w, normal })),
    ),
  };
})();

/** A sphere of 1,280 triangles with noise, some of them slivers. */
function noisyBall() {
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
      quads.push([i * M + j, (i + 1) * M + j, (i + 1) * M + ((j + 1) % M), i * M + ((j + 1) % M), 0]);
    }
  }
  /** A point at a random place, between two distances from the middle. */
  const point = (lo, hi) => {
    const r = lo + (hi - lo) * rand(), lat = Math.PI * rand(), lon = 2 * Math.PI * rand();
    return [r * Math.sin(lat) * Math.cos(lon), r * Math.sin(lat) * Math.sin(lon), r * Math.cos(lat)];
  };
  return { ball, quads, rand, point };
}
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

describe("outerSurface: distance", () => {
  const { distance: wall } = outerSurface(verts, rounding, frames);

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

  it("is the distance to a face's own edge past its ring, where no strip runs along it", () => {
    // Beside the face and 1 mm under its plane: 2 mm from a side, and
    // 2 mm from each of two sides at a corner.
    near(wall([12, 5, -1], 4), Math.hypot(2, 1));
    near(wall([12, 12, -1], 4), 3);
    assert.equal(wall([12, 12, -1], 2.5), 2.5);
  });

  it("measures to the sharp edge of a valley from behind both its faces", () => {
    // 0.2 mm behind each face's plane, where neither face lies over the
    // point: the wall there is the distance to the edge they share.
    const { distance } = outerSurface(valley.verts, valley.rounding, valley.frames);
    near(distance([5, -0.2, -0.2], 0.7), Math.hypot(0.2, 0.2));
    // Past the end of the edge, to its end point.
    near(distance([11, -0.2, -0.2], 4), Math.hypot(1, 0.2, 0.2));
    // Behind one face only, to that face.
    near(distance([5, 3, -0.2], 0.7), 0.2);
  });

  it("measures to the sides and corners of faces with nothing between them", () => {
    near(cube.outer.distance([0, 0, 0], 5), 1);
    near(cube.outer.distance([0.5, 0.2, -0.1], 5), 0.5);
    near(cube.outer.distance([2, 2, 0], 5), Math.SQRT2);
    near(cube.outer.distance([2, 2, 2], 5), Math.sqrt(3));
  });

  it("has no surface to measure to without a rounding", () => {
    const none = outerSurface([], { quads: [], tris: [], faceRings: new Map() }, []);
    assert.equal(none.distance([0, 0, 0], 3), 3);
    assert.equal(none.leftBy([0, 0, 0], [3, 0, 0]), false);
  });

  it("agrees with a search of every triangle on a large surface", () => {
    const { ball, quads, point } = noisyBall();
    const lookup = outerSurface(ball, { quads, tris: [], faceRings: new Map() }, []).distance;

    // Another way to the same distance: the nearest of the triangle's
    // plane, where the point lies over the triangle, and its three sides.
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
      const p = point(15, 20.5);
      const limit = k % 2 ? 2.4 : 0.7;
      const want = every(p, limit);
      near(lookup(p, limit), want);
      if (want < limit) under++;
    }
    assert.ok(under > 100, `only ${under} points were within reach`);
  });
});

describe("outerSurface: leftBy", () => {
  const { leftBy } = outerSurface(verts, rounding, frames);

  it("is a way out through a face, inside its ring", () => {
    assert.equal(leftBy([5, 5, -1], [5, 5, 1]), true);
    assert.equal(leftBy([1, 9, -0.25], [2, 8, 3]), true);
  });

  it("is a way out through a strip", () => {
    // Through the strip's plane y = z, off the line its two triangles share.
    assert.equal(leftBy([2, -1, -3], [2, -3, -1]), true);
    assert.equal(leftBy([8, -0.5, -1.5], [8, -1.5, -0.5]), true);
  });

  it("is a way out through the side two pieces share", () => {
    // The strip's two triangles meet along the line from (0, 0, 0) to
    // (10, -3, -3); the face and the strip meet along the x axis.
    assert.equal(leftBy([5, -1, -2], [5, -2, -1]), true);
    assert.equal(leftBy([5, -0.5, -1], [5, 0.5, 1]), true);
  });

  it("is not a way in", () => {
    assert.equal(leftBy([5, 5, 1], [5, 5, -1]), false);
    assert.equal(leftBy([2, -3, -1], [2, -1, -3]), false);
    assert.equal(leftBy([5, -2, -1], [5, -1, -2]), false);
  });

  it("is not a way that stops short of the surface", () => {
    assert.equal(leftBy([5, 5, -2], [5, 5, -0.5]), false);
    assert.equal(leftBy([5, -1, -2], [5, -1.2, -1.4]), false);
  });

  it("is not a way past the surface's rim, or along a face", () => {
    assert.equal(leftBy([12, 12, -1], [12, 12, 1]), false);
    assert.equal(leftBy([5, -4, -5], [5, -5, -4]), false);
    assert.equal(leftBy([2, 2, -1], [8, 8, -1]), false);
  });

  it("is not a way that comes in again, or one behind the sharp edge of a valley", () => {
    const outer = outerSurface(valley.verts, valley.rounding, valley.frames);
    // From behind one face to behind the other, passing behind the edge.
    assert.equal(outer.leftBy([5, -1, 0.5], [5, 0.5, -1]), false);
    // The same, further out: through one face into the open and back in through the other.
    assert.equal(outer.leftBy([5, -1, 3], [5, 3, -1]), false);
    // Into the open, and from there.
    assert.equal(outer.leftBy([5, -1, 3], [5, 1, 3]), true);
    assert.equal(outer.leftBy([5, 3, -1], [5, 3, 1]), true);
    assert.equal(outer.leftBy([5, 1, 3], [5, -1, 3]), false);
  });

  it("is a way out through the side or the corner that faces share as it is", () => {
    // The point where such a way leaves lies on the outline of two faces,
    // or of three, and has to count at one of them at least and once.
    const { outer, sides, corners } = cube;
    for (const m of [...sides, ...corners]) {
      const beyond = m.map((x) => 2 * x);
      assert.equal(outer.leftBy([0, 0, 0], beyond), true, `out through ${m}`);
      assert.equal(outer.leftBy(beyond, [0, 0, 0]), false, `in through ${m}`);
      // In through it and out through the one opposite.
      assert.equal(outer.leftBy(beyond, beyond.map((x) => -x)), false, `right through from ${m}`);
      // From a point off the middle, and a little way out only.
      assert.equal(outer.leftBy([0.1, -0.2, 0.05], m.map((x) => 1.001 * x)), true, `just out through ${m}`);
    }
    // Through a side away from its middle.
    assert.equal(outer.leftBy([0, 0, 0.3], [2, 2, 0.9]), true);
    assert.equal(outer.leftBy([0.5, 0.5, -0.9], [1.5, 1.5, -0.9]), true);
    // Past a side from outside, touching it: in at one face and out at the other.
    assert.equal(outer.leftBy([2, 0, 0], [0, 2, 0]), false);
    assert.equal(outer.leftBy([0, -2, 0.5], [0, 0, 2.5]), false);
    // Past a corner from outside, touching it.
    assert.equal(outer.leftBy([2, 2, 0], [0, 0, 2]), false);
  });

  it("tells a rounding halved out through a ridge, which the distance does not", () => {
    // A ridge along x whose faces meet at 60°, rounded with a 10 mm radius
    // in 12 strips: the sharp corner is the x axis, the shell is under it,
    // and the rounding's middle line is 20 mm down. The inner copy for a
    // 1 mm wall is the rounding 2 mm further down, where the inner faces
    // meet. Halved towards the corner it is half the size at the same 2 mm,
    // and comes out through the rounding: its middle 3 mm outside, its ends
    // 1.4 mm.
    const ridge = [], strips = [];
    const arc = [];
    for (let j = 0; j <= 12; j++) {
      const at = ((30 + 10 * j) * Math.PI) / 180;
      arc.push([10 * Math.cos(at), 10 * Math.sin(at) - 20]);
      ridge.push([0, ...arc[j]], [10, ...arc[j]]);
      if (j > 0) strips.push([2 * j - 1, 2 * j - 2, 2 * j, 2 * j + 1, 0]);
    }
    // Each face, from the rounding's end 10 mm on down the slope.
    const slope = [5, -10 * Math.cos(Math.PI / 6)];
    const n = ridge.length;
    ridge.push(
      [0, arc[0][0] + slope[0], arc[0][1] + slope[1]], [10, arc[0][0] + slope[0], arc[0][1] + slope[1]],
      [0, arc[12][0] - slope[0], arc[12][1] + slope[1]], [10, arc[12][0] - slope[0], arc[12][1] + slope[1]],
    );
    const outer = outerSurface(ridge, {
      quads: strips,
      tris: [],
      faceRings: new Map([[0, [0, 1, n + 1, n]], [1, [24, 25, n + 3, n + 2]]]),
    }, [
      { origin: ridge[0], u: [1, 0, 0], w: [0, 0.5, -Math.cos(Math.PI / 6)], normal: [0, Math.cos(Math.PI / 6), 0.5] },
      { origin: ridge[24], u: [1, 0, 0], w: [0, -0.5, -Math.cos(Math.PI / 6)], normal: [0, -Math.cos(Math.PI / 6), 0.5] },
    ]);
    for (const [y, z] of arc) {
      const copy = [5, y, z - 2], halved = [5, y / 2, z / 2 - 2];
      // Under the surface by the wall or more, and still so a little further in.
      assert.ok(outer.distance(copy, 4) > 0.99, `copy at ${copy}`);
      assert.equal(outer.leftBy(copy, [5, 0.9 * y, z - 2.5]), false);
      // Half the wall is the least asked of a halving, and the distance grants it.
      assert.equal(outer.distance(halved, 0.5), 0.5);
      assert.ok(outer.distance(halved, 4) > 1.3, `halved at ${halved}`);
      assert.equal(outer.leftBy(copy, halved), true, `from ${copy} to ${halved}`);
      // Back in, and from outside to outside, is no way out.
      assert.equal(outer.leftBy(halved, copy), false);
      assert.equal(outer.leftBy(halved, [5, y / 2, z / 2 + 2]), false);
    }
    // Right through the ridge, from one side's open air to the other's.
    assert.equal(outer.leftBy([5, 12, -12], [5, -12, -12]), false);
  });

  it("agrees with a search of every triangle on a large surface", () => {
    const { ball, quads, point } = noisyBall();
    const surface = outerSurface(ball, { quads, tris: [], faceRings: new Map() }, []);

    // Another way to the same answer. A way passes through a triangle
    // where its ends lie on either side of the triangle's plane and it
    // turns the same way round each of the three sides; it goes out where
    // it goes with the triangle's normal.
    const turns = (p, q, a, b) => dot(cross(sub(q, p), sub(a, p)), sub(b, p));
    const passage = (p, q, a, b, c) => {
      const normal = cross(sub(b, a), sub(c, a));
      if (dot(sub(p, a), normal) * dot(sub(q, a), normal) > 0) return 0;
      const s = [turns(p, q, a, b), turns(p, q, b, c), turns(p, q, c, a)];
      if (!s.every((x) => x >= 0) && !s.every((x) => x <= 0)) return 0;
      return dot(sub(q, p), normal) > 0 ? 1 : -1;
    };
    const every = (p, q) => quads.reduce((out, [a, b, c, d]) => (
      out + passage(p, q, ball[a], ball[b], ball[c]) + passage(p, q, ball[a], ball[c], ball[d])
    ), 0) > 0;

    let left = 0;
    for (let k = 0; k < 600; k++) {
      // From inside the sphere to a point near it, on either side, or far
      // outside; the same ways back; and ways from outside to outside,
      // some of them through the sphere.
      const p = point(15, 19.5);
      const near3 = [p[0] + 3 * Math.sin(k), p[1] + 3 * Math.cos(k), p[2] + 3 * Math.sin(2 * k)];
      const [from, to] = k % 6 === 0 ? [p, point(22, 30)]
        : k % 6 === 1 ? [near3, p]
        : k % 6 === 2 ? [point(22, 30), point(22, 30)]
        : [p, near3];
      const want = every(from, to);
      assert.equal(surface.leftBy(from, to), want, `from ${from} to ${to}`);
      if (want) left++;
    }
    // The 100 ways far out all leave, and so do some of the short ones.
    assert.ok(left > 120 && left < 400, `${left} of 600 ways left`);
  });
});
