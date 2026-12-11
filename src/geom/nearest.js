/**
 * Nearest places, shared by the shell's measures and the field's wall.
 */

/**
 * A triangle whose area is under this share of its longest side squared is
 * measured by its sides and its plane (as `clearance.js` does): the regions
 * of the usual test cancel to rounding on it.
 */
const THIN = 1e-3;

/**
 * Closest point of triangle abc to p; into `out`. `a`, `b` and `c` are
 * offsets into X (x, y, z from there).
 *
 * Ericson's test (Real-Time Collision Detection 5.1.5) sorts p into a region
 * by sums of products that cancel to the triangle's area squared. On a
 * sliver they are rounding alone, and the place it finds can be anywhere on
 * the triangle: a point 0.01 mm over a 200 mm sliver a micron high came
 * out as much as 23 mm away (test/nearest.test.js).
 * So a thin triangle is measured as the nearest of its three sides, or its
 * plane where p lies over its inside. A wrong sign there only chooses
 * between the plane and a side that is as near, to within the triangle's
 * height.
 * @param {number} px
 * @param {number} py
 * @param {number} pz
 * @param {ArrayLike<number>} X
 * @param {number} a
 * @param {number} b
 * @param {number} c
 * @param {number[]|Float64Array} out
 */
export function closestOnTriangle(px, py, pz, X, a, b, c, out) {
  const ax = X[a], ay = X[a + 1], az = X[a + 2];
  const abx = X[b] - ax, aby = X[b + 1] - ay, abz = X[b + 2] - az;
  const acx = X[c] - ax, acy = X[c + 1] - ay, acz = X[c + 2] - az;
  const nx = aby * acz - abz * acy, ny = abz * acx - abx * acz, nz = abx * acy - aby * acx;
  const n2 = nx * nx + ny * ny + nz * nz;
  const bcx = X[c] - X[b], bcy = X[c + 1] - X[b + 1], bcz = X[c + 2] - X[b + 2];
  const long2 = Math.max(abx * abx + aby * aby + abz * abz, acx * acx + acy * acy + acz * acz, bcx * bcx + bcy * bcy + bcz * bcz);
  if (n2 < THIN * THIN * long2 * long2) {
    thinClosest(px, py, pz, X, a, b, c, nx, ny, nz, n2, out);
    return;
  }
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) { out[0] = ax; out[1] = ay; out[2] = az; return; }
  const bpx = px - X[b], bpy = py - X[b + 1], bpz = pz - X[b + 2];
  const d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) { out[0] = X[b]; out[1] = X[b + 1]; out[2] = X[b + 2]; return; }
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    out[0] = ax + v * abx; out[1] = ay + v * aby; out[2] = az + v * abz;
    return;
  }
  const cpx = px - X[c], cpy = py - X[c + 1], cpz = pz - X[c + 2];
  const d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) { out[0] = X[c]; out[1] = X[c + 1]; out[2] = X[c + 2]; return; }
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    out[0] = ax + w * acx; out[1] = ay + w * acy; out[2] = az + w * acz;
    return;
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    out[0] = X[b] + w * bcx; out[1] = X[b + 1] + w * bcy; out[2] = X[b + 2] + w * bcz;
    return;
  }
  const den = 1 / (va + vb + vc), v = vb * den, w = vc * den;
  out[0] = ax + abx * v + acx * w; out[1] = ay + aby * v + acy * w; out[2] = az + abz * v + acz * w;
}

/** The thin triangle's case of `closestOnTriangle` (n: its normal, unnormalised; n2 its length squared). */
function thinClosest(px, py, pz, X, a, b, c, nx, ny, nz, n2, out) {
  let best = Infinity;
  const side = (i, j) => {
    const ex = X[j] - X[i], ey = X[j + 1] - X[i + 1], ez = X[j + 2] - X[i + 2];
    const qx = px - X[i], qy = py - X[i + 1], qz = pz - X[i + 2];
    const e2 = ex * ex + ey * ey + ez * ez;
    const t = e2 > 0 ? Math.min(1, Math.max(0, (ex * qx + ey * qy + ez * qz) / e2)) : 0;
    const x = X[i] + t * ex, y = X[i + 1] + t * ey, z = X[i + 2] + t * ez;
    const d2 = (px - x) ** 2 + (py - y) ** 2 + (pz - z) ** 2;
    if (d2 < best) { best = d2; out[0] = x; out[1] = y; out[2] = z; }
  };
  side(a, b);
  side(b, c);
  side(c, a);
  if (!(n2 > 0)) return;
  for (const [i, j] of [[a, b], [b, c], [c, a]]) {
    const ex = X[j] - X[i], ey = X[j + 1] - X[i + 1], ez = X[j + 2] - X[i + 2];
    const qx = px - X[i], qy = py - X[i + 1], qz = pz - X[i + 2];
    // Beside this side, not over the triangle's inside.
    if ((ey * qz - ez * qy) * nx + (ez * qx - ex * qz) * ny + (ex * qy - ey * qx) * nz < 0) return;
  }
  const h = ((px - X[a]) * nx + (py - X[a + 1]) * ny + (pz - X[a + 2]) * nz) / n2;
  if (h * h * n2 < best) {
    out[0] = px - h * nx; out[1] = py - h * ny; out[2] = pz - h * nz;
  }
}

