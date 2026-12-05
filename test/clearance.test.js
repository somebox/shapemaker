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
 * every side and corner is one that faces share as it is. `turn` moves
 * every point and direction of it.
 */
function cubeOf(turn = (p) => p) {
  const corners = [];
  for (let k = 0; k < 8; k++) corners.push([k & 1 ? 1 : -1, k & 2 ? 1 : -1, k & 4 ? 1 : -1]);
  const faces = [
    [[1, 3, 7, 5], [1, 0, 0], [0, 1, 0], [0, 0, 1]], [[0, 4, 6, 2], [-1, 0, 0], [0, 1, 0], [0, 0, 1]],
    [[2, 6, 7, 3], [0, 1, 0], [1, 0, 0], [0, 0, 1]], [[0, 1, 5, 4], [0, -1, 0], [1, 0, 0], [0, 0, 1]],
    [[4, 5, 7, 6], [0, 0, 1], [1, 0, 0], [0, 1, 0]], [[0, 2, 3, 1], [0, 0, -1], [1, 0, 0], [0, 1, 0]],
  ];
  // The middle of each of the 12 sides: one coordinate 0, the others ±1.
  const sides = [0, 1, 2].flatMap((axis) => [[-1, -1], [-1, 1], [1, -1], [1, 1]].map(([p, q]) => {
    const m = [p, q];
    m.splice(axis, 0, 0);
    return m;
  }));
  return {
    turn,
    corners: corners.map(turn),
    sides: sides.map(turn),
    outer: outerSurface(
      corners.map(turn),
      { quads: [], tris: [], faceRings: new Map(faces.map(([ring], fi) => [fi, ring])) },
      faces.map(([, normal, u, w]) => ({ origin: turn(normal), u: turn(u), w: turn(w), normal: turn(normal) })),
    ),
  };
}
const cube = cubeOf();
/** The cube turned about all three axes, so that none of its numbers is round. */
const turnedCube = cubeOf(([x, y, z]) => {
  const [a, b, c] = [0.3, 0.5, 0.7];
  [y, z] = [y * Math.cos(a) - z * Math.sin(a), y * Math.sin(a) + z * Math.cos(a)];
  [z, x] = [z * Math.cos(b) - x * Math.sin(b), z * Math.sin(b) + x * Math.cos(b)];
  [x, y] = [x * Math.cos(c) - y * Math.sin(c), x * Math.sin(c) + y * Math.cos(c)];
  return [x, y, z];
});
/** A point turned as the cube is, and moved to where a shell's wall is. */
const awayAndTurned = (p) => {
  const [x, y, z] = turnedCube.turn(p);
  return [x + 41.3, y - 17.9, z + 23.7];
};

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

// The distance to a triangle another way than the lookup's: the nearest
// of its plane, where the point lies over the triangle, and its three sides.
const sideDistance = (p, a, b) => {
  const ab = sub(b, a);
  const len2 = dot(ab, ab);
  const t = len2 > 0 ? Math.min(1, Math.max(0, dot(sub(p, a), ab) / len2)) : 0;
  return Math.hypot(...sub(p, [a[0] + t * ab[0], a[1] + t * ab[1], a[2] + t * ab[2]]));
};
const triangleDistance = (p, a, b, c) => {
  let best = Math.min(sideDistance(p, a, b), sideDistance(p, b, c), sideDistance(p, c, a));
  const normal = cross(sub(b, a), sub(c, a));
  const len = Math.hypot(...normal);
  if (len > 0) {
    const over = [[a, b], [b, c], [c, a]].every(([s, e]) => dot(cross(sub(e, s), sub(p, s)), normal) >= 0);
    if (over) best = Math.min(best, Math.abs(dot(sub(p, a), normal)) / len);
  }
  return best;
};

/** The square face with its corner at (10, 10) lifted 1 mm off the plane, and the fan it is built as. */
const lifted = (() => {
  const ring = [[0, 0, 0], [10, 0, 0], [10, 10, 1], [0, 10, 0]];
  const centre = [5, 5, 0];
  return {
    outer: outerSurface(ring, { quads: [], tris: [], faceRings: new Map([[0, [0, 1, 2, 3]]]) },
      [{ origin: centre, u: [1, 0, 0], w: [0, 1, 0], normal: [0, 0, 1] }]),
    fan: ring.map((p, k) => [centre, p, ring[(k + 1) % 4]]),
  };
})();

