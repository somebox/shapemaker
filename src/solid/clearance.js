/**
 * A rounded shell's outer surface, to measure the wall to: the rounding's
 * strips and caps, and each face up to its ring. The builder asks how far
 * the inner surface's points are from it, which is the wall's thickness
 * there, and whether the way a point has moved leaves the shell through
 * it.
 *
 * A face counts as whole inside its ring. Under its opening the distance is
 * the depth under the face's plane, as it is under the border around it,
 * and a way out through the opening leaves through the face.
 */

/** Triangles or faces in a leaf of the tree. */
const LEAF = 4;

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

/** How far outside a triangle or a face's ring, as a share of its size, a way may pass and still meet it. */
const RIM = 1e-9;

/** Two meetings this close, as shares of the way, are one. */
const SAME = 1e-9;

/**
 * Where the way from a to a + d meets the triangle whose corners are the
 * nine numbers at T[o], as a share of the way, or -1 where it does not
 * (Möller and Trumbore). The triangle's rim counts, so a way through the
 * side two triangles share meets one of them at least. A triangle with no
 * area is met by nothing. `out[0]` is 1 where the way goes with the
 * triangle's normal, which points off its corners' counter-clockwise
 * side, and -1 where it goes against it.
 */
function meetsTriangle(ax, ay, az, dx, dy, dz, T, o, out) {
  const abx = T[o + 3] - T[o], aby = T[o + 4] - T[o + 1], abz = T[o + 5] - T[o + 2];
  const acx = T[o + 6] - T[o], acy = T[o + 7] - T[o + 1], acz = T[o + 8] - T[o + 2];
  const px = dy * acz - dz * acy, py = dz * acx - dx * acz, pz = dx * acy - dy * acx;
  const det = abx * px + aby * py + abz * pz; // minus d · (ab × ac)
  if (det === 0) return -1; // along the triangle's plane, or no area
  const sx = ax - T[o], sy = ay - T[o + 1], sz = az - T[o + 2];
  // The meeting point is a + v ab + w ac, at the share t of the way.
  const v = (sx * px + sy * py + sz * pz) / det;
  if (!(v >= -RIM && v <= 1 + RIM)) return -1;
  const qx = sy * abz - sz * aby, qy = sz * abx - sx * abz, qz = sx * aby - sy * abx;
  const w = (dx * qx + dy * qy + dz * qz) / det;
  if (!(w >= -RIM && v + w <= 1 + RIM)) return -1;
  const t = (acx * qx + acy * qy + acz * qz) / det;
  if (!(t >= 0 && t <= 1)) return -1;
  out[0] = det < 0 ? 1 : -1;
  return t;
}