/**
 * The least distance from a line through the origin (along the unit vector
 * `axis`) to a closed outline of points, its straight sides included: a
 * side can pass nearer the line than either of its ends.
 * @param {number[][]} pts  x, y, z each
 * @param {number[]} axis  unit
 * @returns {number}
 */
export function rimFromAxis(pts, axis) {
  const [ax, ay, az] = axis;
  // Each point seen down the line: its part off the line.
  const off = pts.map(([x, y, z]) => {
    const along = x * ax + y * ay + z * az;
    return [x - along * ax, y - along * ay, z - along * az];
  });
  let least = Infinity;
  for (let k = 0; k < off.length; k++) {
    const p = off[k], q = off[(k + 1) % off.length];
    const dx = q[0] - p[0], dy = q[1] - p[1], dz = q[2] - p[2];
    const d2 = dx * dx + dy * dy + dz * dz;
    const t = d2 > 0 ? Math.min(1, Math.max(0, -(p[0] * dx + p[1] * dy + p[2] * dz) / d2)) : 0;
    least = Math.min(least, Math.hypot(p[0] + t * dx, p[1] + t * dy, p[2] + t * dz));
  }
  return least;
}

/**
 * Squared distance between segments ab and cd (offsets into X), the
 * nearest place on ab into `out` and on cd into `out2` (Ericson 5.1.9), and
 * how far along cd that is into `out2[3]`. Where the two are parallel the
 * place is one of the ends', which a point-to-triangle measure finds as
 * well.
 * @param {ArrayLike<number>} X
 * @param {number} a
 * @param {number} b
 * @param {number} c
 * @param {number} d
 * @param {number[]|Float64Array} [out]
 * @param {number[]|Float64Array} [out2]
 * @returns {number}
 */
export function segmentGap2(X, a, b, c, d, out, out2) {
  const d1x = X[b] - X[a], d1y = X[b + 1] - X[a + 1], d1z = X[b + 2] - X[a + 2];
  const d2x = X[d] - X[c], d2y = X[d + 1] - X[c + 1], d2z = X[d + 2] - X[c + 2];
  const rx = X[a] - X[c], ry = X[a + 1] - X[c + 1], rz = X[a + 2] - X[c + 2];
  const A = d1x * d1x + d1y * d1y + d1z * d1z;
  const E = d2x * d2x + d2y * d2y + d2z * d2z;
  const F = d2x * rx + d2y * ry + d2z * rz;
  let s = 0, t = 0;
  if (!(A > 0) && !(E > 0)) {
    s = t = 0;
  } else if (!(A > 0)) {
    t = Math.min(1, Math.max(0, F / E));
  } else {
    const C = d1x * rx + d1y * ry + d1z * rz;
    if (!(E > 0)) {
      s = Math.min(1, Math.max(0, -C / A));
    } else {
      const Bd = d1x * d2x + d1y * d2y + d1z * d2z;
      const den = A * E - Bd * Bd;
      s = den > 0 ? Math.min(1, Math.max(0, (Bd * F - C * E) / den)) : 0;
      t = (Bd * s + F) / E;
      if (t < 0) { t = 0; s = Math.min(1, Math.max(0, -C / A)); }
      else if (t > 1) { t = 1; s = Math.min(1, Math.max(0, (Bd - C) / A)); }
    }
  }
  const px = X[a] + d1x * s, py = X[a + 1] + d1y * s, pz = X[a + 2] + d1z * s;
  const qx = X[c] + d2x * t, qy = X[c + 1] + d2y * t, qz = X[c + 2] + d2z * t;
  if (out) { out[0] = px; out[1] = py; out[2] = pz; }
  if (out2) { out2[0] = qx; out2[1] = qy; out2[2] = qz; out2[3] = t; }
  return (px - qx) ** 2 + (py - qy) ** 2 + (pz - qz) ** 2;
}

