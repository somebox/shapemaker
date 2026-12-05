/**
 * A rounded shell's outer surface, to measure the wall to: the rounding's
 * strips and caps, and each face as it is built. The builder asks how far
 * the inner surface's points are from it, which is the wall's thickness
 * there, and whether the way a point has moved leaves the shell through
 * it.
 *
 * A closed face is the fan to its ring. A face with an opening is its
 * border, the band from its ring to the opening's edge, and counts as
 * whole: the opening is closed by a fan to its edge, so under it the
 * distance is the depth under that fan, and a way out through the opening
 * leaves through the face. With Smooth a ring can stand a few tenths of a
 * millimetre off its face's plane, where two rounded edges are mitred.
 * The fan or the border follows the ring there, as the built face does.
 * (The rounding of an opening's lip is not followed: its radius is fitted
 * to the inner surface, which is what is being placed. The border runs
 * flat to the edge the lip is rounded from.)
 */

/** Triangles in a leaf of the tree. */
const LEAF = 4;

/**
 * A way that passes this near a side of a triangle, as a share of the
 * triangle's size, passes through its rim: whether it is counted there,
 * and at which of the triangles that share the side, is down to rounding.
 */
const RIM = 1e-9;

/** A way within this angle of a triangle's plane, in radians, runs along it. */
const FLAT = 1e-9;

/**
 * A triangle whose two sides at its first corner are within this angle of
 * one line, in radians, is held as a line: its normal is too near
 * rounding to say which way it faces. It is no higher than this share of
 * its longest side.
 */
const SLIVER = 1e-12;

/**
 * A triangle lower than this share of its longest side is thin: the
 * distance to it is taken from its sides and its plane, not from the
 * regions around it, whose sums cancel on a triangle that thin.
 */
const THIN = 1e-3;

/**
 * passage()'s answer where a way passes through a triangle's rim, runs in
 * its plane, or the sums cannot tell.
 */
const UNSURE = 2;

/**
 * A sum of three products of three numbers each (a way, a side of a
 * triangle, a point's place from a corner: differences of positions) is
 * right to under this share of the same sum taken over the products'
 * sizes. Each number is rounded once, and seven roundings follow one
 * another on the way to the sum, each by one part in 2^53:
 * 0.00000000000000078.
 */
const ROUNDING = 1e-15;

/**
 * A way that passes through a rim is gone round: from its start this
 * share of the surface's size to one side, along the way at that distance,
 * and back to its end. Both ends stay where they are, so which side of the
 * surface each is on does not change. These are the sides tried, in turn.
 */
const ASIDE = 1e-6;
const ASIDES = [
  [0.61, -0.47, 0.64],
  [-0.79, 0.37, 0.49],
  [0.31, 0.89, -0.34],
  [-0.53, -0.71, -0.46],
];

/**
 * A leg of a way round that meets a triangle within this share of its
 * length of the leg's joint with the next: which of the two legs passes
 * through there is down to rounding.
 */
const JOINT = 1e-6;

/**
 * Squared distance from p to the triangle whose corners are the nine
 * numbers at T[o], by the region of the triangle p lies over (Ericson,
 * Real-Time Collision Detection, 5.1.5).
 */
