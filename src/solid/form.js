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
 * the axis besides those toward the spike's corners and edge middles.
 */
const WINDOW_PAD = 0.02;
const WINDOW_MARGIN = 1.05;
const WINDOW_SPOKES = 48;

/**
 * How far under the body a cone is held away from its spike, as a share of
 * its blend width: just past half, where it drops out of the blend.
 */
const LOWER = 0.525;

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
 * @param {ReturnType<typeof ballForm> | null} body
 * @param {{ form: ReturnType<typeof ballForm>, kappa: number, axis: number[], cosWindow: number }[]} cones
 * @param {number} radius  ball radius of the parts (0: sharp)
 */
export function blendedForm(body, cones, radius) {
  const N = cones.length + 1;
  const val = new Float64Array(N), kap = new Float64Array(N), lam = new Float64Array(N);
  const nX = new Float64Array(N), nY = new Float64Array(N), nZ = new Float64Array(N);
  const order = new Int32Array(N);
  /** Per cone: a plane of its own form that last showed it holds no weight (−1: none yet). */
  const rule = new Int32Array(cones.length).fill(-1);
  /** The cone on top along the last ray (−1: the body, or none). */
  let lead = -1;
  /** Which cone each asked form is (−1: the body). */
  const which = new Int32Array(N);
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
  const form = {
    radius,
    nx: 0, ny: 0, nz: 1,
    last: 0,
    /** Rays asked, cones asked about them, and cones ruled out unasked (diagnostics). */
    rays: 0,
    asked: 0,
    ruled: 0,
    /** The parts, for tests. */
    body,
    cones,
    exit,
    search: exit,
  };

  function exit(dx, dy, dz) {
    form.rays++;
    let n = 0;
    // The highest exit less half its blend width among the forms asked so
    // far. The blend's water level is never under it, so a form whose exit
    // plus half its own width is lower holds no weight and changes nothing.
    // (Lower, not level: forms without a blend meet in creases, and which
    // of two that tie is taken there must not depend on who was asked.)
    let level = -Infinity;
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
      // A form lies under each of its own planes. Where the plane it left
      // through last time is already low enough, so is the form.
      if (rule[c] >= 0 && f.under(rule[c], dx, dy, dz) + half[c] < level) {
        form.ruled++;
        continue;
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
        at--;
      }
      val[at] = a;
      nX[at] = f.nx; nY[at] = f.ny; nZ[at] = f.nz;
      kap[at] = 2 * half[c];
      which[at] = c;
      if (f.last < f.flats) rule[c] = f.last;
      if (a - half[c] > level) level = a - half[c];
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
    // largest exit.
    let hard = -1;
    for (let i = 0; i < n; i++) {
      if (!(kap[i] > 0) && (hard < 0 || val[i] > val[hard])) hard = i;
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
    const mx = dx + gx, my = dy + gy, mz = dz + gz;
    const ml = Math.hypot(mx, my, mz);
    form.nx = mx / ml; form.ny = my / ml; form.nz = mz / ml;
    form.last = top;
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
 * bounds it, moved in by the whole blend width. The window is checked on
 * its edge and widened until the cone holds no weight there.
 *
 * @param {NonNullable<ReturnType<typeof spikeParts>>} parts
 * @param {{ normal: number[], inradius: number }[]} frames
 * @param {number} R  how far the parts are inset
 * @param {number} [blendR]  the radius the blend widths are sized for
 *   (an inner skin's parts are inset by the wall but blend like the outer)
 * @returns {{ size: number, widest: number, form: (r: number, widen?: number) => ReturnType<typeof blendedForm> }}
 *   `widen` scales every window (tests)
 */
export function spikedForms(parts, frames, R, blendR = R) {
  const { spikes, edges } = parts;
  const positions = (v, k) => parts.points[v * 3 + k];
  const flank = (fi, drop = 0) => ({ n: frames[fi].normal, d: frames[fi].inradius - drop });
  const bodyPlanes = [];
  let nearest = Infinity;
  for (const e of edges) {
    if (e.valley) {
      bodyPlanes.push({ n: e.n, d: e.d });
      nearest = Math.min(nearest, e.d);
    } else {
      bodyPlanes.push(flank(e.faces[0]), flank(e.faces[1]));
    }
  }
  for (const fr of frames) nearest = Math.min(nearest, fr.inradius);
  const body = insetBody(bodyPlanes, R);
  // The blend is as wide as each spike's shallowest valley allows: none
  // where a base edge is no valley at all, so flat faces stay flat.
  const kappa = spikes.map((s) => {
    let sharp = Infinity;
    for (const ei of s.edges) sharp = Math.min(sharp, edges[ei].valley ? edges[ei].sharp : 0);
    return Number.isFinite(sharp) ? BLEND * blendR * sharp : 0;
  });
  // Moved-in planes must stay clear of the inset body's centre, so the
  // blend narrows as the form's radius nears the nearest plane.
  const room = 0.9 * (nearest - R);
  const most = 2 * LOWER * Math.max(0, ...kappa);
  if (most > room) {
    const k = Math.max(0, room / most);
    for (let i = 0; i < kappa.length; i++) kappa[i] *= k;
  }
  const widest = Math.max(0, ...kappa);
  const slack = 1e-9 * body.size;
  const cones = spikes.map((s, si) => {
    const drop = LOWER * kappa[si];
    // The ball that rounds the tip sits this far down the axis.
    const depth = R / s.slope;
    const clears = (o, by) => o.top + depth * o.lean - by - R > slack;
    const planes = s.faces.map((fi) => flank(fi));
    /** Base edges whose valley plane bounds this cone. */
    const rimmed = new Set();
    for (const o of s.rims) {
      if (!clears(o, drop)) continue;
      const e = edges[o.edge];
      planes.push({ n: e.n, d: e.d - drop });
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
    return { K: insetBody(planes, R), kappa: kappa[si], axis: s.axis, near: [...s.near], reach, guess, spokes };
  });
  /**
   * The cone's window among one set of forms: from just outside its own
   * corners, widened until the cone holds no weight anywhere on the
   * window's edge. It holds none where
   * its exit plus half its blend width is no more than the water level of
   * the blend, and that level is at least the body's exit and at least
   * any other cone's exit less half that cone's blend width.
   */
  const windowOf = (bodyForm, forms, ci) => {
    const c = cones[ci], coneForm = forms[ci];
    let angle = c.guess;
    for (let tries = 0; tries < 48; tries++) {
      const ca = Math.cos(angle), sa = Math.sin(angle);
      let clear = true;
      for (let k = 0; k < c.spokes.length && clear; k++) {
        const t = c.spokes[k];
        const dx = ca * c.axis[0] + sa * t[0], dy = ca * c.axis[1] + sa * t[1], dz = ca * c.axis[2] + sa * t[2];
        const brim = coneForm.exit(dx, dy, dz, coneForm.last) + 0.5 * c.kappa;
        if (brim <= bodyForm.exit(dx, dy, dz, bodyForm.last)) continue;
        clear = false;
        for (const g of c.near) {
          if (brim <= forms[g].exit(dx, dy, dz, forms[g].last) - 0.5 * cones[g].kappa) {
            clear = true;
            break;
          }
        }
      }
      if (clear) return angle;
      if (angle >= c.reach) break;
      angle = Math.min(c.reach, WINDOW_MARGIN * angle + WINDOW_PAD);
    }
    throw new Error("form: a spike's cone does not drop out of the blend among its neighbours");
  };
  return {
    size: body.size,
    /** The widest blend among the cones. */
    widest,
    form: (r, widen = 1) => {
      const bodyForm = ballForm(body, r);
      const forms = cones.map((c) => ballForm(c.K, r));
      return blendedForm(
        bodyForm,
        cones.map((c, ci) => ({
          form: forms[ci], kappa: c.kappa, axis: c.axis,
          cosWindow: Math.cos(Math.min(Math.PI, widen * windowOf(bodyForm, forms, ci))),
        })),
        r > 1e-9 * body.size ? r : 0,
      );
    },
  };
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
  // A convex solid is one inset body. A spiked one is a body and a cone
  // per spike, blended. Anything else keeps the fillet path.
  const parts = isConvexSkeleton(skeleton, frames) ? null : spikeParts(skeleton, frames);
  if (parts === null && !isConvexSkeleton(skeleton, frames)) return null;
  const planes = frames.map((f) => ({ n: f.normal, d: f.inradius }));
  let rEnd = Infinity;
  for (const p of planes) rEnd = Math.min(rEnd, p.d);
  if (parts) for (const e of parts.edges) if (e.valley) rEnd = Math.min(rEnd, e.d);
  const asked = Math.min(smoothFrac * rEnd + Math.max(0, roundingMm), FORM_MAX * rEnd);
  // The hull behind an inset body can fail on one radius and not on its
  // neighbours (see dualHullTriangles): step down by up to half a percent.
  /** @type {null | { size: number, outer: any, innerEven: any, widest: number }} */
  let made = null;
  let R = asked;
  for (const k of [1, 0.999, 0.998, 0.995]) {
    try {
      const r = asked * k;
      let size, form, made0 = null;
      if (parts) {
        made0 = spikedForms(parts, frames, r);
        ({ size, form } = made0);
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
      let innerEven = null;
      if (hollow && even) {
        if (r > wallMm) innerEven = form(r - wallMm);
        else if (parts) innerEven = spikedForms(parts, frames, wallMm, r).form(0);
      }
      made = { size, outer: form(r), innerEven, widest: parts ? made0.widest : 0 };
      R = r;
      break;
    } catch {
      // try the next radius
    }
  }
  if (!made) return null;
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
    /** True when the form is a spiked solid's (a body and cones, blended). */
    spiked: parts !== null,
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
      const { us, ts } = profile(outer, a, b, edgeBase);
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
     * the solid: the caller builds the shape another way.
     * @param {number[][]} verts
     * @param {ArrayLike<number>} kinds  0 outer skin, 1 inner skin, 2 inside the wall (rim roundovers)
     * @param {ArrayLike<number>} faceOf  the face a kind-2 vertex belongs to
     * @param {ArrayLike<number>} wallOf  the plain wall's depth below that face under a kind-2 vertex
     */
    apply(verts, kinds, faceOf, wallOf) {
      // A spiked form keeps each skin vertex's normal, for chordGap.
      if (parts) normals = new Float64Array(verts.length * 3);
      let sampled = 0, wallMax = 0;
      // Its parts all lie inside the solid, and the blend adds at most half
      // its width. Where spikes lean over one another a cone can have
      // nothing to hold it under its neighbour, and the form would stand
      // proud of the solid there. Such a shape cannot use this form.
      const proud = parts ? 0.75 * made.widest + 1e-6 * size : Infinity;
      const refuse = () => {
        const err = new Error("form: a spike's cone stands proud of the solid");
        err.formRefused = true;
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
          if (parts && Math.hypot(q[0], q[1], q[2]) > Math.hypot(p[0], p[1], p[2]) + proud) refuse();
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
      if (sampled) this.wallMaxMm = wallMax;
    },
  };
}
