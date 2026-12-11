/**
 * Pure resting-face transform: face normal → −Z, then translate so z_min = 0.
 * Skeleton/mesh vertex buffers stay unoriented; the matrix is applied at
 * draw time and at export.
 */

import { toFaceFrame } from "./faceframe.js";
import { newell } from "./skeleton.js";

/**
 * @param {{ positions: Float64Array, faces: number[][] }} skeleton
 * @param {number} faceIndex
 * @returns {{ faceIndex: number, matrix: Float64Array }}
 *   matrix is column-major 4×4
 */
export function computeOrientation(skeleton, faceIndex) {
  const { faces } = skeleton;
  if (faceIndex < 0 || faceIndex >= faces.length) {
    throw new Error(`faceIndex ${faceIndex} out of range [0, ${faces.length})`);
  }

  // Use the true plane normal, not the centroid's radial direction: on an
  // irregular hull face those differ, and only the plane normal actually puts
  // the face flat on the bed. They coincide on the regular M1 solid.
  const normal = toFaceFrame(skeleton, faceIndex).normal;
  return { faceIndex, matrix: orientationForDirection(skeleton, normal) };
}

/**
 * The resting pose of a printed shell: face `faceIndex` of `rest`, the
 * faces the shell was laid out on, turned down to the bed. Where the shell
 * is where those faces are, that is computeOrientation. Smooth moves the
 * shell onto a curved form, which can lie well inside those faces (a
 * spiked one, or a subdivided shape's layout), and whose flat middle an
 * opening can take away: the pose stays the face's, and the shell is put
 * down on its own lowest point (`onForm`, its mesh), not on the face.
 *
 * @param {{ positions: Float64Array, faces: number[][] }} rest
 * @param {number} faceIndex
 * @param {MeshLike | null} [onForm]
 * @returns {{ faceIndex: number, matrix: Float64Array }}
 */
export function shellOrientation(rest, faceIndex, onForm = null) {
  const orientation = computeOrientation(rest, faceIndex);
  if (onForm) orientation.matrix = groundOn(orientation.matrix, onForm);
  return orientation;
}

/**
 * @typedef {{ positions: ArrayLike<number>, positions64?: Float64Array, indices?: ArrayLike<number> }} MeshLike
 */

/**
 * `matrix` (column-major, a placement) moved up or down so the lowest
 * point of `mesh` that a triangle uses is on the bed: a buffer can keep
 * points no triangle uses.
 * @param {ArrayLike<number>} matrix
 * @param {MeshLike} mesh
 * @returns {Float64Array}
 */
export function groundOn(matrix, mesh) {
  const M = Float64Array.from(matrix);
  const P = mesh.positions64 ?? mesh.positions;
  const I = mesh.indices;
  let zMin = Infinity;
  if (I) {
    for (let k = 0; k < I.length; k++) {
      const i = I[k] * 3;
      const zp = M[2] * P[i] + M[6] * P[i + 1] + M[10] * P[i + 2];
      if (zp < zMin) zMin = zp;
    }
  } else {
    zMin = lowestZ(M, P);
  }
  M[14] = -zMin;
  return M;
}

/**
 * Placement matrix resting the skeleton with `down` (an outward skeleton
 * direction — a face normal, a vertex ray, an axis) pointing at the bed:
 * rotation down → (0,0,−1), then translate so min-z = 0. Session-only
 * placements (split axis alignments) use this directly; the canonical
 * face-down path goes through computeOrientation.
 *
 * @param {{ positions: Float64Array }} skeleton
 * @param {number[]} down unit outward direction in skeleton coordinates
 * @returns {Float64Array} column-major 4×4
 */
export function orientationForDirection(skeleton, down) {
  const { positions } = skeleton;
  const R = alignVectors(down, [0, 0, -1]);

  // Translate so min-z of oriented skeleton verts is 0
  const M = new Float64Array(16);
  M.set(R);
  M[14] = -lowestZ(R, positions);
  M[15] = 1;
  return M;
}

/** The lowest z of `positions` turned by `R` (column-major; its translation aside). */
function lowestZ(R, positions) {
  let zMin = Infinity;
  for (let i = 0; i < positions.length / 3; i++) {
    const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
    const zp = R[2] * x + R[6] * y + R[10] * z; // row 2 of R (column-major)
    if (zp < zMin) zMin = zp;
  }
  return zMin;
}

/**
 * Face whose outward normal best matches `normal` (largest dot product).
 * Used to keep resting orientation stable when jitter/seed rebuilds the face
 * list (merge-skip changes indices; the geometric underside should not jump).
 *
 * @param {{ positions: Float64Array, faces: number[][] }} skeleton
 * @param {[number, number, number]|number[]} normal
 * @returns {number} faceIndex
 */
export function nearestFaceByNormal(skeleton, normal) {
  const [tx, ty, tz] = normal;
  let best = 0;
  let bestDot = -Infinity;
  for (let i = 0; i < skeleton.faces.length; i++) {
    const [nx, ny, nz] = toFaceFrame(skeleton, i).normal;
    const d = nx * tx + ny * ty + nz * tz;
    if (d > bestDot) {
      bestDot = d;
      best = i;
    }
  }
  return best;
}

/**
 * The face of `next` that is face `i` of `prev`: the same index when that
 * face hasn't moved (an Openings edit rebuilds an identical skeleton), else
 * the face pointing the same way, and among faces pointing alike (coplanar
 * pieces of one side) the one whose centre is nearest.
 * @returns {number} faceIndex
 */
