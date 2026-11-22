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
    let feat = hint >= 0 && hint < U + E + V ? hint : U + E;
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
    return search(dx, dy, dz);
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
 * }} opts  scale: the inner skin's scale under Scaled walls
 * @returns {null | object} null when the shape is not convex or its inset
 *   body cannot be built (the caller keeps the fillet path)
 */
export function smoothShaper(skeleton, frames, opts) {
  const { smoothFrac, roundingMm, edgeDiv, hollow, even, wallMm, scale } = opts;
  if (!isConvexSkeleton(skeleton, frames)) return null;
  const planes = frames.map((f) => ({ n: f.normal, d: f.inradius }));
  let rEnd = Infinity;
  for (const p of planes) rEnd = Math.min(rEnd, p.d);
  const asked = Math.min(smoothFrac * rEnd + Math.max(0, roundingMm), FORM_MAX * rEnd);
  // The hull behind the inset body can fail on one radius and not on its
  // neighbours (see dualHullTriangles): step down by up to half a percent.
  let K = null, R = asked;
  for (const k of [1, 0.999, 0.998, 0.995]) {
    try {
      K = insetBody(planes, asked * k);
      R = asked * k;
      break;
    } catch {
      // try the next radius
    }
  }
  if (!K) return null;
  const outer = ballForm(K, R);
  /** Even walls past the wall's own radius: the inner skin's form. */
  const innerEven = hollow && even && R > wallMm ? ballForm(K, R - wallMm) : null;
  const size = K.size;
  const snap = 1e-12 * size;

  const step = (Math.max(5, Math.min(15, 75 / Math.max(1, edgeDiv))) * Math.PI) / 180;

  /**
   * Turning of the form's normal along the plain segment a→b, as
   * cumulative angle at nodes that are close enough to follow it.
   */
  const profile = (form, a, b, base) => {
    const us = [base[0]], ts = [0];
    let cum = 0;
    const at = (u) => {
      const x = a[0] + (b[0] - a[0]) * u, y = a[1] + (b[1] - a[1]) * u, z = a[2] + (b[2] - a[2]) * u;
      const l = Math.hypot(x, y, z);
      form.exit(x / l, y / l, z / l, form.last);
      return [form.nx, form.ny, form.nz];
    };
    const walk = (u0, n0, u1, n1, depth) => {
      const c = n0[0] * n1[0] + n0[1] * n1[1] + n0[2] * n1[2];
      const ang = Math.acos(Math.max(-1, Math.min(1, c)));
      if (ang > 0.5 * step && depth < 6) {
        const um = 0.5 * (u0 + u1), nm = at(um);
        walk(u0, n0, um, nm, depth + 1);
        walk(um, nm, u1, n1, depth + 1);
      } else {
        cum += ang;
        us.push(u1);
        ts.push(cum);
      }
    };
    let n0 = at(base[0]);
    for (let i = 1; i < base.length; i++) {
      const n1 = at(base[i]);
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
  const quarters = [0, 0.25, 0.5, 0.75, 1];

  /** Move p along its ray onto `form` (times k); unmoved points stay bit-exact. */
  const onto = (form, p, k) => {
    const l = Math.hypot(p[0], p[1], p[2]);
    const t = k * form.exit(p[0] / l, p[1] / l, p[2] / l, form.last);
    if (Math.abs(t - l) <= snap) return p;
    const f = t / l;
    return [p[0] * f, p[1] * f, p[2] * f];
  };

  return {
    radiusMm: R,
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
      const { us, ts } = profile(outer, a, b, edgeBase);
      const ms = us.map((u, i) =>
        (edgeDiv * Math.acos(Math.max(-1, Math.min(1, 1 - 2 * u)))) / Math.PI + ts[i] / step);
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
     * @returns {{ n: number, frac: Float64Array|null }} frac[k·(n−1) + j−1]
     *   is ring j's position along ray k, for j = 1 … n−1
     */
    rings(p0, p1, innerSkin = false) {
      const form = innerSkin ? (even ? innerEven : outer) : outer;
      if (!form || form.radius === 0) return { n: 1, frac: null };
      const m = p0.length;
      const profs = new Array(m);
      let n = 1;
      for (let k = 0; k < m; k++) {
        const { us, ts } = profile(form, p0[k], p1[k], quarters);
        const ms = us.map((u, i) => ts[i] / step + RING_BASE * u);
        profs[k] = { us, ms };
        n = Math.max(n, Math.ceil(ms[ms.length - 1] - 1e-9));
      }
      n = Math.min(RINGS_MAX, n);
      const frac = new Float64Array(m * (n - 1));
      for (let k = 0; k < m; k++) equalShares(profs[k].us, profs[k].ms, n, frac, k * (n - 1));
      return { n, frac };
    },

    /** A plain outer-surface point on the form. */
    outerPoint: (p) => onto(outer, p, 1),

    /**
     * Move every laid-out vertex onto the form, in place.
     * @param {number[][]} verts
     * @param {ArrayLike<number>} kinds  0 outer skin, 1 inner skin, 2 inside the wall (rim roundovers)
     * @param {ArrayLike<number>} faceOf  the face a kind-2 vertex belongs to
     * @param {ArrayLike<number>} wallOf  the plain wall's depth below that face under a kind-2 vertex
     */
    apply(verts, kinds, faceOf, wallOf) {
      for (let i = 0; i < verts.length; i++) {
        const p = verts[i];
        const kind = kinds[i];
        if (kind === 0) {
          verts[i] = onto(outer, p, 1);
        } else if (kind === 1) {
          if (!even) verts[i] = onto(outer, p, scale);
          else if (innerEven) verts[i] = onto(innerEven, p, 1);
        } else {
          // Between the skins: along its ray, as far from the outer skin
          // toward the inner one as it was below the face, as a share of
          // the plain wall there. That keeps a roundover tangent to both
          // skins and never lets it through either.
          const fr = frames[faceOf[i]];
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
    },
  };
}