function triangleDistance2(px, py, pz, T, o) {
  const abx = T[o + 3] - T[o], aby = T[o + 4] - T[o + 1], abz = T[o + 5] - T[o + 2];
  const acx = T[o + 6] - T[o], acy = T[o + 7] - T[o + 1], acz = T[o + 8] - T[o + 2];
  const apx = px - T[o], apy = py - T[o + 1], apz = pz - T[o + 2];
  // The nearest point is a + v ab + w ac.
  let v = 0, w = 0;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (!(d1 <= 0 && d2 <= 0)) {
    const bpx = apx - abx, bpy = apy - aby, bpz = apz - abz;
    const d3 = abx * bpx + aby * bpy + abz * bpz;
    const d4 = acx * bpx + acy * bpy + acz * bpz;
    const cpx = apx - acx, cpy = apy - acy, cpz = apz - acz;
    const d5 = abx * cpx + aby * cpy + abz * cpz;
    const d6 = acx * cpx + acy * cpy + acz * cpz;
    const vc = d1 * d4 - d3 * d2;
    const vb = d5 * d2 - d1 * d6;
    const va = d3 * d6 - d5 * d4;
    if (d3 >= 0 && d4 <= d3) {
      v = 1;
    } else if (vc <= 0 && d1 >= 0 && d3 <= 0) {
      v = d1 > d3 ? d1 / (d1 - d3) : 0;
    } else if (d6 >= 0 && d5 <= d6) {
      w = 1;
    } else if (vb <= 0 && d2 >= 0 && d6 <= 0) {
      w = d2 > d6 ? d2 / (d2 - d6) : 0;
    } else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
      const span = d4 - d3 + (d5 - d6);
      w = span > 0 ? (d4 - d3) / span : 0;
      v = 1 - w;
    } else {
      const sum = va + vb + vc;
      v = sum !== 0 ? vb / sum : 0;
      w = sum !== 0 ? vc / sum : 0;
    }
  }
  const x = apx - v * abx - w * acx;
  const y = apy - v * aby - w * acy;
  const z = apz - v * abz - w * acz;
  return x * x + y * y + z * z;
}

/**
 * Squared distance from p to the straight line between the two corners
 * at T[i] and T[j].
 */
function sideDistance2(px, py, pz, T, i, j) {
  const abx = T[j] - T[i], aby = T[j + 1] - T[i + 1], abz = T[j + 2] - T[i + 2];
  const apx = px - T[i], apy = py - T[i + 1], apz = pz - T[i + 2];
  const ab2 = abx * abx + aby * aby + abz * abz;
  const along = abx * apx + aby * apy + abz * apz;
  const t = ab2 > 0 ? Math.min(1, Math.max(0, along / ab2)) : 0;
  const x = apx - t * abx, y = apy - t * aby, z = apz - t * abz;
  return x * x + y * y + z * z;
}

/**
 * Squared distance from p to a triangle held as a line: to the nearest of
 * its three sides. (The regions triangleDistance2() sorts p into are not
 * defined for it: with two corners in one place it would measure to that
 * place alone.)
 */
function lineDistance2(px, py, pz, T, o) {
  return Math.min(
    sideDistance2(px, py, pz, T, o, o + 3),
    sideDistance2(px, py, pz, T, o + 3, o + 6),
    sideDistance2(px, py, pz, T, o + 6, o),
  );
}

/**
 * Squared distance from p to a thin triangle: to the nearest of its three
 * sides, or to its plane where p lies over its inside. `N[n]` holds its
 * normal and that normal's length squared.
 *
 * triangleDistance2() sorts p into a region by sums of products that
 * cancel to the triangle's area squared. On a triangle a ten-millionth as
 * high as it is long they are rounding alone, and the point it measures
 * to can be anywhere in the triangle: a distance up to the triangle's
 * length too long, never too short. Here a wrong sign only chooses
 * between the plane and a side that is as near, to within the triangle's
 * height.
 */
function thinDistance2(px, py, pz, T, o, N, n) {
  const best = lineDistance2(px, py, pz, T, o);
  const nx = N[n], ny = N[n + 1], nz = N[n + 2];
  for (let k = 0; k < 3; k++) {
    const i = o + 3 * k, j = o + 3 * ((k + 1) % 3);
    const ex = T[j] - T[i], ey = T[j + 1] - T[i + 1], ez = T[j + 2] - T[i + 2];
    const qx = px - T[i], qy = py - T[i + 1], qz = pz - T[i + 2];
    // Beside this side, not over the triangle's inside.
    if ((ey * qz - ez * qy) * nx + (ez * qx - ex * qz) * ny + (ex * qy - ey * qx) * nz < 0) return best;
  }
  const height = (px - T[o]) * nx + (py - T[o + 1]) * ny + (pz - T[o + 2]) * nz;
  return Math.min(best, height * height / N[n + 3]);
}