/**
 * The square face, and under it two triangles with no area: one with two
 * corners in one place, 1 mm down, and one with its corners in a line,
 * 2 mm down. Both pass under the face's middle. `turn` moves every point.
 */
function flatAndLinesOf(turn = (p) => p) {
  const points = [
    [0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0],
    [2, 2, -1], [8, 8, -1], [2, 8, -2], [5, 5, -2], [8, 2, -2],
  ];
  return {
    turn,
    outer: outerSurface(
      points.map(turn),
      { quads: [], tris: [[4, 5, 5, 0], [6, 7, 8, 0]], faceRings: new Map([[0, [0, 1, 2, 3]]]) },
      [{ origin: turn([5, 5, 0]), u: turn([1, 0, 0]), w: turn([0, 1, 0]), normal: turn([0, 0, 1]) }],
    ),
  };
}
const flatAndLines = flatAndLinesOf();

/**
 * A 20 mm square face with a 10 mm square opening, as the builder makes
 * it: the ring stands 1 mm off the face's plane, as the mitre of two
 * smoothed edges can leave it, and the border runs from the ring down to
 * the opening's edge, which lies in the plane. Over (7.5, 0) the border is
 * 0.5 mm up, where a fan from the centre to the ring is 0.75 mm up.
 * `built` is the border's triangles and those of the fan that closes the
 * opening, `fan` the lookup of the face as a fan to its ring. `ring` and
 * `rim` may run the other way round.
 */
