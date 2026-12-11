/**
 * Rolling-ball form of a convex polyhedron — the surface Smooth moves the
 * shell onto.
 *
 * For a convex solid P = ∩{n·x ≤ d} and a radius R, the form is
 * K ⊕ B(r): the inset body K = ∩{n·x ≤ d − R} grown by a ball. With r = R
 * that is P with every edge and corner rounded by a ball of radius R rolled
 * around the inside; face interiors stay exactly flat and in place. With
 * r = R − wall it is the surface an even wall inside that form.
 *
 * The form is made of three kinds of piece, one per feature of K: a flat
 * patch over each face, a cylinder strip over each edge and a sphere patch
 * over each corner. They meet tangentially, so the surface is smooth
 * everywhere, including where four or more faces met at one corner of P
 * (K's corner splits there, and the form follows it exactly).
 *
 * `exit(d)` is where the ray from the centre along d leaves the form. It
 * walks K's features from a hint until it finds the one whose piece the
 * ray leaves through (checked exactly, so a returned point is on the form)
 * and falls back to the largest exit over all pieces, which is always
 * right because every piece lies inside the form.
 */

import { hullToSkeleton } from "../hull.js";
import { edgeInteriorFractions } from "../geom/edgesub.js";

/** Largest form radius, as a share of the nearest face's distance. */
const FORM_MAX = 0.99;

/** Rings a band gets for its width alone, on top of those for its bend. */
const RING_BASE = 1;

/**
 * On a spiked form: the sag a facet may have where the radius is small
 * (mm), and the widest facet angle that allows (rad).
 */
const SAG = 0.01;
const STEP_MAX = Math.PI / 6;

/**
 * How far off a segment the normal of a form blended from parts is read, as
 * a share of the segment's length (see `profile` in {@link smoothShaper}).
 */
const OFF_CREASE = 1e-6;

/** Most rings across one band, and most samples along one edge. */
const RINGS_MAX = 32;
const EDGE_SAMPLES_MAX = 96;

const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/**
 * Whether Smooth's form can be made of this solid at all: it is convex,
 * spiked or dimpled. smoothShaper asks this first, and a solid that is
 * none of them keeps the fillet path. A form can still be refused while
 * it is built; this is only the part of the answer that costs no form.
 * @param {{ faces: number[][] }} skeleton
 * @param {{ normal: number[], origin: number[] }[]} frames
 */
export function formShapeHolds(skeleton, frames) {
  if (isConvexSkeleton(skeleton, frames)) return true;
  return spikeParts(skeleton, frames) !== null || dimpleParts(skeleton, frames) !== null;
}

/**
 * True when no edge of the skeleton is a valley (every pair of faces
 * sharing an edge bends outward or lies flat).
 * @param {{ faces: number[][] }} skeleton
 * @param {{ normal: number[], origin: number[] }[]} frames
 */
export function isConvexSkeleton(skeleton, frames) {
  const other = new Map();
  let size = 0;
  for (const fr of frames) size = Math.max(size, Math.hypot(...fr.origin));
  const tol = 1e-9 * (size || 1);
  for (let f = 0; f < skeleton.faces.length; f++) {
    const ring = skeleton.faces[f];
    for (let k = 0; k < ring.length; k++) {
      const a = ring[k], b = ring[(k + 1) % ring.length];
      const key = a < b ? a * 0x100000 + b : b * 0x100000 + a;
      const g = other.get(key);
      if (g === undefined) {
        other.set(key, f);
        continue;
      }
      const n = frames[g].normal, o = frames[g].origin, p = frames[f].origin;
      if (n[0] * (p[0] - o[0]) + n[1] * (p[1] - o[1]) + n[2] * (p[2] - o[2]) > tol) {
        return false;
      }
    }
  }
  return true;
}

/**
 * Turns and scales tried on the dual points when the hull of the first
 * copy does not close (axis, angle, scale). Only the hull's triangles are
 * used, as triples of point indices, so any rigid copy serves.
 */
const HULL_RETRIES = [
  [[0, 0, 1], 0, 1],
  [[0.36, 0.48, 0.8], 0.61, 0.9],
  [[0.8, 0.36, 0.48], 1.37, 1.1],
  [[0.48, 0.8, 0.36], 2.11, 0.8],
  [[0.6, 0, 0.8], 0.23, 1.25],
  [[0, 0.6, 0.8], 2.89, 0.7],
  [[0.28, 0.96, 0], 1.03, 1.4],
  [[0.96, 0, 0.28], 1.79, 0.6],
];

/**
 * Hull triangles of the dual points, as triples of point indices.
 *
 * QuickHull occasionally returns a surface that does not close on points
 * with large coplanar groups (the dual of a globe's pole). The same points
 * turned and scaled take another path through its arithmetic.
 * @param {Float64Array} dual
 * @returns {number[][]}
 */
function dualHullTriangles(dual) {
  let failure = null;
  for (const [[ax, ay, az], angle, scale] of HULL_RETRIES) {
    const c = Math.cos(angle), sn = Math.sin(angle), t = 1 - c;
    const pts = new Float64Array(dual.length);
    for (let i = 0; i < dual.length; i += 3) {
      const x = dual[i], y = dual[i + 1], z = dual[i + 2];
      const k = (ax * x + ay * y + az * z) * t;
      // Rodrigues' rotation about the unit axis, then the scale.
      pts[i] = scale * (c * x + sn * (ay * z - az * y) + ax * k);
      pts[i + 1] = scale * (c * y + sn * (az * x - ax * z) + ay * k);
      pts[i + 2] = scale * (c * z + sn * (ax * y - ay * x) + az * k);
    }
    try {
      const hull = hullToSkeleton(pts, { merge: false });
      if (hull.positions.length !== dual.length) {
        throw new Error("form: two face planes collapsed in the dual hull");
      }
      return hull.faces;
    } catch (err) {
      failure = err;
    }
  }
  throw failure;
}

/**
 * The inset body K = ∩{n·x ≤ d − inset} with its corners, edges and
 * face-to-face adjacency, from the hull of the planes' dual points.
 *
 * Corners where more than three planes meet come out as several
 * coincident three-plane corners joined by zero-length edges. Everything
 * downstream orients those edges from the planes, never from their length.
 *
 * @param {{ n: number[], d: number }[]} planes  unit normals, d > inset
 * @param {number} inset
 * @returns {object} the body, for {@link ballForm}
 */
export function insetBody(planes, inset) {
  let size = 0;
  for (const p of planes) size = Math.max(size, p.d);
  // Coincident planes (unmerged coplanar faces) share one entry.
  /** @type {{ n: number[], d: number }[]} */
  const uniq = [];
  const planeOf = new Int32Array(planes.length);
  for (let i = 0; i < planes.length; i++) {
    const p = planes[i];
    let at = -1;
    for (let j = 0; j < uniq.length && at < 0; j++) {
      if (dot(uniq[j].n, p.n) > 1 - 1e-12 && Math.abs(uniq[j].d - p.d) < 1e-9 * size) at = j;
    }
    if (at < 0) {
      at = uniq.length;
      uniq.push(p);
    }
    planeOf[i] = at;
  }
  const U = uniq.length;
  let hMin = Infinity;
  for (const p of uniq) hMin = Math.min(hMin, p.d - inset);
  if (!(hMin > 1e-9 * size)) throw new Error("form: the inset body is empty");

  const nX = new Float64Array(U), nY = new Float64Array(U), nZ = new Float64Array(U);
  const h = new Float64Array(U);
  const dual = new Float64Array(U * 3);
  for (let i = 0; i < U; i++) {
    const { n, d } = uniq[i];
    nX[i] = n[0]; nY[i] = n[1]; nZ[i] = n[2];
    h[i] = d - inset;
    const k = hMin / h[i];
    dual[i * 3] = n[0] * k; dual[i * 3 + 1] = n[1] * k; dual[i * 3 + 2] = n[2] * k;
  }
  // hullToSkeleton keeps input order, so a hull vertex index is a plane.
  const tris = dualHullTriangles(dual);
  const V = tris.length;
  const cX = new Float64Array(V), cY = new Float64Array(V), cZ = new Float64Array(V);
  for (let v = 0; v < V; v++) {
    const [i, j, k] = tris[v];
    const ni = uniq[i].n, nj = uniq[j].n, nk = uniq[k].n;
    const jk = cross(nj, nk), ki = cross(nk, ni), ij = cross(ni, nj);
    const det = dot(ni, jk);
    if (!(Math.abs(det) > 1e-12)) throw new Error("form: three face planes do not meet in a point");
    cX[v] = (h[i] * jk[0] + h[j] * ki[0] + h[k] * ij[0]) / det;
    cY[v] = (h[i] * jk[1] + h[j] * ki[1] + h[k] * ij[1]) / det;
    cZ[v] = (h[i] * jk[2] + h[j] * ki[2] + h[k] * ij[2]) / det;
  }

  // One edge of K per hull edge: the two planes it lies on, and the two
  // corners (hull triangles) it joins.
  /** @type {Map<number, number>} */
  const edgeAt = new Map();
  const ePi = [], ePj = [], eVa = [], eVb = [];
  for (let v = 0; v < V; v++) {
    const t = tris[v];
    for (let q = 0; q < 3; q++) {
      const a = t[q], b = t[(q + 1) % 3];
      const key = a < b ? a * U + b : b * U + a;
      const e = edgeAt.get(key);
      if (e === undefined) {
        edgeAt.set(key, ePi.length);
        ePi.push(Math.min(a, b)); ePj.push(Math.max(a, b));
        eVa.push(v); eVb.push(-1);
      } else {
        if (eVb[e] !== -1) throw new Error("form: dual hull is not a closed surface");
        eVb[e] = v;
      }
    }
  }
  const E = ePi.length;
  const eX = new Float64Array(E), eY = new Float64Array(E), eZ = new Float64Array(E);
  const eLen = new Float64Array(E);
  // In-face directions pointing away from the edge into each of its faces.
  const miX = new Float64Array(E), miY = new Float64Array(E), miZ = new Float64Array(E);
  const mjX = new Float64Array(E), mjY = new Float64Array(E), mjZ = new Float64Array(E);
  const third = (v, i, j) => tris[v].find((p) => p !== i && p !== j);
  for (let e = 0; e < E; e++) {
    if (eVb[e] === -1) throw new Error("form: dual hull is not a closed surface");
    const i = ePi[e], j = ePj[e], va = eVa[e], vb = eVb[e];
    const ni = uniq[i].n, nj = uniq[j].n;
    let ax = cross(ni, nj);
    const al = Math.hypot(ax[0], ax[1], ax[2]);
    if (!(al > 1e-9)) throw new Error("form: an edge joins parallel faces");
    ax = [ax[0] / al, ax[1] / al, ax[2] / al];
    // Along the edge away from corner a, corner a's third plane falls
    // behind; toward corner b, b's third plane comes closer. The longer
    // of the three signals decides, so a zero-length edge still has a
    // direction.
    const span = (cX[vb] - cX[va]) * ax[0] + (cY[vb] - cY[va]) * ax[1] + (cZ[vb] - cZ[va]) * ax[2];
    const sa = -dot(uniq[third(va, i, j)].n, ax);
    const sb = dot(uniq[third(vb, i, j)].n, ax);
    let sign = Math.abs(span) > 1e-7 * size ? span : Math.abs(sa) > Math.abs(sb) ? sa : sb;
    if (sign < 0) ax = [-ax[0], -ax[1], -ax[2]];
    eX[e] = ax[0]; eY[e] = ax[1]; eZ[e] = ax[2];
    eLen[e] = Math.max(0, Math.abs(span));
    let mi = cross(ni, ax);
    if (dot(mi, nj) > 0) mi = [-mi[0], -mi[1], -mi[2]];
    let mj = cross(nj, ax);
    if (dot(mj, ni) > 0) mj = [-mj[0], -mj[1], -mj[2]];
    miX[e] = mi[0]; miY[e] = mi[1]; miZ[e] = mi[2];
    mjX[e] = mj[0]; mjY[e] = mj[1]; mjZ[e] = mj[2];
  }
  /** Edges on each plane (empty for a plane that no longer bounds K). */
  const planeEdges = Array.from({ length: U }, () => []);
  /** The three edges at each corner. */
  const vertEdges = Array.from({ length: V }, () => []);
  for (let e = 0; e < E; e++) {
    planeEdges[ePi[e]].push(e);
    planeEdges[ePj[e]].push(e);
    vertEdges[eVa[e]].push(e);
    vertEdges[eVb[e]].push(e);
  }
  return {
    size, inset, U, V, E, planeOf, planes: uniq,
    nX, nY, nZ, h, cX, cY, cZ,
    ePi: Int32Array.from(ePi), ePj: Int32Array.from(ePj),
    eVa: Int32Array.from(eVa), eVb: Int32Array.from(eVb),
    eX, eY, eZ, eLen, miX, miY, miZ, mjX, mjY, mjZ,
    planeEdges: planeEdges.map((l) => Int32Array.from(l)),
    vertEdges: vertEdges.map((l) => Int32Array.from(l)),
  };
}

/**
 * The form K ⊕ B(r) as a ray-exit function.
 *
 * `exit(dx, dy, dz, hint)` returns the distance along the unit direction
 * at which the ray from the centre leaves the form, and leaves the outward
 * unit normal there in `nx, ny, nz` and the piece in `last` (pass it back
 * as the next hint: neighbouring rays usually leave through the same or
 * an adjacent piece). `hintFor(face)` gives a starting piece for rays
 * through one face of the original solid.
 *
 * @param {ReturnType<typeof insetBody>} K
 * @param {number} r  ball radius, ≥ 0 (0 gives K itself, sharp)
 */
export function ballForm(K, r) {
  const {
    U, V, E, nX, nY, nZ, h, cX, cY, cZ, ePi, ePj, eVa, eVb,
    eX, eY, eZ, eLen, miX, miY, miZ, mjX, mjY, mjZ, planeEdges, vertEdges,
  } = K;
  const tolLen = 1e-9 * K.size;
  const tolDir = 1e-9;
  const sharp = !(r > 1e-9 * K.size);
  const top = new Float64Array(U);
  for (let i = 0; i < U; i++) top[i] = h[i] + (sharp ? 0 : r);
  const cc = new Float64Array(V);
  for (let v = 0; v < V; v++) cc[v] = cX[v] * cX[v] + cY[v] * cY[v] + cZ[v] * cZ[v];

  const form = {
    radius: sharp ? 0 : r,
    nx: 0, ny: 0, nz: 1,
    last: 0,
    /** Rays that needed the search over every piece (diagnostics). */
    searches: 0,
    hintFor: (face) => {
      const p = K.planeOf[face];
      return planeEdges[p].length ? p : U + E;
    },
    exit: sharp ? exitSharp : exit,
    /** The same answer by the largest exit over every piece (slow; tests). */
    search: sharp ? exitSharp : search,
    /** Pieces below this index are flat patches (planes). */
    flats: U,
    /**
     * The exit through plane i moved out by r alone. The form lies under
     * every one of its planes, so its own exit is never further than this
     * (Infinity where the ray runs away from the plane).
     */
    under(i, dx, dy, dz) {
      const nd = nX[i] * dx + nY[i] * dy + nZ[i] * dz;
      return nd > 1e-12 ? top[i] / nd : Infinity;
    },
    /**
     * How far inside flat patch i a ray's exit through it lies, at
     * distance t: no more than the exit's distance to the patch's edge
     * (the least depth of its foot under the planes next to it).
     */
    room(i, t, dx, dy, dz) {
      const px = t * dx - r * nX[i], py = t * dy - r * nY[i], pz = t * dz - r * nZ[i];
      const list = planeEdges[i];
      let least = Infinity;
      for (let q = 0; q < list.length; q++) {
        const e = list[q];
        const j = ePi[e] === i ? ePj[e] : ePi[e];
        const depth = h[j] - (nX[j] * px + nY[j] * py + nZ[j] * pz);
        if (depth < least) least = depth;
      }
      return least;
    },
    /**
     * Where the form was last left, along the ray it was asked about, at
     * distance t: the piece of surface, in a way that says whether another
     * form's piece is the same surface (a flat's plane, a rounded edge's
     * axis, a rounded corner's centre), written to `out` from `at` (7
     * numbers: 0, 1 or 2 for the kind, then the plane's nearest point, or a
     * point of the axis and its direction, or the centre). Returns how far
     * inside the piece the exit lies, along the surface (no more than
     * that; 0 for a sharp form).
     */
    spot(t, dx, dy, dz, out, at) {
      const feat = form.last;
      for (let q = 1; q < 7; q++) out[at + q] = 0;
      if (feat < U) {
        out[at] = 0;
        out[at + 1] = top[feat] * nX[feat]; out[at + 2] = top[feat] * nY[feat]; out[at + 3] = top[feat] * nZ[feat];
        return sharp ? 0 : form.room(feat, t, dx, dy, dz);
      }
      if (sharp) return 0;
      if (feat < U + E) {
        const e = feat - U, va = eVa[e];
        // The axis's direction, the same way round whichever form asks.
        const flip = eX[e] < -1e-9 || (Math.abs(eX[e]) <= 1e-9 && (eY[e] < -1e-9 || (Math.abs(eY[e]) <= 1e-9 && eZ[e] < 0))) ? -1 : 1;
        const ca = cX[va] * eX[e] + cY[va] * eY[e] + cZ[va] * eZ[e];
        out[at] = 1;
        out[at + 1] = cX[va] - ca * eX[e]; out[at + 2] = cY[va] - ca * eY[e]; out[at + 3] = cZ[va] - ca * eZ[e];
        out[at + 4] = flip * eX[e]; out[at + 5] = flip * eY[e]; out[at + 6] = flip * eZ[e];
        const rx = t * dx - cX[va], ry = t * dy - cY[va], rz = t * dz - cZ[va];
        const u = rx * eX[e] + ry * eY[e] + rz * eZ[e];
        const vx = (rx - u * eX[e]) / r, vy = (ry - u * eY[e]) / r, vz = (rz - u * eZ[e]) / r;
        // (Round the axis, as far as the nearer of the two flats beside it.)
        const si = -(vx * miX[e] + vy * miY[e] + vz * miZ[e]), sj = -(vx * mjX[e] + vy * mjY[e] + vz * mjZ[e]);
        const turn = Math.min(si, sj);
        return Math.min(u, eLen[e] - u, turn > 0 ? r * Math.asin(Math.min(1, turn)) : 0);
      }
      const v = feat - U - E;
      out[at] = 2;
      out[at + 1] = cX[v]; out[at + 2] = cY[v]; out[at + 3] = cZ[v];
      const vx = (t * dx - cX[v]) / r, vy = (t * dy - cY[v]) / r, vz = (t * dz - cZ[v]) / r;
      const list = vertEdges[v];
      let least = Infinity;
      for (let q = 0; q < list.length; q++) {
        const e = list[q];
        const sn = -(eVa[e] === v ? 1 : -1) * (vx * eX[e] + vy * eY[e] + vz * eZ[e]);
        least = Math.min(least, sn > 0 ? r * Math.asin(Math.min(1, sn)) : 0);
      }
      return least;
    },
    /**
     * The exit through the piece the form was last left by, carried on as
     * it is, with no look at whether the ray does leave through it: for a
     * ray a hair from that one, where `spot` has shown the piece reaches
     * that far. Leaves the normal there as `exit` does, and `last` alone.
     */
    through(dx, dy, dz) {
      const feat = form.last;
      if (feat < U) {
        form.nx = nX[feat]; form.ny = nY[feat]; form.nz = nZ[feat];
        return top[feat] / (nX[feat] * dx + nY[feat] * dy + nZ[feat] * dz);
      }
      if (feat < U + E) {
        const e = feat - U, va = eVa[e];
        const t = cylinderExit(e, dx, dy, dz);
        const rx = t * dx - cX[va], ry = t * dy - cY[va], rz = t * dz - cZ[va];
        const u = rx * eX[e] + ry * eY[e] + rz * eZ[e];
        form.nx = (rx - u * eX[e]) / r; form.ny = (ry - u * eY[e]) / r; form.nz = (rz - u * eZ[e]) / r;
        return t;
      }
      const v = feat - U - E;
      const t = sphereExit(v, dx, dy, dz);
      form.nx = (t * dx - cX[v]) / r; form.ny = (t * dy - cY[v]) / r; form.nz = (t * dz - cZ[v]) / r;
      return t;
    },
  };

  function exitSharp(dx, dy, dz) {
    let best = Infinity, at = 0;
    for (let i = 0; i < U; i++) {
      const nd = nX[i] * dx + nY[i] * dy + nZ[i] * dz;
      if (nd > 1e-12) {
        const t = h[i] / nd;
        if (t < best) {
          best = t;
          at = i;
        }
      }
    }
    form.nx = nX[at]; form.ny = nY[at]; form.nz = nZ[at];
    form.last = at;
    return best;
  }

  /** Flat patch over plane i: valid when the point, moved down by r, is in K. */
  function faceValid(i, x, y, z) {
    const px = x - r * nX[i], py = y - r * nY[i], pz = z - r * nZ[i];
    const list = planeEdges[i];
    let worst = tolLen, next = -1;
    for (let q = 0; q < list.length; q++) {
      const e = list[q];
      const j = ePi[e] === i ? ePj[e] : ePi[e];
      const v = nX[j] * px + nY[j] * py + nZ[j] * pz - h[j];
      if (v > worst) {
        worst = v;
        next = e;
      }
    }
    return next;
  }

  /** Last crossing of the cylinder of radius r about edge e, or −1. */
  function cylinderExit(e, dx, dy, dz) {
    const ax = eX[e], ay = eY[e], az = eZ[e];
    const va = eVa[e];
    const da = dx * ax + dy * ay + dz * az;
    const px = dx - da * ax, py = dy - da * ay, pz = dz - da * az;
    const ca = cX[va] * ax + cY[va] * ay + cZ[va] * az;
    const qx = cX[va] - ca * ax, qy = cY[va] - ca * ay, qz = cZ[va] - ca * az;
    const A = px * px + py * py + pz * pz;
    if (!(A > 1e-18)) return -1;
    const B = px * qx + py * qy + pz * qz;
    const disc = B * B - A * (qx * qx + qy * qy + qz * qz - r * r);
    if (disc < 0) return -1;
    return (B + Math.sqrt(disc)) / A;
  }

  function sphereExit(v, dx, dy, dz) {
    const b = dx * cX[v] + dy * cY[v] + dz * cZ[v];
    const disc = b * b - cc[v] + r * r;
    if (disc < 0) return -1;
    return b + Math.sqrt(disc);
  }

  function exit(dx, dy, dz, hint = 0) {
    const t = walk(dx, dy, dz, hint >= 0 && hint < U + E + V ? hint : U + E);
    if (t >= 0) return t;
    // The hint led nowhere: this ray is far from the last one. The form
    // lies under each of its planes, so start again from the plane the ray
    // would leave first. Its patch, or a piece next to it, is the answer.
    let first = Infinity, at = -1;
    for (let i = 0; i < U; i++) {
      if (!planeEdges[i].length) continue;
      const nd = nX[i] * dx + nY[i] * dy + nZ[i] * dz;
      if (nd > 1e-12 && top[i] < first * nd) {
        first = top[i] / nd;
        at = i;
      }
    }
    if (at >= 0) {
      const t2 = walk(dx, dy, dz, at);
      if (t2 >= 0) return t2;
    }
    return search(dx, dy, dz);
  }

  /** From piece to neighbouring piece until one holds the ray's exit; −1 if the walk leads nowhere. */
  function walk(dx, dy, dz, feat) {
    for (let step = 0; step < 24; step++) {
      if (feat < U) {
        const i = feat;
        // A plane that no longer bounds K has no patch.
        if (!planeEdges[i].length) break;
        const nd = nX[i] * dx + nY[i] * dy + nZ[i] * dz;
        if (!(nd > 1e-12)) break;
        const t = top[i] / nd;
        const next = faceValid(i, t * dx, t * dy, t * dz);
        if (next < 0) {
          form.nx = nX[i]; form.ny = nY[i]; form.nz = nZ[i];
          form.last = feat;
          return t;
        }
        feat = U + next;
      } else if (feat < U + E) {
        const e = feat - U;
        const t = cylinderExit(e, dx, dy, dz);
        if (t < 0) break;
        const va = eVa[e];
        const rx = t * dx - cX[va], ry = t * dy - cY[va], rz = t * dz - cZ[va];
        const u = rx * eX[e] + ry * eY[e] + rz * eZ[e];
        if (u < -tolLen) {
          feat = U + E + va;
          continue;
        }
        if (u > eLen[e] + tolLen) {
          feat = U + E + eVb[e];
          continue;
        }
        const vx = (rx - u * eX[e]) / r, vy = (ry - u * eY[e]) / r, vz = (rz - u * eZ[e]) / r;
        const si = vx * miX[e] + vy * miY[e] + vz * miZ[e];
        const sj = vx * mjX[e] + vy * mjY[e] + vz * mjZ[e];
        if (si > tolDir && si >= sj) {
          feat = ePi[e];
          continue;
        }
        if (sj > tolDir) {
          feat = ePj[e];
          continue;
        }
        form.nx = vx; form.ny = vy; form.nz = vz;
        form.last = feat;
        return t;
      } else {
        const v = feat - U - E;
        const t = sphereExit(v, dx, dy, dz);
        if (t < 0) break;
        const vx = (t * dx - cX[v]) / r, vy = (t * dy - cY[v]) / r, vz = (t * dz - cZ[v]) / r;
        const list = vertEdges[v];
        let worst = tolDir, next = -1;
        for (let q = 0; q < list.length; q++) {
          const e = list[q];
          // Outgoing: the edge's own direction at its a end, reversed at b.
          const s = (eVa[e] === v ? 1 : -1) * (vx * eX[e] + vy * eY[e] + vz * eZ[e]);
          if (s > worst) {
            worst = s;
            next = e;
          }
        }
        if (next < 0) {
          form.nx = vx; form.ny = vy; form.nz = vz;
          form.last = feat;
          return t;
        }
        feat = U + next;
      }
    }
    return -1;
  }

  /** Largest exit over every piece. */
  function search(dx, dy, dz) {
    form.searches++;
    let best = -1, at = -1;
    for (let v = 0; v < V; v++) {
      const t = sphereExit(v, dx, dy, dz);
      if (t > best) {
        best = t;
        at = U + E + v;
      }
    }
    for (let e = 0; e < E; e++) {
      const t = cylinderExit(e, dx, dy, dz);
      if (!(t > best)) continue;
      const va = eVa[e];
      const u = (t * dx - cX[va]) * eX[e] + (t * dy - cY[va]) * eY[e] + (t * dz - cZ[va]) * eZ[e];
      if (u >= 0 && u <= eLen[e]) {
        best = t;
        at = U + e;
      }
    }
    for (let i = 0; i < U; i++) {
      if (!planeEdges[i].length) continue;
      const nd = nX[i] * dx + nY[i] * dy + nZ[i] * dz;
      if (!(nd > 1e-12)) continue;
      const t = top[i] / nd;
      if (t > best && faceValid(i, t * dx, t * dy, t * dz) < 0) {
        best = t;
        at = i;
      }
    }
    if (at < 0) throw new Error("form: a ray from the centre never leaves the form");
    form.last = at;
    if (at < U) {
      form.nx = nX[at]; form.ny = nY[at]; form.nz = nZ[at];
    } else if (at < U + E) {
      const e = at - U, va = eVa[e];
      const rx = best * dx - cX[va], ry = best * dy - cY[va], rz = best * dz - cZ[va];
      const u = rx * eX[e] + ry * eY[e] + rz * eZ[e];
      form.nx = (rx - u * eX[e]) / r; form.ny = (ry - u * eY[e]) / r; form.nz = (rz - u * eZ[e]) / r;
    } else {
      const v = at - U - E;
      form.nx = (best * dx - cX[v]) / r; form.ny = (best * dy - cY[v]) / r; form.nz = (best * dz - cZ[v]) / r;
    }
    return best;
  }

  return form;
}

/**
 * Valley blend width κ per unit of form radius and of tan² of half the
 * angle between the two faces' normals. At 2 the blend reaches as far up
 * each face as a ball of the form's radius resting in the valley would
 * touch it, and bends as tightly at the valley line.
 */
const BLEND = 2;

/** Cap on that tan²: valleys sharper than about 127° blend as if they were that. */
const SHARP_MAX = 4;

/**
 * A cone's window starts this far (rad) outside its spike's own corners.
 * It is checked on its edge and widened by the factor, plus the pad, until
 * the cone holds no weight there, looking along this many directions round
 * the axis besides those toward the spike's corners and edge middles. An
 * edge that passes is looked at again along `WINDOW_SPOKES_FINE`
 * directions: a cone can hold weight on a stretch a degree or two long
 * (beside a shallow valley, between two of the first directions), and the
 * surface steps where a window ends on one.
 */
const WINDOW_PAD = 0.02;
const WINDOW_MARGIN = 1.05;
const WINDOW_SPOKES = 48;
const WINDOW_SPOKES_FINE = 360;

/**
 * A step in the surface where a cone's window ends that counts as none, as
 * a share of the solid's size (under 0.1 mm on a 100 mm shape): for a cone
 * that holds weight on the edge of every window it could have. Past this
 * the form stands only where it would have stood by the looser check the
 * windows had before (`windowsOf` in {@link spikedForms}).
 */
