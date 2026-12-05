/**
 * How far a point inside a rounded shell is from the shell's outer
 * surface: the rounding's strips and caps, and each face inside its ring.
 * The builder asks this of the inner surface's points, where the answer is
 * the wall's thickness there.
 *
 * A face counts as whole inside its ring. Under its opening the answer is
 * the depth under the face's plane, as it is under the border around it.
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
 * A lookup of the distance to a rounded outer surface. The strips' and
 * caps' triangles sit in one tree of boxes and the faces in another, so a
 * point is only measured against what lies within the distance asked
 * about. (One tree for both would have every face's large box around the
 * small ones of the triangles beside it.)
 *
 * @param {number[][]} verts  vertex positions the rounding indexes into
 * @param {{ quads: number[][], tris: number[][], faceRings: Map<number, number[]> }} rounding
 *   buildEdgeRounding()'s result
 * @param {{ origin: number[], u: number[], w: number[], normal: number[] }[]} frames
 * @returns {(p: number[], limit: number) => number}  the distance in mm
 *   where it is under `limit`, otherwise `limit`
 */
export function outerClearance(verts, rounding, frames) {
  const corners = [];
  for (const [a, b, c, d] of rounding.quads) corners.push(a, b, c, a, c, d);
  for (const [a, b, c] of rounding.tris) corners.push(a, b, c);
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
    flats.push({ origin, u, w, normal, outline });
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
  return (p, limit) => {
    [px, py, pz] = p;
    const reach = limit * limit;
    const best = nearest(faces, px, py, pz, nearest(triangles, px, py, pz, reach, toTriangle), toFace);
    return best < reach ? Math.sqrt(best) : limit;
  };
}