function openedOf(order = (points) => points) {
  const ring = order([[-10, -10, 1], [10, -10, 1], [10, 10, 1], [-10, 10, 1]]);
  const rim = order([[-5, -5, 0], [5, -5, 0], [5, 5, 0], [-5, 5, 0]]);
  const centre = [0, 0, 0];
  const face = { quads: [], tris: [], faceRings: new Map([[0, [0, 1, 2, 3]]]) };
  const frame = [{ origin: centre, u: [1, 0, 0], w: [0, 1, 0], normal: [0, 0, 1] }];
  const asked = [];
  return {
    outer: outerSurface(ring, face, frame, (fi, of) => {
      asked.push([fi, of]);
      return { from: centre, rim };
    }),
    asked,
    fan: outerSurface(ring, face, frame),
    built: ring.flatMap((p, k) => {
      const k2 = (k + 1) % 4;
      return [[p, ring[k2], rim[k2]], [p, rim[k2], rim[k]], [centre, rim[k], rim[k2]]];
    }),
  };
}
const opened = openedOf();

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

  it("follows a ring that stands off its face's plane", () => {
    // The square face with one corner lifted 1 mm, as the mitre of two
    // smoothed edges can leave it. The face is built as a fan from its
    // centre, which rises to that corner: over (9, 9) it is 0.8 mm up.
    const { outer, fan } = lifted;
    const every = (p) => Math.min(...fan.map(([a, b, c]) => triangleDistance(p, a, b, c)));
    for (const p of [[9, 9, 0.5], [9, 9, -0.2], [8, 9.5, 0.3], [9.5, 6, -1], [11, 11, 1.2]]) {
      near(outer.distance(p, 5), every(p));
    }
    // Under the plane by 0.2 mm, the fan is further off than that.
    assert.ok(outer.distance([9, 9, -0.2], 5) > 0.9);
    // Away from the lifted corner the face is flat.
    near(outer.distance([2, 2, -1], 5), 1);
  });

  it("fans a face from the point the builder does, where its centre cannot see all of its ring", () => {
    // An L in the plane z = 0, with its frame's centre in the notch: a fan
    // from there folds over the notch, which is no part of the face.
    const L = [[0, 0, 0], [10, 0, 0], [10, 2, 0], [2, 2, 0], [2, 10, 0], [0, 10, 0]];
    const face = { quads: [], tris: [], faceRings: new Map([[0, [0, 1, 2, 3, 4, 5]]]) };
    const frame = [{ origin: [6, 6, 0], normal: [0, 0, 1] }];
    const asked = [];
    const outer = outerSurface(L, face, frame, (fi, ring) => {
      asked.push([fi, ring]);
      return { from: [1, 1, 0] };
    });
    assert.deepEqual(asked, [[0, [0, 1, 2, 3, 4, 5]]]);
    // Over the notch the face's nearest point is on its side y = 2.
    near(outer.distance([5, 4, 1], 5), Math.hypot(2, 1));
    near(outerSurface(L, face, frame).distance([5, 4, 1], 5), 1);
    near(outer.distance([1, 5, 1], 5), 1);
    assert.equal(outer.leftBy([1, 5, -1], [1, 5, 1]), true);
    assert.equal(outer.leftBy([5, 4, -1], [5, 4, 1]), false);
  });

  it("measures to a triangle with no area, as to a line", () => {
    const { outer } = flatAndLines;
    near(outer.distance([5, 5, -1.5], 5), 0.5);
    near(outer.distance([4, 6, -2.5], 5), 0.5);
    near(outer.distance([5, 5, -0.4], 5), 0.4);
  });

  it("measures to a triangle with corners in one place, whichever they are", () => {
    // A triangle with area is measured by the part of it a point lies
    // over. Those parts are not there to tell apart without area: with the
    // first two corners in one place, every point would be measured to
    // that place alone.
    const ends = [[0, 0, 0], [10, 0, 0]];
    for (const tri of [[0, 0, 1], [0, 1, 0], [1, 0, 0], [0, 1, 1], [1, 0, 1], [1, 1, 0]]) {
      const { distance } = outerSurface(ends, { quads: [], tris: [[...tri, 0]], faceRings: new Map() }, []);
      near(distance([5, 0.25, 0], 20), 0.25);
      near(distance([12, 0, 1], 20), Math.hypot(2, 1));
      near(distance([-3, 4, 0], 20), 5);
    }
    // Three corners along one line, in each order.
    const along = [[0, 0, 0], [4, 0, 0], [10, 0, 0]];
    for (const tri of [[0, 1, 2], [1, 2, 0], [2, 0, 1], [0, 2, 1], [2, 1, 0], [1, 0, 2]]) {
      const { distance } = outerSurface(along, { quads: [], tris: [[...tri, 0]], faceRings: new Map() }, []);
      near(distance([7, 0.25, 0], 20), 0.25);
      near(distance([2, 0, 0.5], 20), 0.5);
      near(distance([-3, 4, 0], 20), 5);
    }
    // All three in one place.
    const point = outerSurface(ends, { quads: [], tris: [[1, 1, 1, 0]], faceRings: new Map() }, []);
    near(point.distance([10, 3, 4], 20), 5);
  });

  it("measures to a triangle far longer than it is high, by its sides and its plane", () => {
    // The parts of a triangle a point lies over are told apart by sums
    // that cancel to the triangle's area. On one 20 mm long and a
    // millionth of a millimetre high or less, with numbers that are not
    // round, they are rounding alone, and a point was measured to a place
    // on the triangle that is not its nearest: too far, by up to the
    // triangle's length.
    const within = (a, b, by) => assert.ok(Math.abs(a - b) <= by, `${a} is not ${b} to within ${by}`);
    for (const height of [1e-4, 1e-6, 1e-7, 1e-8, 1e-10]) {
      for (const over of [10, 0.4, 2e-5]) {
        const corners = [[0, 0, 0], [20, 0, 0], [over, height, 0]].map(awayAndTurned);
        for (const tri of [[0, 1, 2], [1, 2, 0], [2, 0, 1], [0, 2, 1], [2, 1, 0], [1, 0, 2]]) {
          const { distance } = outerSurface(corners, { quads: [], tris: [[...tri, 0]], faceRings: new Map() }, []);
          const wall = (p, limit = 30) => distance(awayAndTurned(p), limit);
          // Over the long side and under it, beside it in the triangle's
          // plane on either side, and past each end.
          within(wall([13, 0, 0.2]), 0.2, 1e-6);
          within(wall([17.5, 0, -0.3]), 0.3, 1e-6);
          within(wall([3, 0, 0.7]), 0.7, 1e-6);
          within(wall([6, -1, 0]), 1, 1e-6);
          within(wall([over, 0.5, 0]), 0.5 - height, 1e-6);
          within(wall([23, 0, 4]), 5, 1e-6);
          within(wall([-3, -4, 0]), 5, 1e-6);
          // Off the plane and beside the triangle at once.
          within(wall([15, -0.3, 0.4]), 0.5, 1e-6);
          assert.equal(wall([13, 0, 0.2], 0.1), 0.1);
        }
      }
    }
  });

  it("measures alike to triangles a little lower and a little higher than the thin ones", () => {
    // A thousandth of the longest side is where the measure changes. On
    // either side of that, both agree with the nearest of plane and sides.
    for (const height of [0.0199, 0.0201]) {
      const corners = [[0, 0, 0], [20, 0, 0], [7, height, 0]].map(awayAndTurned);
      const { distance } = outerSurface(corners, { quads: [], tris: [[0, 1, 2, 0]], faceRings: new Map() }, []);
      for (const local of [
        [10, 0.01, 0.2], [7, 0.015, -0.1], [1, 0.001, 0.05], [19, 0.0005, 0.3], [10, -0.1, 0.2], [7, 0.3, 0.1],
        [13, 0.012, 0.02], [-1, 0.2, 0.5], [21, -0.2, -0.4], [7, height, 0.4], [5, 0.5, 0], [16, -0.5, 0],
      ]) {
        const p = awayAndTurned(local);
        near(distance(p, 30), triangleDistance(p, ...corners));
      }
    }
  });

  for (const [name, face] of [["", opened], [", its ring the other way round", openedOf((points) => [...points].reverse())]]) {
    it(`measures to the border of a face with an opening, and to the fan that closes the opening${name}`, () => {
      const { outer, asked, fan, built } = face;
      assert.deepEqual(asked, [[0, [0, 1, 2, 3]]]);
      const every = (p) => Math.min(...built.map(([a, b, c]) => triangleDistance(p, a, b, c)));
      for (const p of [
        [7.5, 0, 0.6], [7.5, 0, 0.4], [9, 9, 0.2], [-6, 2, 1.5], [5.5, -5.5, -0.3], [12, 3, 0.8],
        [0, 0, -2], [3, -4, 1], [4.9, 0, 0.05], [-5, -5, -1],
      ]) {
        near(outer.distance(p, 8), every(p));
      }
      // Over (7.5, 0) the border is 0.5 mm up, and slopes by 1 in 5: a
      // point 0.6 mm up is 0.098 mm from it. The fan to the ring is
      // 0.75 mm up there, and would give 0.149 mm.
      near(outer.distance([7.5, 0, 0.6], 8), 0.1 * Math.cos(Math.atan(0.2)));
      near(fan.distance([7.5, 0, 0.6], 8), 0.15 * Math.cos(Math.atan(0.1)));
      // Under the opening, the depth under the fan that closes it.
      near(outer.distance([0, 0, -2], 8), 2);
      near(outer.distance([3, -4, -0.7], 8), 0.7);
    });
  }

  it("has no surface to measure to without a rounding", () => {
    const none = outerSurface([], { quads: [], tris: [], faceRings: new Map() }, []);
    assert.equal(none.distance([0, 0, 0], 3), 3);
    assert.equal(none.leftBy([0, 0, 0], [3, 0, 0]), false);
  });

  it("agrees with a search of every triangle on a large surface", () => {
    const { ball, quads, point } = noisyBall();
    const lookup = outerSurface(ball, { quads, tris: [], faceRings: new Map() }, []).distance;

    const every = (p, limit) => {
      let best = limit;
      for (const [a, b, c, d] of quads) {
        best = Math.min(best, triangleDistance(p, ball[a], ball[b], ball[c]), triangleDistance(p, ball[a], ball[c], ball[d]));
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

  for (const [name, box] of [["", cube], [", turned off the axes", turnedCube]]) {
    it(`is a way out through the side or the corner that faces share as it is${name}`, () => {
      // The point where such a way leaves lies on the rim of two faces'
      // triangles, or of more, where a count is not to be trusted: the
      // way is tried again a little to one side.
      const { outer, sides, corners, turn } = box;
      const middle = [0, 0, 0];
      for (const m of [...sides, ...corners]) {
        const beyond = m.map((x) => 2 * x);
        assert.equal(outer.leftBy(middle, beyond), true, `out through ${m}`);
        assert.equal(outer.leftBy(beyond, middle), false, `in through ${m}`);
        // In through it and out through the one opposite.
        assert.equal(outer.leftBy(beyond, beyond.map((x) => -x)), false, `right through from ${m}`);
        // From a point off the middle, and a little way out only.
        assert.equal(outer.leftBy(turn([0.1, -0.2, 0.05]), m.map((x) => 1.001 * x)), true, `just out through ${m}`);
      }
      // Through a side away from its middle.
      assert.equal(outer.leftBy(turn([0, 0, 0.3]), turn([2, 2, 0.9])), true);
      assert.equal(outer.leftBy(turn([0.5, 0.5, -0.9]), turn([1.5, 1.5, -0.9])), true);
      // Past a side from outside, touching it.
      assert.equal(outer.leftBy(turn([2, 0, 0]), turn([0, 2, 0])), false);
      assert.equal(outer.leftBy(turn([0, -2, 0.5]), turn([0, 0, 2.5])), false);
      // Past a corner from outside, touching it.
      assert.equal(outer.leftBy(turn([2, 2, 0]), turn([0, 0, 2])), false);
    });
  }

  for (const [name, box] of [["", cube], [", turned off the axes", turnedCube]]) {
    /** The ways `s` long to either side of the middle of each upright side, of two more points of it, and of its top corner. */
    const across = (s) => [[1, -1], [1, 1], [-1, 1], [-1, -1]].flatMap(([x, y]) => [0, 0.3, -0.7, 1].map((z) => [
      box.turn([x * (1 - s), y * (1 - s), z === 1 ? 1 - s : z]),
      box.turn([x * (1 + s), y * (1 + s), z === 1 ? 1 + s : z]),
    ]));

    it(`is a short way out through the side or the corner that faces share${name}`, () => {
      // Such a way is gone round with both its ends where they are. Tried
      // again as a whole a little to one side, by more than its own
      // length, it would start and end on the same side of the surface.
      const { outer, turn } = box;
      for (const s of [1e-3, 1e-5, 1e-6, 1e-7, 1e-8]) {
        for (const [inside, outside] of across(s)) {
          assert.equal(outer.leftBy(inside, outside), true, `${s} out from ${inside}`);
          assert.equal(outer.leftBy(outside, inside), false, `${s} in to ${inside}`);
        }
      }
      const e = 1e-8;
      assert.equal(outer.leftBy(turn([1 - e, -1 + e, 0]), turn([1 + e, -1 - e, 0])), true);
      assert.equal(outer.leftBy(turn([1 + e, -1 - e, 0]), turn([1 - e, -1 + e, 0])), false);
    });

    it(`is a way out where it cannot be told, with an end in the rim of the side it passes through${name}`, () => {
      // An end within a billionth of a triangle's size of a side that two
      // triangles share lies in the rim of both, and so does every way
      // from it through either: none can be counted. A way out is never
      // taken for one that stays in. (One that comes in is taken for a way
      // out here, from about 3 billionths down.)
      const { outer } = box;
      for (const s of [3e-9, 1e-9, 3e-10, 1e-10, 1e-12, 1e-14]) {
        for (const [inside, outside] of across(s)) {
          assert.equal(outer.leftBy(inside, outside), true, `${s} out from ${inside}`);
        }
      }
      for (const [inside, outside] of across(1e-12)) {
        assert.equal(outer.leftBy(outside, inside), true, `in to ${inside}`);
      }
    });
  }

  for (const [name, face] of [["", opened], [", its ring the other way round", openedOf((points) => [...points].reverse())]]) {
    it(`is a way out through the border of a face with an opening, and through the opening${name}`, () => {
      const { outer, fan } = face;
      // Over (7.5, 0) the border is 0.5 mm up. The fan to the ring is
      // 0.75 mm up there: by it, a point 0.6 mm up would still be inside.
      assert.equal(outer.leftBy([7.5, 0, 0.4], [7.5, 0, 0.6]), true);
      assert.equal(fan.leftBy([7.5, 0, 0.4], [7.5, 0, 0.6]), false);
      assert.equal(outer.leftBy([7.5, 0, -1], [7.5, 0, 0.4]), false);
      assert.equal(outer.leftBy([7.5, 0, 0.6], [7.5, 0, 0.4]), false);
      // Through the line the border's two triangles share, and the one
      // where the border meets the fan over the opening.
      assert.equal(outer.leftBy([7.5, -7.5, 0.2], [7.5, -7.5, 0.8]), true);
      assert.equal(outer.leftBy([5, 1, -0.5], [5, 1, 0.5]), true);
      // The opening counts as closed: out through it is out through the face.
      assert.equal(outer.leftBy([0, 0, -1], [0, 0, 1]), true);
      assert.equal(outer.leftBy([3, -4, -0.2], [3, -4, 0.2]), true);
      assert.equal(outer.leftBy([0, 0, 1], [0, 0, -1]), false);
      assert.equal(outer.leftBy([0, 0, -2], [0, 0, -0.5]), false);
    });
  }

  it("is a way out through a corner where the surface is a saddle", () => {
    // A roof z = |x| - |y| of four triangles about the origin, the shell
    // under it. A way up through the origin goes with the normal of three
    // of them and against the fourth's, or the other way about.
    const S = 10;
    const outer = outerSurface(
      [[0, 0, 0], [S, 0, S], [0, S, -S], [-S, 0, S], [0, -S, -S]],
      { quads: [], tris: [[0, 1, 2, 0], [0, 2, 3, 0], [0, 3, 4, 0], [0, 4, 1, 0]], faceRings: new Map() },
      [],
    );
    for (const up of [[5, 1, 5], [3, 2, 4], [-1, 4, 6], [-4, -1, 8], [2, -6, 5], [-6, 2, 4.5]]) {
      const under = up.map((x) => -x);
      assert.equal(outer.leftBy(under, up), true, `out towards ${up}`);
      assert.equal(outer.leftBy(under, up.map((x) => 0.01 * x)), true, `just out towards ${up}`);
      assert.equal(outer.leftBy(up, under), false, `in from ${up}`);
    }
    // Through the origin from under the roof to under it, along its ridge,
    // and from over it to over it, along its valley.
    assert.equal(outer.leftBy([-5, 0, 1], [5, 0, -1]), false);
    assert.equal(outer.leftBy([0, -5, 1], [0, 5, -1]), false);
    assert.equal(outer.leftBy([-2, 6, -0.5], [2, -6, 0.5]), false);
  });

  it("is a way through the fan of a ring that stands off its face's plane", () => {
    // Over (9, 9) the lifted face is 0.8 mm up: a point 0.5 mm over the
    // plane there is still under it.
    const { outer } = lifted;
    assert.equal(outer.leftBy([9, 9, -1], [9, 9, 0.5]), false);
    assert.equal(outer.leftBy([9, 9, 0.5], [9, 9, 1.5]), true);
    assert.equal(outer.leftBy([9, 9, -1], [9, 9, 1.5]), true);
    assert.equal(outer.leftBy([2, 2, -1], [2, 2, 0.5]), true);
  });

  for (const [name, { outer, turn }] of [["", flatAndLines], [", turned off the axes", flatAndLinesOf(turnedCube.turn)]]) {
    it(`is not a way through a triangle with no area${name}`, () => {
      // Up under the face's middle, through both lines, and on out.
      assert.equal(outer.leftBy(turn([5, 5, -3]), turn([5, 5, -0.5])), false);
      assert.equal(outer.leftBy(turn([5, 5, -3]), turn([5, 5, 1])), true);
      assert.equal(outer.leftBy(turn([5, 5, -1.5]), turn([5, 5, 1])), true);
      assert.equal(outer.leftBy(turn([5, 5, 1]), turn([5, 5, -3])), false);
      // Along the lines' own planes and through them.
      assert.equal(outer.leftBy(turn([3, 3, -3]), turn([7, 7, 0.9])), true);
      assert.equal(outer.leftBy(turn([3, 3, -3]), turn([6, 6, -0.1])), false);
    });
  }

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

  for (const [name, turn] of [["", (p) => p], [", turned off the axes", turnedCube.turn]]) {
    it(`goes round a triangle held as a line, where the rims beside it do not reach across it${name}`, () => {
      // Three triangles in the plane z = 0, facing up, the shell under
      // them. The middle one is 20 mm long and 0.000000000015 mm high at
      // its far end: its long sides are within a millionth of a millionth
      // of a radian of one line, so it is held as a line. The two beside
      // it, along those sides, are a thousandth of a millimetre high, and
      // their rims a fifteenth as wide as the middle one is high.
      const h = 1.5e-11;
      const points = [[0, 0, 0], [20, 0, 0], [20, h, 0], [10, -1e-3, 0], [10, 1e-3, 0]].map(turn);
      const { leftBy } = outerSurface(points, { quads: [], tris: [[0, 3, 1, 0], [0, 1, 2, 0], [0, 2, 4, 0]], faceRings: new Map() }, []);
      const through = (x, y) => [leftBy(turn([x, y, -1]), turn([x, y, 1])), leftBy(turn([x, y, 1]), turn([x, y, -1]))];
      // Through the middle one, where it is 0.000000000012 mm high, clear
      // of both rims: out on the way up, and not on the way down.
      assert.deepEqual(through(16, 0.4 * h), [true, false]);
      assert.deepEqual(through(10, 0.25 * h), [true, false]);
      // Through it nearly along its length, two hundred-millionths of a
      // radian off: 0.0000001 mm under it at one end, as far over it at
      // the other.
      assert.equal(leftBy(turn([6, 0.25 * h, -1e-7]), turn([16, 0.25 * h, 1e-7])), true);
      assert.equal(leftBy(turn([16, 0.25 * h, 1e-7]), turn([6, 0.25 * h, -1e-7])), false);
      // Through the two beside it, well inside each, and past all three.
      assert.deepEqual(through(16, -1e-4), [true, false]);
      assert.deepEqual(through(16, 1e-4), [true, false]);
      assert.deepEqual(through(16, -1e-3), [false, false]);
      assert.deepEqual(through(16, 1e-3), [false, false]);
      // Past the middle one's ends, in line with it.
      assert.deepEqual(through(-1e-3, 0), [false, false]);
      assert.deepEqual(through(20.001, 0), [false, false]);
    });
  }

  for (const [name, turn] of [["", (p) => p], [", turned off the axes", turnedCube.turn], [", turned and moved away", awayAndTurned]]) {
    it(`is a way out through a triangle too thin for its normal to say where${name}`, () => {
      // One triangle 20 mm long, facing up, on its own. At a ten-billionth
      // of a millimetre high its normal is a sum of products that nearly
      // cancel, and points the right way to a hundred-thousandth of a
      // radian only: the place where a way meets its plane, worked out
      // from that normal, can lie anywhere. Which side of each of its
      // sides the way passes does not need the normal.
      for (const h of [1e-6, 1e-8, 1e-9, 1e-10, 3e-11]) {
        const corners = [[0, 0, 0], [20, 0, 0], [7, h, 0]].map(turn);
        const { leftBy } = outerSurface(corners, { quads: [], tris: [[0, 1, 2, 0]], faceRings: new Map() }, []);
        for (const [x, share] of [[10, 0.2], [10, 0.5], [3, 0.2], [7, 0.5], [15, 0.1], [15, 0.9]]) {
          // Through the triangle at x, at that share of its height there.
          const y = share * (x <= 7 ? (h * x) / 7 : (h * (20 - x)) / 13);
          for (const reach of [0.01, 1]) {
            const under = turn([x, y, -reach]), over = turn([x, y, reach]);
            assert.equal(leftBy(under, over), true, `h ${h}, up at ${x}, ${share} of the height, by ${reach}`);
            assert.equal(leftBy(over, under), false, `h ${h}, down at ${x}, ${share} of the height, by ${reach}`);
          }
          // At a slant, along the triangle's length and across it.
          assert.equal(leftBy(turn([x - 1, y, -0.5]), turn([x + 1, y, 0.5])), true, `h ${h}, slanted along at ${x}`);
          assert.equal(leftBy(turn([x, y - 0.5, -0.5]), turn([x, y + 0.5, 0.5])), true, `h ${h}, slanted across at ${x}`);
          assert.equal(leftBy(turn([x, y + 0.5, 0.5]), turn([x, y - 0.5, -0.5])), false, `h ${h}, slanted back at ${x}`);
        }
        // Past it: beside its long side, over its top, and beyond its ends.
        for (const [x, y] of [[10, -1e-3], [10, h + 1e-3], [-1e-3, 0], [20.001, 0]]) {
          assert.equal(leftBy(turn([x, y, -0.01]), turn([x, y, 0.01])), false, `h ${h}, past it at ${x}, ${y}`);
        }
      }
    });

    it(`tells in from out of a closed shell with such a triangle in its lid${name}`, () => {
      // A pyramid on its point: a lid 20 mm square in the plane z = 0, the
      // shell under it. Across the lid's middle lies a triangle 20 mm long
      // and h high. A way through it whose sums cannot tell is gone round,
      // through the triangles beside it.
      for (const h of [1e-8, 1e-10, 3e-11, 5e-12]) {
        const points = [
          [0, 0, 0], [20, 0, 0], [20, 10, 0], [20, 20, 0], [0, 20, 0], [0, 10, 0], // the lid's outline
          [7, 10 + h, 0], // the thin triangle's third corner
          [10, 10, -10], // the point the pyramid stands on
        ].map(turn);
        const lid = [[0, 1, 2], [0, 2, 5], [5, 2, 6], [5, 6, 4], [6, 2, 3], [6, 3, 4]];
        const sides = [0, 1, 2, 3, 4, 5].map((k) => [(k + 1) % 6, k, 7]);
        const { leftBy } = outerSurface(points, { quads: [], tris: [...lid, ...sides].map((t) => [...t, 0]), faceRings: new Map() }, []);
        const top = (x) => h * (x <= 7 ? x / 7 : (20 - x) / 13);
        const places = [];
        // In the thin triangle, on its two long sides, and just beside them.
        for (const x of [3, 7, 10, 16]) for (const share of [0.2, 0.5, 0.8, 0, 1]) places.push([x, 10 + share * top(x)]);
        places.push([10, 10 - 1e-6], [10, 10 + h + 1e-6], [5, 5], [12, 17]);
        for (const [x, y] of places) {
          for (const reach of [1, 0.01, 1e-4]) {
            const inside = turn([x, y, -reach]), outside = turn([x, y, reach]);
            const at = `h ${h}, at ${x}, ${y - 10} from the lid's middle, by ${reach}`;
            assert.equal(leftBy(inside, outside), true, `out: ${at}`);
            assert.equal(leftBy(outside, inside), false, `in: ${at}`);
            // Short of the lid, and from over it to further over it.
            assert.equal(leftBy(inside, turn([x, y, -reach / 10])), false, `short: ${at}`);
            assert.equal(leftBy(outside, turn([x, y, 2 * reach])), false, `over: ${at}`);
          }
          // At a slant along the thin triangle, and nearly along the lid.
          assert.equal(leftBy(turn([x - 1, y, -0.5]), turn([x + 1, y, 0.5])), true, `h ${h}, slanted at ${x}, ${y}`);
          assert.equal(leftBy(turn([x - 2, y, -1e-5]), turn([x + 2, y, 1e-5])), true, `h ${h}, nearly along the lid at ${x}, ${y}`);
          assert.equal(leftBy(turn([x + 2, y, 1e-5]), turn([x - 2, y, -1e-5])), false, `h ${h}, nearly along the lid and in at ${x}, ${y}`);
        }
      }
    });
  }

  it("is a way out where it cannot be told, with its end on a face itself", () => {
    const { leftBy } = outerSurface(verts, rounding, frames);
    // On which side of the face the way ends is within the sums' rounding.
    for (const from of [[5, 4, -1], [5, 4, 1], [3, 2, -1], [3, 2, 1]]) assert.equal(leftBy(from, [5, 4, 0]), true, `from ${from}`);
    // Clear of the face by a billionth of a millimetre it is told.
    assert.equal(leftBy([5, 4, -1], [5, 4, -1e-9]), false);
    assert.equal(leftBy([5, 4, -1], [5, 4, 1e-9]), true);
    assert.equal(leftBy([5, 4, 1], [5, 4, 1e-9]), false);
    assert.equal(leftBy([5, 4, 1], [5, 4, -1e-9]), false);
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

    // Straight out through a corner of the surface, and through the middle
    // of a side, from the middle of the sphere: every one a way out, and
    // none a way in.
    for (let k = 0; k < 200; k++) {
      const [a, b] = quads[(k * 37) % quads.length];
      const through = k % 2 ? ball[a] : [0, 1, 2].map((c) => (ball[a][c] + ball[b][c]) / 2);
      if (Math.hypot(through[0], through[1]) < 1) continue; // the pole, where the rows meet on a line
      const beyond = through.map((x) => 1.2 * x);
      assert.equal(surface.leftBy([0, 0, 0], beyond), true, `out through ${through}`);
      assert.equal(surface.leftBy(beyond, [0, 0, 0]), false, `in through ${through}`);
    }
  });
});