const WINDOW_STEP_MOST = 2e-3;
/**
 * The least step at a corner of a cone's window (where its edge crosses
 * another window's) that has the window fitted again, over the step the
 * window has along its edge, as a share of the solid's size: a micron on a
 * 100 mm shape. (At a twentieth of that, windows widened for steps too
 * small to measure.)
 */
const CORNER_STEP_LEAST = 2e-5;
/**
 * A wider window is taken for a corner only where it leaves at most this
 * share of the step the corner had.
 */
const CORNER_GAIN = 0.5;

/**
 * How far under the body a cone is held away from its spike, as a share of
 * its blend width: just past half, where it drops out of the blend.
 */
const LOWER = 0.525;

/**
 * A valley between two spikes of one cluster has a blend of its own, in a
 * band along the valley ({@link spikedForms}). Each of the two cones holds weight out
 * to where it lies half the blend's width under the body. Its width is
 * whole to this many times that far from the valley line (`FILL_WHOLE`),
 * and none from `FILL_OUT` times that far on.
 */
const FILL_WHOLE = 1.1;
const FILL_OUT = 1.4;

/**
 * Such a blend is off round both ends of its valley. Where those two
 * stretches leave less of the valley than this share between them, the
 * blend is narrower. From each it fades in over this many blend widths
 * (`FILL_FADE`), or over half of what is left: a fill that came in at once
 * would stand across the valley like a dam.
 */
const FILL_ALONG = 0.9;
const FILL_FADE = 4;

/** How far past the strip a ridge's rounding takes from a face the blend of a valley on that face stays off (a factor). */
const FILL_PAST_ROUNDING = 1.1;

/**
 * A spike's blend is as wide as its shallowest valley allows. For a spike
 * of a cluster, not counting a valley that would allow this share of what
 * its sharpest does, or less ({@link spikedForms}).
 */
const FLAT_SHARE = 0.1;

/**
 * A valley whose two faces are this near to one plane (tan² of half the
 * angle between their normals: about a degree) joins its spikes as a ridge
 * does. A blend across it would never end: each cone, carried on, lies
 * within the blend's reach of the other's face all the way over it.
 */
const LEVEL_SHARP = 1e-4;

/**
 * Round a small spike that the radius has swallowed, the body's planes lie
 * this share of the spike's blend width under its valley lines. (On the
 * lines they meet in a peak over the spike, higher than the faces of the
 * spikes round it carried on under it, and the peak shows as a bump.)
 */
const VALLEY_UNDER = 0.3;

/**
 * A plane that holds a cluster's cone down may lower the cone near the
 * base corners only: not along the upper part of the spike, this share of
 * the way from its axis to each corner and to the middle of each base edge
 * ({@link spikedForms}).
 */
const CORE = 0.5;

/**
 * Where the cones of a cluster roll among themselves ({@link rollOver}), a
 * cone's direction is read this far either side of a ray, as a share of
 * the ball's radius.
 *
 * Where one cone bends away under another that it lay on, its direction
 * begins to turn this far before it drops, and the two read as crossing at
 * a small angle: where two such cones are rolled (they cross somewhere
 * else) the surface rises over them by up to 1/64 of the span squared,
 * times the fillet's `roll` (under half a micrometre for a ball of 10 mm).
 */
const ROLL_SPAN = 0.05;

/**
 * A spiked solid read as its spikes: a convex base with a pyramid standing
 * on every face (`spikeSkeleton`).
 *
 * @param {{ positions: Float64Array, faces: number[][], apexStart?: number }} skeleton
 * @param {{ normal: number[], origin: number[], inradius: number }[]} frames
 * @returns {null | {
 *   spikes: { apex: number, faces: number[], edges: number[], axis: number[], slope: number,
 *     points: number[][], near: Set<number>,
 *     rims: { edge: number, top: number, lean: number }[],
 *     others: { face: number, spike: number, edge: number, shared: number, crosses: boolean, top: number, lean: number }[] }[],
 *   edges: { a: number, b: number, faces: number[], spikes: number[], valley: boolean, n: number[], d: number, sharp: number }[],
 *   points: Float64Array,
 * }} null when the skeleton has no record of its apexes or any pyramid
 *   points inward (a dimple).
 *
 *   Per base edge: the two faces that meet there, whether they meet in a
 *   valley, the plane through the edge that halves the valley (n, d) and
 *   tan² of half the angle between the faces' normals.
 *
 *   Per spike: its axis, the least its faces lean from it (`slope`, the
 *   sine of the tip's half-angle), its apex and corners (`points`), the
 *   spikes it shares a corner with (`near`), and what {@link spikedForms}
 *   needs to decide which planes bound this spike's cone. For every base
 *   edge of a neighbour that is not the spike's own (`rims`) and every
 *   neighbour's face (`others`): the room between the plane and this apex
 *   (`top`) and the
 *   plane normal's share along the axis (`lean`). For a face also the base
 *   edge it stands on, the base edge the two spikes share (−1 for none)
 *   and whether the cone rises through the face (`crosses`).
 */
export function spikeParts(skeleton, frames) {
  const first = skeleton.apexStart;
  if (!(first > 0)) return null;
  const { faces, positions } = skeleton;
  let size = 0;
  for (const fr of frames) size = Math.max(size, Math.hypot(...fr.origin));
  const tol = 1e-9 * (size || 1);
  const at = (v) => [positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]];
  /** Height of point p over face fi's plane (negative inside the solid's side). */
  const over = (fi, p) => dot(frames[fi].normal, p) - frames[fi].inradius;
  /** True when faces p and q, sharing an edge, meet in a valley. */
  const valleyAt = (p, q) => {
    const n = frames[p].normal, o = frames[p].origin, c = frames[q].origin;
    return n[0] * (c[0] - o[0]) + n[1] * (c[1] - o[1]) + n[2] * (c[2] - o[2]) > tol;
  };
  const spikeAt = new Map(), edgeAt = new Map(), ridgeAt = new Map();
  const spikes = [], edges = [];
  for (let fi = 0; fi < faces.length; fi++) {
    const ring = faces[fi];
    if (ring.length !== 3) return null;
    const tops = ring.filter((v) => v >= first);
    if (tops.length !== 1) return null;
    const apex = tops[0];
    const [a, b] = ring.filter((v) => v < first);
    let si = spikeAt.get(apex);
    if (si === undefined) {
      si = spikes.length;
      spikeAt.set(apex, si);
      spikes.push({
        apex, faces: [], edges: [], corners: [], axis: [0, 0, 1], slope: 1,
        points: [], near: new Set(), rims: [], others: [],
      });
    }
    spikes[si].faces.push(fi);
    const key = a < b ? a * 0x100000 + b : b * 0x100000 + a;
    let ei = edgeAt.get(key);
    if (ei === undefined) {
      ei = edges.length;
      edgeAt.set(key, ei);
      edges.push({ a, b, faces: [], spikes: [], valley: false, n: [0, 0, 1], d: 0, sharp: 0 });
    }
    edges[ei].faces.push(fi);
    edges[ei].spikes.push(si);
    spikes[si].edges.push(ei);
    // A pyramid that points outward has ridges, not valleys, up to its apex.
    for (const v of [a, b]) {
      if (!spikes[si].corners.includes(v)) spikes[si].corners.push(v);
      const rk = apex * 0x100000 + v;
      const other = ridgeAt.get(rk);
      if (other === undefined) ridgeAt.set(rk, fi);
      else if (valleyAt(other, fi)) return null;
    }
  }
  for (const e of edges) {
    if (e.faces.length !== 2 || e.spikes[0] === e.spikes[1]) return null;
    const [p, q] = e.faces;
    const np = frames[p].normal, nq = frames[q].normal;
    if (!(frames[p].inradius > tol) || !(frames[q].inradius > tol)) return null;
    e.valley = valleyAt(p, q);
    if (!e.valley) continue;
    const mx = np[0] + nq[0], my = np[1] + nq[1], mz = np[2] + nq[2];
    const ml = Math.hypot(mx, my, mz);
    if (!(ml > 1e-6)) return null;
    e.n = [mx / ml, my / ml, mz / ml];
    e.d = e.n[0] * positions[e.a * 3] + e.n[1] * positions[e.a * 3 + 1] + e.n[2] * positions[e.a * 3 + 2];
    if (!(e.d > tol)) return null;
    const cosn = dot(np, nq);
    e.sharp = Math.min(SHARP_MAX, Math.max(0, (1 - cosn) / Math.max(1e-9, 1 + cosn)));
  }
  /** @type {Map<number, number[]>} */
  const cornerSpikes = new Map();
  spikes.forEach((s, si) => {
    for (const v of s.corners) {
      const list = cornerSpikes.get(v) ?? [];
      list.push(si);
      cornerSpikes.set(v, list);
    }
  });
  for (let si = 0; si < spikes.length; si++) {
    const s = spikes[si];
    const ap = at(s.apex), al = Math.hypot(...ap);
    if (!(al > tol)) return null;
    s.axis = [ap[0] / al, ap[1] / al, ap[2] / al];
    s.points = [ap, ...s.corners.map(at)];
    s.slope = Infinity;
    for (const fi of s.faces) s.slope = Math.min(s.slope, dot(frames[fi].normal, s.axis));
    if (!(s.slope > 1e-6)) return null;
    for (const v of s.corners) for (const ni of cornerSpikes.get(v)) s.near.add(ni);
    s.near.delete(si);
  }
  /** The base edge each face stands on. */
  const edgeOfFace = new Int32Array(faces.length);
  edges.forEach((e, ei) => {
    for (const f of e.faces) edgeOfFace[f] = ei;
  });
  for (let si = 0; si < spikes.length; si++) {
    const s = spikes[si];
    const ap = s.points[0];
    const seenEdge = new Set(s.edges);
    for (const gi of s.near) {
      for (const ei of spikes[gi].edges) {
        const e = edges[ei];
        if (seenEdge.has(ei)) continue;
        seenEdge.add(ei);
        if (e.valley) s.rims.push({ edge: ei, top: e.d - dot(e.n, ap), lean: dot(e.n, s.axis) });
      }
    }
    for (const gi of s.near) {
      for (const q of spikes[gi].faces) {
        const shared = s.edges.find((ei) => edges[ei].faces.includes(q));
        // Does this spike's cone rise through face q? Sampled a little
        // inside the face: its corners can lie on the cone's own faces.
        let crosses = false;
        if (shared === undefined) {
          const ring = faces[q].map(at);
          const mid = [
            (ring[0][0] + ring[1][0] + ring[2][0]) / 3,
            (ring[0][1] + ring[1][1] + ring[2][1]) / 3,
            (ring[0][2] + ring[1][2] + ring[2][2]) / 3,
          ];
          const samples = [mid];
          for (let k = 0; k < 3; k++) {
            const a = ring[k], b = ring[(k + 1) % 3];
            for (const p of [a, [0.5 * (a[0] + b[0]), 0.5 * (a[1] + b[1]), 0.5 * (a[2] + b[2])]]) {
              samples.push([
                p[0] + 0.02 * (mid[0] - p[0]), p[1] + 0.02 * (mid[1] - p[1]), p[2] + 0.02 * (mid[2] - p[2]),
              ]);
            }
          }
          crosses = samples.some((p) => s.faces.every((f) => over(f, p) < -tol));
        }
        s.others.push({
          face: q, spike: gi, edge: edgeOfFace[q], shared: shared ?? -1, crosses,
          top: -over(q, ap), lean: dot(frames[q].normal, s.axis),
        });
      }
    }
  }
  return { spikes, edges, points: positions };
}

/**
 * Where the surfaces of two inset bodies cross: the stretches of line
 * along which a face of one meets a face of the other, each on the
 * surface of both. Across such a line one body stands over the other on
 * one side and under it on the other. Two bodies that only lie on one
 * another (on planes they share) and bend apart cross nowhere, and neither
 * do their rounded forms: where one body holds the other, so does its
 * form.
 *
 * Per stretch: its two ends, how far the line moves per unit of ball
 * radius when both bodies are rounded (the two faces move out, and their
 * line with them), and how far the two faces' normals are apart, squared
 * (`turn`).
 *
 * @param {ReturnType<typeof insetBody>} A
 * @param {ReturnType<typeof insetBody>} B
 * @param {number} far  planes this far out or further close a body off, and are no part of its surface
 * @returns {{ a: number[], b: number[], out: number[], turn: number }[]}
 */
function crossLines(A, B, far) {
  const size = Math.max(A.size, B.size), tol = 1e-7 * size;
  /** The faces of P that are no plane of Q's. */
  const own = (P, Q) => {
    const list = [];
    for (let i = 0; i < P.U; i++) {
      if (!P.planeEdges[i].length || P.planes[i].d >= far) continue;
      let shared = false;
      for (let j = 0; j < Q.U && !shared; j++) {
        if (P.nX[i] * Q.nX[j] + P.nY[i] * Q.nY[j] + P.nZ[i] * Q.nZ[j] > 1 - 1e-12 && Math.abs(P.h[i] - Q.h[j]) < tol) shared = true;
      }
      if (!shared) list.push(i);
    }
    return list;
  };
  const facesA = own(A, B), facesB = own(B, A);
  const lines = [];
  for (const i of facesA) {
    for (const j of facesB) {
      // The line the two planes meet in: through x, along u.
      const ux = A.nY[i] * B.nZ[j] - A.nZ[i] * B.nY[j], uy = A.nZ[i] * B.nX[j] - A.nX[i] * B.nZ[j], uz = A.nX[i] * B.nY[j] - A.nY[i] * B.nX[j];
      const uu = ux * ux + uy * uy + uz * uz;
      if (!(uu > 1e-12)) continue;
      // x = (hᵢ (nⱼ × u) + hⱼ (u × nᵢ)) / |u|²
      const ax = B.nY[j] * uz - B.nZ[j] * uy, ay = B.nZ[j] * ux - B.nX[j] * uz, az = B.nX[j] * uy - B.nY[j] * ux;
      const bx = uy * A.nZ[i] - uz * A.nY[i], by = uz * A.nX[i] - ux * A.nZ[i], bz = ux * A.nY[i] - uy * A.nX[i];
      const x = (A.h[i] * ax + B.h[j] * bx) / uu, y = (A.h[i] * ay + B.h[j] * by) / uu, z = (A.h[i] * az + B.h[j] * bz) / uu;
      // The stretch of it inside both bodies.
      let t0 = -Infinity, t1 = Infinity;
      for (const [P, skip] of [[A, i], [B, j]]) {
        for (let k = 0; k < P.U && t0 < t1; k++) {
          if (k === skip) continue;
          const at = P.h[k] + tol - (P.nX[k] * x + P.nY[k] * y + P.nZ[k] * z);
          const rate = P.nX[k] * ux + P.nY[k] * uy + P.nZ[k] * uz;
          if (Math.abs(rate) < 1e-12) {
            if (at < 0) t1 = -Infinity;
          } else if (rate > 0) t1 = Math.min(t1, at / rate);
          else t0 = Math.max(t0, at / rate);
        }
      }
      if (!(t1 - t0 > 1e-6 * size / Math.sqrt(uu)) || !Number.isFinite(t0) || !Number.isFinite(t1)) continue;
      const k = 1 / (1 + A.nX[i] * B.nX[j] + A.nY[i] * B.nY[j] + A.nZ[i] * B.nZ[j]);
      lines.push({
        a: [x + t0 * ux, y + t0 * uy, z + t0 * uz], b: [x + t1 * ux, y + t1 * uy, z + t1 * uz],
        out: [k * (A.nX[i] + B.nX[j]), k * (A.nY[i] + B.nY[j]), k * (A.nZ[i] + B.nZ[j])],
        turn: (A.nX[i] - B.nX[j]) ** 2 + (A.nY[i] - B.nY[j]) ** 2 + (A.nZ[i] - B.nZ[j]) ** 2,
      });
    }
  }
  return lines;
}

/**
 * A form's direction across a short span about a ray: the unit normal of
 * the surface through its exits `h` (an angle) either side of the ray,
 * along two directions square to the ray and to each other. Where the form
 * is flat across the span that is its normal at the ray. Where the form's
 * own normal turns a corner (a flat meets a rounded strip), this one turns
 * through it smoothly: it changes across rays as evenly as the form's
 * surface does, one order smoother than its normal.
 *
 * The two directions turn smoothly with the ray everywhere but along
 * `axis` and opposite it.
 *
 * The form must have been asked along this very ray last. With `inside`,
 * the caller has shown that the span stays on the piece of surface the ray
 * leaves by (`spot` of {@link ballForm}).
 *
 * Written to `out` from `at`: the normal (3 numbers), the slope ∇ln ρ it
 * stands for (3), the two directions (3 each), how the slope along each
 * changes across rays (3 each), and the length of the ray less the slope.
 *
 * @param {ReturnType<typeof ballForm>} f
 * @param {ArrayLike<number>} axis
 * @param {number} h
 * @param {Float64Array} out
 * @param {number} at
 * @param {boolean} inside
 */
function spanNormal(f, axis, h, dx, dy, dz, out, at, inside) {
  let ux = axis[1] * dz - axis[2] * dy, uy = axis[2] * dx - axis[0] * dz, uz = axis[0] * dy - axis[1] * dx;
  let ul = Math.hypot(ux, uy, uz);
  if (!(ul > 1e-6)) {
    // (On the axis: any two.)
    if (Math.abs(dx) < 0.7) {
      ux = 0; uy = dz; uz = -dy;
    } else {
      ux = -dz; uy = 0; uz = dx;
    }
    ul = Math.hypot(ux, uy, uz);
  }
  ux /= ul; uy /= ul; uz /= ul;
  const vx = dy * uz - dz * uy, vy = dz * ux - dx * uz, vz = dx * uy - dy * ux;
  const k = 1 / Math.sqrt(1 + h * h), span = 2 * Math.atan(h);
  const last = f.last;
  let gu = 0, gv = 0;
  for (let q = 12; q < 18; q++) out[at + q] = 0;
  for (let q = 0; q < 4; q++) {
    const sign = q & 1 ? -1 : 1, along = q < 2;
    const ex = along ? ux : vx, ey = along ? uy : vy, ez = along ? uz : vz;
    const qx = (dx + sign * h * ex) * k, qy = (dy + sign * h * ey) * k, qz = (dz + sign * h * ez) * k;
    // (Where the span stays on the piece the ray leaves by, that piece
    // carried on is the form: no search for the piece.)
    const a = inside ? f.through(qx, qy, qz) : f.exit(qx, qy, qz, f.last);
    // The form's own slope at this ray, from its normal there.
    const nd = f.nx * qx + f.ny * qy + f.nz * qz;
    const to = at + (along ? 12 : 15), w = sign / span;
    out[to] += w * (qx - f.nx / nd); out[to + 1] += w * (qy - f.ny / nd); out[to + 2] += w * (qz - f.nz / nd);
    if (along) gu += w * Math.log(a);
    else gv += w * Math.log(a);
  }
  f.last = last;
  const gx = gu * ux + gv * vx, gy = gu * uy + gv * vy, gz = gu * uz + gv * vz;
  const wx = dx - gx, wy = dy - gy, wz = dz - gz, wl = Math.hypot(wx, wy, wz);
  out[at] = wx / wl; out[at + 1] = wy / wl; out[at + 2] = wz / wl;
  out[at + 3] = gx; out[at + 4] = gy; out[at + 5] = gz;
  out[at + 6] = ux; out[at + 7] = uy; out[at + 8] = uz;
  out[at + 9] = vx; out[at + 10] = vy; out[at + 11] = vz;
  out[at + 18] = wl;
}
/** Numbers {@link spanNormal} writes. */
const SPAN_SIZE = 19;

const rollBasis = new Int32Array(4), rollMu = new Float64Array(4), rollM = new Float64Array(12), rollG = new Float64Array(3);
/**
 * Forms `list[0 … count)` as one surface along a ray, as a ball rolled
 * over them all would leave them, to first order. With exits aᵢ (`val`),
 * unit directions nᵢ (the first three numbers of each form's
 * {@link spanNormal}, in `sp`) and widths rᵢ (`wide`) it is
 *
 *   min over p of  max over i of  aᵢ + rᵢ · |nᵢ − p|²
 *
 * the lowest point of the upper envelope of one bowl per form, each with
 * its foot at the form's own direction. Forms that lie on one another have
 * one bowl between them, and the result is their surface. Two of one width
 * r that cross at an angle θ have a fillet between them 4r · sin²(θ/2)
 * wide, whatever way the ray looks at them. A form holds weight only where
 * its bowl reaches the lowest point: nowhere it lies 4r under another.
 *
 * A form with no width has a level bowl: it is the surface where it
 * stands over the lowest point the others have, and holds no weight
 * anywhere else. (Its fillets with the others narrow to nothing as its
 * width does.)
 *
 * Writes each form's weight to `lam` and p to `at` (3 numbers), and
 * returns the exit.
 */
function rollOver(list, count, val, sp, wide, lam, at) {
  let top = -1, flat = -1, widest = 0;
  for (let q = 0; q < count; q++) {
    const i = list[q];
    lam[i] = 0;
    widest = Math.max(widest, wide[i]);
  }
  const none = 1e-9 * widest;
  for (let q = 0; q < count; q++) {
    const i = list[q];
    if (wide[i] > none) {
      if (top < 0 || val[i] > val[top]) top = i;
    } else if (flat < 0 || val[i] > val[flat]) flat = i;
  }
  let px = 0, py = 0, pz = 0, out = -Infinity, size = 0;
  if (top >= 0) {
    const eps = 1e-12 * (1 + Math.abs(val[top]));
    /** The bowl of form i at p. */
    const bowl = (i) => {
      const o = i * SPAN_SIZE;
      return val[i] + wide[i] * ((sp[o] - px) ** 2 + (sp[o + 1] - py) ** 2 + (sp[o + 2] - pz) ** 2);
    };
    const place = (k) => {
      px = 0; py = 0; pz = 0;
      for (let m = 0; m < k; m++) {
        const om = rollBasis[m] * SPAN_SIZE;
        px += rollMu[m] * sp[om]; py += rollMu[m] * sp[om + 1]; pz += rollMu[m] * sp[om + 2];
      }
    };
    /**
     * The point among the feet of the first k forms of `rollBasis` where
     * their bowls stand level, as shares μ of the feet: true when every
     * share is positive and no other form's bowl stands over that level
     * there. (The weights are the shares, each over its form's width.)
     */
    const stands = (k) => {
      if (k === 1) rollMu[0] = 1;
      else if (k === 2) {
        // Along the line from foot i to foot j, at t: aᵢ + rᵢt²D = aⱼ + rⱼ(1 − t)²D.
        const i = rollBasis[0], j = rollBasis[1], oi = i * SPAN_SIZE, oj = j * SPAN_SIZE;
        const D = (sp[oi] - sp[oj]) ** 2 + (sp[oi + 1] - sp[oj + 1]) ** 2 + (sp[oi + 2] - sp[oj + 2]) ** 2;
        const A = (wide[i] - wide[j]) * D, B = wide[j] * D, C = val[i] - val[j] - wide[j] * D;
        if (!(C < 0) || !(val[i] + wide[i] * D > val[j])) return false;
        const disc = B * B - A * C;
        if (!(disc >= 0)) return false;
        const t = -C / (B + Math.sqrt(disc));
        if (!(t > 0 && t < 1)) return false;
        rollMu[0] = 1 - t;
        rollMu[1] = t;
      } else {
        // Newton on the shares of all but the last foot, from equal shares:
        // Gⱼ = bowl₀ − bowlⱼ = 0 for each other j. (One step where the
        // widths are all one: G is linear then.)
        const w = k - 1, last = rollBasis[w] * SPAN_SIZE;
        for (let m = 0; m < k; m++) rollMu[m] = 1 / k;
        let scale = 0;
        for (let m = 0; m < k; m++) scale = Math.max(scale, Math.abs(val[rollBasis[m]]), 4 * wide[rollBasis[m]]);
        let ok = false;
        for (let iter = 0; iter < 30 && !ok; iter++) {
          place(k);
          const o0 = rollBasis[0] * SPAN_SIZE, r0 = wide[rollBasis[0]];
          const f0 = bowl(rollBasis[0]);
          let worst = 0;
          for (let j = 1; j < k; j++) {
            const oj = rollBasis[j] * SPAN_SIZE, rj = wide[rollBasis[j]];
            rollG[j - 1] = f0 - bowl(rollBasis[j]);
            worst = Math.max(worst, Math.abs(rollG[j - 1]));
            // ∂Gⱼ/∂p = 2r₀(p − n₀) − 2rⱼ(p − nⱼ), and ∂p/∂μₘ = nₘ − n(last).
            const ex = 2 * (r0 * (px - sp[o0]) - rj * (px - sp[oj]));
            const ey = 2 * (r0 * (py - sp[o0 + 1]) - rj * (py - sp[oj + 1]));
            const ez = 2 * (r0 * (pz - sp[o0 + 2]) - rj * (pz - sp[oj + 2]));
            for (let m = 0; m < w; m++) {
              const om = rollBasis[m] * SPAN_SIZE;
              rollM[(j - 1) * 4 + m] = ex * (sp[om] - sp[last]) + ey * (sp[om + 1] - sp[last + 1]) + ez * (sp[om + 2] - sp[last + 2]);
            }
            rollM[(j - 1) * 4 + 3] = -rollG[j - 1];
          }
          if (worst <= 1e-13 * scale) {
            ok = true;
            break;
          }
          // Gauss, with pivots, on w rows of [M | −G] (the right side in column 3).
          for (let col = 0; col < w; col++) {
            let best = col;
            for (let r = col + 1; r < w; r++) if (Math.abs(rollM[r * 4 + col]) > Math.abs(rollM[best * 4 + col])) best = r;
            if (!(Math.abs(rollM[best * 4 + col]) > 1e-14 * scale)) return false;
            if (best !== col) {
              for (let m = 0; m < 4; m++) {
                const t = rollM[col * 4 + m];
                rollM[col * 4 + m] = rollM[best * 4 + m];
                rollM[best * 4 + m] = t;
              }
            }
            for (let r = 0; r < w; r++) {
              if (r === col) continue;
              const f = rollM[r * 4 + col] / rollM[col * 4 + col];
              if (f !== 0) for (let m = 0; m < 4; m++) rollM[r * 4 + m] -= f * rollM[col * 4 + m];
            }
          }
          let sum = 0;
          for (let m = 0; m < w; m++) {
            rollMu[m] += rollM[m * 4 + 3] / rollM[m * 4 + m];
            sum += rollMu[m];
          }
          rollMu[w] = 1 - sum;
        }
        if (!ok) return false;
        for (let m = 0; m < k; m++) if (!(rollMu[m] > 0)) return false;
      }
      place(k);
      const v = bowl(rollBasis[0]);
      for (let q = 0; q < count; q++) {
        const x = list[q];
        if (!(wide[x] > none)) continue;
        let inBasis = false;
        for (let m = 0; m < k; m++) if (rollBasis[m] === x) inBasis = true;
        if (!inBasis && bowl(x) > v + eps) return false;
      }
      out = v;
      size = k;
      return true;
    };
    // The fewest forms whose bowls hold the lowest point: one, two, three
    // or four of them.
    rollBasis[0] = top;
    let found = stands(1);
    for (let a = 0; a < count && !found; a++) {
      if (!(wide[list[a]] > none)) continue;
      for (let b = a + 1; b < count && !found; b++) {
        if (!(wide[list[b]] > none)) continue;
        rollBasis[0] = list[a]; rollBasis[1] = list[b];
        found = stands(2);
      }
    }
    for (let a = 0; a < count && !found; a++) {
      if (!(wide[list[a]] > none)) continue;
      for (let b = a + 1; b < count && !found; b++) {
        if (!(wide[list[b]] > none)) continue;
        for (let c = b + 1; c < count && !found; c++) {
          if (!(wide[list[c]] > none)) continue;
          rollBasis[0] = list[a]; rollBasis[1] = list[b]; rollBasis[2] = list[c];
          found = stands(3);
        }
      }
    }
    for (let a = 0; a < count && !found; a++) {
      if (!(wide[list[a]] > none)) continue;
      for (let b = a + 1; b < count && !found; b++) {
        if (!(wide[list[b]] > none)) continue;
        for (let c = b + 1; c < count && !found; c++) {
          if (!(wide[list[c]] > none)) continue;
          for (let e = c + 1; e < count && !found; e++) {
            if (!(wide[list[e]] > none)) continue;
            rollBasis[0] = list[a]; rollBasis[1] = list[b]; rollBasis[2] = list[c]; rollBasis[3] = list[e];
            found = stands(4);
          }
        }
      }
    }
    if (!found) {
      // (Rounding left none standing: the highest form.)
      rollBasis[0] = top;
      rollMu[0] = 1;
      place(1);
      out = val[top];
      size = 1;
    }
    // Weights from shares: λᵢrᵢ runs as μᵢ.
    let sum = 0;
    for (let m = 0; m < size; m++) sum += rollMu[m] / wide[rollBasis[m]];
    for (let m = 0; m < size; m++) lam[rollBasis[m]] = rollMu[m] / wide[rollBasis[m]] / sum;
  }
  if (flat >= 0 && val[flat] > out) {
    for (let q = 0; q < count; q++) lam[list[q]] = 0;
    lam[flat] = 1;
    out = val[flat];
    if (top < 0) {
      const o = flat * SPAN_SIZE;
      px = sp[o]; py = sp[o + 1]; pz = sp[o + 2];
    }
  }
  at[0] = px; at[1] = py; at[2] = pz;
  return out;
}