export function followFace(prev, i, next) {
  // Centres are compared at the shapes' own scale, so a resize keeps faces.
  const radius = (sk) => {
    let r = 0;
    for (let k = 0; k < sk.positions.length; k += 3) r = Math.max(r, Math.hypot(sk.positions[k], sk.positions[k + 1], sk.positions[k + 2]));
    return r || 1;
  };
  const ra = radius(prev), rb = radius(next);
  const from = { ...toFaceFrame(prev, i) };
  from.origin = from.origin.map((v) => v / ra);
  const frame = (k) => {
    const f = toFaceFrame(next, k);
    return { normal: f.normal, origin: f.origin.map((v) => v / rb) };
  };
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  if (i < next.faces.length) {
    const same = frame(i);
    if (dot(same.normal, from.normal) > 1 - 1e-9 && dist(same.origin, from.origin) < 1e-6) return i;
  }
  let best = 0, bestDot = -Infinity, bestDist = Infinity;
  for (let k = 0; k < next.faces.length; k++) {
    const f = frame(k);
    const d = dot(f.normal, from.normal), c = dist(f.origin, from.origin);
    if (d > bestDot + 1e-9 || (Math.abs(d - bestDot) <= 1e-9 && c < bestDist)) {
      best = k;
      bestDot = Math.max(d, bestDot);
      bestDist = c;
    }
  }
  return best;
}

/**
 * Default resting face: maximum area, then most sides, then lowest index
 * (face identity already sorted the list).
 *
 * On dodecahedron / icosidodecahedron this selects a pentagon. On uniform
 * Platonic solids every face ties on area and sides, so index 0 wins.
 *
 * @param {{ positions: Float64Array, faces: number[][] }} skeleton
 */
export function defaultRestingFace(skeleton) {
  const { positions, faces } = skeleton;
  let best = 0;
  let bestArea = -1;
  let bestSides = -1;
  for (let i = 0; i < faces.length; i++) {
    const area = faceArea(positions, faces[i]);
    const sides = faces[i].length;
    if (
      area > bestArea + 1e-12 ||
      (Math.abs(area - bestArea) <= 1e-12 && sides > bestSides)
    ) {
      best = i;
      bestArea = area;
      bestSides = sides;
    }
  }
  return best;
}

/** Planar polygon area via Newell magnitude / 2. */
function faceArea(positions, ring) {
  return newell(positions, ring).area;
}

/**
 * Rotation matrix (column-major 4×4, no translation) aligning vector a → b.
 * Uses Rodrigues' formula via a stable cross/dot construction.
 */
function alignVectors(a, b) {
  const ax = a[0], ay = a[1], az = a[2];
  const bx = b[0], by = b[1], bz = b[2];
  const dot = ax * bx + ay * by + az * bz;

  const M = new Float64Array(16);
  M[15] = 1;

  // Already aligned
  if (dot > 1 - 1e-12) {
    M[0] = M[5] = M[10] = 1;
    return M;
  }
  // Opposite — 180° about any perpendicular axis
  if (dot < -1 + 1e-12) {
    // Pick axis ⟂ a
    let ux, uy, uz;
    if (Math.abs(ax) < 0.9) { ux = 1; uy = 0; uz = 0; }
    else { ux = 0; uy = 1; uz = 0; }
    // v = normalize(u × a) — any axis perpendicular to a will do
    let vx = uy * az - uz * ay;
    let vy = uz * ax - ux * az;
    let vz = ux * ay - uy * ax;
    const vl = Math.hypot(vx, vy, vz);
    vx /= vl; vy /= vl; vz /= vl;
    // Rodrigues at θ = π reduces to R = 2vvᵀ − I
    M[0] = 2 * vx * vx - 1;
    M[1] = 2 * vx * vy;
    M[2] = 2 * vx * vz;
    M[4] = 2 * vy * vx;
    M[5] = 2 * vy * vy - 1;
    M[6] = 2 * vy * vz;
    M[8] = 2 * vz * vx;
    M[9] = 2 * vz * vy;
    M[10] = 2 * vz * vz - 1;
    return M;
  }

  // v = a × b
  let vx = ay * bz - az * by;
  let vy = az * bx - ax * bz;
  let vz = ax * by - ay * bx;
  const vl = Math.hypot(vx, vy, vz);
  vx /= vl; vy /= vl; vz /= vl;
  const c = dot;
  const sin = vl; // |a × b| = sin θ for unit a, b — measured before normalising
  const k = 1 - c;
  // Rodrigues: R = I c + [v]_× s + v v^T (1-c)
  M[0] = c + vx * vx * k;
  M[1] = vx * vy * k + vz * sin;
  M[2] = vx * vz * k - vy * sin;
  M[4] = vy * vx * k - vz * sin;
  M[5] = c + vy * vy * k;
  M[6] = vy * vz * k + vx * sin;
  M[8] = vz * vx * k + vy * sin;
  M[9] = vz * vy * k - vx * sin;
  M[10] = c + vz * vz * k;
  return M;
}

/** Apply column-major 4×4 to a point → [x,y,z]. */
export function transformPoint(M, x, y, z) {
  return [
    M[0] * x + M[4] * y + M[8] * z + M[12],
    M[1] * x + M[5] * y + M[9] * z + M[13],
    M[2] * x + M[6] * y + M[10] * z + M[14],
  ];
}