/** Even-odd test: is (x, y) inside the outline, given as x0 y0 x1 y1 …? */
function insideOutline(outline, x, y) {
  let inside = false;
  const n = outline.length;
  for (let i = 0, j = n - 2; i < n; j = i, i += 2) {
    const xi = outline[i], yi = outline[i + 1], xj = outline[j], yj = outline[j + 1];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * Is (x, y) inside the outline, or no further than `rim` from it? The
 * even-odd test gives a point on the outline to either side, and a way out
 * through the side or the corner that two faces share lies on the outline
 * of both.
 */
function onOrInsideOutline(outline, x, y, rim) {
  let inside = false;
  const n = outline.length;
  for (let i = 0, j = n - 2; i < n; j = i, i += 2) {
    const xi = outline[i], yi = outline[i + 1], xj = outline[j], yj = outline[j + 1];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    // The nearest point of this side is its share s of the way from i to j.
    const ex = xj - xi, ey = yj - yi;
    const len2 = ex * ex + ey * ey;
    let s = len2 > 0 ? ((x - xi) * ex + (y - yi) * ey) / len2 : 0;
    if (s < 0) s = 0;
    else if (s > 1) s = 1;
    const qx = x - xi - s * ex, qy = y - yi - s * ey;
    if (qx * qx + qy * qy <= rim * rim) return true;
  }
  return inside;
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
 * Calls `meet(t)` for each item of a tree whose box the way from a to
 * a + d passes through.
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

/** The box of each run of `per` vertices in `list`, as boxTree() takes them. */
function boxesOf(verts, list, per) {
  const box = new Float64Array((list.length / per) * 6);
  for (let t = 0; t * per < list.length; t++) {
    const o = t * 6;
    box.fill(Infinity, o, o + 3).fill(-Infinity, o + 3, o + 6);
    for (let k = t * per; k < (t + 1) * per; k++) {
      const p = verts[list[k]];
      for (let c = 0; c < 3; c++) {
        if (p[c] < box[o + c]) box[o + c] = p[c];
        if (p[c] > box[o + 3 + c]) box[o + 3 + c] = p[c];
      }
    }
  }
  return box;
}

/**
 * A rounded outer surface, ready to be asked about. The strips' and caps'
 * triangles sit in one tree of boxes and the faces in another, so a point
 * is only measured against what lies within the distance asked about.
 * (One tree for both would have every face's large box around the small
 * ones of the triangles beside it.)
 *
 * @param {number[][]} verts  vertex positions the rounding indexes into
 * @param {{ quads: number[][], tris: number[][], faceRings: Map<number, number[]> }} rounding
 *   buildEdgeRounding()'s result
 * @param {{ origin: number[], u: number[], w: number[], normal: number[] }[]} frames
 * @returns {{
 *   distance: (p: number[], limit: number) => number,
 *   leftBy: (from: number[], to: number[]) => boolean,
 * }}
 *   `distance`: how far p is from the surface, in mm, where that is under
 *   `limit`, otherwise `limit`. It is the same on both sides of the
 *   surface. `leftBy`: whether the straight way between two points goes
 *   out of the shell through the surface more often than it comes in.
 *   The strips and caps are taken to be wound counter-clockwise seen from
 *   outside, as the mesh has them, and the frames' normals to point out.
 */
export function outerSurface(verts, rounding, frames) {
  const corners = [];
  for (const [a, b, c, d] of rounding.quads) corners.push(a, b, c, a, c, d);
  for (const [a, b, c] of rounding.tris) corners.push(a, b, c);
  // A side of a face's ring with no strip or cap along it is an edge the
  // face shares with the next one as it is: a valley that is not rounded,
  // or a seam between two faces in one plane. Behind a valley no face lies
  // over a point and no strip is near, so such an edge is measured to
  // itself, as a triangle with two corners in one place.
  const sides = new Set();
  const side = (a, b) => (a < b ? a * verts.length + b : b * verts.length + a);
  for (const [a, b, c, d] of rounding.quads) sides.add(side(a, b)).add(side(b, c)).add(side(c, d)).add(side(d, a));
  for (const [a, b, c] of rounding.tris) sides.add(side(a, b)).add(side(b, c)).add(side(c, a));
  for (const ring of rounding.faceRings.values()) {
    for (let k = 0; k < ring.length; k++) {
      const a = ring[k], b = ring[(k + 1) % ring.length];
      if (sides.has(side(a, b))) continue;
      sides.add(side(a, b));
      corners.push(a, b, b);
    }
  }
  const T = new Float64Array(corners.length * 3);
  for (let k = 0; k < corners.length; k++) {
    const p = verts[corners[k]];
    T[k * 3] = p[0];
    T[k * 3 + 1] = p[1];
    T[k * 3 + 2] = p[2];
  }
  const triangles = boxTree(boxesOf(verts, corners, 3), corners.length / 3);

  // Each face inside its ring, flat in the face's own frame.
  const flats = [];
  const flatBox = new Float64Array(rounding.faceRings.size * 6);
  for (const [fi, ring] of rounding.faceRings) {
    const { origin, u, w, normal } = frames[fi];
    const outline = new Float64Array(ring.length * 2);
    ring.forEach((v, k) => {
      const [x, y, z] = verts[v];
      const dx = x - origin[0], dy = y - origin[1], dz = z - origin[2];
      outline[k * 2] = dx * u[0] + dy * u[1] + dz * u[2];
      outline[k * 2 + 1] = dx * w[0] + dy * w[1] + dz * w[2];
    });
    flatBox.set(boxesOf(verts, ring, ring.length), flats.length * 6);
    // The ring's size (how far it reaches from its first point along
    // either axis), for the rim a way through its outline may pass in.
    let size = 0;
    for (let k = 0; k < outline.length; k++) size = Math.max(size, Math.abs(outline[k] - outline[k % 2]));
    flats.push({ origin, u, w, normal, outline, rim: RIM * size });
  }
  const faces = boxTree(flatBox, flats.length);

  let px = 0, py = 0, pz = 0;
  const toTriangle = (t) => triangleDistance2(px, py, pz, T, t * 9);
  const toFace = (f, best) => {
    const { origin, u, w, normal, outline } = flats[f];
    const dx = px - origin[0], dy = py - origin[1], dz = pz - origin[2];
    const height = dx * normal[0] + dy * normal[1] + dz * normal[2];
    const d2 = height * height;
    if (!(d2 < best)) return best;
    const inside = insideOutline(outline, dx * u[0] + dy * u[1] + dz * u[2], dx * w[0] + dy * w[1] + dz * w[2]);
    return inside ? d2 : best;
  };
  const distance = (p, limit) => {
    [px, py, pz] = p;
    const reach = limit * limit;
    const best = nearest(faces, px, py, pz, nearest(triangles, px, py, pz, reach, toTriangle), toFace);
    return best < reach ? Math.sqrt(best) : limit;
  };

  // The way asked about, from a by d, and where it passes through the
  // surface: the share of the way and the direction (1 out, -1 in) of each
  // passage, in turn.
  const a = [0, 0, 0], d = [0, 0, 0];
  const passages = [];
  const direction = [0];
  const throughTriangle = (t) => {
    const at = meetsTriangle(a[0], a[1], a[2], d[0], d[1], d[2], T, t * 9, direction);
    if (at >= 0) passages.push(at, direction[0]);
  };
  const throughFace = (f) => {
    const { origin, u, w, normal, outline, rim } = flats[f];
    const ox = a[0] - origin[0], oy = a[1] - origin[1], oz = a[2] - origin[2];
    const height = ox * normal[0] + oy * normal[1] + oz * normal[2];
    const climb = d[0] * normal[0] + d[1] * normal[1] + d[2] * normal[2];
    if (climb === 0) return; // along the face's plane
    const at = -height / climb;
    if (!(at >= 0 && at <= 1)) return;
    const x = ox + at * d[0], y = oy + at * d[1], z = oz + at * d[2];
    if (onOrInsideOutline(outline, x * u[0] + y * u[1] + z * u[2], x * w[0] + y * w[1] + z * w[2], rim)) {
      passages.push(at, climb > 0 ? 1 : -1);
    }
  };
  const leftBy = (from, to) => {
    for (let c = 0; c < 3; c++) {
      a[c] = from[c];
      d[c] = to[c] - from[c];
    }
    passages.length = 0;
    eachAlong(triangles, a, d, throughTriangle);
    eachAlong(faces, a, d, throughFace);
    // A way through the side or the corner that pieces share is found at
    // each of them: once.
    let out = 0;
    for (let k = 0; k < passages.length; k += 2) {
      let found = false;
      for (let j = 0; j < k && !found; j += 2) {
        found = passages[j + 1] === passages[k + 1] && Math.abs(passages[j] - passages[k]) <= SAME;
      }
      if (!found) out += passages[k + 1];
    }
    return out > 0;
  };
  return { distance, leftBy };
}