/**
 * Several forms as one: the largest exit along each ray, with the creases
 * where they cross blended away.
 *
 * The first form is the body; each of the others has a blend width κ and
 * is asked only about rays inside its window. Along a ray with exits aᵢ
 * the result is
 *
 *   max over weights λ (λᵢ ≥ 0, Σλᵢ = 1) of  Σ λᵢaᵢ + Σ ½κᵢ λᵢ(1 − λᵢ)
 *
 * Where one form stands clear of the others (by half its own κ plus half
 * theirs) the result is that form exactly. Where two cross it is a smooth
 * fillet ¼·(mean κ) deep at the crossing. The body has κ = 0: it takes
 * whatever weight the others leave and adds no fillet of its own. Every
 * form here is smooth, and so is the result.
 *
 * Most cones whose window holds a ray hold no weight along it. Such a cone
 * is not asked where one of its own planes already shows it lies too low,
 * which leaves the result as it is and saves most of the work on a solid
 * with many spikes.
 *
 * With a `field` the blend widths are not fixed: before the parts are asked
 * about a ray it is told the ray (`at`), then gives each part's width there
 * (`kappa`), and afterwards how those widths change across rays (`slope`,
 * which adds a weight times the width's gradient on the unit sphere), so
 * the normal of the result stays true where a width fades in or out.
 * A part with no width along a ray may then stand apart (`apart`): it is no
 * floor under the others, which blend as if it were not there, and is the
 * surface only where it stands above that blend. (As a floor, a part that
 * lies level with another's face, or a little under it, takes weight from
 * it and lifts the face by up to an eighth of the other's width.)
 *
 * @param {ReturnType<typeof ballForm> | null} body
 * @param {{ form: ReturnType<typeof ballForm>, kappa: number, axis: number[], cosWindow: number, rim?: number }[]} cones
 *   `rim`: how far in from its window's edge a cone's fillets with the
 *   others of its cluster narrow to nothing (an angle; with `roll`)
 * @param {number} radius  ball radius of the parts (0: sharp)
 * With `clusters`, cones are grouped: the cones of one cluster are one part
 * of the blend. Along a ray they are first made one among themselves, each
 * with the width `inner` gives it there. With no width that is the highest
 * of them: cones of one cluster lie on one another over the ridges their
 * spikes share, and are the surface once there, not twice. Where two have
 * a width they blend as above (a valley inside the cluster). The result
 * then blends with the body and the other parts, with the cluster's own
 * width (every cone of a cluster carries the same `kappa`).
 *
 * With `roll`, cones of a cluster that cross (`crossing`) are made one as
 * a ball rolled over them would leave them, to first order
 * ({@link rollOver}): they have a fillet between them, as wide as the angle
 * they cross at allows. Two that cross nowhere lie on one another and bend
 * apart, and the higher is their surface, as before. (`inner` is not used
 * then: a valley inside the cluster is one such crossing.)
 *
 * @param {null | {
 *   at: (dx: number, dy: number, dz: number) => void,
 *   kappa: (cone: number) => number,
 *   apart: (cone: number) => boolean,
 *   slope: (cone: number, weight: number, sum: Float64Array) => void,
 *   near?: () => Int32Array,
 * }} [field]  `apart` is asked of a cone with no width along the ray;
 *   `near`, if given, names the cones whose window can hold the ray
 * @param {null | {
 *   of: ArrayLike<number>,
 *   inner: null | {
 *     at: (dx: number, dy: number, dz: number) => void,
 *     width: (cone: number) => number,
 *     slope: (cone: number, weight: number, sum: Float64Array) => void,
 *   },
 *   innerMost: ArrayLike<number>,
 *   roll?: number,
 *   span?: number,
 *   crossing?: Set<number>,
 *   crosses?: Uint8Array,
 * }} [clusters]  `of`: the cluster each cone belongs to (itself, for a cone
 *   on its own); `innerMost`: the widest width `inner` can give a cone of
 *   that cluster; `roll`: a quarter of the fillet's width between two cones
 *   of a cluster that cross at a right angle (0: none); `span`: how far
 *   either side of a ray a cone's direction is read for it (an angle);
 *   `crossing`: the pairs of cones that cross (cone a < cone b, as
 *   a · cones + b); `crosses`: per cone, 1 when it is in such a pair. Not
 *   with `field`.
 */
export function blendedForm(body, cones, radius, field = null, clusters = null) {
  const N = cones.length + 1;
  const val = new Float64Array(N), kap = new Float64Array(N), lam = new Float64Array(N);
  const nX = new Float64Array(N), nY = new Float64Array(N), nZ = new Float64Array(N);
  const order = new Int32Array(N);
  /** Per cone: a plane of its own form that last showed it holds no weight (−1: none yet). */
  const rule = new Int32Array(cones.length).fill(-1);
  /** The cone on top along the last ray (−1: the body, or none). */
  let lead = -1;
  /** Which cone each asked form is (−1: the body), and whether it stands apart along the ray (a field's `apart`). */
  const which = new Int32Array(N), off = new Uint8Array(N);
  // Windows, flat: every ray is tested against them.
  const M = cones.length;
  const aX = new Float64Array(M), aY = new Float64Array(M), aZ = new Float64Array(M);
  const cosW = new Float64Array(M), half = new Float64Array(M);
  const parts = cones.map((c) => c.form);
  for (let c = 0; c < M; c++) {
    [aX[c], aY[c], aZ[c]] = cones[c].axis;
    cosW[c] = cones[c].cosWindow;
    half[c] = 0.5 * cones[c].kappa;
  }
  /**
   * Per cone a, the cones whose window can hold a ray that a's window
   * holds, nearest first (a itself leads). A ray at angle θ from a's axis
   * can lie in b's window only if that window comes within θ of a's axis;
   * `near` is the cosine of how close it comes (2 where it covers the axis),
   * so a ray with cos θ above a cone's `near` is past it and all that follow.
   */
  const everyCone = Int32Array.from({ length: M }, (_, c) => c);
  const angle = (c) => Math.acos(Math.max(-1, Math.min(1, c)));
  const beside = cones.map((_, a) => {
    const wa = angle(cosW[a]);
    const list = [];
    for (let b = 0; b < M; b++) {
      const gap = b === a ? -Infinity : angle(aX[a] * aX[b] + aY[a] * aY[b] + aZ[a] * aZ[b]) - angle(cosW[b]);
      if (gap > wa + 1e-9) continue;
      list.push({ b, gap, near: gap <= 1e-9 ? 2 : Math.cos(gap - 1e-9) });
    }
    list.sort((p, q) => p.gap - q.gap);
    return { ids: Int32Array.from(list, (o) => o.b), near: Float64Array.from(list, (o) => o.near) };
  });
  /** A cone whose window held the last ray (−1: none yet). */
  let anchor = -1;
  /** Σ weight · ∇κ over the blended parts (a field's widths only). */
  const drift = new Float64Array(3);
  // Clusters. Per asked form: its width inside its cluster, its weight
  // there, and the part it went into. Per part: exit, width and weight.
  const inn = new Float64Array(N), lamIn = new Float64Array(N);
  const partOf = new Int32Array(N), taken = new Uint8Array(N), members = new Int32Array(N);
  const pVal = new Float64Array(N), pKap = new Float64Array(N), pLam = new Float64Array(N);
  // A cluster's cones rolled among themselves. Per asked form: what
  // `spanNormal` gives for it, and how its share of the fillet changes
  // across rays (as a slope of the result).
  const roll = clusters?.roll ?? 0, rollSpan = clusters?.span ?? 0;
  const crossing = clusters?.crossing ?? new Set(), crosses = clusters?.crosses ?? new Uint8Array(M);
  const sp = new Float64Array(roll > 0 ? N * SPAN_SIZE : 0);
  const tX = new Float64Array(N), tY = new Float64Array(N), tZ = new Float64Array(N);
  const rollAt = new Float64Array(3);
  // Per asked form: its width, and how fast that grows toward its cone's axis.
  const wide = new Float64Array(N), fade = new Float64Array(N);
  // Per asked form: how far the span reaches along its surface, how far
  // inside its piece of surface its exit lies, and which piece that is.
  const reach = new Float64Array(N), room = new Float64Array(N), spots = new Float64Array(N * 7), slack = new Float64Array(N);
  const rollList = new Int32Array(N), rollKeep = new Int32Array(N), rollSet = new Int32Array(N);
  const lamTmp = new Float64Array(N);
  const bestWho = new Int32Array(N), bestLam = new Float64Array(N), bestAt = new Float64Array(3);
  // The cones within reach along a ray (`live` of them, in `rollList`):
  // which cross which (a square of flags), the cones of the set being
  // tried and of the best so far (flags), and room for {@link wholeSets}.
  let live = 0, link = new Uint8Array(64), work = new Int32Array(36);
  const pick = new Uint8Array(N), bestPick = new Uint8Array(N);
  let best = 0, bestCount = 0;
  // (What is read once per cone and ray: when it was last read.)
  const readAt = new Int32Array(N), spanAt = new Int32Array(N);
  let stamp = 0, kept = 0;
  // Per cone: its window's angle, the rim inside its edge across which
  // the cone's width narrows to nothing, and the cosine of where that begins.
  const winAt = new Float64Array(M), rim = new Float64Array(M), cosRim = new Float64Array(M).fill(-2);
  if (roll > 0) {
    for (let c = 0; c < M; c++) {
      winAt[c] = angle(cosW[c]);
      rim[c] = Math.max(1e-9, Math.min(winAt[c], cones[c].rim ?? 0));
      cosRim[c] = Math.cos(winAt[c] - rim[c]);
    }
  }
  const form = {
    radius,
    nx: 0, ny: 0, nz: 1,
    last: 0,
    /** Rays asked, cones asked about them, and cones ruled out unasked (diagnostics). */
    rays: 0,
    asked: 0,
    ruled: 0,
    /** The parts and the field, for tests. */
    body,
    cones,
    field,
    /** How far rolling raised a cluster over the highest of its cones along the last ray (the most, among the clusters asked). */
    rolled: 0,
    exit: clusters ? exitClustered : exit,
    search: clusters ? exitClustered : exit,
  };

  function exit(dx, dy, dz) {
    form.rays++;
    if (field) field.at(dx, dy, dz);
    let n = 0;
    // The highest exit less half its blend width among the forms asked so
    // far. The blend's water level is never under it, so a form whose exit
    // plus half its own width is lower holds no weight and changes nothing.
    // (Lower, not level: forms without a blend meet in creases, and which
    // of two that tie is taken there must not depend on who was asked.)
    // A form that stands apart (see above) does not set that level, and
    // changes nothing where it lies under the highest exit so far.
    let level = -Infinity, high = -Infinity;
    if (body) {
      val[0] = body.exit(dx, dy, dz, body.last);
      nX[0] = body.nx; nY[0] = body.ny; nZ[0] = body.nz;
      kap[0] = 0;
      which[0] = -1;
      level = val[0];
      n = 1;
    }
    // Only the cones beside one whose window holds this ray can hold it
    // too. The cone on top along the last ray is the one to go by, and
    // goes first: next to it most of the others can be ruled out without
    // being asked.
    let ids = everyCone, near = null, toAxis = 0;
    const by = field && field.near ? -1 : lead >= 0 ? lead : anchor;
    anchor = -1;
    if (field && field.near) ids = field.near();
    if (by >= 0) {
      toAxis = dx * aX[by] + dy * aY[by] + dz * aZ[by];
      if (toAxis >= cosW[by]) {
        ({ ids, near } = beside[by]);
        anchor = by;
      }
    }
    for (let q = 0; q < ids.length; q++) {
      if (near && near[q] < toAxis) break;
      const c = ids[q];
      if (dx * aX[c] + dy * aY[c] + dz * aZ[c] < cosW[c]) continue;
      if (anchor < 0) anchor = c;
      const f = parts[c];
      const hc = field ? 0.5 * field.kappa(c) : half[c];
      const far = field !== null && !(hc > 0) && field.apart(c);
      // A form lies under each of its own planes. Where the plane it left
      // through last time is already low enough, so is the form.
      if (rule[c] >= 0) {
        const most = f.under(rule[c], dx, dy, dz);
        if (far ? most < high : most + hc < level) {
          form.ruled++;
          continue;
        }
      }
      form.asked++;
      const a = f.exit(dx, dy, dz, f.last);
      // Kept in the cones' own order whatever order they were asked in,
      // so ties below fall the same way every time.
      let at = n;
      while (at > 0 && which[at - 1] > c) {
        val[at] = val[at - 1];
        nX[at] = nX[at - 1]; nY[at] = nY[at - 1]; nZ[at] = nZ[at - 1];
        kap[at] = kap[at - 1];
        which[at] = which[at - 1];
        off[at] = off[at - 1];
        at--;
      }
      val[at] = a;
      nX[at] = f.nx; nY[at] = f.ny; nZ[at] = f.nz;
      kap[at] = 2 * hc;
      which[at] = c;
      off[at] = far ? 1 : 0;
      if (f.last < f.flats) rule[c] = f.last;
      if (a - hc > level && !far) level = a - hc;
      if (a > high) high = a;
      n++;
    }
    if (n === 0) throw new Error("form: a ray from the centre meets no part of the form");
    let top = 0;
    for (let i = 1; i < n; i++) if (val[i] > val[top]) top = i;
    // One form clear of the rest: exactly that form.
    const clear = val[top] - 0.5 * kap[top];
    let alone = true;
    for (let i = 0; i < n && alone; i++) {
      if (i !== top && val[i] + 0.5 * kap[i] > clear) alone = false;
    }
    lead = which[top];
    if (alone) {
      form.nx = nX[top]; form.ny = nY[top]; form.nz = nZ[top];
      form.last = top;
      return val[top];
    }
    // Water level τ: a form with κ > 0 holds weight (aᵢ + ½κᵢ − τ)/κᵢ
    // where that is positive; forms with κ = 0 hold the rest at τ = their
    // largest exit. (Not those that stand apart: `lone` is the highest.)
    let hard = -1, lone = -1;
    for (let i = 0; i < n; i++) {
      if (kap[i] > 0) continue;
      if (off[i]) {
        if (lone < 0 || val[i] > val[lone]) lone = i;
      } else if (hard < 0 || val[i] > val[hard]) hard = i;
    }
    const floor = hard < 0 ? -Infinity : val[hard];
    let m = 0;
    for (let i = 0; i < n; i++) {
      lam[i] = 0;
      if (kap[i] > 0 && val[i] + 0.5 * kap[i] > floor) order[m++] = i;
    }
    // Sort the live forms by their brim aᵢ + ½κᵢ, highest first.
    for (let a = 1; a < m; a++) {
      const i = order[a], bi = val[i] + 0.5 * kap[i];
      let b = a - 1;
      while (b >= 0 && val[order[b]] + 0.5 * kap[order[b]] < bi) {
        order[b + 1] = order[b];
        b--;
      }
      order[b + 1] = i;
    }
    let tau = floor, sumB = 0, sumInv = 0, used = 0;
    for (let a = 0; a < m; a++) {
      const i = order[a];
      sumB += (val[i] + 0.5 * kap[i]) / kap[i];
      sumInv += 1 / kap[i];
      const t = (sumB - 1) / sumInv;
      used = a + 1;
      const next = a + 1 < m ? val[order[a + 1]] + 0.5 * kap[order[a + 1]] : -Infinity;
      if (t >= next) {
        tau = Math.max(floor, t);
        break;
      }
    }
    let total = 0, out = 0;
    for (let a = 0; a < used; a++) {
      const i = order[a];
      const l = Math.max(0, (val[i] + 0.5 * kap[i] - tau) / kap[i]);
      lam[i] = l;
      total += l;
      out += l * val[i] + 0.5 * kap[i] * l * (1 - l);
    }
    if (hard >= 0 && total < 1) {
      lam[hard] = 1 - total;
      out += lam[hard] * val[hard];
    }
    // A form that stands apart is the surface only where it stands above
    // all that. Level with it or a little under, it would take weight as
    // a floor does, and lift a face it only lies along.
    if (lone >= 0 && (val[lone] >= out || (used === 0 && hard < 0))) {
      for (let a = 0; a < used; a++) lam[order[a]] = 0;
      if (hard >= 0) lam[hard] = 0;
      lam[lone] = 1;
      out = val[lone];
    }
    // The blended surface's normal, from the parts' normals: for a
    // surface ρ(d) it is along d − ∇ρ/ρ, and ∇ρ = Σ λᵢ∇ρᵢ.
    let gx = 0, gy = 0, gz = 0;
    for (let i = 0; i < n; i++) {
      const l = lam[i];
      if (!(l > 0)) continue;
      const nd = nX[i] * dx + nY[i] * dy + nZ[i] * dz;
      const k = (l * val[i]) / (nd * out);
      gx += k * (nX[i] - nd * dx);
      gy += k * (nY[i] - nd * dy);
      gz += k * (nZ[i] - nd * dz);
    }
    if (field) {
      // Widths that change across rays tilt the surface too: ρ also grows
      // by ½λᵢ(1 − λᵢ) for each unit of κᵢ.
      drift[0] = 0; drift[1] = 0; drift[2] = 0;
      for (let i = 0; i < n; i++) {
        const l = lam[i];
        if (l > 0 && l < 1 && which[i] >= 0) field.slope(which[i], 0.5 * l * (1 - l), drift);
      }
      gx -= drift[0] / out; gy -= drift[1] / out; gz -= drift[2] / out;
    }
    const mx = dx + gx, my = dy + gy, mz = dz + gz;
    const ml = Math.hypot(mx, my, mz);
    form.nx = mx / ml; form.ny = my / ml; form.nz = mz / ml;
    form.last = top;
    return out;
  }

  /**
   * The water level among forms `list[0 … count)` (indices into `a`, `k`):
   * each with a width holds weight (aᵢ + ½kᵢ − τ)/kᵢ where that is
   * positive, and the highest with no width holds the rest. Writes the
   * weights to `w` and returns Σ wᵢaᵢ + Σ ½kᵢ wᵢ(1 − wᵢ).
   */
  function share(list, count, a, k, w) {
    let hard = -1;
    for (let q = 0; q < count; q++) {
      const i = list[q];
      w[i] = 0;
      if (!(k[i] > 0) && (hard < 0 || a[i] > a[hard])) hard = i;
    }
    const floor = hard < 0 ? -Infinity : a[hard];
    let m = 0;
    for (let q = 0; q < count; q++) {
      const i = list[q];
      if (k[i] > 0 && a[i] + 0.5 * k[i] > floor) order[m++] = i;
    }
    if (m === 0) {
      w[hard] = 1;
      return floor;
    }
    // By brim aᵢ + ½kᵢ, highest first.
    for (let x = 1; x < m; x++) {
      const i = order[x], bi = a[i] + 0.5 * k[i];
      let y = x - 1;
      while (y >= 0 && a[order[y]] + 0.5 * k[order[y]] < bi) {
        order[y + 1] = order[y];
        y--;
      }
      order[y + 1] = i;
    }
    let tau = floor, sumB = 0, sumInv = 0, used = 0;
    for (let x = 0; x < m; x++) {
      const i = order[x];
      sumB += (a[i] + 0.5 * k[i]) / k[i];
      sumInv += 1 / k[i];
      const t = (sumB - 1) / sumInv;
      used = x + 1;
      const next = x + 1 < m ? a[order[x + 1]] + 0.5 * k[order[x + 1]] : -Infinity;
      if (t >= next) {
        tau = Math.max(floor, t);
        break;
      }
    }
    let total = 0, out = 0;
    for (let x = 0; x < used; x++) {
      const i = order[x];
      const l = Math.max(0, (a[i] + 0.5 * k[i] - tau) / k[i]);
      w[i] = l;
      total += l;
      out += l * a[i] + 0.5 * k[i] * l * (1 - l);
    }
    if (hard >= 0 && total < 1) {
      w[hard] = 1 - total;
      out += w[hard] * a[hard];
    }
    return out;
  }

  /**
   * The cones `list[0 … count)` of one cluster as one surface along a ray.
   *
   * Cones that cross nowhere lie on one another and bend apart, and the
   * higher of two such is their surface: only cones that do cross
   * somewhere (`crossing`) have a fillet to make, and they are rolled
   * ({@link rollOver}). Every set of cones that all cross one another is
   * rolled together ({@link wholeSets}), and the highest of what those
   * sets and the single cones give is the surface. (Rolled with a cone it
   * does not cross, a cone that runs on a little under that one, at an
   * angle, would raise the surface over it: the fillet is that of the two
   * carried on as planes, and such planes do cross.)
   *
   * A cone's direction is read across a short span about the ray
   * ({@link spanNormal}), not at it. Its own normal turns a corner where a
   * flat meets a rounded strip, and a fillet whose width followed that
   * would crease there (as it did when this was tried: by up to 37°).
   *
   * A cone's width narrows to nothing across the rim of its window. On the
   * window's edge it is the surface where it stands over the others, and
   * nothing more: what it was before the cones rolled, and what its
   * window was found for. (At full width on the edge, a cone that lay a
   * little under another there, at an angle, still held weight in their
   * fillet, and the surface stepped where the window ended, by up to
   * 0.05 mm.)
   *
   * Writes the weights to `lamIn`, each cone's share of how the fillet
   * changes across rays to `tX, tY, tZ`, and returns the exit.
   */
  function rolled(list, count, dx, dy, dz) {
    let top = list[0];
    for (let q = 0; q < count; q++) {
      const i = list[q];
      lamIn[i] = 0;
      tX[i] = 0; tY[i] = 0; tZ[i] = 0;
      if (val[i] > val[top]) top = i;
    }
    // The cones within reach of the highest whatever their directions,
    // and which of them cross which. (All of them, however many: taken up
    // to a number, a cone came and went with the number asked, and the
    // surface stepped where a window ended.)
    live = 0;
    for (let q = 0; q < count; q++) {
      const i = list[q];
      if (i === top || val[i] + 4 * roll > val[top]) rollList[live++] = i;
    }
    if (live * live > link.length) {
      link = new Uint8Array(live * live);
      work = new Int32Array((live * (live + 1)) / 2);
    }
    link.fill(0, 0, live * live);
    for (let q = 0; q < live; q++) {
      const a = which[rollList[q]];
      if (!crosses[a]) continue;
      for (let k = q + 1; k < live; k++) {
        const b = which[rollList[k]];
        if (!crosses[b] || !crossing.has(a < b ? a * M + b : b * M + a)) continue;
        link[q * live + k] = 1;
        link[k * live + q] = 1;
      }
    }
    // Those that cross another: the sets are made of them, two or more
    // to a set.
    let some = 0;
    for (let q = 0; q < live; q++) {
      pick[q] = 0;
      let any = 0;
      for (let k = 0; k < live && !any; k++) any = link[q * live + k];
      if (any) work[some++] = q;
    }
    if (some === 0) {
      lamIn[top] = 1;
      return val[top];
    }
    stamp++;
    best = val[top];
    bestCount = 0;
    wholeSets(0, some, 0, dx, dy, dz);
    if (bestCount === 0) {
      lamIn[top] = 1;
      return val[top];
    }
    for (let q = 0; q < bestCount; q++) {
      const i = bestWho[q], o = i * SPAN_SIZE;
      lamIn[i] = bestLam[q];
      if (!(lamIn[i] > 0) || lamIn[i] === 1) continue;
      // How this cone's bowl at p changes across rays. Its direction is
      // (d − g) / |d − g| with g the slope across the span, and g changes
      // by the slopes the span's ends have. Its width changes across the
      // rim of its window.
      let cx = sp[o] - bestAt[0], cy = sp[o + 1] - bestAt[1], cz = sp[o + 2] - bestAt[2];
      const far = cx * cx + cy * cy + cz * cz;
      const cn = cx * sp[o] + cy * sp[o + 1] + cz * sp[o + 2];
      cx -= cn * sp[o]; cy -= cn * sp[o + 1]; cz -= cn * sp[o + 2];
      const cd = cx * dx + cy * dy + cz * dz;
      const cu = cx * sp[o + 6] + cy * sp[o + 7] + cz * sp[o + 8];
      const cv = cx * sp[o + 9] + cy * sp[o + 10] + cz * sp[o + 11];
      const k = (2 * wide[i]) / sp[o + 18];
      tX[i] = k * (cx - cd * dx - cu * sp[o + 12] - cv * sp[o + 15] + cd * sp[o + 3]);
      tY[i] = k * (cy - cd * dy - cu * sp[o + 13] - cv * sp[o + 16] + cd * sp[o + 4]);
      tZ[i] = k * (cz - cd * dz - cu * sp[o + 14] - cv * sp[o + 17] + cd * sp[o + 5]);
      if (fade[i] > 0) {
        const c = which[i], to = dx * aX[c] + dy * aY[c] + dz * aZ[c], f = fade[i] * far;
        tX[i] += f * (aX[c] - to * dx); tY[i] += f * (aY[c] - to * dy); tZ[i] += f * (aZ[c] - to * dz);
      }
    }
    return best;
  }

  /**
   * Every set of the cones within reach that all cross one another and
   * that no other of them crosses whole: each is rolled ({@link together}),
   * and the highest is left in `best`, with its cones, weights and lowest
   * point (`bestWho`, `bestLam`, `bestAt`).
   *
   * `pick` marks the cones in the set so far. `work[at … at + np)` are the
   * cones that cross all of those and may yet join them; the `nx` after
   * them cross all of them too and have had their turn. A set is whole
   * when neither is left. (Bron and Kerbosch's search, with a pivot: the
   * one of those cones that crosses the most of the first kind. Every
   * whole set holds the pivot or a cone it does not cross, so only those
   * are tried.)
   *
   * Of two sets as high as one another the first in the cones' order
   * stands, whichever is found first.
   */
  function wholeSets(at, np, nx, dx, dy, dz) {
    if (np === 0) {
      if (nx > 0) return;
      const v = together(dx, dy, dz);
      let higher = v > best;
      if (!higher && v === best && bestCount > 0) {
        for (let q = live - 1; q >= 0; q--) {
          if (pick[q] === bestPick[q]) continue;
          higher = bestPick[q] === 1;
          break;
        }
      }
      if (!higher) return;
      best = v;
      bestCount = kept;
      for (let q = 0; q < kept; q++) {
        bestWho[q] = rollKeep[q];
        bestLam[q] = lamTmp[rollKeep[q]];
      }
      bestAt[0] = rollAt[0]; bestAt[1] = rollAt[1]; bestAt[2] = rollAt[2];
      for (let q = 0; q < live; q++) bestPick[q] = pick[q];
      return;
    }
    const total = np + nx, next = at + total;
    let pivot = 0, most = -1;
    for (let q = 0; q < total; q++) {
      const row = work[at + q] * live;
      let c = 0;
      for (let k = 0; k < np; k++) c += link[row + work[at + k]];
      if (c > most) {
        most = c;
        pivot = row;
      }
    }
    for (let q = np - 1; q >= 0; q--) {
      const v = work[at + q];
      if (link[pivot + v]) continue;
      const row = v * live;
      let cp = 0, cx = 0;
      for (let k = 0; k < np; k++) {
        const u = work[at + k];
        if (link[row + u]) work[next + cp++] = u;
      }
      for (let k = np; k < total; k++) {
        const u = work[at + k];
        if (link[row + u]) work[next + cp + cx++] = u;
      }
      pick[v] = 1;
      wholeSets(next, cp, cx, dx, dy, dz);
      pick[v] = 0;
      // (It has had its turn: from the first kind to the second.)
      np--;
      work[at + q] = work[at + np];
      work[at + np] = v;
    }
  }

  /**
   * The cones of `rollList` that `pick` marks, rolled together. Leaves
   * those that hold a bowl in `rollKeep[0 … kept)`, their weights in
   * `lamTmp` and the lowest point in `rollAt`, and returns the exit.
   */
  function together(dx, dy, dz) {
    const hk = rollSpan * Math.sqrt(1 + rollSpan * rollSpan);
    let n = 0;
    for (let q = 0; q < live; q++) {
      if (!pick[q]) continue;
      const i = rollList[q], c = which[i];
      rollSet[n++] = i;
      lamTmp[i] = 0;
      if (readAt[i] === stamp) continue;
      readAt[i] = stamp;
      // Its width: whole inside the rim of its window, none on the edge.
      const to = dx * aX[c] + dy * aY[c] + dz * aZ[c];
      wide[i] = roll;
      fade[i] = 0;
      if (to < cosRim[c]) {
        const u = (winAt[c] - Math.acos(Math.max(-1, Math.min(1, to)))) / rim[c];
        wide[i] = u > 0 ? roll * ease(u) : 0;
        // (The width grows toward the axis: ∇u = (axis − (axis · d) d) / (rim · sin θ).)
        fade[i] = u > 0 ? (roll * easeSlope(u)) / (rim[c] * Math.sqrt(Math.max(1e-18, 1 - to * to))) : 0;
      }
      // How far along its surface the span reaches (at most), and how far
      // inside its piece of surface its exit lies.
      const nd = nX[i] * dx + nY[i] * dy + nZ[i] * dz;
      const least = nd - rollSpan * Math.sqrt(Math.max(0, 1 - nd * nd));
      reach[i] = least > 1e-6 ? (1.001 * val[i] * hk) / least : Infinity;
      room[i] = parts[c].spot(val[i], dx, dy, dz, spots, i * 7);
      // Its own direction across the span lies no further from its normal
      // than this: what the span reaches, as a share of the ball's radius,
      // where the span may cross from one piece of surface to the next,
      // and six times the square of that inside one piece. (Measured over
      // the sweep's forms: 0.35 and 2.4 times at most.)
      const share = reach[i] / radius;
      slack[i] = Math.min(2, room[i] > reach[i] ? 6 * share * share : share);
    }
    // Cones on one piece of surface all across the span are one: the
    // widest of them stands for them all.
    let high = rollSet[0];
    for (let q = 1; q < n; q++) if (val[rollSet[q]] > val[high]) high = rollSet[q];
    const near = 1e-9 * (1 + val[high]);
    let m = 0;
    for (let q = 0; q < n; q++) {
      const i = rollSet[q];
      let twin = -1;
      if (room[i] > reach[i]) {
        for (let k = 0; k < m && twin < 0; k++) {
          const j = rollSet[k];
          if (!(room[j] > reach[j]) || Math.abs(val[i] - val[j]) > near || spots[i * 7] !== spots[j * 7]) continue;
          let same = true;
          for (let x = 1; x < 7 && same; x++) {
            if (Math.abs(spots[i * 7 + x] - spots[j * 7 + x]) > (x < 4 ? near : 1e-9)) same = false;
          }
          if (same) twin = k;
        }
      }
      if (twin < 0) rollSet[m++] = i;
      else if (wide[i] > wide[rollSet[twin]]) rollSet[twin] = i;
    }
    high = rollSet[0];
    for (let q = 1; q < m; q++) if (val[rollSet[q]] > val[high]) high = rollSet[q];
    // A cone whose bowl cannot reach the lowest point, wherever among the
    // directions that is.
    kept = 0;
    for (let q = 0; q < m; q++) {
      const i = rollSet[q];
      if (i !== high) {
        let far = 0;
        for (let k = 0; k < m; k++) {
          const j = rollSet[k];
          if (j === i) continue;
          const gap = Math.hypot(nX[i] - nX[j], nY[i] - nY[j], nZ[i] - nZ[j]) + slack[i] + slack[j];
          if (gap > far) far = gap;
        }
        if (val[i] + wide[i] * Math.min(4, far * far) <= val[high]) continue;
      }
      rollKeep[kept++] = i;
    }
    if (kept === 1) {
      lamTmp[high] = 1;
      return val[high];
    }
    for (let q = 0; q < kept; q++) {
      const i = rollKeep[q], c = which[i];
      if (spanAt[i] === stamp) continue;
      spanAt[i] = stamp;
      spanNormal(parts[c], cones[c].axis, rollSpan, dx, dy, dz, sp, i * SPAN_SIZE, room[i] > reach[i]);
    }
    return rollOver(rollKeep, kept, val, sp, wide, lamTmp, rollAt);
  }

  /** As `exit`, with the cones of a cluster made one part first. */
  function exitClustered(dx, dy, dz) {
    form.rays++;
    const { of, inner, innerMost } = clusters;
    if (inner) inner.at(dx, dy, dz);
    let n = 0;
    let level = -Infinity;
    if (body) {
      val[0] = body.exit(dx, dy, dz, body.last);
      nX[0] = body.nx; nY[0] = body.ny; nZ[0] = body.nz;
      kap[0] = 0;
      inn[0] = 0;
      which[0] = -1;
      level = val[0];
      n = 1;
    }
    let ids = everyCone, near = null, toAxis = 0;
    const by = lead >= 0 ? lead : anchor;
    anchor = -1;
    if (by >= 0) {
      toAxis = dx * aX[by] + dy * aY[by] + dz * aZ[by];
      if (toAxis >= cosW[by]) {
        ({ ids, near } = beside[by]);
        anchor = by;
      }
    }
    for (let q = 0; q < ids.length; q++) {
      if (near && near[q] < toAxis) break;
      const c = ids[q];
      if (dx * aX[c] + dy * aY[c] + dz * aZ[c] < cosW[c]) continue;
      if (anchor < 0) anchor = c;
      const f = parts[c];
      // A cone holds no weight where it lies half its cluster's width
      // under the level, and the widest it blends inside the cluster
      // besides (a cone can hold weight inside a cluster that is itself
      // just at the level).
      if (rule[c] >= 0 && f.under(rule[c], dx, dy, dz) + half[c] + 2 * innerMost[c] + (crosses[c] ? 4 * roll : 0) < level) {
        form.ruled++;
        continue;
      }
      form.asked++;
      const a = f.exit(dx, dy, dz, f.last);
      let at = n;
      while (at > 0 && which[at - 1] > c) {
        val[at] = val[at - 1];
        nX[at] = nX[at - 1]; nY[at] = nY[at - 1]; nZ[at] = nZ[at - 1];
        kap[at] = kap[at - 1];
        inn[at] = inn[at - 1];
        which[at] = which[at - 1];
        at--;
      }
      val[at] = a;
      nX[at] = f.nx; nY[at] = f.ny; nZ[at] = f.nz;
      kap[at] = 2 * half[c];
      inn[at] = inner ? inner.width(c) : 0;
      which[at] = c;
      if (f.last < f.flats) rule[c] = f.last;
      if (a - half[c] > level) level = a - half[c];
      n++;
    }
    if (n === 0) throw new Error("form: a ray from the centre meets no part of the form");
    // The cones of each cluster as one part.
    let count = 0;
    form.rolled = 0;
    for (let i = 0; i < n; i++) taken[i] = 0;
    for (let i = 0; i < n; i++) {
      if (taken[i]) continue;
      let m = 0;
      if (which[i] < 0) members[m++] = i;
      else {
        const g = of[which[i]];
        for (let j = i; j < n; j++) {
          if (which[j] >= 0 && of[which[j]] === g) {
            members[m++] = j;
            taken[j] = 1;
          }
        }
      }
      for (let q = 0; q < m; q++) partOf[members[q]] = count;
      if (m === 1) {
        lamIn[i] = 1;
        tX[i] = 0; tY[i] = 0; tZ[i] = 0;
        pVal[count] = val[i];
      } else if (roll > 0) {
        pVal[count] = rolled(members, m, dx, dy, dz);
        let high = -Infinity;
        for (let q = 0; q < m; q++) high = Math.max(high, val[members[q]]);
        if (pVal[count] - high > form.rolled) form.rolled = pVal[count] - high;
      } else pVal[count] = share(members, m, val, inn, lamIn);
      // (The cones of a cluster all have one width.)
      pKap[count] = kap[i];
      count++;
    }
    // The parts among one another.
    for (let e = 0; e < count; e++) members[e] = e;
    const out = share(members, count, pVal, pKap, pLam);
    // The normal, from the forms' normals: ∇ρ = Σ wᵢ∇ρᵢ with each form's
    // weight its part's times its own inside the part. (Widths inside a
    // cluster change across rays, and tilt the surface as `field` widths do.)
    let gx = 0, gy = 0, gz = 0, top = 0, most = -1;
    if (inner || roll > 0) {
      drift[0] = 0; drift[1] = 0; drift[2] = 0;
    }
    for (let i = 0; i < n; i++) {
      const whole = pLam[partOf[i]];
      const l = whole * lamIn[i];
      if (!(l > 0)) continue;
      if (l > most) {
        most = l;
        top = i;
      }
      const nd = nX[i] * dx + nY[i] * dy + nZ[i] * dz;
      const k = (l * val[i]) / (nd * out);
      gx += k * (nX[i] - nd * dx);
      gy += k * (nY[i] - nd * dy);
      gz += k * (nZ[i] - nd * dz);
      if (inner && inn[i] > 0 && lamIn[i] < 1) inner.slope(which[i], whole * 0.5 * lamIn[i] * (1 - lamIn[i]), drift);
      if (roll > 0 && lamIn[i] < 1) {
        drift[0] += l * tX[i]; drift[1] += l * tY[i]; drift[2] += l * tZ[i];
      }
    }
    if (inner || roll > 0) {
      gx -= drift[0] / out; gy -= drift[1] / out; gz -= drift[2] / out;
    }
    const mx = dx + gx, my = dy + gy, mz = dz + gz;
    const ml = Math.hypot(mx, my, mz);
    form.nx = mx / ml; form.ny = my / ml; form.nz = mz / ml;
    form.last = top;
    lead = which[top];
    return out;
  }

  return form;
}