/**
 * Whether the way from a by d passes the longest side of the triangle
 * whose corners are the nine numbers at T[o] within RIM of that side's
 * length, by the nearest points of the two (Ericson, Real-Time Collision
 * Detection, 5.1.9). Where on the way that is comes from two cross
 * products, not from the difference of products given there: on a way
 * nearly along the side that difference is close to rounding alone, and
 * the distance comes out too long.
 */
function passesLine(a, d, d2, T, o) {
  // The longest side: from the corner at T[i] by e.
  let i = o, ex = 0, ey = 0, ez = 0, e2 = -1;
  for (let k = 0; k < 3; k++) {
    const p = o + 3 * k, q = o + 3 * ((k + 1) % 3);
    const x = T[q] - T[p], y = T[q + 1] - T[p + 1], z = T[q + 2] - T[p + 2];
    const len2 = x * x + y * y + z * z;
    if (len2 > e2) {
      i = p;
      ex = x;
      ey = y;
      ez = z;
      e2 = len2;
    }
  }
  const rx = a[0] - T[i], ry = a[1] - T[i + 1], rz = a[2] - T[i + 2];
  const c = d[0] * rx + d[1] * ry + d[2] * rz;
  const share = (x) => Math.min(1, Math.max(0, x));
  // The nearest points are a + s d and the corner + u e.
  let s = share(-c / d2), u = 0;
  if (e2 > 0) {
    const b = d[0] * ex + d[1] * ey + d[2] * ez;
    const f = ex * rx + ey * ry + ez * rz;
    // d × e, which is 0 where the way runs along the side, and r × e.
    const mx = d[1] * ez - d[2] * ey, my = d[2] * ex - d[0] * ez, mz = d[0] * ey - d[1] * ex;
    const kx = ry * ez - rz * ey, ky = rz * ex - rx * ez, kz = rx * ey - ry * ex;
    const m2 = mx * mx + my * my + mz * mz;
    s = m2 > 0 ? share(-(mx * kx + my * ky + mz * kz) / m2) : 0;
    u = (b * s + f) / e2;
    if (u < 0) {
      u = 0;
      s = share(-c / d2);
    } else if (u > 1) {
      u = 1;
      s = share((b - c) / d2);
    }
  }
  const x = rx + s * d[0] - u * ex, y = ry + s * d[1] - u * ey, z = rz + s * d[2] - u * ez;
  return x * x + y * y + z * z <= RIM * RIM * e2;
}

/**
 * How the way from a by d passes the triangle whose corners are the nine
 * numbers at T[o]: 1 out through it, the way its normal points (off the
 * side its corners run counter-clockwise on), -1 in through it, 0 not at
 * all, or UNSURE. `N[n]` holds the normal, its length squared, which is 0
 * for a triangle held as a line, and the sizes its three numbers were
 * summed from. A triangle held as a line is all rim: it can still have
 * some height, which the rims of the triangles beside it need not reach
 * across. A way within RIM of its length of it is UNSURE, and no other
 * passes through it.
 * `jointA` and `jointB` say that the way's start and its end are joints
 * of a way round, where it is UNSURE which leg a passage belongs to.
 *
 * On which hand the way passes each of the triangle's sides is the sign
 * of one sum: the way, times that side crossed with the start's place
 * from a corner on it. Each is right to ROUNDING of the sizes it is summed
 * from, however thin the triangle. (The place where the way meets the
 * plane, worked out from the normal, is not: a thin triangle's normal is
 * a difference of products that nearly cancel. On one a hundred-millionth
 * as high as it is long or thinner, that place can come out beside the
 * triangle for a way through its middle.) Whether the way reaches the
 * plane between its ends is the sign of the start's height over the plane
 * and of the end's. That height's rounding grows with the start's
 * distance from the triangle over the triangle's height: under a triangle
 * 20 mm long and a ten-billionth of a millimetre high it is some
 * thousandths of a millimetre. A sum within its rounding of the value
 * that decides is UNSURE, as a way through the rim is: so is a way with an
 * end on the triangle, where that end's height has any rounding at all.
 */