/**
 * The least distance under `reach` between an edge of a triangle on skin 0
 * and an edge of one on skin 1 (`triSkin` per triangle; anything else is on
 * neither); Infinity if none comes that near. With the least distance from
 * the points of each skin to the other's triangles, this is the least
 * distance between the skins' triangles: two triangles apart are nearest
 * at a corner of one or between an edge of each (two edges that pass each
 * other: a ridge across a groove). The nearest place on the skin-0 edge
 * goes into `at` if given.
 *
 * Exact: skin 1's edges are kept in a grid of cells `reach` wide (fewer,
 * larger cells on a large shape: at most 128 a side), and each of skin 0's
 * edges, in the grid's order, is measured against those in the cells within
 * the least gap so far of its box. With `near` (per point, its distance to
 * the other skin's triangles, or any less), an edge only too short to come
 * nearer than the gap g looked for is passed over: two edges nearest at a
 * place inside both are nearest square to both, so a point s·L along an
 * edge of length L from that place is at most √(g² + (s·L)²) from the
 * other skin, and an edge can come under g only where L > a(u) + a(v),
 * a(p) = √(near(p)² − g²). (Nearest at an end of either, the gap is a
 * point's to the other skin, which `near` already has.)
 * @param {ArrayLike<number>} positions
 * @param {ArrayLike<number>} indices
 * @param {ArrayLike<number>} triSkin
 * @param {number} reach
 * @param {number[]} [at]
 * @param {ArrayLike<number>} [near]
 * @returns {number}
 */