/**
 * The parts of a spiked solid's form at radius R: a body under the valleys
 * and one cone per spike, each a convex solid inset by R.
 *
 * The body is bounded by the plane through each valley edge that halves
 * the valley. A cone is the spike's own faces carried down through the
 * solid. Rolled with a ball of radius R it has the spike's tip and ridges
 * rounded exactly as a convex solid's are, and its faces flat down to the
 * valleys and on under the neighbouring spikes, which is what the blend
 * across a valley is made from.
 *
 * A cone is asked only about rays inside its window, a cap about its axis,
 * and must have dropped out of the blend by the window's edge. So round
 * its spike it is bounded by its neighbours' valley planes, moved in by
 * more than half the cone's blend width: there it lies under the body and
 * holds no weight. A plane bounds a cone only if, moved in, it still
 * clears the ball that rounds the cone's tip (a tall spike stands through
 * its neighbours' valley planes, and its cone runs under them unaided).
 * Where the cone would then rise through a neighbour's face, that face
 * bounds it, moved in by the whole blend width. The windows are checked
 * on their edges and widened until each cone holds no weight there
 * (`windowsOf` below).
 *
 * Spikes that meet over a ridge (a base edge that is no valley) are one
 * part of the blend, a cluster. Their cones lie on one another over the
 * ridge, and two parts that each had a blend would raise the surface
 * where they lie level. So the cones of a cluster are made one surface
 * first, and the cluster as a whole blends with the body and with every
 * other part, as wide as the shallowest valley its spikes have with spikes
 * outside it ({@link FLAT_SHARE}). A valley all but flat joins its two
 * spikes as a ridge does ({@link LEVEL_SHARP}).
 *
 * In a cluster that blends, the higher of two cones is their surface
 * where the two lie on one another and bend apart, and two that cross
 * have a fillet between them, as wide as the angle they cross at allows:
 * they are rolled ({@link rollOver}). Cones cross at the ends of a valley
 * between two spikes of the cluster, where two faces are carried on under
 * a third spike, and where the planes that hold two cones down meet.
 * Which pairs cross is read off their bodies ({@link crossLines}) and
 * looked at on the forms (`crossingIn` below): on a regular solid none
 * does where it shows. A cone's fillets narrow to nothing across the rim
 * of its window, so that on the window's edge it makes the difference it
 * made before.
 *
 * Cones of one cluster are kept from crossing where they can be. Two that
 * share a ridge are bounded by the same faces round its ends: each by the
 * other's own faces along that one's valleys, as they stand. Three that
 * ring a corner are
 * each bounded by the faces of all three ridges. Under a ridge the body
 * lies more than half the blend width down, where it shares no weight
 * with the cones over it. Round a small spike that the radius has
 * swallowed it lies under the valley lines ({@link VALLEY_UNDER}).
 *
 * Where a cluster's cones do not roll (a cluster with no blend, and a
 * sharp inner skin), the highest cone is the surface, and a valley between
 * two spikes of the cluster has a blend of its own, as wide as that valley
 * alone allows. Both cones have it, and only in a band
 * along the valley. Round each end of the valley the blend is off. That is
 * as far as the rounding of the spikes' own ridges covers the valley's
 * line (it is a line between two flat faces only past that), and as far as
 * the band would reach the spikes' other base edges, which the planes that
 * bound the two cones pass through. From there the blend fades in along
 * the valley, as a dimpled form's does from a peak.
 *
 * @param {NonNullable<ReturnType<typeof spikeParts>>} parts
 * @param {{ normal: number[], inradius: number }[]} frames
 * @param {number} R  how far the parts are inset
 * @param {number} [blendR]  the radius the blend widths are sized for
 *   (an inner skin's parts are inset by the wall but blend like the outer)
 * @param {boolean} [valleyBlends]  false: the valleys inside a cluster stay
 *   sharp (a form that does not stand with their blends is tried without)
 * @param {boolean} [blendClusters]  false: a cluster has no blend, and its
 *   cones are as hard as the body (a form that does not stand with blending
 *   clusters is tried so: on a solid of low spikes the planes that hold a
 *   blending cluster's cones down reach across the spikes themselves)
 * @returns {{ size: number, widest: number, fills: object[], fillRise: number, clustered: boolean,
 *   form: (r: number, widen?: number) => ReturnType<typeof blendedForm> }}
 *   `widen` scales every window (tests)
 */