function passage(a, d, d2, T, o, N, n, jointA, jointB) {
  const nx = N[n], ny = N[n + 1], nz = N[n + 2], n2 = N[n + 3];
  if (n2 === 0) return passesLine(a, d, d2, T, o) ? UNSURE : 0;
  const sx = a[0] - T[o], sy = a[1] - T[o + 1], sz = a[2] - T[o + 2];
  const climb = d[0] * nx + d[1] * ny + d[2] * nz; // over the plane, by the way's end
  const height = sx * nx + sy * ny + sz * nz; // over the plane, at its start
  const mx = N[n + 4], my = N[n + 5], mz = N[n + 6];
  const climbOff = ROUNDING * (Math.abs(d[0]) * mx + Math.abs(d[1]) * my + Math.abs(d[2]) * mz);
  const heightOff = ROUNDING * (Math.abs(sx) * mx + Math.abs(sy) * my + Math.abs(sz) * mz);
  const abx = T[o + 3] - T[o], aby = T[o + 4] - T[o + 1], abz = T[o + 5] - T[o + 2];
  const acx = T[o + 6] - T[o], acy = T[o + 7] - T[o + 1], acz = T[o + 8] - T[o + 2];
  // What of the climb is not rounding.
  const steep = Math.abs(climb) - climbOff;
  const along = steep <= 0 || steep * steep <= FLAT * FLAT * d2 * n2;
  let t = 0, tOff = 0;
  if (along) {
    // Along the plane, as far as can be told: beside it, or in it. Too
    // far from it to reach it, a joint's reach past its ends included?
    const size2 = abx * abx + aby * aby + abz * abz + acx * acx + acy * acy + acz * acz;
    if (Math.abs(height) > FLAT * Math.sqrt(n2 * ((1 + 4 * JOINT) * d2 + size2)) + heightOff + 3 * climbOff) return 0;
  } else {
    // The way meets the plane at the share t of its length, give or take tOff.
    t = -height / climb;
    tOff = (heightOff + Math.abs(t) * climbOff) / steep;
    if (!(t >= (jointA ? -JOINT : 0) - tOff && t <= (jointB ? 1 + JOINT : 1) + tOff)) return 0;
  }
  // It meets it at corner a + v ab + w ac: v, w and u = 1 - v - w, each
  // times the climb, are the sums for the sides ac, ab and bc.
  const dx = d[0], dy = d[1], dz = d[2];
  let px = sy * acz - sz * acy, py = sz * acx - sx * acz, pz = sx * acy - sy * acx;
  const v = dx * px + dy * py + dz * pz;
  const vOff = ROUNDING * (Math.abs(dx) * (Math.abs(sy * acz) + Math.abs(sz * acy))
    + Math.abs(dy) * (Math.abs(sz * acx) + Math.abs(sx * acz))
    + Math.abs(dz) * (Math.abs(sx * acy) + Math.abs(sy * acx)));
  px = aby * sz - abz * sy;
  py = abz * sx - abx * sz;
  pz = abx * sy - aby * sx;
  const w = dx * px + dy * py + dz * pz;
  const wOff = ROUNDING * (Math.abs(dx) * (Math.abs(aby * sz) + Math.abs(abz * sy))
    + Math.abs(dy) * (Math.abs(abz * sx) + Math.abs(abx * sz))
    + Math.abs(dz) * (Math.abs(abx * sy) + Math.abs(aby * sx)));
  // From corner b, for the side bc. (Each from the positions, not from
  // the differences above, which would be rounded twice.)
  const bx = a[0] - T[o + 3], by = a[1] - T[o + 4], bz = a[2] - T[o + 5];
  const ex = T[o + 6] - T[o + 3], ey = T[o + 7] - T[o + 4], ez = T[o + 8] - T[o + 5];
  px = ey * bz - ez * by;
  py = ez * bx - ex * bz;
  pz = ex * by - ey * bx;
  const u = dx * px + dy * py + dz * pz;
  const uOff = ROUNDING * (Math.abs(dx) * (Math.abs(ey * bz) + Math.abs(ez * by))
    + Math.abs(dy) * (Math.abs(ez * bx) + Math.abs(ex * bz))
    + Math.abs(dz) * (Math.abs(ex * by) + Math.abs(ey * bx)));
  if (along) {
    // Which way it passes the plane cannot be told. But a way whose line
    // passes two of the sides on different hands passes beside the
    // triangle, wherever it meets the plane.
    const over = u > uOff || v > vOff || w > wOff, under = u < -uOff || v < -vOff || w < -wOff;
    return over && under ? 0 : UNSURE;
  }
  const out = climb > 0 ? 1 : -1;
  const rim = RIM * Math.abs(climb);
  if (out * u < -rim - uOff || out * v < -rim - vOff || out * w < -rim - wOff) return 0;
  if (out * u <= rim + uOff || out * v <= rim + vOff || out * w <= rim + wOff) return UNSURE;
  // Through the triangle's inside: within the way, for all the sums can tell?
  if (t < (jointA ? JOINT : 0) + tOff || t > (jointB ? 1 - JOINT : 1) - tOff) return UNSURE;
  return out;
}

