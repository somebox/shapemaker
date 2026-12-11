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