export function spikedForms(parts, frames, R, blendR = R, valleyBlends = true, blendClusters = true) {
  const { spikes, edges } = parts;
  const positions = (v, k) => parts.points[v * 3 + k];
  const flank = (fi, drop = 0) => ({ n: frames[fi].normal, d: frames[fi].inradius - drop });
  let nearest = Infinity;
  for (const e of edges) if (e.valley) nearest = Math.min(nearest, e.d);
  for (const fr of frames) nearest = Math.min(nearest, fr.inradius);
  // Spikes that meet over a ridge (a base edge that is no valley) are one
  // part of the form, a cluster: where two of their cones lie on each
  // other the surface is theirs once, not twice. Per spike, the cluster it
  // belongs to (the least of its spikes; itself, for a spike on its own).
  /**
   * True for a base edge over which its two spikes are one surface: a
   * ridge, or a valley all but flat. (Only a ridge where clusters do not
   * blend: that form is the one of sections 17 to 19 of the research note,
   * as it was.)
   */
  const level = (e) => !e.valley || (blendClusters && e.sharp <= LEVEL_SHARP);
  const cluster = spikes.map((_, i) => i);
  const clusterOf = (i) => {
    while (cluster[i] !== i) i = cluster[i] = cluster[cluster[i]];
    return i;
  };
  for (const e of edges) {
    if (!level(e)) continue;
    const a = clusterOf(e.spikes[0]), b = clusterOf(e.spikes[1]);
    if (a !== b) cluster[Math.max(a, b)] = Math.min(a, b);
  }
  /** Per cluster: true when it has more than one spike. */
  const many = spikes.map(() => false);
  const settle = () => {
    for (let i = 0; i < cluster.length; i++) cluster[i] = clusterOf(i);
    cluster.forEach((c, i) => {
      if (c !== i) many[c] = true;
    });
  };
  settle();
  // Each valley blends as wide as it alone allows. Not an edge inside a
  // cluster (a ridge, or a valley between two of its spikes: the cluster
  // does not blend with itself there, and such a valley has a blend of its
  // own, below).
  const open = (e) => e.valley && cluster[e.spikes[0]] !== cluster[e.spikes[1]];
  /** Per spike: tan² for its sharpest open valley (0: it has none). */
  const sharpMost = spikes.map(() => 0);
  const sharpest = () => {
    sharpMost.fill(0);
    for (const e of edges) {
      if (!open(e)) continue;
      for (const si of e.spikes) sharpMost[si] = Math.max(sharpMost[si], e.sharp);
    }
  };
  sharpest();
  // Two clusters with a nearly flat valley between them are one: each
  // would blend across it far wider than it allows (see the widths, below),
  // and neither cone would ever drop out of the other's blend. As one, the
  // valley has the blend it alone allows.
  // (Clusters with no blend are all one: none blends across any valley,
  // and each valley between two of them has its own.)
  const flat = (e, si) => !blendClusters || e.sharp < FLAT_SHARE * sharpMost[si];
  const joins = edges.filter((e) => open(e) && many[cluster[e.spikes[0]]] && many[cluster[e.spikes[1]]] && (flat(e, e.spikes[0]) || flat(e, e.spikes[1])));
  for (const e of joins) {
    const a = clusterOf(e.spikes[0]), b = clusterOf(e.spikes[1]);
    if (a !== b) cluster[Math.max(a, b)] = Math.min(a, b);
  }
  if (joins.length) {
    settle();
    sharpest();
  }
  const clustered = cluster.some((c, i) => c !== i);
  // A spike has one width: as wide as its shallowest valley allows. In a
  // cluster, not counting a valley that would allow a tenth of what the
  // spike's sharpest does, or less: one nearly flat valley among those of
  // all its spikes would leave the whole cluster all but unblended, and
  // the corners where its cones meet creased. (Such a valley gets the
  // wider blend, a low swell along it. A spike on its own keeps to its
  // shallowest: wider, the planes that hold its cone under a nearly flat
  // valley reach far across its own faces.)
  const sharpOf = spikes.map((s, si) => {
    const least = s.edges.some((ei) => level(edges[ei])) ? FLAT_SHARE * sharpMost[si] : 0;
    let sharp = Infinity;
    for (const ei of s.edges) {
      const e = edges[ei];
      if (open(e) && e.sharp >= least) sharp = Math.min(sharp, e.sharp);
    }
    return sharp;
  });
  // The spikes of a cluster all have the narrowest of theirs: they lie on
  // one another over their ridges, and are one part of one width there.
  const clusterLeast = spikes.map(() => Infinity);
  sharpOf.forEach((sharp, si) => {
    clusterLeast[cluster[si]] = Math.min(clusterLeast[cluster[si]], sharp);
  });
  const kappa = spikes.map((_, si) => {
    const sharp = clusterLeast[cluster[si]];
    // (Without `blendClusters` a cluster has no blend: its cones are as
    // hard as the body, and only a spike on its own blends.)
    return Number.isFinite(sharp) && (blendClusters || !many[cluster[si]]) ? BLEND * blendR * sharp : 0;
  });
  // Moved-in planes must stay clear of the inset body's centre, so the
  // blend narrows as the form's radius nears the nearest plane.
  const room = 0.9 * (nearest - R);
  const most = 2 * LOWER * Math.max(0, ...kappa);
  let narrowed = 1;
  if (most > room) {
    const k = Math.max(0, room / most);
    for (let i = 0; i < kappa.length; i++) kappa[i] *= k;
    narrowed = k;
  }
  const widest = Math.max(0, ...kappa);
  /**
   * The cones of a cluster that blends roll among themselves: wherever two
   * of them cross they have a fillet between them, about as wide as a
   * valley with that angle between its faces would have
   * ({@link rollOver}). A quarter of that width for a right angle, for
   * parts rounded with a ball of radius r.
   *
   * Sized for the ball that rounds the parts, not for the radius the other
   * blends are sized for: where one cone bends away under another round an
   * edge of its own, it drops under faster than the fillet widens only if
   * the edge is rounded as wide as the fillet's ball. (An inner skin's
   * parts are rounded with a smaller ball, or none, and bumps stood along
   * such edges with the outer skin's width. Its fillets are narrower, and
   * the wall there a little thicker.)
   */
  const rollOf = (r) => (blendClusters && clustered ? 0.25 * BLEND * Math.min(Math.max(r, 0), blendR) * narrowed : 0);
  /**
   * The blends of the valleys inside a cluster. Per valley: its
   * width `w`, the unit normal `m` of the plane through the centre and the
   * valley line, the band's two bounds as sines of the angle from that
   * plane (`v1` whole, `v2` none), and per end the unit direction to the
   * corner (`a`, `b`), the way along the valley from there (`ta`, `tb`),
   * the angle round the corner inside which the blend is off (`in`) and
   * the angle it fades in over from there (`ramp`). And the two faces the
   * valley lies between (`faces`).
   * @type {{ faces: number[], w: number, m: number[], v1: number, v2: number,
   *   a: number[], ta: number[], inA: number, rampA: number, cosInA: number, cosOutA: number,
   *   b: number[], tb: number[], inB: number, rampB: number, cosInB: number, cosOutB: number }[]}
   */
  const fills = [];
  /** Per spike: its valleys' blends (indices into `fills`). */
  const fillsOf = spikes.map(() => []);
  const tiny = 1e-9 * (nearest || 1);
  edges.forEach((e, ei) => {
    const [p, q] = e.spikes;
    if (!valleyBlends || level(e) || cluster[p] !== cluster[q]) return;
    const A = [0, 1, 2].map((k) => positions(e.a, k)), B = [0, 1, 2].map((k) => positions(e.b, k));
    const la = Math.hypot(A[0], A[1], A[2]), lb = Math.hypot(B[0], B[1], B[2]);
    const a = A.map((x) => x / la), b = B.map((x) => x / lb);
    const mm = cross(a, b), ml = Math.hypot(mm[0], mm[1], mm[2]);
    if (!(ml > 1e-9)) return;
    const m = mm.map((x) => x / ml);
    const along = Math.acos(Math.max(-1, Math.min(1, dot(a, b))));
    // Half the band, per unit of width: across the middle of the valley a
    // cone's face falls away under the body's plane at a steady rate, and
    // holds weight until it is half the width under.
    const mid = [a[0] + b[0], a[1] + b[1], a[2] + b[2]], midL = Math.hypot(mid[0], mid[1], mid[2]);
    const d0 = mid.map((x) => x / midL);
    const r0 = e.d / dot(e.n, d0);
    const tilt = (n) => dot(n, m) / dot(n, d0);
    let rate = Infinity;
    for (const fi of e.faces) rate = Math.min(rate, Math.abs(tilt(frames[fi].normal) - tilt(e.n)));
    if (!(r0 > tiny) || !(rate > 1e-9)) return;
    const half = 1 / (2 * r0 * rate);
    // The corners of the two spikes as the valley sees them: how far along
    // it from its first end (an angle), and how far to one side.
    const ta = [0, 1, 2].map((k) => b[k] - dot(a, b) * a[k]), tal = Math.hypot(ta[0], ta[1], ta[2]);
    const tb = [0, 1, 2].map((k) => a[k] - dot(a, b) * b[k]);
    const seen = (v) => {
      const c = [0, 1, 2].map((k) => positions(v, k));
      const cl = Math.hypot(c[0], c[1], c[2]);
      const side = dot(m, c) / cl;
      return [Math.atan2(dot(c, ta) / tal, dot(c, a)), Math.asin(Math.max(-1, Math.min(1, side)))];
    };
    const others = [];
    for (const si of e.spikes) {
      for (const oi of spikes[si].edges) if (oi !== ei) others.push([seen(edges[oi].a), seen(edges[oi].b)]);
    }
    // Round a corner the two spikes' own ridges are rounded, and the
    // valley is a line between two flat faces only from where it leaves
    // the strips that rounding takes from them: the blend is off to there.
    const rounded = (corner, at, length, far) => {
      let most = 0;
      e.faces.forEach((fi, k) => {
        const sp = spikes[e.spikes[k]];
        // (The spike's other face at this corner stands on its other base edge there.)
        const at2 = sp.edges.findIndex((oi) => oi !== ei && (edges[oi].a === corner || edges[oi].b === corner));
        if (at2 < 0) return;
        const next = sp.faces[at2];
        const cs = Math.max(-1, Math.min(1, dot(frames[fi].normal, frames[next].normal)));
        const strip = R * Math.sqrt((1 - cs) / Math.max(1e-9, 1 + cs));
        // The angle at the corner between the valley and the ridge up to the apex.
        const up = [0, 1, 2].map((c) => sp.points[0][c] - at[c] * length);
        const run = [0, 1, 2].map((c) => far[c] - at[c] * length);
        const cu = dot(up, run) / (Math.hypot(up[0], up[1], up[2]) * Math.hypot(run[0], run[1], run[2]) || 1);
        const sine = Math.sqrt(Math.max(1e-6, 1 - cu * cu));
        most = Math.max(most, (FILL_PAST_ROUNDING * strip) / (sine * length));
      });
      return most;
    };
    const roundA = rounded(e.a, a, la, B), roundB = rounded(e.b, b, lb, A);
    // The planes that bound the two cones pass through the spikes' other
    // base edges, and the band must not reach one: round each end the
    // blend is off as far out as those edges lie inside the band, too.
    // The widest blend whose two ends leave some of the valley between
    // them.
    let w = BLEND * blendR * e.sharp * narrowed;
    let offA = 0, offB = 0;
    for (let tries = 0; tries < 40; tries++, w *= 0.75) {
      if (!(w > tiny)) return;
      const reach = FILL_OUT * half * w;
      offA = Math.max(reach, roundA);
      offB = Math.max(reach, roundB);
      for (const [c1, c2] of others) {
        // The part of this edge inside the band, by its two ends and its middle.
        let s1 = 0, s2 = 1;
        const y1 = c1[1], y2 = c2[1];
        if (Math.abs(y1) > reach && Math.abs(y2) > reach && y1 * y2 > 0) continue;
        if (y1 !== y2) {
          const sa = (-reach - y1) / (y2 - y1), sb = (reach - y1) / (y2 - y1);
          s1 = Math.max(0, Math.min(sa, sb));
          s2 = Math.min(1, Math.max(sa, sb));
        }
        if (!(s1 <= s2)) continue;
        for (const sm of [s1, 0.5 * (s1 + s2), s2]) {
          const x = c1[0] + sm * (c2[0] - c1[0]), y = c1[1] + sm * (c2[1] - c1[1]);
          if (x < 0.5 * along) offA = Math.max(offA, Math.hypot(x, y));
          else offB = Math.max(offB, Math.hypot(x - along, y));
        }
      }
      if (offA + offB <= FILL_ALONG * along) break;
      // (A valley rounded from end to end has no line left to blend.)
      if (tries === 39 || roundA + roundB > FILL_ALONG * along) return;
    }
    const left = 0.5 * (along - offA - offB);
    const inA = offA, rampA = Math.max(Math.min((FILL_FADE * w) / la, left), 1e-6);
    const inB = offB, rampB = Math.max(Math.min((FILL_FADE * w) / lb, left), 1e-6);
    fillsOf[p].push(fills.length);
    fillsOf[q].push(fills.length);
    fills.push({
      faces: e.faces,
      w, m, v1: Math.sin(Math.min(0.5 * Math.PI, FILL_WHOLE * half * w)), v2: Math.sin(Math.min(0.5 * Math.PI, FILL_OUT * half * w)),
      a, ta, inA, rampA, cosInA: Math.cos(inA), cosOutA: Math.cos(Math.min(Math.PI, inA + rampA)),
      b, tb, inB, rampB, cosInB: Math.cos(inB), cosOutB: Math.cos(Math.min(Math.PI, inB + rampB)),
    });
  });
  /** How much of valley blend f a ray has (0 to 1). */
  const fillAt = (f, dx, dy, dz) => {
    const v = Math.abs(f.m[0] * dx + f.m[1] * dy + f.m[2] * dz);
    if (v >= f.v2) return 0;
    const ca = f.a[0] * dx + f.a[1] * dy + f.a[2] * dz;
    if (ca >= f.cosInA) return 0;
    const cb = f.b[0] * dx + f.b[1] * dy + f.b[2] * dz;
    if (cb >= f.cosInB) return 0;
    // (Between the two ends only: the plane runs on round the solid.)
    if (f.ta[0] * dx + f.ta[1] * dy + f.ta[2] * dz <= 0 || f.tb[0] * dx + f.tb[1] * dy + f.tb[2] * dz <= 0) return 0;
    let g = v > f.v1 ? 1 - ease((v - f.v1) / (f.v2 - f.v1)) : 1;
    if (ca > f.cosOutA) g *= ease((Math.acos(ca) - f.inA) / f.rampA);
    if (cb > f.cosOutB) g *= ease((Math.acos(cb) - f.inB) / f.rampB);
    return g;
  };
  /**
   * How wide a cone blends along a ray with the other cones of its cluster:
   * the blends of its valleys inside the cluster, none anywhere else.
   */
  const innerAt = (si, dx, dy, dz) => {
    let k = 0;
    for (const fi of fillsOf[si]) k += fills[fi].w * fillAt(fills[fi], dx, dy, dz);
    return k > tiny ? k : 0;
  };
  /** Per spike: the widest such blend any cone of its cluster has. */
  const innerMost = spikes.map(() => 0);
  fills.forEach((f, fi) => {
    spikes.forEach((_, si) => {
      if (fillsOf[si].includes(fi)) innerMost[cluster[si]] = Math.max(innerMost[cluster[si]], f.w);
    });
  });
  for (let si = 0; si < spikes.length; si++) innerMost[si] = innerMost[cluster[si]];
  const noInner = spikes.map(() => 0);
  /**
   * Those widths as {@link blendedForm} reads them (its `clusters.inner`).
   */
  const innerOf = () => {
    let dX = 0, dY = 0, dZ = 1;
    /** Adds k times the share of ∇g / g that the fade round one end of a valley has. */
    const fadeSlope = (k, dir, cosOut, from, ramp, sum) => {
      const cs = dir[0] * dX + dir[1] * dY + dir[2] * dZ;
      if (!(cs > cosOut)) return;
      const sn = Math.sqrt(Math.max(0, 1 - cs * cs));
      if (!(sn > 1e-12)) return;
      const u = (Math.acos(cs) - from) / ramp;
      // (The angle from a corner grows along −(corner − cs·d) / sn.)
      const c = (-k * easeSlope(u)) / (ease(u) * ramp * sn);
      sum[0] += c * (dir[0] - cs * dX); sum[1] += c * (dir[1] - cs * dY); sum[2] += c * (dir[2] - cs * dZ);
    };
    return {
      at(dx, dy, dz) {
        dX = dx; dY = dy; dZ = dz;
      },
      width: (si) => (fillsOf[si].length ? innerAt(si, dX, dY, dZ) : 0),
      slope(si, weight, sum) {
        for (const fi of fillsOf[si]) {
          const f = fills[fi];
          const g = fillAt(f, dX, dY, dZ);
          if (!(g > 0)) continue;
          // ∇g by the product rule, each factor's share in turn.
          const k = weight * f.w * g;
          const vs = f.m[0] * dX + f.m[1] * dY + f.m[2] * dZ, v = Math.abs(vs);
          if (v > f.v1) {
            const u = (v - f.v1) / (f.v2 - f.v1);
            const c = (-k * easeSlope(u)) / ((1 - ease(u)) * (f.v2 - f.v1)) * (vs < 0 ? -1 : 1);
            sum[0] += c * (f.m[0] - vs * dX); sum[1] += c * (f.m[1] - vs * dY); sum[2] += c * (f.m[2] - vs * dZ);
          }
          fadeSlope(k, f.a, f.cosOutA, f.inA, f.rampA, sum);
          fadeSlope(k, f.b, f.cosOutB, f.inB, f.rampB, sum);
        }
      },
    };
  };
  /**
   * Per spike: how far the radius has swallowed it, 0 to 1. A spike on its
   * own whose base edges are all valleys with spikes of clusters, and whose
   * rounded tip lies under those spikes' faces, carried on over its axis:
   * by half its blend width or more (1), where its cone holds no weight
   * there, or by a share of that.
   */
  const swallowed = spikes.map((s, si) => {
    if (many[cluster[si]] || !(kappa[si] > 0)) return 0;
    let over = Infinity;
    for (let k = 0; k < s.edges.length; k++) {
      const e = edges[s.edges[k]];
      const at = e.spikes[0] === si ? 1 : 0;
      if (!e.valley || !many[cluster[e.spikes[at]]]) return 0;
      const f = frames[e.faces[at]], along = dot(f.normal, s.axis);
      if (!(along > 0)) return 0;
      over = Math.min(over, f.inradius / along);
    }
    const tip = Math.hypot(s.points[0][0], s.points[0][1], s.points[0][2]) - R / s.slope + R;
    return Math.max(0, Math.min(1, (over - tip) / (0.5 * kappa[si])));
  });
  /**
   * How far under a base edge the body's planes lie. On a valley's line,
   * but round a spike the radius has swallowed ({@link VALLEY_UNDER}).
   * Under a ridge, or a valley all but flat, by more than half the blend
   * width of either spike: the two are one part over it, on both their
   * faces, and a body level with them there would share their weight. (A
   * valley inside a cluster keeps the body on its line: the cones round
   * about are held under it there, and where the valley's own blend is off
   * the body fills it a little.)
   */
  let sink = VALLEY_UNDER;
  const under = (e) => {
    const [p, q] = e.spikes;
    if (level(e)) return LOWER * Math.max(kappa[p], kappa[q]);
    // (Beside a cluster with no blend, under every valley it has with a
    // spike that blends: the cluster's face, carried on under that spike,
    // is hard, and would meet the body's plane in a crease along the
    // valley's line, where the blend still shows it.)
    if (!blendClusters) return beside(e);
    return sink * Math.max(kappa[p] * swallowed[p], kappa[q] * swallowed[q]);
  };
  /** That share of its width, for a valley between a cluster's spike and a spike on its own (0 for any other). */
  const beside = (e) => {
    const [p, q] = e.spikes;
    return many[cluster[p]] === many[cluster[q]] ? 0 : sink * kappa[many[cluster[p]] ? q : p];
  };
  const bodyOf = () => {
    const planes = [];
    for (const e of edges) {
      if (level(e)) planes.push(flank(e.faces[0], under(e)), flank(e.faces[1], under(e)));
      else planes.push({ n: e.n, d: e.d - under(e) });
    }
    return insetBody(planes, R);
  };
  let body;
  try {
    body = bodyOf();
  } catch {
    // Near the largest radius the inset body is a fraction of a millimetre
    // across, and the hull behind it can fail on one set of planes and not
    // on another a hair away (see `smoothShaper`). There the blends have
    // all but closed and the planes have next to nowhere to sink to: the
    // body with its planes on those valley lines.
    sink = 0;
    body = bodyOf();
  }
  const slack = 1e-9 * body.size;
  /**
   * The upper part of a spike's cone, as the centres of the balls that
   * round it along rays from the axis out to {@link CORE} of the way to
   * each corner and to the middle of each base edge: the cone of the
   * spike's own faces alone, rolled.
   */
  const coreOf = (s) => {
    const own = s.faces.map((fi) => flank(fi));
    const u = cross(s.axis, Math.abs(s.axis[0]) < 0.7 ? [1, 0, 0] : [0, 1, 0]);
    const ul = Math.hypot(u[0], u[1], u[2]);
    const w = cross(s.axis, u);
    for (let k = 0; k < 3; k++) {
      const a = (2 * Math.PI * k) / 3, c = Math.cos(a) / ul, sn = Math.sin(a) / ul;
      own.push({
        n: [0, 1, 2].map((q) => -0.5 * s.axis[q] + 0.8660254037844386 * (c * u[q] + sn * w[q])),
        d: 4 * body.size,
      });
    }
    const bare = ballForm(insetBody(own, R), R);
    const ap = s.points[0], out = [];
    const at = (p, t) => {
      const d = [ap[0] + t * (p[0] - ap[0]), ap[1] + t * (p[1] - ap[1]), ap[2] + t * (p[2] - ap[2])];
      const dl = Math.hypot(d[0], d[1], d[2]);
      const a = bare.exit(d[0] / dl, d[1] / dl, d[2] / dl, bare.last);
      out.push([(a * d[0]) / dl - R * bare.nx, (a * d[1]) / dl - R * bare.ny, (a * d[2]) / dl - R * bare.nz]);
    };
    at(ap, 0);
    for (let k = 1; k < s.points.length; k++) for (const t of [0.5 * CORE, CORE]) at(s.points[k], t);
    for (const ei of s.edges) {
      const e = edges[ei];
      const mid = [0, 1, 2].map((k) => 0.5 * (positions(e.a, k) + positions(e.b, k)));
      for (const t of [0.5 * CORE, CORE]) at(mid, t);
    }
    return out;
  };
  const cones = spikes.map((s, si) => {
    const drop = LOWER * kappa[si];
    // The ball that rounds the tip sits this far down the axis.
    const depth = R / s.slope;
    const clears = (o, by) => o.top + depth * o.lean - by - R > slack;
    // A plane that holds a cluster's cone down should leave the upper part
    // of the cone whole, too. On a low spike a neighbour's valley plane,
    // moved in, can pass over the ball on the axis and still lie under the
    // spike's faces most of the way up: the cone came out up to a
    // millimetre under them, from the tip down. Such a plane is turned
    // about the valley's own line, moved in, as far as leaves that part
    // whole: along the valley it holds the cone as far under as before,
    // and it stays inside the valley's own wedge. (Moved out instead, or
    // left out, it let the cone stand a millimetre proud over the valley.)
    const core = blendClusters && many[cluster[si]] && drop > 0 ? coreOf(s) : null;
    /**
     * The plane of valley e moved in by `by`, turned about the valley's
     * line by the least angle at which it cuts none of the balls of the
     * cone's upper part. As it stands where it cuts none, where no turn
     * inside the valley's wedge will do, or where a ball lies on the line.
     */
    const sparing = (e, by) => {
      const plain = { n: e.n, d: e.d - by };
      if (!core || core.every((c) => plain.d - dot(e.n, c) - R > -slack)) return plain;
      const A = [0, 1, 2].map((k) => positions(e.a, k)), B = [0, 1, 2].map((k) => positions(e.b, k));
      const u = [B[0] - A[0], B[1] - A[1], B[2] - A[2]], ul = Math.hypot(u[0], u[1], u[2]);
      if (!(ul > 0)) return plain;
      const w = cross([u[0] / ul, u[1] / ul, u[2] / ul], e.n);
      // A point of the line, moved in.
      const p0 = [A[0] - by * e.n[0], A[1] - by * e.n[1], A[2] - by * e.n[2]];
      // Each ball allows the turns from `lo` to `hi` (the plane's normal is
      // cos φ · n + sin φ · w); the widest turn stays short of the valley's
      // own faces.
      const most = 0.8 * Math.acos(Math.min(1, Math.max(-1, dot(e.n, frames[e.faces[0]].normal))));
      let lo = -most, hi = most;
      for (const c of core) {
        const rel = [c[0] - p0[0], c[1] - p0[1], c[2] - p0[2]];
        const a = dot(e.n, rel), b = dot(w, rel), rho = Math.hypot(a, b);
        if (!(rho > R)) return plain;
        // a cos φ + b sin φ ≤ −R: φ within acos(−R / ρ) … 2π − acos(−R / ρ) of the ball's own direction.
        const mid = Math.atan2(b, a) + Math.PI, half = Math.PI - Math.acos(-R / rho);
        let m = mid;
        while (m > Math.PI) m -= 2 * Math.PI;
        while (m < -Math.PI) m += 2 * Math.PI;
        lo = Math.max(lo, m - half);
        hi = Math.min(hi, m + half);
      }
      if (!(lo <= hi)) return plain;
      const phi = lo > 0 ? lo : hi < 0 ? hi : 0;
      const n = [0, 1, 2].map((k) => Math.cos(phi) * e.n[k] + Math.sin(phi) * w[k]);
      return { n, d: dot(n, p0) };
    };
    /** True when spike x shares a ridge with this one. */
    const ridged = (x) => s.edges.some((ei) => !edges[ei].valley && edges[ei].spikes.includes(x));
    /** True when face fi, as it stands, cuts nothing off this spike. */
    const whole = (fi) => s.points.every((pt) => dot(frames[fi].normal, pt) <= frames[fi].inradius + slack);
    const planes = s.faces.map((fi) => flank(fi));
    /** Base edges whose valley plane bounds this cone. */
    const rimmed = new Set();
    for (const o of s.rims) {
      const e = edges[o.edge];
      // A valley of a spike this one shares a ridge with. Over the ridge
      // and round its ends the two cones are to be one surface, bounded
      // by the same planes: the other cone has its own face along this
      // valley, so that face bounds this cone too, as it stands. (The
      // valley's plane, moved in, would cut this cone at the ridge's end
      // and not the other, and where the two notches met the cluster
      // would crease, at the corner, where it still holds weight.) Not
      // where the face would cut this spike itself.
      // (A valley inside the cluster has a blend of its own, between its
      // two cones alone: a third lying on one of them there would be a
      // floor under it.)
      let faced = false;
      e.spikes.forEach((x, k) => {
        if (!open(e) || !ridged(x)) return;
        const fi = e.faces[k];
        const f = s.others.find((other) => other.face === fi);
        if (f && clears(f, 0) && whole(fi)) {
          planes.push(flank(fi));
          faced = true;
        }
      });
      if (faced) {
        rimmed.add(o.edge);
        continue;
      }
      // Otherwise the plane the body has there, moved in. (A spike on its
      // own has the plane where it was while no cluster blended, under
      // every valley beside a cluster: nearer the line, a plane that was
      // left out for cutting into the tip of a tall spike clears it, and
      // cuts the spike's face a little way down instead.)
      const by = drop + (many[cluster[si]] || level(e) ? under(e) : beside(e));
      if (!clears(o, by)) continue;
      planes.push(sparing(e, by));
      rimmed.add(o.edge);
    }
    for (const o of s.others) {
      if (o.shared >= 0) {
        // Across an own base edge: a valley face is left out (the cone's
        // own face runs on under it); a face that is no valley bounds the
        // solid there as it stands.
        if (!edges[o.shared].valley) planes.push(flank(o.face));
        continue;
      }
      if (rimmed.has(o.edge)) continue;
      // No valley plane under this face. A face on a base edge that is
      // no valley bounds the solid itself; one the cone would rise
      // through must hold it down.
      // A face on a ridge between two spikes that each share a ridge with
      // this one bounds the cone as it stands. Three such spikes ring a
      // corner (or a spike too small to show), and their cones do not
      // blend with each other: bounded by the faces of all three ridges,
      // the three are one surface there. (Moved in, each cone would be
      // cut by the one ridge it has no part in, and the three would cross
      // over the corner.)
      if (blendClusters && !edges[o.edge].valley && edges[o.edge].spikes.every(ridged) && clears(o, 0) && whole(o.face)) {
        planes.push(flank(o.face));
        continue;
      }
      const hold = LOWER * (kappa[si] + widest);
      if ((o.crosses || !edges[o.edge].valley) && clears(o, hold)) planes.push(flank(o.face, hold));
    }
    // Close the cone far below the centre: no ray inside any window
    // reaches these three planes.
    const u = cross(s.axis, Math.abs(s.axis[0]) < 0.7 ? [1, 0, 0] : [0, 1, 0]);
    const ul = Math.hypot(u[0], u[1], u[2]);
    const w = cross(s.axis, u);
    for (let k = 0; k < 3; k++) {
      const a = (2 * Math.PI * k) / 3, c = Math.cos(a) / ul, sn = Math.sin(a) / ul;
      planes.push({
        n: [0, 1, 2].map((q) => -0.5 * s.axis[q] + 0.8660254037844386 * (c * u[q] + sn * w[q])),
        d: 4 * body.size,
      });
    }
    const angleTo = (p) => {
      const c = dot(s.axis, p) / Math.hypot(p[0], p[1], p[2]);
      return Math.acos(Math.max(-1, Math.min(1, c)));
    };
    // The window ends at the latest on the far side of the neighbours,
    // the last place the cone is held under the body.
    let reach = 0, own = 0;
    for (const gi of [si, ...s.near]) for (const p of spikes[gi].points) reach = Math.max(reach, angleTo(p));
    for (let k = 1; k < s.points.length; k++) own = Math.max(own, angleTo(s.points[k]));
    reach = Math.min(Math.PI, reach);
    // The search for the window starts just outside the spike's own corners.
    const guess = Math.min(reach, own + WINDOW_PAD);
    // Directions to look along when checking a window: toward each own
    // corner and the middle of each own base edge, where a cone reaches
    // furthest, and evenly round the axis.
    const spokes = [];
    const spoke = (p) => {
      const ad = dot(s.axis, p);
      const t = [p[0] - ad * s.axis[0], p[1] - ad * s.axis[1], p[2] - ad * s.axis[2]];
      const tl = Math.hypot(t[0], t[1], t[2]);
      if (tl > 1e-9) spokes.push([t[0] / tl, t[1] / tl, t[2] / tl]);
    };
    for (let k = 1; k < s.points.length; k++) spoke(s.points[k]);
    for (const ei of s.edges) {
      const e = edges[ei];
      spoke([0, 1, 2].map((k) => 0.5 * (positions(e.a, k) + positions(e.b, k))));
    }
    for (let k = 0; k < WINDOW_SPOKES; k++) {
      const a = (2 * Math.PI * k) / WINDOW_SPOKES, c = Math.cos(a) / ul, sn = Math.sin(a) / ul;
      spokes.push([0, 1, 2].map((q) => c * u[q] + sn * w[q]));
    }
    const fine = [];
    for (let k = 0; k < WINDOW_SPOKES_FINE; k++) {
      const a = (2 * Math.PI * (k + 0.5)) / WINDOW_SPOKES_FINE, c = Math.cos(a) / ul, sn = Math.sin(a) / ul;
      fine.push([0, 1, 2].map((q) => c * u[q] + sn * w[q]));
    }
    return {
      K: insetBody(planes, R), kappa: kappa[si], axis: s.axis, near: [...s.near], reach, guess, spokes, fine,
      /** The cones whose window can hold a ray this one's window holds, nearest first. */
      around: [],
    };
  });
  for (let a = 0; a < cones.length; a++) {
    const list = [];
    for (let b = 0; b < cones.length; b++) {
      if (b === a) continue;
      const apart = Math.acos(Math.max(-1, Math.min(1, dot(cones[a].axis, cones[b].axis))));
      if (apart <= cones[a].reach + cones[b].reach) list.push({ b, apart });
    }
    list.sort((p, q) => p.apart - q.apart || p.b - q.b);
    cones[a].around = list.map((o) => o.b);
  }
  /**
   * Per pair of cones of one cluster (cone a < cone b, as a · cones + b),
   * once it has been asked for: the lines along which the two cross
   * ({@link crossLines}; none for most pairs). Only cones that cross have
   * a fillet to make: the rest lie on one another and bend apart, and the
   * higher of two such is their surface exactly.
   */
  const crossAlong = new Map();
  /**
   * The pairs that cross where it shows, for parts rounded with a ball of
   * radius r and these windows. Along each line two bodies cross in, moved
   * out as their rounding moves it, the two forms are looked at as they
   * are: the pair counts where both cones are asked (inside both windows,
   * or a little past them), the two stand within reach of each other at an
   * angle of a degree or more, and the cluster holds weight there. It
   * holds none where the two run under the body, or under another cone
   * that is asked there, by half the blend's width: they cross unseen, as
   * most pairs on a regular solid do. (Under a degree the two are one
   * surface as near as a valley all but flat makes two faces one:
   * {@link LEVEL_SHARP}.)
   */
  const crossingIn = (r, angles, bodyForm, forms, roll) => {
    const pairs = new Set(), touched = new Uint8Array(cones.length);
    const past = 0.05, far = 4 * body.size * (1 - 1e-9), hair = 1e-4 * body.size;
    // (The square of how far apart two unit normals a valley all but flat has: 4 sin² of half the angle.)
    const level = (4.4 * LEVEL_SHARP) / (1 + LEVEL_SHARP);
    const cosOf = angles.map((a) => Math.cos(Math.min(Math.PI, a)));
    /** True when the cluster of cones a and b holds weight along a ray at this height. */
    const shows = (a, b, dx, dy, dz, height) => {
      const brim = height + 0.55 * cones[a].kappa + hair;
      if (brim <= bodyForm.exit(dx, dy, dz, bodyForm.last)) return false;
      for (const g of cones[a].around) {
        if (g === b) continue;
        const ax = cones[g].axis;
        if (dx * ax[0] + dy * ax[1] + dz * ax[2] < cosOf[g]) continue;
        const exit = forms[g].exit(dx, dy, dz, forms[g].last);
        if (brim <= (cluster[g] === cluster[a] ? exit + 0.5 * cones[a].kappa : exit - 0.5 * cones[g].kappa)) return false;
      }
      return true;
    };
    for (let a = 0; a < cones.length; a++) {
      const axA = cones[a].axis, cosA = Math.cos(Math.min(Math.PI, angles[a] + past));
      for (const b of cones[a].around) {
        if (b < a || cluster[b] !== cluster[a]) continue;
        const axB = cones[b].axis;
        // (Windows that do not meet hold no ray in common.)
        const apart = Math.acos(Math.max(-1, Math.min(1, dot(axA, axB))));
        if (apart > angles[a] + angles[b] + 2 * past) continue;
        const key = a * cones.length + b;
        let lines = crossAlong.get(key);
        if (!lines) {
          lines = crossLines(cones[a].K, cones[b].K, far).filter((l) => l.turn > level);
          crossAlong.set(key, lines);
        }
        const cosB = Math.cos(Math.min(Math.PI, angles[b] + past));
        let seen = false;
        for (let q = 0; q < lines.length && !seen; q++) {
          const l = lines[q];
          for (let k = 0; k <= 16 && !seen; k++) {
            const t = k / 16;
            const x = l.a[0] + t * (l.b[0] - l.a[0]) + r * l.out[0], y = l.a[1] + t * (l.b[1] - l.a[1]) + r * l.out[1], z = l.a[2] + t * (l.b[2] - l.a[2]) + r * l.out[2];
            const len = Math.hypot(x, y, z), dx = x / len, dy = y / len, dz = z / len;
            if (dx * axA[0] + dy * axA[1] + dz * axA[2] < cosA || dx * axB[0] + dy * axB[1] + dz * axB[2] < cosB) continue;
            const fa = forms[a], fb = forms[b];
            const ea = fa.exit(dx, dy, dz, fa.last), eb = fb.exit(dx, dy, dz, fb.last);
            const turn = (fa.nx - fb.nx) ** 2 + (fa.ny - fb.ny) ** 2 + (fa.nz - fb.nz) ** 2;
            if (!(turn > level) || Math.abs(ea - eb) > 1.5 * roll * turn + hair) continue;
            if (shows(a, b, dx, dy, dz, Math.max(ea, eb))) seen = true;
          }
        }
        if (!seen) continue;
        pairs.add(key);
        touched[a] = 1;
        touched[b] = 1;
      }
    }
    return { pairs, touched };
  };
  /**
   * Per spike, the planes through the centre and each of its base edges,
   * facing its apex: a ray leaves the solid through the spike when it lies
   * on the apex's side of them all.
   */
  const footprints = spikes.map((s) => s.edges.map((ei) => {
    const e = edges[ei];
    const a = [0, 1, 2].map((k) => positions(e.a, k)), b = [0, 1, 2].map((k) => positions(e.b, k));
    const m = cross(a, b);
    return dot(m, s.points[0]) < 0 ? [-m[0], -m[1], -m[2]] : m;
  }));
  /**
   * The cones' windows among one set of forms: each from just outside its
   * spike's own corners, widened until the cone holds no weight anywhere
   * on the window's edge. It holds none where its exit plus half its blend
   * width is no more than the water level of the blend, and that level is
   * at least the body's exit and at least the exit of any other cone that
   * is asked there, less half that cone's blend width.
   *
   * Asked there: a cone outside its own window is not, and holds nothing
   * up. So the windows are found one after another, each among the others
   * as they stand so far (every cone is asked over its own spike from the
   * start). They only widen, and what one cone's window was found to rest
   * on stays where it was.
   *
   * On an irregular solid a cone can hold a little weight on its window's
   * edge at every size (a wide, flat spike's cone stands a few hundredths
   * of a millimetre into the blend just outside its own corners, and
   * further in the wider its window). Such a cone gets the size at which
   * the surface steps least there.
   *
   * Where that step is more than {@link WINDOW_STEP_MOST} the form is
   * refused, unless the cone passes the check the windows had before: at
   * some size, along the first directions, under the body or under the
   * cone of a spike it shares a corner with, asked there or not. A form
   * that stands by that check alone has a step on a window's edge. It had
   * it before, unseen, and refused, such a shape goes to the fillet pass,
   * which crosses on the ones the sweep found.
   *
   * Last, each window's corners are looked at: where its edge crosses the
   * edge of the window of a cone it rests on (`stepAtCorners`). Each of
   * the two rests on the other along its own edge, and past the corner
   * neither is asked, so a window that steps there is widened once more
   * where that closes the gap.
   * @returns {{ angles: number[], step: number }} step: the most the
   *   surface steps on the edge of any window, in mm
   */
  const windowsOf = (bodyForm, forms, rolls) => {
    const angles = cones.map((c) => c.guess);
    const cosOf = angles.map((a) => Math.cos(a));
    /** How wide a cone blends inside its cluster along a ray. */
    // (Cones that roll among themselves have no widths of their own inside
    // the cluster. On its window's edge such a cone is the surface where it
    // stands over the others of its cluster, and nothing more: as a cone of
    // a cluster with no blend inside it is everywhere.)
    const insideAt = fills.length && !rolls ? innerAt : () => 0;
    /**
     * What another cone that is asked along a ray holds a cone up with: one
     * of its own cluster, its exit (the higher of the two is the surface;
     * less what the two blend over inside the cluster); any other, its exit
     * less half its blend width. As the level `brim` is held against.
     */
    const heldBy = (ci, g, dx, dy, dz) => {
      const exit = forms[g].exit(dx, dy, dz, forms[g].last);
      return cluster[g] === cluster[ci]
        ? exit + 0.5 * cones[ci].kappa - 0.5 * insideAt(g, dx, dy, dz)
        : exit - 0.5 * cones[g].kappa;
    };
    /**
     * True when a cone that holds all the weight along a ray has strayed
     * there: the ray leaves the solid through a spike the cone's own
     * shares no corner with. Only the spikes it shares a corner with give
     * a cone the planes that hold it down (their valleys, their faces), so
     * on any other ground nothing keeps it under the surface. (Over a
     * neighbour it may hold all the weight in earnest: a small spike a
     * large radius has swallowed lies under its neighbours' cones.) Not
     * where a cone of its own cluster stands as high, asked there yet or
     * not: the two are one surface, and that one's window will come.
     */
    const strays = (ci, dx, dy, dz, brim, kc, level) => {
      for (const g of cones[ci].around) {
        if (cluster[g] !== cluster[ci]) continue;
        level = Math.max(level, heldBy(ci, g, dx, dy, dz));
        if (brim - level < kc) return false;
      }
      const x = footprints.findIndex((sides) => sides.every((m) => m[0] * dx + m[1] * dy + m[2] * dz >= 0));
      return x >= 0 && x !== ci && !spikes[ci].near.has(x);
    };
    /**
     * The most the surface would step on the edge of a window of this size
     * for cone ci, looking along `dirs` (0: the cone holds no weight
     * there). With `first`, the first step found; with `cap`, the first
     * one over it. Leaves in `astray` whether the cone was seen to hold all
     * the weight over a spike it shares no corner with.
     */
    let astray = false;
    /**
     * The step the surface would take along one ray if cone ci's window
     * ended there (0: the cone holds no weight there), among the body and
     * the other cones that are asked along it. Cone `skip` counts as not
     * asked (-1: none).
     */
    const stepAt = (ci, dx, dy, dz, skip) => {
      const c = cones[ci], coneForm = forms[ci];
      // (Level with the body or a neighbour counts: a cone with no blend
      // is one surface with them where the same planes bound both.)
      const kc = c.kappa + insideAt(ci, dx, dy, dz);
      const brim = coneForm.exit(dx, dy, dz, coneForm.last) + 0.5 * kc - slack;
      let level = bodyForm.exit(dx, dy, dz, bodyForm.last);
      if (brim <= level) return 0;
      for (let k2 = 0; k2 < c.around.length && brim > level; k2++) {
        const g = c.around[k2], ax = cones[g].axis;
        if (g === skip || dx * ax[0] + dy * ax[1] + dz * ax[2] < cosOf[g]) continue;
        level = Math.max(level, heldBy(ci, g, dx, dy, dz));
      }
      if (brim <= level) return 0;
      // A cone whose brim stands e over the level raises the surface by
      // e²/2κ while it shares the weight, and by e − κ/2 once it has all.
      const e = brim - level;
      if (blendClusters && kc > 0 && e >= kc && !astray) astray = strays(ci, dx, dy, dz, brim, kc, level);
      return e < kc ? (e * e) / (2 * kc) : e - 0.5 * kc;
    };
    const stepOn = (ci, angle, dirs, first, cap = Infinity) => {
      const c = cones[ci];
      const ca = Math.cos(angle), sa = Math.sin(angle);
      let most = 0;
      astray = false;
      for (let k = 0; k < dirs.length; k++) {
        const t = dirs[k];
        const step = stepAt(ci, ca * c.axis[0] + sa * t[0], ca * c.axis[1] + sa * t[1], ca * c.axis[2] + sa * t[2], -1);
        if (step === 0) continue;
        most = Math.max(most, step);
        if (first || most > cap) return most;
      }
      return most;
    };
    /**
     * The most the surface would step at the corners of a window of this
     * size for cone ci: the places where its edge crosses the edge of
     * another cone's window as that stands, and the cone rests on that
     * other one. Along its own edge it may rest on the other all the way up
     * to the corner, and the other on it along its own; past the corner
     * neither is asked. So what holds the cone at such a corner is the body
     * and the cones other than that one.
     *
     * (Three cones that ring a corner of the solid are one surface over it,
     * and each one's window ends on the other two. Where the three edges
     * pass one another they can leave a gap a few hundredths of a
     * millimetre across in which none of the three is asked, and the
     * surface drops to the body: by 3.7 mm on the shape this was found on.
     * No row of directions along an edge finds a gap that size.)
     *
     * (A corner with a cone it does not rest on is one more place on the
     * edge and no more. Counted, such places widened windows over steps
     * the surface does not have: what holds a cone is reckoned low, each
     * other part by what it would hold alone.)
     */
    const stepAtCorners = (ci, angle) => {
      const c = cones[ci], A = c.axis, ca = Math.cos(angle), coneForm = forms[ci];
      let most = 0;
      for (const g of c.around) {
        const B = cones[g].axis, along = dot(A, B), across = 1 - along * along;
        if (across < 1e-12) continue;
        // The two directions at this angle from A and at g's from B.
        const a = (ca - along * cosOf[g]) / across, b = (cosOf[g] - along * ca) / across;
        const up2 = (1 - (a * a + b * b + 2 * a * b * along)) / across;
        if (!(up2 > 0)) continue;
        const up = Math.sqrt(up2), n = cross(A, B);
        for (let side = -1; side <= 1; side += 2) {
          const dx = a * A[0] + b * B[0] + side * up * n[0], dy = a * A[1] + b * B[1] + side * up * n[1], dz = a * A[2] + b * B[2] + side * up * n[2];
          const step = stepAt(ci, dx, dy, dz, g);
          if (!(step > most)) continue;
          const brim = coneForm.exit(dx, dy, dz, coneForm.last) + 0.5 * (c.kappa + insideAt(ci, dx, dy, dz)) - slack;
          if (brim <= heldBy(ci, g, dx, dy, dz)) most = step;
        }
      }
      return most;
    };
    /**
     * The window for cone ci among the others as they stand: the first
     * size from `from` up on whose edge it holds no weight, or the size at
     * which the surface steps least there. With `byCorners`, on its edge
     * and at its corners (`stepAtCorners`).
     * @returns {{ angle: number, step: number, all: number }} step: along
     *   the edge; all: the more of that and the step at the corners
     */
    const fit = (ci, from, byCorners = false) => {
      const c = cones[ci];
      /** @type {null | { angle: number, step: number, all: number }} */
      let best = null;
      let angle = from;
      const sizes = [];
      for (let tries = 0; tries < 48; tries++) {
        sizes.push(angle);
        if (stepOn(ci, angle, c.spokes, true) === 0) {
          const fine = stepOn(ci, angle, c.fine, false);
          // (The corners add to what `astray` says, as the directions before them did.)
          const all = byCorners ? Math.max(fine, stepAtCorners(ci, angle)) : fine;
          if (!best || all < best.all) best = { angle, step: fine, all };
          if (all === 0) break;
        } else stepOn(ci, angle, c.spokes, false);
        // A window wide enough to end beyond ground the cone has strayed
        // onto would have it stand proud there, inside the window: the
        // window stays short of that.
        if (astray) break;
        if (angle >= c.reach) break;
        angle = Math.min(c.reach, WINDOW_MARGIN * angle + WINDOW_PAD);
      }
      if (best) return best;
      // No size passes even the first directions: the least step of all
      // the sizes. Where the cone does not pass the check the windows had
      // before, only a step that counts as none will do, and a size is
      // dropped at the first step over that.
      const most = restsOnNeighbours(ci) ? Infinity : WINDOW_STEP_MOST * body.size;
      for (const size of sizes) {
        let step = stepOn(ci, size, c.spokes, false, most);
        if (step <= most) step = Math.max(step, stepOn(ci, size, c.fine, false, most));
        if (step > most) continue;
        const all = byCorners ? Math.max(step, stepAtCorners(ci, size)) : step;
        if (!best || all < best.all) best = { angle: size, step, all };
      }
      if (!best) refuse();
      return best;
    };
    const refuse = () => {
      throw new Error("form: a spike's cone does not drop out of the blend among its neighbours");
    };
    /** The check the windows had before (see above), once for each cone. */
    const rests = new Map();
    const restsOnNeighbours = (ci) => {
      if (!rests.has(ci)) rests.set(ci, restsNow(ci));
      return rests.get(ci);
    };
    const restsNow = (ci) => {
      const c = cones[ci], coneForm = forms[ci];
      for (let angle = c.guess, tries = 0; tries < 48; tries++) {
        const ca = Math.cos(angle), sa = Math.sin(angle);
        let clear = true;
        for (let k = 0; k < c.spokes.length && clear; k++) {
          const t = c.spokes[k];
          const dx = ca * c.axis[0] + sa * t[0], dy = ca * c.axis[1] + sa * t[1], dz = ca * c.axis[2] + sa * t[2];
          const brim = coneForm.exit(dx, dy, dz, coneForm.last) + 0.5 * (c.kappa + insideAt(ci, dx, dy, dz)) - slack;
          if (brim <= bodyForm.exit(dx, dy, dz, bodyForm.last)) continue;
          clear = c.near.some((g) => brim <= heldBy(ci, g, dx, dy, dz));
        }
        if (clear) return true;
        if (angle >= c.reach) break;
        angle = Math.min(c.reach, WINDOW_MARGIN * angle + WINDOW_PAD);
      }
      return false;
    };
    const steps = new Float64Array(cones.length);
    const set = (ci, { angle, step }) => {
      const wider = angle > angles[ci];
      angles[ci] = angle;
      cosOf[ci] = Math.cos(angle);
      steps[ci] = step;
      return wider;
    };
    for (let ci = 0; ci < cones.length; ci++) set(ci, fit(ci, cones[ci].guess));
    // A cone found to step was looked at before the cones after it had
    // their windows, and may rest on one of those: it is looked at again,
    // from the size it has (others may rest on it), until none widens.
    const settle = () => {
      for (let pass = 0, wider = true; wider && pass < 8; pass++) {
        wider = false;
        for (let ci = 0; ci < cones.length; ci++) {
          if (steps[ci] > 0 && set(ci, fit(ci, angles[ci]))) wider = true;
        }
      }
    };
    settle();
    // Then the corners, with every window as it stands. A cone that steps
    // more at a corner than along its edge is fitted again from the size it
    // has, by its corners too, and takes the wider window where that closes
    // the gap, or most of it. The first of the cones round a gap to widen
    // closes it, and the others are left as they were.
    //
    // The corners only ever widen a window. They refuse no form: a step at
    // a corner that no size closes was there before, unseen, and a form
    // refused goes to the fillet pass. So a wider window is taken only
    // where the cone steps no more along its edge than it did, or no more
    // than counts as none, and what a corner leaves is told in `step`.
    const atCorners = new Float64Array(cones.length);
    const hair = CORNER_STEP_LEAST * body.size, none = WINDOW_STEP_MOST * body.size;
    for (let pass = 0, wider = true; wider && pass < 8; pass++) {
      wider = false;
      for (let ci = 0; ci < cones.length; ci++) {
        const now = stepAtCorners(ci, angles[ci]);
        atCorners[ci] = 0;
        if (!(now > steps[ci] + hair)) continue;
        atCorners[ci] = now;
        const next = fit(ci, angles[ci], true);
        if (!(next.angle > angles[ci]) || next.all > CORNER_GAIN * now || next.step > Math.max(steps[ci], none)) continue;
        set(ci, next);
        atCorners[ci] = next.all;
        wider = true;
      }
      if (wider) settle();
    }
    let step = 0;
    for (let ci = 0; ci < cones.length; ci++) step = Math.max(step, steps[ci], atCorners[ci]);
    for (let ci = 0; ci < cones.length; ci++) {
      if (steps[ci] > WINDOW_STEP_MOST * body.size && !restsOnNeighbours(ci)) refuse();
    }
    return { angles, step };
  };
  return {
    size: body.size,
    /** The widest blend among the cones. */
    widest,
    /** True when some spikes are a cluster. */
    clustered,
    /** The valleys inside a cluster that have a blend of their own (tests). */
    fills,
    /**
     * The most such a valley's blend can raise the surface: half its
     * width (a quarter along the valley's own line). (Where a cluster's
     * cones roll among themselves instead, the form says along each ray
     * how far that raised it: `rolled`.)
     */
    fillRise: fills.reduce((most, f) => Math.max(most, 0.5 * f.w), 0),
    form: (r, widen = 1) => {
      const bodyForm = ballForm(body, r);
      const forms = cones.map((c) => ballForm(c.K, r));
      // How far either side of a ray a cone's direction is read where a
      // cluster's cones roll (an angle): a share of the ball's radius, as
      // seen from the centre.
      const roll = rollOf(r), span = (ROLL_SPAN * r) / body.size;
      const { angles, step } = windowsOf(bodyForm, forms, roll > 0);
      const { pairs: crossing, touched: crosses } = roll > 0 ? crossingIn(r, angles.map((a) => widen * a), bodyForm, forms, roll) : { pairs: null, touched: null };
      const form = blendedForm(
        bodyForm,
        cones.map((c, ci) => ({
          form: forms[ci], kappa: c.kappa, axis: c.axis,
          cosWindow: Math.cos(Math.min(Math.PI, widen * angles[ci])),
          // The rim of the window, where the cone's fillets with the others
          // of its cluster narrow to nothing: as far in from the edge as the
          // window starts outside the spike's corners, and half of what it
          // was widened by.
          rim: widen * (WINDOW_PAD + 0.5 * (angles[ci] - c.guess)),
        })),
        r > 1e-9 * body.size ? r : 0,
        null,
        clustered
          ? roll > 0
            ? { of: cluster, inner: null, innerMost: noInner, roll, span, crossing, crosses }
            : { of: cluster, inner: fills.length ? innerOf() : null, innerMost }
          : null,
      );
      /** The most the surface steps where a cone's window ends, in mm (diagnostics, tests). */
      form.windowStep = step;
      /** How many pairs of cones of one cluster cross where both are asked, and have a fillet between them (diagnostics, tests). */
      form.crossings = crossing ? crossing.size : 0;
      return form;
    },
  };
}