/**
 * A tree of boxes over `n` items, given each item's own box at
 * box[t * 6] (lo x y z, hi x y z). The nodes come in the order they are
 * made, so a node's left child is the next node. A node is split across
 * the longest side of the box of its items' centres, at that side's middle.
 */
function boxTree(box, n) {
  const order = new Uint32Array(n);
  const mid = new Float64Array(n * 3); // twice each item's centre
  for (let t = 0; t < n; t++) {
    order[t] = t;
    for (let c = 0; c < 3; c++) mid[t * 3 + c] = box[t * 6 + c] + box[t * 6 + 3 + c];
  }
  const most = Math.max(1, 2 * n);
  const nodeBox = new Float64Array(most * 6);
  const nodeStart = new Uint32Array(most);
  const nodeCount = new Uint32Array(most); // 0: not a leaf
  const nodeRight = new Uint32Array(most);
  let made = 0;
  const make = (lo, hi) => {
    const node = made++;
    const o = node * 6;
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    if (hi - lo <= LEAF) {
      nodeStart[node] = lo;
      nodeCount[node] = hi - lo;
      for (let k = lo; k < hi; k++) {
        const b = order[k] * 6;
        if (box[b] < x0) x0 = box[b];
        if (box[b + 1] < y0) y0 = box[b + 1];
        if (box[b + 2] < z0) z0 = box[b + 2];
        if (box[b + 3] > x1) x1 = box[b + 3];
        if (box[b + 4] > y1) y1 = box[b + 4];
        if (box[b + 5] > z1) z1 = box[b + 5];
      }
      nodeBox[o] = x0; nodeBox[o + 1] = y0; nodeBox[o + 2] = z0;
      nodeBox[o + 3] = x1; nodeBox[o + 4] = y1; nodeBox[o + 5] = z1;
      return node;
    }
    for (let k = lo; k < hi; k++) {
      const m = order[k] * 3;
      const x = mid[m], y = mid[m + 1], z = mid[m + 2];
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      if (z < z0) z0 = z;
      if (z > z1) z1 = z;
    }
    const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
    const axis = dx >= dy && dx >= dz ? 0 : dy >= dz ? 1 : 2;
    const split = axis === 0 ? (x0 + x1) / 2 : axis === 1 ? (y0 + y1) / 2 : (z0 + z1) / 2;
    let i = lo, j = hi;
    while (i < j) {
      if (mid[order[i] * 3 + axis] < split) i++;
      else {
        j--;
        const swap = order[i];
        order[i] = order[j];
        order[j] = swap;
      }
    }
    if (i === lo || i === hi) i = (lo + hi) >> 1; // every centre in one place
    const a = make(lo, i) * 6, b = make(i, hi) * 6;
    nodeRight[node] = b / 6;
    // A node's box holds its children's.
    for (let c = 0; c < 3; c++) {
      nodeBox[o + c] = Math.min(nodeBox[a + c], nodeBox[b + c]);
      nodeBox[o + 3 + c] = Math.max(nodeBox[a + 3 + c], nodeBox[b + 3 + c]);
    }
    return node;
  };
  if (n > 0) make(0, n);
  return { n, order, nodeBox, nodeStart, nodeCount, nodeRight, stack: [] };
}