export function leastEdgeGap(positions, indices, triSkin, reach, at, near) {
  const T = indices.length / 3;
  const N = positions.length / 3;
  // Whether edge u…v (point indices) of length L can come under the gap g² = g2.
  const short = near
    ? (u, v, L, g2) => L <= Math.sqrt(Math.max(0, near[u] * near[u] - g2)) + Math.sqrt(Math.max(0, near[v] * near[v] - g2))
    : () => false;
  const length = (u, v) => Math.hypot(positions[v * 3] - positions[u * 3], positions[v * 3 + 1] - positions[u * 3 + 1], positions[v * 3 + 2] - positions[u * 3 + 2]);
  // Each skin's edges once each: as keys u·N + v (u < v), sorted.
  const counts = [0, 0];
  for (let t = 0; t < T; t++) if (triSkin[t] === 0 || triSkin[t] === 1) counts[triSkin[t]] += 3;
  if (!counts[0] || !counts[1]) return Infinity;
  const keys = [new Float64Array(counts[0]), new Float64Array(counts[1])];
  const fill = [0, 0];
  for (let t = 0; t < T; t++) {
    const s = triSkin[t];
    if (s !== 0 && s !== 1) continue;
    for (let q = 0; q < 3; q++) {
      const u = indices[t * 3 + q], v = indices[t * 3 + ((q + 1) % 3)];
      keys[s][fill[s]++] = u < v ? u * N + v : v * N + u;
    }
  }
  // Per skin: the edges' ends (point offsets), lengths and boxes, of those
  // long enough to come under `reach`.
  const ends = [], lens = [], boxes = [];
  for (let s = 0; s < 2; s++) {
    const sorted = keys[s].sort();
    let n = 0;
    for (let i = 0; i < sorted.length; i++) {
      if (i > 0 && sorted[i] === sorted[i - 1]) continue;
      const u = Math.floor(sorted[i] / N), v = sorted[i] - u * N;
      if (short(u, v, length(u, v), reach * reach)) continue;
      sorted[n++] = sorted[i];
    }
    const e = new Int32Array(2 * n), l = new Float64Array(n), b = new Float64Array(6 * n);
    for (let i = 0; i < n; i++) {
      const u = Math.floor(sorted[i] / N), v = sorted[i] - u * N;
      e[2 * i] = u * 3; e[2 * i + 1] = v * 3;
      l[i] = length(u, v);
      for (let c = 0; c < 3; c++) {
        const x = positions[u * 3 + c], y = positions[v * 3 + c];
        b[6 * i + c] = x < y ? x : y;
        b[6 * i + 3 + c] = x < y ? y : x;
      }
    }
    ends.push(e);
    lens.push(l);
    boxes.push(b);
  }
  const [E0, E1] = ends, [B0, B1] = boxes, L0 = lens[0];
  const n0 = E0.length / 2, n1 = E1.length / 2;
  if (!n0 || !n1) return Infinity;
  // Skin 1's edges in a dense grid over their boxes (counted, then filled).
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let f = 0; f < n1; f++) {
    for (let c = 0; c < 3; c++) {
      if (B1[6 * f + c] < lo[c]) lo[c] = B1[6 * f + c];
      if (B1[6 * f + 3 + c] > hi[c]) hi[c] = B1[6 * f + 3 + c];
    }
  }
  const span = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  const cell = Math.max(reach, span / 128, 1e-12);
  const nx = Math.floor((hi[0] - lo[0]) / cell) + 1, ny = Math.floor((hi[1] - lo[1]) / cell) + 1, nz = Math.floor((hi[2] - lo[2]) / cell) + 1;
  const at3 = (x, c, n) => {
    const i = Math.floor((x - lo[c]) / cell);
    return i < 0 ? 0 : i >= n ? n - 1 : i;
  };
  const start = new Int32Array(nx * ny * nz + 1);
  for (let f = 0; f < n1; f++) {
    const o = 6 * f;
    for (let i = at3(B1[o], 0, nx); i <= at3(B1[o + 3], 0, nx); i++) {
      for (let j = at3(B1[o + 1], 1, ny); j <= at3(B1[o + 4], 1, ny); j++) {
        for (let k = at3(B1[o + 2], 2, nz); k <= at3(B1[o + 5], 2, nz); k++) start[(i * ny + j) * nz + k + 1]++;
      }
    }
  }
  for (let c = 0; c < nx * ny * nz; c++) start[c + 1] += start[c];
  const list = new Int32Array(start[nx * ny * nz]);
  const put = Int32Array.from(start);
  for (let f = 0; f < n1; f++) {
    const o = 6 * f;
    for (let i = at3(B1[o], 0, nx); i <= at3(B1[o + 3], 0, nx); i++) {
      for (let j = at3(B1[o + 1], 1, ny); j <= at3(B1[o + 4], 1, ny); j++) {
        for (let k = at3(B1[o + 2], 2, nz); k <= at3(B1[o + 5], 2, nz); k++) list[put[(i * ny + j) * nz + k]++] = f;
      }
    }
  }
  // Skin 0's edges in the grid's order, so that one after another looks at
  // the same cells.
  const order = new Float64Array(n0);
  for (let e = 0; e < n0; e++) {
    const o = 6 * e;
    order[e] = ((at3(B0[o], 0, nx) * ny + at3(B0[o + 1], 1, ny)) * nz + at3(B0[o + 2], 2, nz)) * n0 + e;
  }
  order.sort();
  const seen = new Int32Array(n1).fill(-1);
  const place = [0, 0, 0];
  let best = reach * reach;
  for (let q = 0; q < n0; q++) {
    const e = order[q] % n0;
    if (short(E0[2 * e] / 3, E0[2 * e + 1] / 3, L0[e], best)) continue;
    const o = 6 * e;
    const r = Math.sqrt(best);
    const i0 = at3(B0[o] - r, 0, nx), i1 = at3(B0[o + 3] + r, 0, nx);
    const j0 = at3(B0[o + 1] - r, 1, ny), j1 = at3(B0[o + 4] + r, 1, ny);
    const k0 = at3(B0[o + 2] - r, 2, nz), k1 = at3(B0[o + 5] + r, 2, nz);
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
      const row = (i * ny + j) * nz;
      for (let c = row + k0; c <= row + k1; c++) {
        for (let m = start[c]; m < start[c + 1]; m++) {
          const f = list[m];
          if (seen[f] === e) continue;
          seen[f] = e;
          const p = 6 * f;
          const dx = Math.max(B1[p] - B0[o + 3], 0, B0[o] - B1[p + 3]);
          const dy = Math.max(B1[p + 1] - B0[o + 4], 0, B0[o + 1] - B1[p + 4]);
          const dz = Math.max(B1[p + 2] - B0[o + 5], 0, B0[o + 2] - B1[p + 5]);
          if (dx * dx + dy * dy + dz * dz >= best) continue;
          const d2 = segmentGap2(positions, E0[2 * e], E0[2 * e + 1], E1[2 * f], E1[2 * f + 1], place);
          if (d2 < best) {
            best = d2;
            if (at) { at[0] = place[0]; at[1] = place[1]; at[2] = place[2]; }
          }
        }
      }
    }
  }
  return best < reach * reach ? Math.sqrt(best) : Infinity;
}