/**
 * Round a dimpled solid's peak, the blend across the pits' valleys is off
 * out to a little past the furthest point of the sphere patches there
 * (this factor), where the parts lie on one another.
 */
const CAP_MARGIN = 1.05;

/**
 * A pit's blend is off on the pit's edges and reaches full width this far
 * in, as a share of the strip a ridge's rounding takes from its faces.
 */
const SIDE_RAMP = 0.25;

/**
 * What a dimpled form may cost. Most planes its pieces may be bounded by in
 * all, beyond their own; and most pieces a ray may have to be put to on
 * average: this many on any solid, or more on one with few faces, up to
 * this many per ray times faces (a solid with few faces has few rays).
 * Past either the form is not worth its build time (at a large radius on a
 * solid with irregular peaks every piece counts halfway round it), and the
 * shape keeps the fillet path.
 */
const PLANES_MOST = 30000;
const PIECES_MOST = 8;
const ASKS_MOST = 2000;

/**
 * A ridge's piece is looked at along this many directions round its
 * window's edge, after `WINDOW_SPOKES` and those toward its pits and their
 * corners: a piece can stand in the blend on a stretch a degree or two
 * long, and the surface steps where a window ends on one.
 */
const PIECE_SPOKES_FINE = 720;

/**
 * A step in the surface where a ridge's piece's window ends that counts as
 * none, as a share of the solid's size: 5 nm on a 100 mm shape, about the
 * least an STL file's numbers can tell apart there. (A piece with a blend
 * width holds a little weight far past where it moves the surface by that
 * much. Windows that reached out for all of it had forms refused that
 * build well.)
 */
const PIECE_STEP_MOST = 1e-7;

/**
 * A dimpled form's blends are no wider than this share of what is left of
 * the nearest face's distance beyond the form's radius.
 */
const BLEND_ROOM = 0.85;

/**
 * Round a peak, pieces whose balls stand further apart than this blend as
 * if they stood this far apart: (distance / diameter)².
 */
const APART_MAX = 0.75;

/**
 * A pit's blend fades in along a valley over this many blend widths from
 * the peak's cap (the fill is a quarter of a width deep), but over no more
 * than this share of the valley.
 */
const TAPER = 1;
const TAPER_MOST = 0.7;

/** Smooth step from 0 at u = 0 to 1 at u = 1, flat at both ends. */
const ease = (u) => (u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u));
const easeSlope = (u) => (u <= 0 || u >= 1 ? 0 : 6 * u * (1 - u));

/**
 * A dimpled solid read as its ridges: a convex base with a pit sunk into
 * every face (`spikeSkeleton` with every apex below its face).
 *
 * Every base edge is a ridge between two pits, every edge from a base
 * corner down to a pit's apex is a valley, and every base corner is a peak
 * where ridges and valleys take turns. The solid is the base less a pyramid
 * per face, so it is not a union of a few convex pieces the way a spiked
 * one is. It is the union of one convex piece per ridge: the ridge's two
 * faces carried on through the solid, cut back by every other face whose
 * plane leaves both of them whole (`planes`). Each piece lies inside the
 * solid, and where a ray leaves the solid it leaves the piece of the face
 * it leaves through.
 *
 * @param {{ positions: Float64Array, faces: number[][], apexStart?: number }} skeleton
 * @param {{ normal: number[], origin: number[], inradius: number }[]} frames
 * @returns {null | {
 *   size: number,
 *   pits: { apex: number, point: number[], dir: number[], faces: number[], ridges: number[], corners: number[],
 *     sharp: number, sides: number[][] }[],
 *   ridges: { a: number, b: number, ends: number[], faces: number[], pits: number[], axis: number[],
 *     bend: number, reach: number, planes: number[], rings: { faces: number[], far: number }[],
 *     tangents: { n: number[], d: number }[], own: number, far: number, near: number[] }[],
 *   corners: { v: number, point: number[], dir: number[], ridges: number[], pits: number[],
 *     valleys: { pit: number, dir: number[], length: number, strip: number, faces: number[] }[],
 *     ball: null | { dir: number[], sine: number } }[],
 * }} null when the skeleton has no record of its apexes or is not dimpled
 *   on every face.
 *
 *   Per pit: the direction to its apex, its ridges and corners, tan² of
 *   half the angle between the faces' normals across its shallowest valley
 *   (`sharp`), and per ridge the unit normal of the plane through the
 *   centre and the ridge, pointing into the pit (`sides`).
 *
 *   Per ridge: its two faces and pits, the direction to its middle, the
 *   tangent of half the angle between its faces' normals (`bend`: a ball
 *   of radius r rounds a strip r·bend wide off each face), the middle's
 *   distance from the centre (`reach`), the other faces that bound its
 *   piece, ring by ring of pits outward from the ridge, with how far from
 *   its axis the piece so bounded is sure to lie inside the solid (`rings`;
 *   `planes` and `far` are the first ring's), the planes that bound it round the
 *   peaks at its ends in place of the other pits' own faces there
 *   (`tangents`), the angle from its axis to its own furthest point
 *   (`own`), and the ridges that share a pit or a corner with it.
 *
 *   Per corner: its ridges and pits, per valley the direction down it,
 *   its length, its two faces and how far down it the ridges' rounded
 *   strips reach per unit of ball radius (`strip`), and the ball that
 *   rests in the peak: the direction from its centre to the corner and
 *   the sine of the angle its faces make with that (`ball`).
 */
export function dimpleParts(skeleton, frames) {
  const first = skeleton.apexStart;
  if (!(first > 0)) return null;
  const { faces, positions } = skeleton;
  let size = 0, nearest = Infinity;
  for (const fr of frames) {
    size = Math.max(size, Math.hypot(...fr.origin));
    nearest = Math.min(nearest, fr.inradius);
  }
  const tol = 1e-9 * (size || 1);
  const at = (v) => [positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]];
  const unit = (p) => {
    const l = Math.hypot(p[0], p[1], p[2]);
    return l > tol ? [p[0] / l, p[1] / l, p[2] / l] : null;
  };
  const angle = (a, b) => Math.acos(Math.max(-1, Math.min(1, dot(a, b))));
  /** How far face q's middle stands over face p's plane (above tol: they meet in a valley). */
  const rise = (p, q) => {
    const n = frames[p].normal, o = frames[p].origin, c = frames[q].origin;
    return n[0] * (c[0] - o[0]) + n[1] * (c[1] - o[1]) + n[2] * (c[2] - o[2]);
  };
  /** tan² of half the angle between two faces' normals. */
  const halfTan2 = (p, q) => {
    const c = dot(frames[p].normal, frames[q].normal);
    return Math.max(0, (1 - c) / Math.max(1e-9, 1 + c));
  };
  const edgeKey = (a, b) => (a < b ? a * 0x100000 + b : b * 0x100000 + a);
  const pitAt = new Map(), ridgeAt = new Map(), spokeAt = new Map(), cornerAt = new Map();
  const pits = [], ridges = [], corners = [];
  for (let fi = 0; fi < faces.length; fi++) {
    const ring = faces[fi];
    if (ring.length !== 3 || !(frames[fi].inradius > tol)) return null;
    const tops = ring.filter((v) => v >= first);
    if (tops.length !== 1) return null;
    const apex = tops[0];
    const [a, b] = ring.filter((v) => v < first);
    let pi = pitAt.get(apex);
    if (pi === undefined) {
      const point = at(apex), dir = unit(point);
      if (!dir) return null;
      pi = pits.length;
      pitAt.set(apex, pi);
      pits.push({ apex, point, dir, faces: [], ridges: [], corners: [], sharp: Infinity, sides: [] });
    }
    pits[pi].faces.push(fi);
    const key = edgeKey(a, b);
    let ri = ridgeAt.get(key);
    if (ri === undefined) {
      ri = ridges.length;
      ridgeAt.set(key, ri);
      ridges.push({
        a, b, ends: [], faces: [], pits: [], axis: [0, 0, 1], bend: 0, reach: 0,
        planes: [], rings: [], tangents: [], own: 0, far: 0, near: [],
      });
    }
    ridges[ri].faces.push(fi);
    ridges[ri].pits.push(pi);
    pits[pi].ridges.push(ri);
    for (const v of [a, b]) {
      let ci = cornerAt.get(v);
      if (ci === undefined) {
        const point = at(v), dir = unit(point);
        if (!dir) return null;
        ci = corners.length;
        cornerAt.set(v, ci);
        corners.push({ v, point, dir, ridges: [], pits: [], valleys: [], ball: null });
      }
      if (!pits[pi].corners.includes(ci)) {
        pits[pi].corners.push(ci);
        corners[ci].pits.push(pi);
      }
      // A pit has valleys, not ridges, from its corners down to its apex.
      const sk = apex * 0x100000 + v;
      const other = spokeAt.get(sk);
      if (other === undefined) {
        spokeAt.set(sk, fi);
        continue;
      }
      if (!(rise(other, fi) > tol)) return null;
      const down = [pits[pi].point[0] - positions[v * 3], pits[pi].point[1] - positions[v * 3 + 1], pits[pi].point[2] - positions[v * 3 + 2]];
      const length = Math.hypot(down[0], down[1], down[2]);
      if (!(length > tol)) return null;
      corners[ci].valleys.push({
        pit: pi, dir: [down[0] / length, down[1] / length, down[2] / length], length, strip: 0, faces: [other, fi],
      });
      pits[pi].sharp = Math.min(pits[pi].sharp, Math.min(SHARP_MAX, halfTan2(other, fi)));
    }
  }
  for (let ri = 0; ri < ridges.length; ri++) {
    const g = ridges[ri];
    // A base edge joins two pits, and never in a valley.
    if (g.faces.length !== 2 || g.pits[0] === g.pits[1] || rise(g.faces[0], g.faces[1]) > tol) return null;
    const A = at(g.a), B = at(g.b);
    const mid = [0.5 * (A[0] + B[0]), 0.5 * (A[1] + B[1]), 0.5 * (A[2] + B[2])];
    const axis = unit(mid);
    if (!axis) return null;
    g.axis = axis;
    g.reach = Math.hypot(mid[0], mid[1], mid[2]);
    g.bend = Math.sqrt(halfTan2(g.faces[0], g.faces[1]));
    g.ends = [cornerAt.get(g.a), cornerAt.get(g.b)];
    for (const ci of g.ends) corners[ci].ridges.push(ri);
  }
  for (const pit of pits) {
    if (pit.ridges.length !== pit.corners.length || !Number.isFinite(pit.sharp)) return null;
    // One side per ridge, in the order of `ridges`.
    for (const ri of pit.ridges) {
      const m = unit(cross(at(ridges[ri].a), at(ridges[ri].b)));
      if (!m) return null;
      pit.sides.push(dot(m, pit.dir) > 0 ? m : [-m[0], -m[1], -m[2]]);
    }
  }
  for (const c of corners) {
    if (c.valleys.length !== c.pits.length) return null;
    for (const val of c.valleys) {
      // How far down this valley the two ridges beside it round its faces.
      for (const fi of val.faces) {
        const u = faces[fi].find((w) => w < first && w !== c.v);
        const g = ridges[ridgeAt.get(edgeKey(c.v, u))];
        const along = unit([positions[u * 3] - c.point[0], positions[u * 3 + 1] - c.point[1], positions[u * 3 + 2] - c.point[2]]);
        if (!along) return null;
        const sx = cross(val.dir, along);
        val.strip = Math.max(val.strip, g.bend / Math.max(1e-6, Math.hypot(sx[0], sx[1], sx[2])));
      }
    }
  }
  // The ball that rests in each peak: the largest that touches the faces
  // there from inside all of them. Its centre lies a fixed way down from
  // the corner per unit of radius, whatever the radius.
  for (const c of corners) {
    const here = [];
    for (const pi of c.pits) for (const fi of pits[pi].faces) if (faces[fi].includes(c.v)) here.push(fi);
    const planes = here.map((fi) => ({ n: frames[fi].normal, d: frames[fi].inradius }));
    let least = Infinity;
    for (const pl of planes) least = Math.min(least, pl.d);
    const u = cross(c.dir, Math.abs(c.dir[0]) < 0.7 ? [1, 0, 0] : [0, 1, 0]);
    const ul = Math.hypot(u[0], u[1], u[2]);
    const w = cross(c.dir, u);
    for (let k = 0; k < 3; k++) {
      const a = (2 * Math.PI * k) / 3, co = Math.cos(a) / ul, sn = Math.sin(a) / ul;
      planes.push({
        n: [0, 1, 2].map((q) => -0.5 * c.dir[q] + 0.8660254037844386 * (co * u[q] + sn * w[q])),
        d: 4 * size,
      });
    }
    const r0 = Math.min(1e-3 * size, 0.25 * least);
    try {
      const K = insetBody(planes, r0);
      let top = -1, best = -Infinity;
      for (let v = 0; v < K.V; v++) {
        let through = true;
        for (const e of K.vertEdges[v]) {
          for (const i of [K.ePi[e], K.ePj[e]]) {
            if (Math.abs(dot(K.planes[i].n, c.point) - K.planes[i].d) > 1e-7 * size) through = false;
          }
        }
        const h = K.cX[v] * c.dir[0] + K.cY[v] * c.dir[1] + K.cZ[v] * c.dir[2];
        if (through && h > best) {
          best = h;
          top = v;
        }
      }
      if (top >= 0) {
        const down = [c.point[0] - K.cX[top], c.point[1] - K.cY[top], c.point[2] - K.cZ[top]];
        const dl = Math.hypot(down[0], down[1], down[2]);
        if (dl > r0) c.ball = { dir: [down[0] / dl, down[1] / dl, down[2] / dl], sine: r0 / dl };
      }
    } catch {
      // no ball: the pieces here keep the pits' own faces
    }
  }
  /** Per pit, the angle from its apex's direction to its furthest corner. */
  const span = pits.map((p) => {
    let most = 0;
    for (const ci of p.corners) most = Math.max(most, angle(p.dir, corners[ci].dir));
    return most;
  });
  for (let ri = 0; ri < ridges.length; ri++) {
    const g = ridges[ri];
    const own = [at(g.a), at(g.b), pits[g.pits[0]].point, pits[g.pits[1]].point];
    // Round each end of the ridge the other pits there bound the piece. A
    // pit's own two faces would do it, but their valley then shows through
    // the piece as a rib where the ridges beside it have rounded away. One
    // plane through the corner does it too: square to the pit's valley and
    // touching the ball that rests in the peak, so every piece there keeps
    // that ball and lies under the valley from the corner down.
    const swapped = new Set();
    /** The pits the rings have reached so far, with the piece's own two. */
    const covered = new Set(g.pits);
    for (const ci of g.ends) {
      const c = corners[ci];
      if (!c.ball) continue;
      for (const val of c.valleys) {
        if (g.pits.includes(val.pit)) continue;
        const n1 = frames[val.faces[0]].normal, n2 = frames[val.faces[1]].normal;
        const along = dot([n1[0] + n2[0], n1[1] + n2[1], n1[2] + n2[2]], c.ball.dir);
        const t = unit([
          n1[0] + n2[0] - along * c.ball.dir[0], n1[1] + n2[1] - along * c.ball.dir[1], n1[2] + n2[2] - along * c.ball.dir[2],
        ]);
        if (!t) continue;
        const k = Math.sqrt(Math.max(0, 1 - c.ball.sine * c.ball.sine));
        const n = [0, 1, 2].map((q) => c.ball.sine * c.ball.dir[q] + k * t[q]);
        const d = dot(n, c.point);
        // It must leave the ridge's own faces whole and the pit's hollow
        // outside, and stand no nearer the centre than the nearest face.
        if (!(d >= nearest - tol) || !own.every((p) => dot(n, p) - d <= tol)) continue;
        const pit = pits[val.pit];
        if (dot(n, pit.point) - d < -tol) continue;
        if (!pit.corners.every((cj) => dot(n, corners[cj].point) - d >= -tol)) continue;
        g.tangents.push({ n, d });
        covered.add(val.pit);
        swapped.add(val.faces[0]);
        swapped.add(val.faces[1]);
      }
    }
    const near = new Set();
    for (const pi of g.pits) for (const rj of pits[pi].ridges) near.add(rj);
    for (const ci of g.ends) for (const rj of corners[ci].ridges) near.add(rj);
    near.delete(ri);
    g.near = [...near];
    for (const p of own) g.own = Math.max(g.own, angle(g.axis, unit(p)));
    // The pits round the ridge's own two, ring by ring: each ring shares a
    // corner with the one before. Every face of theirs that leaves the
    // ridge's own two whole bounds the piece. One such face keeps the
    // piece out of its pit's hollow. Over the pits no ring has reached yet
    // nothing bounds the piece and it stands proud of the solid, so it may
    // be asked only as far from its axis as the nearest of those (`far`).
    const seen = new Set(g.pits);
    let rim = [...g.pits];
    while (rim.length) {
      const next = [];
      for (const pi of rim) {
        for (const ci of pits[pi].corners) {
          for (const qi of corners[ci].pits) {
            if (seen.has(qi)) continue;
            seen.add(qi);
            next.push(qi);
          }
        }
      }
      const ring = g.rings.length === 0 ? [...g.pits, ...next] : next;
      if (!ring.length) break;
      const faces2 = [];
      for (const qi of ring) {
        // (A pit none of whose faces can bound the piece counts as reached
        // all the same: a piece that does stand proud over it is caught
        // when the vertices are moved, and most do not.)
        covered.add(qi);
        for (const fi of pits[qi].faces) {
          if (g.faces.includes(fi) || swapped.has(fi)) continue;
          const fr = frames[fi];
          if (own.every((p) => dot(fr.normal, p) - fr.inradius <= tol)) faces2.push(fi);
        }
      }
      let far = Math.PI;
      for (let qi = 0; qi < pits.length; qi++) {
        if (!covered.has(qi)) far = Math.min(far, angle(g.axis, pits[qi].dir) - span[qi]);
      }
      g.rings.push({ faces: faces2, far: Math.max(0, far) });
      rim = next;
    }
    g.planes = g.rings[0].faces;
    g.far = g.rings[0].far;
  }
  return { size, pits, ridges, corners };
}

/**
 * A blend with a `field` (see {@link blendedForm}) among n pieces with
 * exits `val` and blend widths `kap`, of which those marked in `off` stand
 * apart: what the surface comes to along the ray. (−∞ among none.)
 */
function blendOf(val, kap, off, n) {
  let floor = -Infinity, lone = -Infinity;
  for (let i = 0; i < n; i++) {
    if (kap[i] > 0) continue;
    if (off[i]) lone = Math.max(lone, val[i]);
    else floor = Math.max(floor, val[i]);
  }
  // The water level among the pieces with a width: the level among those
  // whose brims (exit plus half the width) stand above the last level
  // found, until none of them drops out. No lower than the floor.
  let level = -Infinity;
  for (let live = -1; ;) {
    let count = 0, sum = 0, inv = 0;
    for (let i = 0; i < n; i++) {
      if (!(kap[i] > 0) || !(val[i] + 0.5 * kap[i] > level)) continue;
      count++;
      sum += (val[i] + 0.5 * kap[i]) / kap[i];
      inv += 1 / kap[i];
    }
    if (count === 0 || count === live) break;
    live = count;
    level = (sum - 1) / inv;
  }
  level = Math.max(floor, level);
  if (level === -Infinity) return lone;
  // Σ λᵢaᵢ + ½κᵢλᵢ(1 − λᵢ), the floor holding the rest: the level plus ½ Σ κᵢλᵢ².
  let out = level;
  for (let i = 0; i < n; i++) {
    if (!(kap[i] > 0)) continue;
    const up = val[i] + 0.5 * kap[i] - level;
    if (up > 0) out += (0.5 * up * up) / kap[i];
  }
  return Math.max(lone, out);
}

/**
 * The parts of a dimpled solid's form at radius R: one convex piece per
 * ridge ({@link dimpleParts}), each inset by R.
 *
 * Rolled with a ball of radius R a piece has its ridge rounded exactly as
 * a convex solid's edge is, its two faces flat down to the valleys and on
 * under the neighbouring faces, and a sphere patch at each end. On a
 * regular solid all the pieces at one peak share that sphere, so the peak
 * is one ball resting on every face there; on an irregular one their
 * spheres differ, and they are blended as far as they do.
 *
 * Along a ray the form is the blend of {@link blendedForm} over the pieces,
 * with widths that depend on where the ray goes:
 *
 * - **In a pit** the pit's own ridges blend across its valleys, as wide as
 *   the shallowest valley of the pit allows. That width fades out toward
 *   the pit's corners and edges: at a peak the pieces lie on one another
 *   (one sphere), and blending forms that agree would lift the peak, not
 *   fill a valley. So a valley's fill tapers to nothing where it runs up
 *   into a peak's sphere.
 * - **Round a peak** every piece there blends with a width set by how far
 *   apart the pieces' spheres are: none at all on a regular solid.
 * - Everywhere else a piece has no width. A ridge of the ray's own pit is
 *   then a floor under those that have one (inside a peak's cap its face
 *   meets the peak's pieces in a valley, which their width rounds). Any
 *   other piece stands apart (see {@link blendedForm}): it lies under the
 *   pieces of the pit, often level with one of their faces, and is the
 *   surface only where it stands above them.
 *
 * A piece is asked only about rays inside its window, a cap about the
 * middle of its ridge that holds its own two faces and the peaks at its
 * ends, widened until the surface is the same without the piece all along
 * the window's edge. It is bounded by the faces of one ring of pits round
 * its ridge, and by further rings when its window has to reach past that
 * one.
 *
 * `form` throws an error marked `formRefused` when the pieces would need
 * too many planes or too many of them would have to be asked about each
 * ray (a large radius on a solid with irregular peaks): the caller tries a
 * smaller radius.
 *
 * @param {NonNullable<ReturnType<typeof dimpleParts>>} parts
 * @param {{ normal: number[], inradius: number }[]} frames
 * @param {number} R  how far the pieces are inset
 * @param {number} [blendR]  the radius the blend widths are sized for
 *   (an inner skin's pieces are inset by the wall but blend like the outer)
 * @param {{ caps: object[] } | null} [like]  the outer skin's forms, whose
 *   peaks an inner skin's blend follows
 * @returns {{ size: number, widest: number, caps: { rho0: number, rho1: number, kappa: number }[],
 *   form: (r: number, widen?: number) => ReturnType<typeof blendedForm> }}
 *   `widen` scales every window (tests)
 */