/**
 * The least of `best` and the squared distances `distance2(t, best)` gives
 * for the items of a tree whose boxes are nearer p than that.
 */
function nearest(tree, px, py, pz, best, distance2) {
  const { n, order, nodeBox, nodeStart, nodeCount, nodeRight, stack } = tree;
  stack.length = 0;
  if (n > 0) stack.push(0);
  while (stack.length) {
    const node = stack.pop();
    const o = node * 6;
    // The node's box is no nearer than this.
    let away = 0, e;
    if ((e = nodeBox[o] - px) > 0 || (e = px - nodeBox[o + 3]) > 0) away += e * e;
    if ((e = nodeBox[o + 1] - py) > 0 || (e = py - nodeBox[o + 4]) > 0) away += e * e;
    if ((e = nodeBox[o + 2] - pz) > 0 || (e = pz - nodeBox[o + 5]) > 0) away += e * e;
    if (away >= best) continue;
    if (nodeCount[node] === 0) {
      stack.push(nodeRight[node], node + 1);
      continue;
    }
    for (let k = nodeStart[node], end = k + nodeCount[node]; k < end; k++) {
      const d2 = distance2(order[k], best);
      if (d2 < best) best = d2;
    }
  }
  return best;
}

/**
 * Calls `meet(t)` for each item of a tree whose box the way from a by d
 * passes through.
 */
function eachAlong(tree, a, d, meet) {
  const { n, order, nodeBox, nodeStart, nodeCount, nodeRight, stack } = tree;
  stack.length = 0;
  if (n > 0) stack.push(0);
  while (stack.length) {
    const node = stack.pop();
    const o = node * 6;
    // The part of the way inside the node's box, from the share t0 to t1.
    let t0 = 0, t1 = 1;
    for (let c = 0; c < 3 && t0 <= t1; c++) {
      const lo = nodeBox[o + c] - a[c], hi = nodeBox[o + 3 + c] - a[c];
      if (d[c] === 0) {
        if (lo > 0 || hi < 0) t1 = -1;
        continue;
      }
      const near = (d[c] > 0 ? lo : hi) / d[c], far = (d[c] > 0 ? hi : lo) / d[c];
      if (near > t0) t0 = near;
      if (far < t1) t1 = far;
    }
    if (!(t0 <= t1)) continue;
    if (nodeCount[node] === 0) {
      stack.push(nodeRight[node], node + 1);
      continue;
    }
    for (let k = nodeStart[node], end = k + nodeCount[node]; k < end; k++) meet(order[k]);
  }
}

/**
 * Triangles, each nine numbers of T, ready to be asked about: a tree of
 * their boxes, each one's normal, its length squared (0 where the
 * triangle is held as a line) and the sizes the normal's three numbers
 * were summed from, and whether it is thin.
 */