export function dimpledForms(parts, frames, R, blendR = R, like = null) {
  const { pits, ridges, corners, size } = parts;
  const tiny = 1e-9 * size;
  // A blend lifts the surface by up to half its width, whatever is left of
  // the form under it. As the radius nears the nearest face's distance the
  // form shrinks toward a ball about the centre, and the blend has to
  // narrow with it or the fill outgrows the form.
  let nearest = Infinity;
  for (const fr of frames) nearest = Math.min(nearest, fr.inradius);
  const room = BLEND_ROOM * Math.max(0, nearest - blendR);
  const flank = (fi) => ({ n: frames[fi].normal, d: frames[fi].inradius });
  const angleTo = (a, p) => {
    const c = dot(a, p) / Math.hypot(p[0], p[1], p[2]);
    return Math.acos(Math.max(-1, Math.min(1, c)));
  };
  const frame = (axis) => {
    const u = cross(axis, Math.abs(axis[0]) < 0.7 ? [1, 0, 0] : [0, 1, 0]);
    const ul = Math.hypot(u[0], u[1], u[2]);
    return { u: [u[0] / ul, u[1] / ul, u[2] / ul], w: cross(axis, [u[0] / ul, u[1] / ul, u[2] / ul]) };
  };
  /**
   * The pieces inset, and everything sized from them. A piece is bounded
   * by the faces of `level` rings of pits round its ridge, and may be asked
   * about rays as far out as those pits reach. Past the last ring it is
   * bounded by every face that leaves its own two whole, lies inside the
   * solid all the way round, and may be asked about any ray.
   */
  const build = (level) => {
    const whole = ridges.every((g) => level >= g.rings.length);
    if (level > 1 && ridges.every((g) => level > g.rings.length)) throw tooFar();
    let work = 0;
    const ringsOf = (g) => g.rings.slice(0, level);
    for (const g of ridges) for (const ring of ringsOf(g)) work += ring.faces.length;
    if (work > PLANES_MOST) throw tooFar();
    const bodies = ridges.map((g) => {
      const planes = [...g.faces, ...ringsOf(g).flatMap((ring) => ring.faces)].map(flank).concat(g.tangents);
      // Close the piece far below the centre: no ray inside its window
      // reaches these three planes.
      const { u, w } = frame(g.axis);
      for (let k = 0; k < 3; k++) {
        const a = (2 * Math.PI * k) / 3, c = Math.cos(a), sn = Math.sin(a);
        planes.push({
          n: [0, 1, 2].map((q) => -0.5 * g.axis[q] + 0.8660254037844386 * (c * u[q] + sn * w[q])),
          d: 4 * size,
        });
      }
      return insetBody(planes, R);
    });

    // Round each corner: how far the sphere patches of the pieces there
    // reach (rho0), how far past them the ridges' rounded strips still hold
    // the valleys (rho1), and how far apart the pieces' spheres are (kappa).
    const caps = like ? like.caps : corners.map((c) => {
      let rho = 0;
      const centres = [];
      for (const ri of c.ridges) {
        const K = bodies[ri];
        /** The planes that meet at corner v of K. */
        const planesAt = (v) => {
          const out = [];
          for (const e of K.vertEdges[v]) for (const i of [K.ePi[e], K.ePj[e]]) if (!out.includes(i)) out.push(i);
          return out;
        };
        const here = (v) => planesAt(v).every((i) => Math.abs(dot(K.planes[i].n, c.point) - K.planes[i].d) <= 1e-7 * size);
        const along = (v) => K.cX[v] * c.dir[0] + K.cY[v] * c.dir[1] + K.cZ[v] * c.dir[2];
        let top = -1, any = false;
        for (let v = 0; v < K.V; v++) if (here(v)) {
          any = true;
          if (top < 0 || along(v) > along(top)) top = v;
        }
        // (At a large radius no corner of the inset piece lies on this
        // corner's own planes alone: take the one furthest toward it.)
        if (!any) for (let v = 0; v < K.V; v++) if (top < 0 || along(v) > along(top)) top = v;
        for (let v = 0; v < K.V; v++) {
          if (any ? !here(v) : v !== top) continue;
          const centre = [K.cX[v], K.cY[v], K.cZ[v]];
          if (Math.hypot(centre[0], centre[1], centre[2]) <= blendR) rho = Math.PI;
          else rho = Math.max(rho, angleTo(c.dir, centre));
          for (const i of planesAt(v)) {
            const n = K.planes[i].n;
            rho = Math.max(rho, angleTo(c.dir, [centre[0] + blendR * n[0], centre[1] + blendR * n[1], centre[2] + blendR * n[2]]));
          }
        }
        centres.push([K.cX[top], K.cY[top], K.cZ[top]]);
      }
      let apart = 0;
      for (let i = 0; i < centres.length; i++) {
        for (let j = 0; j < i; j++) {
          apart = Math.max(apart, Math.hypot(centres[i][0] - centres[j][0], centres[i][1] - centres[j][1], centres[i][2] - centres[j][2]));
        }
      }
      // Two balls of radius r with centres δ apart cross in a groove
      // r·(1 − √(1 − q)) deep, q = (δ / 2r)²: the depth to the cylinder that
      // wraps them both. The blend lifts a crossing by a quarter of its
      // width, so four times that fills the groove level.
      const q = blendR > tiny ? (apart / (2 * blendR)) ** 2 : 0;
      const kappa = q > 1e-9 ? Math.min(room, 4 * blendR * (1 - Math.sqrt(1 - Math.min(q, APART_MAX)))) : 0;
      const rho0 = Math.min(Math.PI, CAP_MARGIN * rho);
      let end = rho0;
      for (const val of c.valleys) {
        const s = Math.min(val.length, blendR * val.strip);
        end = Math.max(end, angleTo(c.dir, [c.point[0] + s * val.dir[0], c.point[1] + s * val.dir[1], c.point[2] + s * val.dir[2]]));
      }
      return { rho0, rho1: Math.max(0.5 * rho0, end - rho0, 1e-6), kappa };
    });

    // Blend width across each pit's valleys, and how far in from each of
    // its edges that width is whole (as the sine of the angle from the plane
    // through the centre and the edge).
    const kappa0 = pits.map((p) => Math.min(room, BLEND * blendR * p.sharp));
    const sideWidth = pits.map((p) => p.ridges.map((ri, k) => {
      const g = ridges[ri];
      return Math.min(SIDE_RAMP * blendR * g.bend / g.reach, 0.5 * dot(p.sides[k], p.dir));
    }));
    const across = pits.map((p, pi) => p.ridges.map((ri) => ridges[ri].pits[0] === pi ? ridges[ri].pits[1] : ridges[ri].pits[0]));
    let widest = 0, capWidest = 0;
    for (const k of kappa0) widest = Math.max(widest, k);
    for (const c of caps) capWidest = Math.max(capWidest, c.kappa);

    // The same, flat: every ray reads them.
    const P = pits.length, C = corners.length, M = ridges.length;
    const pitFrom = new Int32Array(P + 1);
    for (let p = 0; p < P; p++) pitFrom[p + 1] = pitFrom[p] + pits[p].ridges.length;
    const sideN = new Float64Array(3 * pitFrom[P]), sideW = new Float64Array(pitFrom[P]);
    const sideTo = new Int32Array(pitFrom[P]), sideAt = new Int32Array(pitFrom[P]);
    // Round each of a pit's corners its blend fades in from the edge of the
    // peak's cap: at least as far as the ridges' rounded strips hold the
    // valley there, and far enough that the fill, a quarter of the width
    // deep, rises gently along the valley (a deep fill that came in at once
    // would stand in the valley like a bead under the peak).
    const pitRamp = new Float64Array(pitFrom[P]), pitCosOut = new Float64Array(pitFrom[P]);
    for (let p = 0; p < P; p++) {
      for (let k = 0; k < pits[p].ridges.length; k++) {
        const q = pitFrom[p] + k, c = pits[p].corners[k];
        sideN.set(pits[p].sides[k], 3 * q);
        sideW[q] = sideWidth[p][k];
        sideTo[q] = across[p][k];
        sideAt[q] = c;
        const whole = angleTo(corners[c].dir, pits[p].point);
        const gentle = Math.min(TAPER * kappa0[p] / Math.hypot(...corners[c].point), TAPER_MOST * Math.max(0, whole - caps[c].rho0));
        pitRamp[q] = Math.max(caps[c].rho1, gentle, 1e-6);
        pitCosOut[q] = Math.cos(Math.min(Math.PI, caps[c].rho0 + pitRamp[q]));
      }
    }
    const cornerDir = new Float64Array(3 * C), capCosIn = new Float64Array(C), capCosOut = new Float64Array(C);
    const capIn = new Float64Array(C), capRamp = new Float64Array(C), capK = new Float64Array(C);
    for (let c = 0; c < C; c++) {
      cornerDir.set(corners[c].dir, 3 * c);
      capIn[c] = caps[c].rho0;
      capRamp[c] = caps[c].rho1;
      capCosIn[c] = Math.cos(caps[c].rho0);
      capCosOut[c] = Math.cos(Math.min(Math.PI, caps[c].rho0 + caps[c].rho1));
      capK[c] = caps[c].kappa;
    }
    const ridgePits = new Int32Array(2 * M), ridgeEnds = new Int32Array(2 * M);
    for (let i = 0; i < M; i++) {
      ridgePits.set(ridges[i].pits, 2 * i);
      ridgeEnds.set(ridges[i].ends, 2 * i);
    }

    /**
     * The blend widths along a ray: see {@link blendedForm}'s `field`.
     * @param {Int32Array[] | null} lists  per pit, the pieces whose window
     *   reaches into it (null: every piece is looked at)
     */
    const fieldOf = (lists = null) => {
      let dX = 0, dY = 0, dZ = 1, pit = 0, G = 0, stamp = 0, sloped = 0;
      const gG = [0, 0, 0];
      const capStamp = new Int32Array(C), capStep = new Float64Array(C), capU = new Float64Array(C), capCos = new Float64Array(C);
      /** Per corner of the ray's pit: how far its blend has faded in (0 to 1), and the smooth step of that. */
      const inU = new Float64Array(pitFrom[P]), inStep = new Float64Array(pitFrom[P]);
      /** 0 inside corner c's cap, 1 clear of it. */
      const clearOf = (c) => {
        if (capStamp[c] !== stamp) {
          capStamp[c] = stamp;
          const cs = cornerDir[3 * c] * dX + cornerDir[3 * c + 1] * dY + cornerDir[3 * c + 2] * dZ;
          capCos[c] = cs;
          if (cs >= capCosIn[c]) {
            capU[c] = 0; capStep[c] = 0;
          } else if (cs <= capCosOut[c]) {
            capU[c] = 1; capStep[c] = 1;
          } else {
            const u = (Math.acos(cs) - capIn[c]) / capRamp[c];
            capU[c] = u; capStep[c] = ease(u);
          }
        }
        return capStep[c];
      };
      /** Adds k · ∇(angle from corner c) to out. */
      const addTurn = (c, k, out) => {
        const cs = capCos[c], sn = Math.sqrt(Math.max(0, 1 - cs * cs));
        if (!(sn > 1e-12)) return;
        const f = -k / sn;
        out[0] += f * (cornerDir[3 * c] - cs * dX); out[1] += f * (cornerDir[3 * c + 1] - cs * dY); out[2] += f * (cornerDir[3 * c + 2] - cs * dZ);
      };
      const field = {
        at(dx, dy, dz) {
          dX = dx; dY = dy; dZ = dz;
          stamp++;
          // The pit this ray runs through: from the last one, across the
          // edge the ray lies furthest outside.
          let p = pit;
          for (let step = 0; step < 4 * P; step++) {
            let worst = -1e-12, go = -1;
            for (let q = pitFrom[p]; q < pitFrom[p + 1]; q++) {
              const v = sideN[3 * q] * dx + sideN[3 * q + 1] * dy + sideN[3 * q + 2] * dz;
              if (v < worst) {
                worst = v;
                go = q;
              }
            }
            if (go < 0) break;
            p = sideTo[go];
          }
          pit = p;
          let g = kappa0[p] > tiny ? 1 : 0;
          for (let q = pitFrom[p]; q < pitFrom[p + 1] && g > 0; q++) {
            const c = sideAt[q];
            const cs = cornerDir[3 * c] * dx + cornerDir[3 * c + 1] * dy + cornerDir[3 * c + 2] * dz;
            if (cs >= capCosIn[c]) {
              g = 0;
              break;
            }
            if (cs > pitCosOut[q]) {
              const u = (Math.acos(cs) - capIn[c]) / pitRamp[q];
              inU[q] = u; inStep[q] = ease(u);
              g *= inStep[q];
            } else {
              inU[q] = 1; inStep[q] = 1;
            }
            if (!(sideW[q] > 1e-12) || !(g > 0)) continue;
            const v = sideN[3 * q] * dx + sideN[3 * q + 1] * dy + sideN[3 * q + 2] * dz;
            if (v < sideW[q]) g *= ease(v / sideW[q]);
          }
          G = g;
        },
        /** The pit the ray runs through. */
        pit: () => pit,
        /** Whether piece i stands apart along the ray: it has no width there and is not a ridge of the ray's pit. */
        apart: (i) => ridgePits[2 * i] !== pit && ridgePits[2 * i + 1] !== pit,
        kappa(i) {
          let k = G > 0 && (ridgePits[2 * i] === pit || ridgePits[2 * i + 1] === pit) ? kappa0[pit] * G : 0;
          if (capWidest > 0) {
            const c0 = ridgeEnds[2 * i], c1 = ridgeEnds[2 * i + 1];
            if (capK[c0] > 0) k += capK[c0] * (1 - clearOf(c0));
            if (capK[c1] > 0) k += capK[c1] * (1 - clearOf(c1));
          }
          return k > tiny ? k : 0;
        },
        slope(i, weight, sum) {
          if (G > 0 && (ridgePits[2 * i] === pit || ridgePits[2 * i + 1] === pit)) {
            if (sloped !== stamp) {
              // ∇G by the product rule: every factor is above zero here.
              sloped = stamp;
              gG[0] = 0; gG[1] = 0; gG[2] = 0;
              for (let q = pitFrom[pit]; q < pitFrom[pit + 1]; q++) {
                const c = sideAt[q];
                if (inU[q] < 1) {
                  capCos[c] = cornerDir[3 * c] * dX + cornerDir[3 * c + 1] * dY + cornerDir[3 * c + 2] * dZ;
                  addTurn(c, (G / inStep[q]) * easeSlope(inU[q]) / pitRamp[q], gG);
                }
                if (!(sideW[q] > 1e-12)) continue;
                const mx = sideN[3 * q], my = sideN[3 * q + 1], mz = sideN[3 * q + 2];
                const v = mx * dX + my * dY + mz * dZ, u = v / sideW[q];
                const f = u < 1 ? (G / ease(u)) * easeSlope(u) / sideW[q] : 0;
                if (f !== 0) {
                  gG[0] += f * (mx - v * dX); gG[1] += f * (my - v * dY); gG[2] += f * (mz - v * dZ);
                }
              }
            }
            const k = weight * kappa0[pit];
            sum[0] += k * gG[0]; sum[1] += k * gG[1]; sum[2] += k * gG[2];
          }
          if (capWidest > 0) {
            for (let e = 0; e < 2; e++) {
              const c = ridgeEnds[2 * i + e];
              if (!(capK[c] > 0)) continue;
              clearOf(c);
              addTurn(c, (-weight * capK[c] * easeSlope(capU[c])) / capRamp[c], sum);
            }
          }
        },
      };
      if (lists) field.near = () => lists[pit];
      return field;
    };

    // The window each piece starts from: its own corners and the peaks at
    // its ends, no further than the piece is sure to lie inside the solid.
    // Every ray through a pit lies in the first window of the ridge whose
    // face it crosses (a cap that holds a triangle's corners holds the
    // triangle).
    const firstWindow = ridges.map((g) => {
      let angle = g.own + WINDOW_PAD;
      for (const ci of g.ends) angle = Math.max(angle, angleTo(g.axis, corners[ci].dir) + caps[ci].rho0 + caps[ci].rho1);
      return Math.min(g.rings[Math.min(level, g.rings.length) - 1].far, angle);
    });
    const cosFirst = firstWindow.map((a) => Math.cos(a));

    /**
     * A piece's window among one set of forms: from its first, widened
     * until the surface is the same without the piece all along the
     * window's edge ({@link blendOf}). The pieces it is put among there
     * are those that share a pit or a corner with it, and the ridges of the
     * ray's pit whose first window holds the ray: these are asked about the
     * ray whatever window they end with, and in a pit further off they are
     * what the piece lies under.
     * @param {Int32Array} seen  per piece, the look it was last asked in
     */
    const windowOf = (forms, field, ri, vals, kaps, offs, seen) => {
      const g = ridges[ri], own = forms[ri];
      const { u, w } = frame(g.axis);
      const spokes = [];
      const spoke = (p) => {
        const ad = dot(g.axis, p);
        const t = [p[0] - ad * g.axis[0], p[1] - ad * g.axis[1], p[2] - ad * g.axis[2]];
        const tl = Math.hypot(t[0], t[1], t[2]);
        if (tl > 1e-9) spokes.push([t[0] / tl, t[1] / tl, t[2] / tl]);
      };
      for (const pi of g.pits) {
        spoke(pits[pi].dir);
        for (const ci of pits[pi].corners) spoke(corners[ci].dir);
      }
      for (let k = 0; k < WINDOW_SPOKES; k++) {
        const a = (2 * Math.PI * k) / WINDOW_SPOKES, c = Math.cos(a), sn = Math.sin(a);
        spokes.push([0, 1, 2].map((q) => c * u[q] + sn * w[q]));
      }
      // (Last, and in order round the axis: most edges that fail do so
      // along the few directions before these.)
      for (let k = 0; k < PIECE_SPOKES_FINE; k++) {
        const a = (2 * Math.PI * (k + 0.5)) / PIECE_SPOKES_FINE, c = Math.cos(a), sn = Math.sin(a);
        spokes.push([0, 1, 2].map((q) => c * u[q] + sn * w[q]));
      }
      // The pieces beside this one, in the order they are asked along a
      // ray: the one that last showed the piece changes nothing goes
      // first, and along most rays shows it again without the rest being
      // asked.
      const beside = g.near.slice();
      const none = PIECE_STEP_MOST * size;
      let n = 0, v = 0, k = 0, brim = 0, apart = false;
      /** Asks piece rj about the ray: true where that piece alone shows this one changes nothing. */
      const under = (rj, dx, dy, dz) => {
        const a = forms[rj].exit(dx, dy, dz, forms[rj].last), kj = field.kappa(rj);
        const far = !(kj > 0) && field.apart(rj);
        vals[n] = a;
        kaps[n] = kj;
        offs[n++] = far ? 1 : 0;
        // Standing apart, it changes nothing under any piece as high.
        if (apart) return v - a <= none;
        // Otherwise, where its brim is no higher than the water level, and
        // that is no lower than a piece with a width less half of it, or
        // than a floor.
        return !far && brim - (a - 0.5 * kj) <= (k > 0 ? 0 : none);
      };
      /** Whether the surface along a ray is another with the piece than without. */
      const stands = (dx, dy, dz) => {
        field.at(dx, dy, dz);
        k = field.kappa(ri);
        apart = !(k > 0) && field.apart(ri);
        v = own.exit(dx, dy, dz, own.last);
        brim = v + 0.5 * k;
        n = 0;
        const look = ++seen[M];
        seen[ri] = look;
        for (const rj of pits[field.pit()].ridges) {
          if (rj === ri || dx * ridges[rj].axis[0] + dy * ridges[rj].axis[1] + dz * ridges[rj].axis[2] < cosFirst[rj]) continue;
          seen[rj] = look;
          if (under(rj, dx, dy, dz)) return false;
        }
        for (let q = 0; q < beside.length; q++) {
          const rj = beside[q];
          if (seen[rj] === look || !under(rj, dx, dy, dz)) continue;
          for (let t = q; t > 0; t--) beside[t] = beside[t - 1];
          beside[0] = rj;
          return false;
        }
        const without = blendOf(vals, kaps, offs, n);
        vals[n] = v;
        kaps[n] = k;
        offs[n] = apart ? 1 : 0;
        return blendOf(vals, kaps, offs, n + 1) - without > none;
      };
      const most = g.rings[Math.min(level, g.rings.length) - 1].far;
      if (most < g.own) throw reach();
      let angle = firstWindow[ri];
      for (let tries = 0; tries < 48; tries++) {
        const ca = Math.cos(angle), sa = Math.sin(angle);
        let clear = true;
        for (let q = 0; q < spokes.length && clear; q++) {
          const t = spokes[q];
          clear = !stands(ca * g.axis[0] + sa * t[0], ca * g.axis[1] + sa * t[1], ca * g.axis[2] + sa * t[2]);
        }
        if (clear) return angle;
        if (angle >= most) break;
        angle = Math.min(most, WINDOW_MARGIN * angle + WINDOW_PAD);
      }
      // At π the window is the whole sphere: the piece is asked everywhere.
      if (most >= Math.PI) return Math.PI;
      throw reach();
    };
    return {
      /** The widest blend a piece can have. */
      widest: widest + capWidest,
      caps,
      form: (r, widen = 1) => {
        const forms = bodies.map((K) => ballForm(K, r));
        const probe = fieldOf();
        const vals = [], kaps = [], offs = [], seen = new Int32Array(M + 1);
        const windows = ridges.map((_, ri) => Math.min(Math.PI, widen * windowOf(forms, probe, ri, vals, kaps, offs, seen)));
      // How many windows hold a ray, on average: the pieces asked about it.
      let asked = 0;
      for (const w of windows) asked += 0.5 * (1 - Math.cos(w));
      if (asked > Math.max(PIECES_MOST, ASKS_MOST / frames.length) * widen * widen) throw tooFar();
        // Per pit, the pieces whose window reaches into it: its own ridges
        // first (they stand highest there, and rule most of the rest out).
        const lists = pits.map((p, pi) => {
          let span = 0;
          for (const ci of p.corners) span = Math.max(span, angleTo(p.dir, corners[ci].dir));
          const own = [], rest = [];
          for (let ri = 0; ri < M; ri++) {
            if (ridges[ri].pits.includes(pi)) own.push(ri);
            else if (angleTo(p.dir, ridges[ri].axis) <= windows[ri] + span + 1e-9) rest.push(ri);
          }
          return Int32Array.from(own.concat(rest));
        });
        return blendedForm(
          null,
          ridges.map((g, ri) => ({ form: forms[ri], kappa: 0, axis: g.axis, cosWindow: Math.cos(windows[ri]) })),
          r > 1e-9 * size ? r : 0,
          fieldOf(lists),
        );
      },
    };
  };
  /** A piece's window has to reach past the pits that bound it: more rings of them are needed. */
  function reach() {
    const err = new Error("form: a ridge's piece does not drop out of the blend among the pits round it");
    err.reach = true;
    return err;
  }
  /** The form asks too much: the caller keeps the fillet path. */
  function tooFar() {
    const err = new Error("form: a dimpled solid's pieces reach too far round it to be worth building");
    err.formRefused = true;
    return err;
  }
  // Pieces bounded by one ring of pits serve while each drops out of the
  // blend within that ring. At a large radius they do not: the pieces have
  // shrunk toward one ball about the centre and each counts far round the
  // solid. Then they take another ring, and another.
  let level = 1, set = build(level);
  return {
    size,
    get widest() {
      return set.widest;
    },
    get caps() {
      return set.caps;
    },
    form(r, widen = 1) {
      for (;;) {
        try {
          return set.form(r, widen);
        } catch (err) {
          if (!err.reach) throw err;
          set = build(++level);
        }
      }
    },
  };
}

/**
 * How far a blended form may rise above the plain solid along a ray before
 * it counts as proud of it (`apply` says why). A dimpled form: six tenths
 * of its widest blend. A spiked one: three quarters of its widest blend,
 * and what the blends of the valleys inside a cluster add.
 */
const proudSlack = (widest, fillRise, size, dimpled) => (dimpled ? 0.6 : 0.75) * widest + fillRise + 1e-6 * size;

/**
 * Smooth as a form: the shell is laid out on the plain faces (borders,
 * openings, rim roundovers, both skins), then every vertex moves along its
 * ray from the centre onto the rolling-ball form.
 *
 * Moving along rays keeps the layout's order around every face, so the
 * mesh keeps its structure and openings stay where they were as seen from
 * the centre. The rim rides on the curved surface, so the border width no
 * longer limits how far Smooth can go.
 *
 * Rounding adds its millimetres to the form radius: the outer edges are
 * one rolling-ball surface, not a second strip laid over the first.
 *
 * The inner skin gets its own form. Scaled walls: the outer form scaled.
 * Even walls: the outer form moved in by the wall, which is the same inset
 * body with a smaller ball, or the plain inner faces (sharp) while the
 * form radius is no more than the wall.
 *
 * The shaper also says where the plain layout needs vertices: `step` is
 * the most the form's normal may turn between neighbours, so facets stay
 * even across flat, cylinder and sphere parts whatever the radius.
 *
 * @param {{ positions: Float64Array, faces: number[][] }} skeleton  in mm
 * @param {{ normal: number[], origin: number[], inradius: number }[]} frames
 * @param {{
 *   smoothFrac: number, roundingMm: number, edgeDiv: number,
 *   hollow: boolean, even: boolean, wallMm: number, scale: number|null,
 *   shareUnder?: number, proudAt?: number[][],
 * }} opts  scale: the inner skin's scale under Scaled walls; shareUnder: the
 *   share of the radius asked for that the form must stay under (the caller
 *   found the form at that share to stand proud of the solid, see `apply`);
 *   proudAt: the points of the plain solid where it and the forms before it
 *   did (a dimpled form is made at the largest share at which it stands
 *   proud at none of them)
 * @returns {null | object} null when the shape is neither convex, spiked
 *   on every face nor dimpled on every face, or its inset bodies cannot
 *   be built (the caller keeps the fillet path)
 */