function triangleSet(T) {
  const n = T.length / 9;
  const box = new Float64Array(n * 6);
  const N = new Float64Array(n * 7);
  const thin = new Uint8Array(n);
  for (let t = 0; t < n; t++) {
    const o = t * 9, b = t * 6;
    for (let c = 0; c < 3; c++) {
      box[b + c] = Math.min(T[o + c], T[o + 3 + c], T[o + 6 + c]);
      box[b + 3 + c] = Math.max(T[o + c], T[o + 3 + c], T[o + 6 + c]);
    }
    const abx = T[o + 3] - T[o], aby = T[o + 4] - T[o + 1], abz = T[o + 5] - T[o + 2];
    const acx = T[o + 6] - T[o], acy = T[o + 7] - T[o + 1], acz = T[o + 8] - T[o + 2];
    const nx = aby * acz - abz * acy, ny = abz * acx - abx * acz, nz = abx * acy - aby * acx;
    const n2 = nx * nx + ny * ny + nz * nz;
    const sides2 = (abx * abx + aby * aby + abz * abz) * (acx * acx + acy * acy + acz * acz);
    N[t * 7] = nx;
    N[t * 7 + 1] = ny;
    N[t * 7 + 2] = nz;
    N[t * 7 + 3] = n2 > SLIVER * SLIVER * sides2 ? n2 : 0;
    N[t * 7 + 4] = Math.abs(aby * acz) + Math.abs(abz * acy);
    N[t * 7 + 5] = Math.abs(abz * acx) + Math.abs(abx * acz);
    N[t * 7 + 6] = Math.abs(abx * acy) + Math.abs(aby * acx);
    // The normal's length is the longest side times the height over it.
    const bcx = acx - abx, bcy = acy - aby, bcz = acz - abz;
    const long2 = Math.max(abx * abx + aby * aby + abz * abz, acx * acx + acy * acy + acz * acz, bcx * bcx + bcy * bcy + bcz * bcz);
    thin[t] = n2 < THIN * THIN * long2 * long2 ? 1 : 0;
  }
  return { T, N, thin, tree: boxTree(box, n) };
}

/**
 * A rounded outer surface, ready to be asked about. The strips' and caps'
 * triangles sit in one tree of boxes and the faces' in another, so a point
 * is only measured against what lies within the distance asked about.
 * (One tree for both would have the faces' large boxes around the small
 * ones of the triangles beside them.)
 *
 * @param {number[][]} verts  vertex positions the rounding indexes into
 * @param {{ quads: number[][], tris: number[][], faceRings: Map<number, number[]> }} rounding
 *   buildEdgeRounding()'s result: strips and caps wound counter-clockwise
 *   seen from outside, as the mesh has them
 * @param {{ origin: number[], normal: number[] }[]} frames  each face's
 *   centre and its normal, pointing out
 * @param {(fi: number, ring: number[]) => { from: number[], rim?: number[][] }} [built]
 *   how the builder makes each face, where that is not a fan from its
 *   centre. `from`: the point its fan is drawn from (the builder fans a
 *   face whose centre cannot see all of its ring from another point).
 *   `rim`: for a face with an opening, the opening's edge on the face, one
 *   point for each of the ring's; the fan from `from` then closes the
 *   opening.
 * @returns {{
 *   distance: (p: number[], limit: number) => number,
 *   leftBy: (from: number[], to: number[]) => boolean,
 * }}
 *   `distance`: how far p is from the surface, in mm, where that is under
 *   `limit`, otherwise `limit`. It is the same on both sides of the
 *   surface. `leftBy`: whether the straight way between two points goes
 *   out of the shell through the surface more often than it comes in, or
 *   cannot be told not to.
 */