export function smoothShaper(skeleton, frames, opts) {
  const {
    smoothFrac, roundingMm, edgeDiv, hollow, even, wallMm, scale, valleyBlends = true, blendClusters = true,
    shareUnder = Infinity, proudAt = [],
  } = opts;
  // A convex solid is one inset body. A spiked one is a body and a cone
  // per spike, blended; a dimpled one a piece per ridge, blended. Anything
  // else keeps the fillet path.
  // (formShapeHolds asks the same.)
  const convex = isConvexSkeleton(skeleton, frames);
  const spikes = convex ? null : spikeParts(skeleton, frames);
  const dimples = convex || spikes ? null : dimpleParts(skeleton, frames);
  const parts = spikes ?? dimples;
  if (parts === null && !convex) return null;
  const planes = frames.map((f) => ({ n: f.normal, d: f.inradius }));
  let rEnd = Infinity;
  for (const p of planes) rEnd = Math.min(rEnd, p.d);
  if (spikes) for (const e of spikes.edges) if (e.valley) rEnd = Math.min(rEnd, e.d);
  const asked = Math.min(smoothFrac * rEnd + Math.max(0, roundingMm), FORM_MAX * rEnd);
  // The hull behind an inset body can fail on one radius and not on its
  // neighbours (see dualHullTriangles): step down by up to half a percent.
  /** @type {null | { size: number, outer: any, innerEven: any, widest: number, fillRise: number }} */
  let made = null;
  /** A spiked form's valleys inside a cluster have blends of their own, and the faces those lie on. */
  let filled = false;
  /** Some of a spiked form's spikes are a cluster. */
  let clustered = false;
  const blendFaces = new Set();
  let R = asked;
  // A dimpled form can cost too much at a large radius (`dimpledForms`).
  // Then Smooth goes as far as the largest of these shares of the radius
  // asked for at which it does not: the surface stops changing there
  // instead of falling back to the fillet path's sharper one.
  // A form that stood proud of its solid once the shell was on it (`apply`)
  // is asked for again under the share it had: the next of these in turn.
  // (Under it by more than the rounding of a share worked back from its radius.)
  const lower = [0.85, 0.7, 0.55, 0.4, 0.25].filter((k) => k < shareUnder - 1e-6);
  const shares = shareUnder > 1 ? [1, 0.999, 0.998, 0.995] : lower.splice(0, 1);
  /** True when a form stands proud of the solid at a place an earlier one did, as `apply` finds it. */
  const proudStill = (form, of) => {
    const slack = proudSlack(of.widest, of.fillRise ?? 0, of.size, dimples !== null) + (form.rolled ?? 0);
    return proudAt.some((p) => {
      const l = Math.hypot(p[0], p[1], p[2]);
      return form.exit(p[0] / l, p[1] / l, p[2] / l, form.last) > l + slack;
    });
  };
  const refused = () => {
    const err = new Error("form: a part stands proud of the solid");
    err.formRefused = true;
    return err;
  };
  // Most dimpled forms that stand proud do so at any radius: a piece that
  // no face of some pit bounds (`dimpledForms`). So the smallest share is
  // looked at first, and where the form stands proud at those places even
  // there, none of the shares is tried. (One between could pass, for what
  // a form is allowed grows with its blends. It would bulge all the same.)
  if (dimples && proudAt.length && lower.length) {
    let least = null;
    try {
      const r = asked * lower[lower.length - 1];
      const low = dimpledForms(dimples, frames, r);
      least = proudStill(low.form(r), low);
    } catch {
      // It cannot be made, which says nothing of the larger ones.
    }
    if (least) return null;
  }
  for (let at = 0; at < shares.length; at++) {
    const k = shares[at];
    try {
      const r = asked * k;
      let size, form, made0 = null;
      if (parts) {
        made0 = spikes ? spikedForms(spikes, frames, r, r, valleyBlends, blendClusters) : dimpledForms(dimples, frames, r);
        ({ size, form } = made0);
        if (spikes && made0.fills.length) filled = true;
        if (spikes && made0.clustered) clustered = true;
        if (spikes) for (const f of made0.fills) for (const fi of f.faces) blendFaces.add(fi);
      } else {
        const K = insetBody(planes, r);
        size = K.size;
        form = (q) => ballForm(K, q);
      }
      // Even walls: the inner skin is the outer form moved in by the wall.
      // Past the wall's own radius that is the same parts with a smaller
      // ball. Up to it, a convex solid keeps its plain inner faces, which
      // are exactly that. A spiked one cannot: its plain inner skin is
      // not laid out from the centre, and a thin spike's rounded tip
      // comes down through it. Its parts are inset by the wall instead,
      // sharp.
      // (The outer skin first: a dimpled form's inner skin follows its peaks.)
      const outerForm = dimples ? form(r) : null;
      // Proud where a larger one was: the next share down.
      if (outerForm && proudAt.length && proudStill(outerForm, made0)) throw refused();
      let innerEven = null;
      if (hollow && even) {
        if (r > wallMm) innerEven = form(r - wallMm);
        else if (spikes) {
          const inner = spikedForms(spikes, frames, wallMm, r, valleyBlends, blendClusters);
          if (inner.fills.length) filled = true;
          for (const f of inner.fills) for (const fi of f.faces) blendFaces.add(fi);
          innerEven = inner.form(0);
        }
        else if (dimples) innerEven = dimpledForms(dimples, frames, wallMm, r, made0).form(0);
      }
      made = {
        size, outer: outerForm ?? form(r), innerEven, widest: parts ? made0.widest : 0,
        fillRise: made0?.fillRise ?? 0,
      };
      R = r;
      break;
    } catch (err) {
      if (err?.formRefused) {
        if (!lower.length) return null;
        shares.length = at + 1;
        shares.push(lower.shift());
      }
      // Otherwise try the next radius.
    }
  }
  // A form that cannot be made with the blends of the valleys inside a
  // cluster is made without them.
  // First, though, one whose clusters blend is made with clusters that do
  // not.
  if (!made && clustered && blendClusters) return smoothShaper(skeleton, frames, { ...opts, blendClusters: false });
  if (!made) return filled ? smoothShaper(skeleton, frames, { ...opts, valleyBlends: false }) : null;
  const { outer, innerEven } = made;
  const size = made.size;
  const snap = 1e-12 * size;

  let step = (Math.max(5, Math.min(15, 75 / Math.max(1, edgeDiv))) * Math.PI) / 180;
  // A spiked form is curved nearly everywhere, and at a small radius an
  // arc needs fewer facets than that to stay within a hundredth of a
  // millimetre of true: a chord across an angle θ of radius R sags Rθ²/8.
  if (parts) step = Math.max(step, Math.min(STEP_MAX, Math.sqrt((8 * SAG) / R)));

  /**
   * Turning of the form's normal along the plain segment a→b, as
   * cumulative angle at nodes that are close enough to follow it.
   */
  // How far the normal may turn between two looks along a segment, in
  // steps, before the stretch between them is looked at again. A dimpled
  // form has several times a convex one's rays, and a coarser look moves
  // its rings by less than its facets vary anyway.
  const fine = dimples ? 0.75 : 0.5;
  const profile = (form, a, b, base, beside = null, probe = false) => {
    const us = [base[0]], ts = [0];
    let cum = 0;
    // A form blended from parts can have creases. A dimpled one keeps some
    // of its valleys sharp. A spiked one has them where two cones with no
    // blend cross over a ridge their spikes share, and where a cone still
    // holds weight at the edge of its window (both found on truncated
    // solids). On a crease the normal is that of either side, and which
    // one can change from one look to the next. So such a form's segments
    // are read a hair off: an edge to one side of itself (`beside`), a ray
    // into a face from just inside its start.
    const sx = beside ? beside[0] : 0, sy = beside ? beside[1] : 0, sz = beside ? beside[2] : 0;
    const from = parts && !beside ? OFF_CREASE : 0;
    const at = (v) => {
      const u = v < from ? from : v;
      const x = a[0] + (b[0] - a[0]) * u + sx, y = a[1] + (b[1] - a[1]) * u + sy, z = a[2] + (b[2] - a[2]) * u + sz;
      const l = Math.hypot(x, y, z);
      form.exit(x / l, y / l, z / l, form.last);
      return [form.nx, form.ny, form.nz];
    };
    const walk = (u0, n0, u1, n1, depth) => {
      const c = n0[0] * n1[0] + n0[1] * n1[1] + n0[2] * n1[2];
      const ang = Math.acos(Math.max(-1, Math.min(1, c)));
      if (ang > fine * step && depth < 6) {
        const um = 0.5 * (u0 + u1), nm = at(um);
        walk(u0, n0, um, nm, depth + 1);
        walk(um, nm, u1, n1, depth + 1);
      } else {
        // A turn that six halvings have not spread out is a crease the
        // segment crosses (some follow no mesh line). It is worth one
        // facet's step, not a ring for every step of its angle, all
        // within a hair of one another.
        cum += parts && depth >= 6 && ang > step ? step : ang;
        us.push(u1);
        ts.push(cum);
      }
    };
    const turn = (p, q) => Math.acos(Math.max(-1, Math.min(1, p[0] * q[0] + p[1] * q[1] + p[2] * q[2])));
    let n0 = at(base[0]);
    for (let i = 1; i < base.length; i++) {
      const n1 = at(base[i]);
      if (probe && turn(n0, n1) <= fine * step) {
        // The normal is the same at both ends of this stretch, which a
        // groove between them leaves it (a valley's fill, crossed whole).
        // One look between the two shows it.
        const um = 0.5 * (base[i - 1] + base[i]), nm = at(um);
        if (turn(n0, nm) > fine * step || turn(nm, n1) > fine * step) {
          walk(base[i - 1], n0, um, nm, 1);
          walk(um, nm, base[i], n1, 1);
          n0 = n1;
          continue;
        }
      }
      walk(base[i - 1], n0, base[i], n1, 0);
      n0 = n1;
    }
    return { us, ts };
  };

  /** u at which the piecewise-linear measure ms(us) reaches each of n equal shares. */
  const equalShares = (us, ms, n, out, at) => {
    const total = ms[ms.length - 1];
    let seg = 1;
    for (let j = 1; j < n; j++) {
      const want = (total * j) / n;
      while (seg < ms.length - 1 && ms[seg] < want) seg++;
      const m0 = ms[seg - 1], m1 = ms[seg];
      const f = m1 > m0 ? (want - m0) / (m1 - m0) : 0;
      out[at + j - 1] = us[seg - 1] + f * (us[seg] - us[seg - 1]);
    }
  };

  const edgeBase = [0, ...edgeInteriorFractions(edgeDiv), 1];
  // Where a band's rays are first looked at. A dimpled form's faces start
  // at ridges, valleys and peaks, whose rounding all lies in the first few
  // hundredths of a ray: its rays are looked at closely there.
  const quarters = dimples
    ? [0, 1 / 128, 1 / 64, 1 / 32, 1 / 16, 1 / 8, 0.25, 0.5, 0.75, 1]
    : [0, 0.25, 0.5, 0.75, 1];

  /** Move p along its ray onto `form` (times k); unmoved points stay bit-exact. */
  /** Per-vertex normals of the formed skins (spiked forms only). */
  let normals = new Float64Array(0);
  const onto = (form, p, k) => {
    const l = Math.hypot(p[0], p[1], p[2]);
    const t = k * form.exit(p[0] / l, p[1] / l, p[2] / l, form.last);
    if (Math.abs(t - l) <= snap) return p;
    const f = t / l;
    return [p[0] * f, p[1] * f, p[2] * f];
  };

  return {
    radiusMm: R,
    /** The share of the radius asked for that the form has (under 0.99: it was held back, see above). */
    share: asked > 0 ? R / asked : 1,
    /** True when it was held back because the form at a larger share stood proud of the solid. */
    heldProud: shareUnder <= 1,
    /**
     * The Smooth (0–1) that gives this radius with the Rounding asked for:
     * the one asked for, or under it where the form was held back. (Not
     * that Smooth times `share`: the radius asked for is Smooth's and
     * Rounding's together.)
     */
    smoothFrac: R < asked ? Math.max(0, (R - Math.max(0, roundingMm)) / rEnd) : smoothFrac,
    /** True when the form is blended from parts: a spiked or a dimpled solid's. */
    spiked: parts !== null,
    /** True when it is a dimpled solid's (a piece per ridge). */
    dimpled: dimples !== null,
    /** True when a valley inside a cluster has a blend of its own in it. */
    valleyBlends: filled,
    /** True when the form has clusters of spikes, and they blend. */
    blendClusters: clustered && blendClusters,
    /** The faces such valleys lie between. */
    blendFaces,
    /**
     * The thickest an Even wall gets inside a spiked form, measured after
     * `apply` on a sample of the inner skin (null before, and where the
     * wall is the same everywhere).
     * @type {number|null}
     */
    wallMaxMm: null,
    /** Rounding's share of the radius (less than asked once the form is at its limit). */
    roundingMm: R - Math.min(R, smoothFrac * rEnd),
    stepRad: step,
    outer,
    inner: innerEven,

    /**
     * Interior sample fractions along a plain edge a→b: the usual spread
     * for Detail plus one sample per `step` of turning, so corners get
     * the samples their sphere patches need.
     * @returns {Float64Array}
     */
    edgeFractions(a, b) {
      let beside = null;
      if (parts) {
        const ex = b[0] - a[0], ey = b[1] - a[1], ez = b[2] - a[2];
        const mx = a[0] + b[0], my = a[1] + b[1], mz = a[2] + b[2];
        const cx = ey * mz - ez * my, cy = ez * mx - ex * mz, cz = ex * my - ey * mx;
        const k = (OFF_CREASE * Math.hypot(ex, ey, ez)) / (Math.hypot(cx, cy, cz) || 1);
        beside = [cx * k, cy * k, cz * k];
      }
      const { us, ts } = profile(outer, a, b, edgeBase, beside);
      const spread = (u) => (edgeDiv * Math.acos(Math.max(-1, Math.min(1, 1 - 2 * u)))) / Math.PI;
      let ms;
      if (parts) {
        // A spiked form bends along most of every edge: the samples for
        // the bend also serve as the usual spread. Stretch by stretch, the
        // denser of the two.
        ms = [0];
        for (let i = 1; i < us.length; i++) {
          ms.push(ms[i - 1] + Math.max(spread(us[i]) - spread(us[i - 1]), (ts[i] - ts[i - 1]) / step));
        }
      } else {
        ms = us.map((u, i) => spread(u) + ts[i] / step);
      }
      const n = Math.min(EDGE_SAMPLES_MAX, Math.max(1, Math.ceil(ms[ms.length - 1] - 1e-9)));
      const out = new Float64Array(n - 1);
      equalShares(us, ms, n, out, 0);
      return out;
    },

    /**
     * Rings across a band whose rays run from p0[k] to p1[k] on the plain
     * layout: how many (one count for the band, set by the ray that turns
     * most) and where each sits along each ray.
     * @param {number[][]} p0
     * @param {number[][]} p1
     * @param {boolean} [innerSkin]
     * @param {boolean} [probe]  look once more between the first looks along
     *   a ray whose normal they find unchanged. For a ray that gets its own
     *   count (a spoke of a Straight face's inner band): in a band of rays
     *   the one that turns most sets the count for all, and a ray whose
     *   looks miss a groove still gets rings across it.
     * @returns {{ n: number, frac: Float64Array|null }} frac[k·(n−1) + j−1]
     *   is ring j's position along ray k, for j = 1 … n−1. On a dimpled
     *   form consecutive rings can share a position on a ray.
     */
    rings(p0, p1, innerSkin = false, probe = false) {
      const form = innerSkin ? (even ? innerEven : outer) : outer;
      if (!form || form.radius === 0) return { n: 1, frac: null };
      const m = p0.length;
      const profs = new Array(m);
      let n = 1;
      for (let k = 0; k < m; k++) {
        const { us, ts } = profile(form, p0[k], p1[k], quarters, null, probe);
        const ms = us.map((u, i) => ts[i] / step + RING_BASE * u);
        profs[k] = { us, ms };
        n = Math.max(n, Math.ceil(ms[ms.length - 1] - 1e-9));
      }
      n = Math.min(RINGS_MAX, n);
      const frac = new Float64Array(m * (n - 1));
      if (!dimples || n < 3) {
        for (let k = 0; k < m; k++) equalShares(profs[k].us, profs[k].ms, n, frac, k * (n - 1));
        return { n, frac };
      }
      // A dimpled form's rays differ a lot in how much they turn: one from
      // the middle of a ridge crosses half a rounded edge, one from a peak
      // the peak's ball and a valley besides. Each ray gets the rings its
      // own turning asks for, and several of the band's rings share one of
      // them (the same position twice: the caller makes one vertex of it).
      const own = new Float64Array(n);
      for (let k = 0; k < m; k++) {
        const { us, ms } = profs[k];
        const nk = Math.max(2, Math.min(n, Math.ceil(ms[ms.length - 1] - 1e-9)));
        equalShares(us, ms, nk, own, 0);
        for (let j = 1; j < n; j++) {
          frac[k * (n - 1) + j - 1] = own[Math.floor(((j - 1) * (nk - 1)) / (n - 1))];
        }
      }
      return { n, frac };
    },

    /** A plain outer-surface point on the form. */
    outerPoint: (p) => onto(outer, p, 1),

    /** The outer skin's outward normal where the ray through a plain point leaves it. */
    outerNormal(p) {
      const l = Math.hypot(p[0], p[1], p[2]);
      outer.exit(p[0] / l, p[1] / l, p[2] / l, outer.last);
      return [outer.nx, outer.ny, outer.nz];
    },

    /** A plain inner-surface point where it lands (itself, where the inner skin stays plain). */
    innerPoint: (p) => (!even ? onto(outer, p, scale) : innerEven ? onto(innerEven, p, 1) : p),

    /**
     * How squarely a wall from o on the outer skin to i on the inner skin
     * meets the two skins: the smaller of the sines of the angles it makes
     * with them (1: square to both; 0: lying along one).
     */
    wallRise(o, i) {
      const wx = o[0] - i[0], wy = o[1] - i[1], wz = o[2] - i[2];
      const wl = Math.hypot(wx, wy, wz);
      if (!(wl > snap)) return 0;
      const lo = Math.hypot(o[0], o[1], o[2]);
      outer.exit(o[0] / lo, o[1] / lo, o[2] / lo, outer.last);
      let rise = (wx * outer.nx + wy * outer.ny + wz * outer.nz) / wl;
      if (even && !innerEven) return rise;
      const li = Math.hypot(i[0], i[1], i[2]);
      const skin = even ? innerEven : outer;
      skin.exit(i[0] / li, i[1] / li, i[2] / li, skin.last);
      rise = Math.min(rise, (wx * skin.nx + wy * skin.ny + wz * skin.nz) / wl);
      return rise;
    },

    /**
     * True when a point lies inside the wall: under the outer skin and,
     * where the inner skin is a form, over it.
     */
    inWall(p) {
      const l = Math.hypot(p[0], p[1], p[2]);
      if (!(l > snap)) return false;
      const dx = p[0] / l, dy = p[1] / l, dz = p[2] / l;
      const ro = outer.exit(dx, dy, dz, outer.last);
      if (!(l < ro)) return false;
      if (even && !innerEven) return true;
      return l > (even ? innerEven.exit(dx, dy, dz, innerEven.last) : scale * ro);
    },

    /**
     * Where the line from a point of the outer skin straight against the
     * unit direction n (down a face's normal) meets the inner skin: where a
     * Straight opening's wall ends.
     * @param {number[]} q  on the outer skin
     * @param {number[]} n
     * @param {number} reach  how far down to look (a few plain walls)
     * @returns {number[] | null} null where the inner skin is not a form
     *   (Even walls no thicker than the form's radius on a convex solid: it
     *   stays plain), or the line does not reach it within `reach`
     */
    below(q, n, reach) {
      if (even && !innerEven) return null;
      const inner = (x, y, z) => {
        const l = Math.hypot(x, y, z);
        if (!(l > snap)) return NaN;
        const dx = x / l, dy = y / l, dz = z / l;
        return l - (even ? innerEven.exit(dx, dy, dz, innerEven.last) : scale * outer.exit(dx, dy, dz, outer.last));
      };
      // g > 0 outside the inner skin. Step down until it changes sign.
      const g0 = inner(q[0], q[1], q[2]);
      if (!(g0 > 0)) return null;
      const g = (t) => inner(q[0] - t * n[0], q[1] - t * n[1], q[2] - t * n[2]);
      let lo = 0, glo = g0, hi = Math.min(g0, reach), ghi = g(hi);
      while (ghi > 0 && hi < reach) {
        lo = hi; glo = ghi;
        hi = Math.min(reach, 2 * hi);
        ghi = g(hi);
      }
      if (!(ghi <= 0)) return null;
      // False position, halved on the side that stalls.
      for (let it = 0; it < 40 && hi - lo > 1e-10 * size; it++) {
        const t = lo + ((hi - lo) * glo) / (glo - ghi);
        const gt = g(t);
        if (!(Math.abs(gt) > 1e-11 * size)) {
          lo = hi = t;
          break;
        }
        if (gt > 0) {
          lo = t; glo = gt;
          ghi *= 0.5;
        } else {
          hi = t; ghi = gt;
          glo *= 0.5;
        }
      }
      const t = 0.5 * (lo + hi);
      return [q[0] - t * n[0], q[1] - t * n[1], q[2] - t * n[2]];
    },

    /**
     * Where the line p + t·d crosses the form's skins for t in [0, tMax],
     * in order along it. A Through opening's cutter is sized by these.
     * @param {number[]} p
     * @param {number[]} d  unit direction
     * @param {number} tMax
     * @param {number} fine  step while the line is near a skin; two
     *   crossings of one skin closer together than this can be missed
     * @param {number} [most]  stop once this many are found
     * @returns {{ t: number, inner: boolean, down: boolean, n: number[] }[]}
     *   `inner`: the inner skin's (none where that skin stays plain: the
     *   caller has its polygons). `down`: the line passes to the centre's
     *   side of the skin there, into the wall through the outer skin or
     *   into the cavity through the inner one. `n`: the skin's outward
     *   normal there.
     */
    crossings(p, d, tMax, fine, most = Infinity) {
      const hasInner = hollow && !(even && !innerEven);
      const skins = hasInner ? [0, 1] : [0];
      /** [outer, inner]: distance along the ray from the centre past each skin (negative inside it). */
      const at = (t) => {
        const x = p[0] + t * d[0], y = p[1] + t * d[1], z = p[2] + t * d[2];
        const l = Math.hypot(x, y, z);
        // (The centre lies inside both.)
        if (!(l > snap)) return [-Infinity, -Infinity];
        const dx = x / l, dy = y / l, dz = z / l;
        const ro = outer.exit(dx, dy, dz, outer.last);
        if (!hasInner) return [l - ro, NaN];
        return [l - ro, l - (even ? innerEven.exit(dx, dy, dz, innerEven.last) : scale * ro)];
      };
      /** The crossing of skin w between t0 and t1, where its distance changes sign. */
      const root = (w, t0, g0, t1, g1) => {
        // False position, halved on the side that stays (bisection where an
        // end is at the centre and has no finite distance).
        let lo = t0, glo = g0, hi = t1, ghi = g1, t = 0.5 * (t0 + t1);
        for (let it = 0; it < 80 && hi - lo > 1e-12 * size; it++) {
          t = Number.isFinite(glo) && Number.isFinite(ghi)
            ? lo + ((hi - lo) * glo) / (glo - ghi)
            : 0.5 * (lo + hi);
          const g = at(t)[w];
          if (!(Math.abs(g) > 1e-12 * size)) break;
          if ((g > 0) === (glo > 0)) {
            lo = t; glo = g;
            ghi *= 0.5;
          } else {
            hi = t; ghi = g;
            glo *= 0.5;
          }
        }
        const x = p[0] + t * d[0], y = p[1] + t * d[1], z = p[2] + t * d[2];
        const l = Math.hypot(x, y, z) || 1;
        // (A Scaled inner skin is the outer one drawn in: the same normal.)
        const skin = w === 1 && even ? innerEven : outer;
        skin.exit(x / l, y / l, z / l, skin.last);
        return { t, inner: w === 1, down: g0 > 0, n: [skin.nx, skin.ny, skin.nz] };
      };
      const out = [];
      let t = 0, g = at(0);
      while (t < tMax && out.length < most) {
        // Far from both skins the line takes longer steps: a skin's
        // distance along the centre's ray changes less than three times as
        // fast as the line moves, short of a skin seen nearly edge on.
        let near = Math.abs(g[0]);
        if (hasInner) near = Math.min(near, Math.abs(g[1]));
        const t1 = Math.min(tMax, t + (Number.isFinite(near) ? Math.max(fine, 0.3 * near) : fine));
        const g1 = at(t1);
        const found = [];
        for (const w of skins) {
          if ((g[w] > 0) !== (g1[w] > 0)) found.push(root(w, t, g[w], t1, g1[w]));
        }
        if (found.length > 1 && found[0].t > found[1].t) found.reverse();
        out.push(...found);
        t = t1;
        g = g1;
      }
      return out;
    },

    /**
     * How far the chord between formed vertices i and j of one skin sags
     * from that skin, to second order: an eighth of its length times the
     * turn of the skin's normal along it. Needs the normals `apply` kept.
     * @param {number[][]} verts
     */
    chordGap(verts, i, j) {
      const a = verts[i], c = verts[j];
      return 0.125 * Math.abs(
        (c[0] - a[0]) * (normals[i * 3] - normals[j * 3]) +
        (c[1] - a[1]) * (normals[i * 3 + 1] - normals[j * 3 + 1]) +
        (c[2] - a[2]) * (normals[i * 3 + 2] - normals[j * 3 + 2]),
      );
    },

    /**
     * Move every laid-out vertex onto the form, in place. Throws an error
     * marked `formRefused` when a spiked form turns out to stand proud of
     * the solid: the caller builds the shape another way. (`proudAt` on the
     * error is the plain point it stands proud over.)
     * @param {number[][]} verts
     * @param {ArrayLike<number>} kinds  0 outer skin, 1 inner skin, 2 inside the wall (rim roundovers)
     * @param {ArrayLike<number>} faceOf  the face a kind-2 vertex belongs to
     * @param {ArrayLike<number>} wallOf  the plain wall's depth below that face under a kind-2 vertex
     * @param {{ normal: number[], inradius: number }[]} [laidOut]  the frames of the faces the
     *   vertices were laid out on, where those are not the form's own (a subdivided layout)
     */
    apply(verts, kinds, faceOf, wallOf, laidOut = frames) {
      // A spiked form keeps each skin vertex's normal, for chordGap.
      if (parts) normals = new Float64Array(verts.length * 3);
      let sampled = 0, wallMax = 0;
      // Its parts all lie inside the solid, and the blend adds at most half
      // its width. Where spikes lean over one another a cone can have
      // nothing to hold it under its neighbour, and the form would stand
      // proud of the solid there. Such a shape cannot use this form.
      // (A valley inside a cluster has a blend of its own, which adds at
      // most half its width in turn.)
      // A dimpled form is allowed a fifth over that half. With three
      // quarters of the width, a form whose pieces stood 11 mm out of the
      // solid passed where its valleys were deep and its blends wide.
      // (A sound one comes to four fifths of the half on a pit of five
      // faces, and nearer the more faces a pit has: n forms level with
      // each other rise by 1 - 1/n of it. The fifth over is for forms whose
      // pieces stand a little out of a pit's bottom: they read as a pit
      // filled, and the fillet path does worse on those shapes.)
      const proud = parts ? proudSlack(made.widest, made.fillRise, size, dimples !== null) : Infinity;
      /** @param {number[]|null} at  the plain point the outer skin stands proud over (null: the inner skin is at fault) */
      const refuse = (at = null) => {
        const err = refused();
        // For whoever asks for this form again at a smaller radius (`proudAt`).
        err.proudAt = at;
        throw err;
      };
      const keep = (i, form) => {
        if (!parts) return;
        normals[i * 3] = form.nx; normals[i * 3 + 1] = form.ny; normals[i * 3 + 2] = form.nz;
      };
      for (let i = 0; i < verts.length; i++) {
        const p = verts[i];
        const kind = kinds[i];
        if (kind === 0) {
          const q = onto(outer, p, 1);
          // (Cones of a cluster that roll among themselves have a fillet where they cross, which adds what it adds.)
          if (parts && Math.hypot(q[0], q[1], q[2]) > Math.hypot(p[0], p[1], p[2]) + proud + (outer.rolled ?? 0)) refuse([p[0], p[1], p[2]]);
          verts[i] = q;
          keep(i, outer);
        } else if (kind === 1) {
          if (!even) {
            verts[i] = onto(outer, p, scale);
            keep(i, outer);
          } else if (innerEven) {
            verts[i] = onto(innerEven, p, 1);
            keep(i, innerEven);
            // Wall there, to first order: the gap along the ray, turned
            // onto the outer skin's normal. One vertex in eight.
            if (parts && (sampled++ & 7) === 0) {
              const q = verts[i], l = Math.hypot(q[0], q[1], q[2]);
              const dx = q[0] / l, dy = q[1] / l, dz = q[2] / l;
              const gap = outer.exit(dx, dy, dz, outer.last) - l;
              // (And the inner skin must lie under the outer one.)
              if (gap < 0.25 * wallMm) refuse();
              wallMax = Math.max(wallMax, gap * (outer.nx * dx + outer.ny * dy + outer.nz * dz));
            }
          }
          // (A skin left plain is flat between its vertices: no normal needed.)
        } else {
          // Between the skins: along its ray, as far from the outer skin
          // toward the inner one as it was below the face, as a share of
          // the plain wall there. That keeps a roundover tangent to both
          // skins and never lets it through either.
          const fr = laidOut[faceOf[i]];
          const n = fr.normal, d = fr.inradius;
          const wall = wallOf[i];
          const depth = d - (n[0] * p[0] + n[1] * p[1] + n[2] * p[2]);
          const tau = wall > 0 ? Math.max(0, Math.min(1, depth / wall)) : 0;
          if (even && !innerEven) {
            // The inner skin stays where it was laid out, and the centre
            // can lie inside this face's wall, where a ray through the
            // vertex leaves by another face. Take the outer skin's move at
            // the point of the face straight above the vertex, and fade it
            // out with depth.
            const qx = p[0] + depth * n[0], qy = p[1] + depth * n[1], qz = p[2] + depth * n[2];
            const lq = Math.hypot(qx, qy, qz);
            const t = outer.exit(qx / lq, qy / lq, qz / lq, outer.last);
            const f = ((1 - tau) * (t - lq)) / lq;
            if (Math.abs(f) * lq > snap) verts[i] = [p[0] + qx * f, p[1] + qy * f, p[2] + qz * f];
            continue;
          }
          const l = Math.hypot(p[0], p[1], p[2]);
          const dx = p[0] / l, dy = p[1] / l, dz = p[2] / l;
          const ro = outer.exit(dx, dy, dz, outer.last);
          const ri = even ? innerEven.exit(dx, dy, dz, innerEven.last) : scale * ro;
          const r = (1 - tau) * ro + tau * ri;
          verts[i] = [dx * r, dy * r, dz * r];
        }
      }
      if (sampled) this.wallMaxMm = wallMax;
    },
  };
}