export function outerSurface(verts, rounding, frames, built = (fi) => ({ from: frames[fi].origin })) {
  const strips = [];
  for (const [a, b, c, d] of rounding.quads) for (const v of [a, b, c, a, c, d]) strips.push(...verts[v]);
  for (const [a, b, c] of rounding.tris) for (const v of [a, b, c]) strips.push(...verts[v]);
  const faces = [];
  for (const [fi, ring] of rounding.faceRings) {
    const { normal } = frames[fi];
    const { from, rim } = built(fi, ring);
    const m = ring.length;
    // Wound so that the face faces the way its normal points.
    let turn = 0;
    for (let k = 0; k < m; k++) {
      const p = verts[ring[k]], q = verts[ring[(k + 1) % m]];
      const px = p[0] - from[0], py = p[1] - from[1], pz = p[2] - from[2];
      const qx = q[0] - from[0], qy = q[1] - from[1], qz = q[2] - from[2];
      turn += (py * qz - pz * qy) * normal[0] + (pz * qx - px * qz) * normal[1] + (px * qy - py * qx) * normal[2];
    }
    const triangle = (a, b, c) => {
      if (turn < 0) faces.push(...a, ...c, ...b);
      else faces.push(...a, ...b, ...c);
    };
    for (let k = 0; k < m; k++) {
      const k2 = (k + 1) % m;
      const p = verts[ring[k]], q = verts[ring[k2]];
      if (!rim) {
        triangle(from, p, q);
        continue;
      }
      // The border's quad from the ring to the opening's edge, split as
      // the builder splits it, and the fan that closes the opening.
      triangle(p, q, rim[k2]);
      triangle(p, rim[k2], rim[k]);
      triangle(from, rim[k], rim[k2]);
    }
  }
  const sets = [triangleSet(new Float64Array(strips)), triangleSet(new Float64Array(faces))];

  let px = 0, py = 0, pz = 0;
  const toTriangle = sets.map(({ T, N, thin }) => (t) =>
    N[t * 7 + 3] === 0 ? lineDistance2(px, py, pz, T, t * 9)
      : thin[t] ? thinDistance2(px, py, pz, T, t * 9, N, t * 7)
        : triangleDistance2(px, py, pz, T, t * 9));
  const distance = (p, limit) => {
    [px, py, pz] = p;
    const reach = limit * limit;
    let best = reach;
    for (let k = 0; k < sets.length; k++) best = nearest(sets[k].tree, px, py, pz, best, toTriangle[k]);
    return best < reach ? Math.sqrt(best) : limit;
  };

  // The surface's size, for the distance a way is gone round at.
  let size = 0;
  for (const { tree } of sets) {
    for (let c = 0; c < 3 && tree.n > 0; c++) size = Math.max(size, tree.nodeBox[3 + c] - tree.nodeBox[c]);
  }
  // The straight way under test, from a by d, whether its start and its
  // end are joints of a way round, and what has been passed through: more
  // triangles out than in, and whether any by its rim.
  const a = [0, 0, 0], d = [0, 0, 0];
  let d2 = 0, jointA = false, jointB = false, out = 0, unsure = false;
  const through = sets.map(({ T, N }) => (t) => {
    const pass = passage(a, d, d2, T, t * 9, N, t * 7, jointA, jointB);
    if (pass === UNSURE) unsure = true;
    else out += pass;
  });
  const walk = (p, q, fromJoint, toJoint) => {
    d2 = 0;
    for (let c = 0; c < 3; c++) {
      a[c] = p[c];
      d[c] = q[c] - p[c];
      d2 += d[c] * d[c];
    }
    if (d2 === 0) return;
    jointA = fromJoint;
    jointB = toJoint;
    for (let k = 0; k < sets.length; k++) eachAlong(sets[k].tree, a, d, through[k]);
  };
  const beside = [0, 0, 0], besideEnd = [0, 0, 0];
  const leftBy = (from, to) => {
    out = 0;
    unsure = false;
    walk(from, to, false, false);
    // A way through a side or a corner that triangles share is counted
    // at some of them, at all, or at none: only a way that passes each
    // triangle well inside its rim, or well clear of it, is counted. One
    // that does not is gone round, a little to one side. Seen from the
    // surface that is the same way: it passes the same triangles, unless
    // an open edge of the surface lies in the sliver between the two.
    // Should every way round pass through a rim too, the way counts as
    // leaving. That is so where one of its ends lies within a rim itself,
    // a billionth of a triangle's size from a side that triangles share:
    // no way from it passes them anywhere else. It is so as well where an
    // end lies on a triangle, as near its plane as the sums can tell:
    // every way from it meets that plane there. The builder takes a
    // halving back for it, where the other answer could leave a point
    // outside the shell.
    for (let k = 0; unsure && k < ASIDES.length; k++) {
      for (let c = 0; c < 3; c++) {
        const step = ASIDE * size * ASIDES[k][c];
        beside[c] = from[c] + step;
        besideEnd[c] = to[c] + step;
      }
      out = 0;
      unsure = false;
      walk(from, beside, false, true);
      walk(beside, besideEnd, true, true);
      walk(besideEnd, to, true, false);
    }
    return unsure || out > 0;
  };
  return { distance, leftBy };
}
