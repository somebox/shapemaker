/**
 * Radius field of a star-shaped solid, and Smooth as implicit heat steps
 * on it. A prototype: nothing in the app reads it yet. The measurements are
 * in docs/research/surface-controls-review.md, section 10.
 *
 * The solid after Spike is star-shaped from the centre: every ray leaves it
 * once, at a distance r(d). The field samples r on the solid's own surface,
 * refined to edges of about `edgeMm`, so vertex i lies on the solid at
 * p_i = r0_i · d_i, with d_i a unit direction. Each sample triangle lies in
 * one face of the solid.
 *
 * Smooth solves (M + t·L) r = M r0: M holds each sample's share of the
 * solid's surface area (mm²), L is a Laplacian with cotangent weights
 * clamped at zero, and t (mm²) grows with Smooth. So A = M + t·L has a
 * positive diagonal, no positive entry off it, and is symmetric positive
 * definite: its inverse has no negative entry, and A·1 = M·1. Each r_i is
 * therefore a weighted mean of the r0 (a maximum principle): the softened
 * radius stays between the smallest and largest radius of the solid, and
 * Smooth 0 (t = 0) is the solid itself. The same holds for each of several
 * smaller steps taken one after another.
 *
 * L comes in two kinds (`metric`). "surface" takes the cotangents on the
 * solid's own triangles (Delaunay inside each face, so only weights across
 * the solid's edges can need the clamp). "sphere" takes them on the unit
 * directions, on a Delaunay triangulation of the sphere of its own. The
 * surface kind leaves creases: a function smooth on the solid's surface is
 * not smooth as a function of direction where the surface bends at an edge
 * seen at a slant from the centre. The sphere kind (the default) has no
 * edges, and the mass still keeps lengths in millimetres (section 10.4 of
 * the document).
 *
 * The softened surface is X_i = r_i · d_i over the same triangles. A
 * triangle's cone from the centre depends on its directions only
 * (X_a · (X_b × X_c) = r_a r_b r_c · d_a · (d_b × d_c)), so for any r > 0
 * the cones still tile the sphere once: the surface stays closed,
 * star-shaped and free of self-crossings, whatever r is.
 */

import { triangulate } from "../../vendor/earcut/earcut.js";
import { newell } from "../skeleton.js";

/** Longest sample edge, in mm, at Size 100. */
export const FIELD_EDGE_MM = 3;

/** Samples closer than this share of the edge length are one unknown in the solve. */
const MERGE_SHARE = 0.01;

/**
 * Length scale of Smooth 100 %, as a share of the solid's mean radius:
 * t = (s · SMOOTH_SPAN · r̄)², s the Smooth fraction (Grok's figure in the
 * review, 0.45).
 */
export const SMOOTH_SPAN = 0.45;

/** Implicit steps Smooth takes its time in (section 10.5). */
export const SMOOTH_STEPS = 4;

const KEY = 2 ** 21;
const keyOf = (a, b) => (a < b ? a * KEY + b : b * KEY + a);

/**
 * Keys `keyOf` makes → whole numbers, by open addressing in typed arrays: a
 * Map at a hundred thousand edges spends most of a field's build hashing.
 * `firstKeys` are the keys in the order first set (as a Map iterates them,
 * so long as nothing was deleted yet).
 */
export class PairMap {
  constructor(expected = 16) {
    let cap = 16;
    while (cap < expected * 2) cap *= 2;
    this.keys = new Float64Array(cap).fill(-1);
    this.vals = new Int32Array(cap);
    this.used = 0;
    this.firstKeys = [];
  }

  slotOf(k) {
    // The key's low 32 bits and the rest (exact for whole keys under 2⁵³; fieldshell.js's reach 2⁵²).
    return (Math.imul(k | 0, 0x9e3779b1) ^ Math.imul(((k / 4294967296) | 0) + 0x632be5ab, 0x85ebca77)) >>> 0;
  }

  /** Where k is (−1: absent). Empty slots hold −1, deleted ones −2. */
  find(k) {
    const { keys } = this, mask = keys.length - 1;
    let i = this.slotOf(k) & mask;
    for (;;) {
      const x = keys[i];
      if (x === k) return i;
      if (x === -1) return -1;
      i = (i + 1) & mask;
    }
  }

  get(k) {
    const i = this.find(k);
    return i < 0 ? undefined : this.vals[i];
  }

  has(k) {
    return this.find(k) >= 0;
  }

  set(k, v) {
    const at = this.find(k);
    if (at >= 0) {
      this.vals[at] = v;
      return;
    }
    if ((this.used + 1) * 2 > this.keys.length) this.grow();
    const { keys } = this, mask = keys.length - 1;
    let i = this.slotOf(k) & mask;
    while (keys[i] >= 0) i = (i + 1) & mask;
    if (keys[i] === -1) this.used++;
    keys[i] = k;
    this.vals[i] = v;
    this.firstKeys.push(k);
  }

  delete(k) {
    const i = this.find(k);
    if (i >= 0) this.keys[i] = -2;
  }

  grow() {
    const oldKeys = this.keys, oldVals = this.vals;
    this.keys = new Float64Array(oldKeys.length * 2).fill(-1);
    this.vals = new Int32Array(oldKeys.length * 2);
    this.used = 0;
    const mask = this.keys.length - 1;
    for (let j = 0; j < oldKeys.length; j++) {
      const k = oldKeys[j];
      if (k < 0) continue;
      let i = this.slotOf(k) & mask;
      while (this.keys[i] !== -1) i = (i + 1) & mask;
      this.keys[i] = k;
      this.vals[i] = oldVals[j];
      this.used++;
    }
  }
}

/**
 * The solid's surface as triangles with no edge longer than `edgeMm`.
 *
 * Faces are fanned from their area centroid (convex faces) or triangulated
 * by earcut, then the longest edge of the whole mesh is halved until none
 * is too long: the longest edge is the longest of each triangle it
 * borders, so this is longest-edge bisection, conforming at every step.
 * Last, edges inside one face are flipped until each face is Delaunay in
 * its plane. New points are midpoints, so every vertex lies on the solid.
 *
 * With `sizing`, an edge is halved while it is longer than sizing(x, y, z)
 * at its midpoint (no more than `edgeMm` anywhere): finer samples where the
 * softened surface turns sharply (`softenedField`).
 *
 * @param {{ positions: ArrayLike<number>, faces: number[][] }} skeleton
 * @param {number} edgeMm
 * @param {((x: number, y: number, z: number) => number) | null} [sizing]
 */
function refine(skeleton, edgeMm, sizing = null) {
  const P = Array.from(skeleton.positions);
  const corners = P.length / 3;
  /** Flat triangle corners, and the face each triangle lies in. */
  const T = [];
  const F = [];
  for (let f = 0; f < skeleton.faces.length; f++) {
    const ring = skeleton.faces[f];
    if (ring.length === 3) {
      T.push(ring[0], ring[1], ring[2]);
      F.push(f);
      continue;
    }
    const { normal } = newell(skeleton.positions, ring);
    const n = ring.length;
    let convex = true;
    for (let k = 0; k < n && convex; k++) {
      const a = ring[k] * 3, b = ring[(k + 1) % n] * 3, c = ring[(k + 2) % n] * 3;
      const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
      const vx = P[c] - P[b], vy = P[c + 1] - P[b + 1], vz = P[c + 2] - P[b + 2];
      const turn = (uy * vz - uz * vy) * normal[0] + (uz * vx - ux * vz) * normal[1] + (ux * vy - uy * vx) * normal[2];
      if (!(turn > 0)) convex = false;
    }
    if (convex) {
      // Area centroid: the mean of the fan's triangle centroids by area.
      const o = ring[0] * 3;
      let ax = 0, ay = 0, az = 0, wsum = 0;
      for (let k = 1; k < n - 1; k++) {
        const b = ring[k] * 3, c = ring[k + 1] * 3;
        const ux = P[b] - P[o], uy = P[b + 1] - P[o + 1], uz = P[b + 2] - P[o + 2];
        const vx = P[c] - P[o], vy = P[c + 1] - P[o + 1], vz = P[c + 2] - P[o + 2];
        const w = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
        ax += w * (P[o] + P[b] + P[c]) / 3;
        ay += w * (P[o + 1] + P[b + 1] + P[c + 1]) / 3;
        az += w * (P[o + 2] + P[b + 2] + P[c + 2]) / 3;
        wsum += w;
      }
      const m = P.length / 3;
      P.push(ax / wsum, ay / wsum, az / wsum);
      for (let k = 0; k < n; k++) {
        T.push(m, ring[k], ring[(k + 1) % n]);
        F.push(f);
      }
    } else {
      // In the face's plane, in the ring's own winding.
      const ux = Math.abs(normal[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
      const e1 = [
        normal[1] * ux[2] - normal[2] * ux[1],
        normal[2] * ux[0] - normal[0] * ux[2],
        normal[0] * ux[1] - normal[1] * ux[0],
      ];
      const l1 = Math.hypot(...e1);
      e1[0] /= l1; e1[1] /= l1; e1[2] /= l1;
      const e2 = [
        normal[1] * e1[2] - normal[2] * e1[1],
        normal[2] * e1[0] - normal[0] * e1[2],
        normal[0] * e1[1] - normal[1] * e1[0],
      ];
      const flat = [];
      for (const v of ring) {
        const x = P[v * 3], y = P[v * 3 + 1], z = P[v * 3 + 2];
        flat.push(x * e2[0] + y * e2[1] + z * e2[2], x * e1[0] + y * e1[1] + z * e1[2]);
      }
      const idx = triangulate(flat);
      for (let k = 0; k < idx.length; k += 3) {
        let a = ring[idx[k]], b = ring[idx[k + 1]], c = ring[idx[k + 2]];
        const ax = P[b * 3] - P[a * 3], ay = P[b * 3 + 1] - P[a * 3 + 1], az = P[b * 3 + 2] - P[a * 3 + 2];
        const bx = P[c * 3] - P[a * 3], by = P[c * 3 + 1] - P[a * 3 + 1], bz = P[c * 3 + 2] - P[a * 3 + 2];
        const turn = (ay * bz - az * by) * normal[0] + (az * bx - ax * bz) * normal[1] + (ax * by - ay * bx) * normal[2];
        if (turn < 0) [b, c] = [c, b];
        T.push(a, b, c);
        F.push(f);
      }
    }
  }

  // Edges: the (at most two) triangles beside each, by key.
  const slot = new PairMap(F.length * 2);
  const s1 = [], s2 = [];
  const addTri = (a, b, t) => {
    const k = keyOf(a, b);
    const at = slot.get(k);
    if (at === undefined) {
      slot.set(k, s1.length);
      s1.push(t);
      s2.push(-1);
    } else if (s2[at] === -1) s2[at] = t;
    else throw new Error("field: an edge borders more than two triangles");
  };
  const swapTri = (a, b, from, to) => {
    const at = slot.get(keyOf(a, b));
    if (s1[at] === from) s1[at] = to;
    else if (s2[at] === from) s2[at] = to;
    else throw new Error("field: edge bookkeeping lost a triangle");
  };
  for (let t = 0; t < F.length; t++) {
    addTri(T[t * 3], T[t * 3 + 1], t);
    addTri(T[t * 3 + 1], T[t * 3 + 2], t);
    addTri(T[t * 3 + 2], T[t * 3], t);
  }
  for (const k of slot.firstKeys) if (s2[slot.get(k)] === -1) throw new Error("field: the solid's surface is not closed");

  const len2 = (a, b) => {
    const x = P[a * 3] - P[b * 3], y = P[a * 3 + 1] - P[b * 3 + 1], z = P[a * 3 + 2] - P[b * 3 + 2];
    return x * x + y * y + z * z;
  };

  // Max-heap of edges by length, ties by key (so the order is fixed).
  const hl = [], hk = [], ha = [], hb = [];
  const above = (i, j) => hl[i] > hl[j] || (hl[i] === hl[j] && hk[i] < hk[j]);
  const swap = (i, j) => {
    [hl[i], hl[j]] = [hl[j], hl[i]];
    [hk[i], hk[j]] = [hk[j], hk[i]];
    [ha[i], ha[j]] = [ha[j], ha[i]];
    [hb[i], hb[j]] = [hb[j], hb[i]];
  };
  const push = (a, b) => {
    const l = len2(a, b);
    if (!(l > edgeMm * edgeMm)) {
      if (!sizing) return;
      const h = sizing((P[a * 3] + P[b * 3]) / 2, (P[a * 3 + 1] + P[b * 3 + 1]) / 2, (P[a * 3 + 2] + P[b * 3 + 2]) / 2);
      if (!(l > h * h)) return;
    }
    let i = hl.length;
    hl.push(l); hk.push(keyOf(a, b)); ha.push(a); hb.push(b);
    while (i > 0) {
      const up = (i - 1) >> 1;
      if (!above(i, up)) break;
      swap(i, up);
      i = up;
    }
  };
  const pop = () => {
    const top = [ha[0], hb[0]];
    const last = hl.length - 1;
    swap(0, last);
    hl.pop(); hk.pop(); ha.pop(); hb.pop();
    let i = 0;
    for (;;) {
      const l = 2 * i + 1, r = l + 1;
      let best = i;
      if (l < hl.length && above(l, best)) best = l;
      if (r < hl.length && above(r, best)) best = r;
      if (best === i) break;
      swap(i, best);
      i = best;
    }
    return top;
  };
  for (const k of slot.firstKeys) push(Math.floor(k / KEY), k % KEY);

  while (hl.length) {
    const [a, b] = pop();
    const at = slot.get(keyOf(a, b));
    if (at === undefined) continue; // already halved
    const sides = [s1[at], s2[at]];
    slot.delete(keyOf(a, b));
    const m = P.length / 3;
    P.push((P[a * 3] + P[b * 3]) / 2, (P[a * 3 + 1] + P[b * 3 + 1]) / 2, (P[a * 3 + 2] + P[b * 3 + 2]) / 2);
    for (const t of sides) {
      // Turn the triangle so that it reads u → v → w with {u, v} = {a, b}.
      let u = T[t * 3], v = T[t * 3 + 1], w = T[t * 3 + 2];
      while (!((u === a && v === b) || (u === b && v === a))) [u, v, w] = [v, w, u];
      const n = F.length;
      T[t * 3] = u; T[t * 3 + 1] = m; T[t * 3 + 2] = w;
      T.push(m, v, w);
      F.push(F[t]);
      addTri(u, m, t);
      addTri(m, v, n);
      addTri(m, w, t);
      addTri(m, w, n);
      swapTri(v, w, t, n);
    }
    // (Each side's u is a or b: the two halves and the two new spokes.)
    for (const t of sides) {
      push(T[t * 3], m);
      push(m, T[t * 3 + 2]);
    }
  }

  // Delaunay inside each face (the solid's edges stay where they are).
  const flips = delaunayFlips(P, T, F);

  return {
    positions: Float64Array.from(P),
    tris: Uint32Array.from(T),
    triFace: Int32Array.from(F),
    corners,
    flips,
  };
}

/**
 * Lawson flips until no edge has opposite angles adding up to more than π
 * (a negative cotangent weight), in place. With `group`, only edges between
 * two triangles of the same group flip.
 *
 * @param {ArrayLike<number>} X  vertex coordinates, flat xyz
 * @param {number[] | Uint32Array} T  triangles, flat, counter-clockwise from outside
 * @param {ArrayLike<number> | null} group  per triangle, or null
 * @returns {number} flips made
 */
function delaunayFlips(X, T, group) {
  const nT = T.length / 3;
  const slot = new PairMap(nT * 2);
  const s1 = [], s2 = [];
  const addTri = (a, b, t) => {
    const k = keyOf(a, b);
    const at = slot.get(k);
    if (at === undefined) {
      slot.set(k, s1.length);
      s1.push(t);
      s2.push(-1);
    } else s2[at] = t;
  };
  const swapTri = (a, b, from, to) => {
    const at = slot.get(keyOf(a, b));
    if (s1[at] === from) s1[at] = to;
    else s2[at] = to;
  };
  for (let t = 0; t < nT; t++) {
    addTri(T[t * 3], T[t * 3 + 1], t);
    addTri(T[t * 3 + 1], T[t * 3 + 2], t);
    addTri(T[t * 3 + 2], T[t * 3], t);
  }
  // cot of the angle at o between p and q.
  const cot = (p, q, o) => {
    const ux = X[p * 3] - X[o * 3], uy = X[p * 3 + 1] - X[o * 3 + 1], uz = X[p * 3 + 2] - X[o * 3 + 2];
    const vx = X[q * 3] - X[o * 3], vy = X[q * 3 + 1] - X[o * 3 + 1], vz = X[q * 3 + 2] - X[o * 3 + 2];
    const cr = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
    return (ux * vx + uy * vy + uz * vz) / cr;
  };
  const queue = slot.firstKeys.slice();
  let flips = 0;
  const flipCap = 20 * nT;
  for (let head = 0; head < queue.length && flips < flipCap; head++) {
    const k = queue[head];
    const at = slot.get(k);
    if (at === undefined) continue;
    const t1 = s1[at], t2 = s2[at];
    if (t2 < 0 || (group && group[t1] !== group[t2])) continue;
    const a0 = Math.floor(k / KEY), b0 = k % KEY;
    // t1 = a → b → c, t2 = b → a → d.
    let a = T[t1 * 3], b = T[t1 * 3 + 1], c = T[t1 * 3 + 2];
    while (!((a === a0 && b === b0) || (a === b0 && b === a0))) [a, b, c] = [b, c, a];
    let d = -1;
    for (let q = 0; q < 3; q++) {
      const x = T[t2 * 3 + q];
      if (x !== a && x !== b) d = x;
    }
    if (!(cot(a, b, c) + cot(b, a, d) < -1e-12)) continue;
    if (slot.has(keyOf(c, d))) continue;
    // a → d → b → c is the quad, counter-clockwise: [a, d, c] and [d, b, c].
    slot.delete(k);
    T[t1 * 3] = a; T[t1 * 3 + 1] = d; T[t1 * 3 + 2] = c;
    T[t2 * 3] = d; T[t2 * 3 + 1] = b; T[t2 * 3 + 2] = c;
    addTri(c, d, t1);
    addTri(c, d, t2);
    swapTri(a, d, t2, t1);
    swapTri(b, c, t1, t2);
    queue.push(keyOf(a, d), keyOf(d, b), keyOf(b, c), keyOf(c, a));
    flips++;
  }
  return flips;
}

/**
 * The exact radius field of a star-shaped solid on a sampling mesh, and the
 * Laplacian Smooth diffuses it with.
 *
 * @param {{ positions: ArrayLike<number>, faces: number[][] }} skeleton  in
 *   mm, star-shaped from the origin (the skeleton after Spike)
 * @param {{ edgeMm?: number, metric?: "surface" | "sphere", sizing?: ((x: number, y: number, z: number) => number) | null }} [opts]
 *   sizing: a finer edge length by place (see `refine`)
 */
export function radiusField(skeleton, { edgeMm = FIELD_EDGE_MM, metric = "sphere", sizing = null } = {}) {
  const mesh = refine(skeleton, edgeMm, sizing);
  const { positions, tris, triFace } = mesh;
  const V = positions.length / 3;
  const T = tris.length / 3;
  const dirs = new Float64Array(V * 3);
  const r0 = new Float64Array(V);
  for (let i = 0; i < V; i++) {
    const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
    const l = Math.hypot(x, y, z);
    if (!(l > 0)) throw new Error("field: a surface point sits on the centre");
    r0[i] = l;
    dirs[i * 3] = x / l; dirs[i * 3 + 1] = y / l; dirs[i * 3 + 2] = z / l;
  }

  // Samples closer than this share one unknown in the solve: Jitter splits
  // some corners into near-duplicates (edges of a thousandth of a mm), and
  // the slivers beside them would make the system too stiff to converge.
  const merge = MERGE_SHARE * edgeMm;
  const parent = Int32Array.from({ length: V }, (_, i) => i);
  const find = (i) => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  for (let t = 0; t < T; t++) {
    for (let q = 0; q < 3; q++) {
      const a = tris[t * 3 + q], b = tris[t * 3 + ((q + 1) % 3)];
      const l = Math.hypot(positions[a * 3] - positions[b * 3], positions[a * 3 + 1] - positions[b * 3 + 1], positions[a * 3 + 2] - positions[b * 3 + 2]);
      if (l < merge) {
        const ra = find(a), rb = find(b);
        if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
      }
    }
  }
  const node = new Int32Array(V);
  let nodes = 0;
  {
    const id = new Int32Array(V).fill(-1);
    for (let i = 0; i < V; i++) {
      const root = find(i);
      if (id[root] < 0) id[root] = nodes++;
      node[i] = id[root];
    }
  }

  // Lumped mass, cotangent weights per edge, and the mean radius over
  // directions (each triangle's solid angle shared by its corners).
  const mass = new Float64Array(V);
  const edgeAt = new PairMap(T * 2);
  const eA = [], eB = [], eW = [];
  let omegaSum = 0, rOmega = 0;
  // Cotangents on the solid's surface, or on the sphere of directions.
  const X = metric === "sphere" ? dirs : positions;
  const cotAt = (o, p, q) => {
    const ux = X[p * 3] - X[o * 3], uy = X[p * 3 + 1] - X[o * 3 + 1], uz = X[p * 3 + 2] - X[o * 3 + 2];
    const vx = X[q * 3] - X[o * 3], vy = X[q * 3 + 1] - X[o * 3 + 1], vz = X[q * 3 + 2] - X[o * 3 + 2];
    const cr = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
    return (ux * vx + uy * vy + uz * vz) / cr;
  };
  const addWeight = (va, vb, w) => {
    const a = node[va], b = node[vb];
    if (a === b) return;
    const k = keyOf(a, b);
    let at = edgeAt.get(k);
    if (at === undefined) {
      at = eA.length;
      edgeAt.set(k, at);
      eA.push(Math.min(a, b)); eB.push(Math.max(a, b)); eW.push(0);
    }
    eW[at] += w;
  };
  for (let t = 0; t < T; t++) {
    const a = tris[t * 3], b = tris[t * 3 + 1], c = tris[t * 3 + 2];
    const ux = positions[b * 3] - positions[a * 3], uy = positions[b * 3 + 1] - positions[a * 3 + 1], uz = positions[b * 3 + 2] - positions[a * 3 + 2];
    const vx = positions[c * 3] - positions[a * 3], vy = positions[c * 3 + 1] - positions[a * 3 + 1], vz = positions[c * 3 + 2] - positions[a * 3 + 2];
    const area = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
    mass[a] += area / 3; mass[b] += area / 3; mass[c] += area / 3;
    const omega = solidAngle(dirs, a, b, c);
    omegaSum += omega;
    rOmega += (omega * (r0[a] + r0[b] + r0[c])) / 3;
  }
  // On the sphere the stiffness has a triangulation of its own, Delaunay
  // on the sphere: the solid's triangles seen from the centre are often
  // obtuse. The surface keeps the solid's triangles. (The softened surface
  // is looked up on the sphere's triangulation either way: fieldshaper.js.)
  const S = Array.from(tris);
  const sphereFlips = delaunayFlips(dirs, S, null);
  const sphereTris = Uint32Array.from(S);
  const stiffness = metric === "sphere" ? sphereTris : tris;
  for (let t = 0; t < T; t++) {
    const a = stiffness[t * 3], b = stiffness[t * 3 + 1], c = stiffness[t * 3 + 2];
    addWeight(b, c, cotAt(a, b, c) / 2);
    addWeight(c, a, cotAt(b, c, a) / 2);
    addWeight(a, b, cotAt(c, a, b) / 2);
  }
  const E = eA.length;
  let clamped = 0;
  for (let e = 0; e < E; e++) {
    if (eW[e] < 0) {
      eW[e] = 0;
      clamped++;
    }
  }
  // Rows of L (off-diagonal weights) over the unknowns, compressed, and
  // each unknown's mass and radius (the mass-weighted mean of its samples).
  const nodeMass = new Float64Array(nodes);
  const nodeR0 = new Float64Array(nodes);
  for (let i = 0; i < V; i++) {
    nodeMass[node[i]] += mass[i];
    nodeR0[node[i]] += mass[i] * r0[i];
  }
  for (let n = 0; n < nodes; n++) nodeR0[n] /= nodeMass[n];
  // A sample on no triangle (a corner of the skeleton on no face: Jitter
  // can leave a point inside the hull) keeps its radius, out of the solve.
  for (let i = 0; i < V; i++) {
    if (nodeMass[node[i]] > 0) continue;
    nodeMass[node[i]] = 1;
    nodeR0[node[i]] = r0[i];
  }
  const rowStart = new Int32Array(nodes + 1);
  for (let e = 0; e < E; e++) {
    rowStart[eA[e] + 1]++;
    rowStart[eB[e] + 1]++;
  }
  for (let i = 0; i < nodes; i++) rowStart[i + 1] += rowStart[i];
  const fill = rowStart.slice(0, nodes);
  const col = new Int32Array(2 * E);
  const weight = new Float64Array(2 * E);
  const wSum = new Float64Array(nodes);
  for (let e = 0; e < E; e++) {
    const a = eA[e], b = eB[e], w = eW[e];
    col[fill[a]] = b; weight[fill[a]++] = w;
    col[fill[b]] = a; weight[fill[b]++] = w;
    wSum[a] += w; wSum[b] += w;
  }

  let rMin = Infinity, rMax = 0;
  for (let i = 0; i < V; i++) {
    if (r0[i] < rMin) rMin = r0[i];
    if (r0[i] > rMax) rMax = r0[i];
  }

  return {
    count: V,
    /** The skeleton's own corners are vertices 0 … corners − 1. */
    corners: mesh.corners,
    positions,
    dirs,
    r0,
    tris,
    triFace,
    /** The same samples triangulated Delaunay on the sphere of directions. */
    sphereTris,
    mass,
    /** The unknown of each sample in the solve, and how many there are. */
    node,
    nodes,
    nodeMass,
    nodeR0,
    rowStart,
    col,
    weight,
    wSum,
    edges: E,
    /** Edges whose cotangent weight came out negative and was set to 0. */
    clamped,
    flips: mesh.flips,
    sphereFlips,
    rMin,
    rMax,
    /** Mean of r0 over directions (mm). */
    meanRadius: rOmega / omegaSum,
    /** Sum of the triangles' solid angles over 4π: 1 for a star-shaped solid. */
    cover: omegaSum / (4 * Math.PI),
    edgeMm,
    metric,
  };
}

/** Solid angle of the spherical triangle of three unit directions (signed by winding). */
function solidAngle(dirs, a, b, c) {
  const ax = dirs[a * 3], ay = dirs[a * 3 + 1], az = dirs[a * 3 + 2];
  const bx = dirs[b * 3], by = dirs[b * 3 + 1], bz = dirs[b * 3 + 2];
  const cx = dirs[c * 3], cy = dirs[c * 3 + 1], cz = dirs[c * 3 + 2];
  const triple = ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
  const denom = 1 + (ax * bx + ay * by + az * bz) + (bx * cx + by * cy + bz * cz) + (cx * ax + cy * ay + cz * az);
  return 2 * Math.atan2(triple, denom);
}

/**
 * The heat step's time for a Smooth fraction, in mm².
 * @param {ReturnType<typeof radiusField>} field
 * @param {number} smoothFrac  0 to 1
 * @param {number} [span]
 */
export function smoothTime(field, smoothFrac, span = SMOOTH_SPAN) {
  const sigma = Math.max(0, smoothFrac) * span * field.meanRadius;
  return sigma * sigma;
}

/**
 * Smooth: implicit heat steps, (M + t·L) r = M r0, by conjugate gradients
 * with a Jacobi preconditioner. The time t is taken in `steps` equal
 * implicit steps, each from the last: a weighted mean every time, and the
 * more steps the closer to the heat kernel itself (one step leaves the
 * curvature peaked along each old edge and at each tip).
 *
 * @param {ReturnType<typeof radiusField>} field
 * @param {number} smoothFrac  0 to 1 (Smooth / 100); 0 returns r0 itself
 * @param {{ span?: number, steps?: number, tol?: number, maxIter?: number }} [opts]
 *   tol: relative residual to stop at
 * @returns {{ r: Float64Array, t: number, iterations: number, residual: number }}
 *   iterations: summed over the steps; residual: the largest
 */
export function softenRadius(field, smoothFrac, { span = SMOOTH_SPAN, steps = SMOOTH_STEPS, tol = 1e-12, maxIter = 5000 } = {}) {
  const t = smoothTime(field, smoothFrac, span);
  if (!(t > 0)) return { r: Float64Array.from(field.r0), t: 0, iterations: 0, residual: 0 };
  let x = field.nodeR0, iterations = 0, residual = 0;
  for (let k = 0; k < steps; k++) {
    const step = implicitStep(field, x, t / steps, tol, maxIter);
    x = step.x;
    iterations += step.iterations;
    residual = Math.max(residual, step.residual);
  }
  const r = new Float64Array(field.count);
  for (let i = 0; i < field.count; i++) r[i] = x[field.node[i]];
  return { r, t, iterations, residual };
}

/** One step (M + t·L) x = M from, over the field's unknowns, by Jacobi-preconditioned CG from `from`. */
function implicitStep(field, from, t, tol, maxIter) {
  const { nodes: V, nodeMass: mass, rowStart, col, weight, wSum } = field;
  const diag = new Float64Array(V);
  for (let i = 0; i < V; i++) diag[i] = mass[i] + t * wSum[i];
  const apply = (x, out) => {
    for (let i = 0; i < V; i++) {
      let s = diag[i] * x[i];
      for (let q = rowStart[i]; q < rowStart[i + 1]; q++) s -= t * weight[q] * x[col[q]];
      out[i] = s;
    }
  };
  const x = Float64Array.from(from);
  const res = new Float64Array(V);
  const z = new Float64Array(V);
  const p = new Float64Array(V);
  const Ap = new Float64Array(V);
  apply(x, Ap);
  let bNorm = 0;
  for (let i = 0; i < V; i++) {
    const b = mass[i] * from[i];
    res[i] = b - Ap[i];
    bNorm += b * b;
  }
  bNorm = Math.sqrt(bNorm);
  let rz = 0;
  for (let i = 0; i < V; i++) {
    z[i] = res[i] / diag[i];
    p[i] = z[i];
    rz += res[i] * z[i];
  }
  let iterations = 0, residual = Infinity;
  for (; iterations < maxIter; iterations++) {
    let rr = 0;
    for (let i = 0; i < V; i++) rr += res[i] * res[i];
    residual = Math.sqrt(rr) / bNorm;
    if (residual < tol) break;
    apply(p, Ap);
    let pAp = 0;
    for (let i = 0; i < V; i++) pAp += p[i] * Ap[i];
    const alpha = rz / pAp;
    for (let i = 0; i < V; i++) {
      x[i] += alpha * p[i];
      res[i] -= alpha * Ap[i];
    }
    let rzNew = 0;
    for (let i = 0; i < V; i++) {
      z[i] = res[i] / diag[i];
      rzNew += res[i] * z[i];
    }
    const beta = rzNew / rz;
    rz = rzNew;
    for (let i = 0; i < V; i++) p[i] = z[i] + beta * p[i];
  }
  return { x, iterations, residual };
}

/**
 * Surface points for a radius per sample, scaled uniformly so that the
 * largest radius on the surface is half of `sizeMm` (decision 3 of section
 * 9.6). Without a size, unscaled.
 *
 * @param {ReturnType<typeof radiusField>} field
 * @param {ArrayLike<number>} r
 * @param {number|null} [sizeMm]
 * @returns {{ positions: Float64Array, scale: number }}
 */
export function fieldPositions(field, r, sizeMm = null) {
  const { count: V, dirs } = field;
  // Over the samples of its triangles: a corner of the skeleton on no
  // face keeps its own radius, and is on no surface (as in fieldSkins).
  let rMax = 0;
  for (const i of field.tris) if (r[i] > rMax) rMax = r[i];
  const scale = sizeMm > 0 ? sizeMm / 2 / rMax : 1;
  const positions = new Float64Array(V * 3);
  for (let i = 0; i < V; i++) {
    const l = r[i] * scale;
    positions[i * 3] = dirs[i * 3] * l;
    positions[i * 3 + 1] = dirs[i * 3 + 1] * l;
    positions[i * 3 + 2] = dirs[i * 3 + 2] * l;
  }
  return { positions, scale };
}

/**
 * Unit normal of every triangle of a surface over the field's triangles.
 * @param {ReturnType<typeof radiusField>} field
 * @param {ArrayLike<number>} positions
 */
export function triangleNormals(field, positions) {
  const { tris } = field;
  const T = tris.length / 3;
  const out = new Float64Array(T * 3);
  const area = new Float64Array(T);
  for (let t = 0; t < T; t++) {
    const a = tris[t * 3] * 3, b = tris[t * 3 + 1] * 3, c = tris[t * 3 + 2] * 3;
    const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2];
    const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz);
    area[t] = l / 2;
    out[t * 3] = nx / l; out[t * 3 + 1] = ny / l; out[t * 3 + 2] = nz / l;
  }
  return { normals: out, area };
}

/**
 * Surface gradient of the radius on the unit sphere, ∇r, at every sample,
 * and the slope |∇r| / r = tan θ, θ the angle between the surface normal
 * and the ray. The surface X = r·d has its normal along r·d − ∇r, so with
 * N the area-weighted vertex normal, ∇r = r (d − N / (N·d)). Exact inside
 * a face of a solid (N is the face's normal); on a crease it is the
 * gradient under the mean normal.
 *
 * @param {ReturnType<typeof radiusField>} field
 * @param {ArrayLike<number>} positions  over the field's samples
 * @returns {{ grad: Float64Array, slope: Float64Array }}
 */
export function fieldGradient(field, positions) {
  const { count: V, tris, dirs } = field;
  const { normals, area } = triangleNormals(field, positions);
  const N = new Float64Array(V * 3);
  for (let t = 0; t < area.length; t++) {
    for (let q = 0; q < 3; q++) {
      const v = tris[t * 3 + q];
      N[v * 3] += area[t] * normals[t * 3];
      N[v * 3 + 1] += area[t] * normals[t * 3 + 1];
      N[v * 3 + 2] += area[t] * normals[t * 3 + 2];
    }
  }
  const grad = new Float64Array(V * 3);
  const slope = new Float64Array(V);
  for (let i = 0; i < V; i++) {
    const dx = dirs[i * 3], dy = dirs[i * 3 + 1], dz = dirs[i * 3 + 2];
    const nx = N[i * 3], ny = N[i * 3 + 1], nz = N[i * 3 + 2];
    const nd = nx * dx + ny * dy + nz * dz;
    const r = Math.hypot(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]);
    if (!(nd > 0)) {
      slope[i] = Infinity;
      grad[i * 3] = grad[i * 3 + 1] = grad[i * 3 + 2] = NaN;
      continue;
    }
    grad[i * 3] = r * (dx - nx / nd);
    grad[i * 3 + 1] = r * (dy - ny / nd);
    grad[i * 3 + 2] = r * (dz - nz / nd);
    const nl = Math.hypot(nx, ny, nz);
    const c = nd / nl;
    slope[i] = Math.sqrt(Math.max(0, 1 - c * c)) / c;
  }
  return { grad, slope };
}

/**
 * The checks the bench and the tests make of a surface over the field's
 * triangles: closed and consistently wound (every edge used once each way),
 * and star-shaped (every triangle's cone from the centre positive, and the
 * cones adding up to the whole sphere), in double precision and with the
 * points rounded to float32.
 *
 * @param {ReturnType<typeof radiusField>} field
 * @param {ArrayLike<number>} positions
 */
export function fieldChecks(field, positions) {
  const { tris } = field;
  const T = tris.length / 3;
  /** @type {Map<number, number>} */
  const directed = new Map();
  let manifold = true;
  for (let t = 0; t < T && manifold; t++) {
    for (let q = 0; q < 3; q++) {
      const a = tris[t * 3 + q], b = tris[t * 3 + ((q + 1) % 3)];
      const k = a * KEY + b;
      if (directed.has(k)) manifold = false;
      directed.set(k, t);
    }
  }
  let open = 0;
  if (manifold) for (const k of directed.keys()) if (!directed.has((k % KEY) * KEY + Math.floor(k / KEY))) open++;
  const f32 = Float32Array.from(positions);
  const star = (P) => {
    let least = Infinity, sum = 0;
    for (let t = 0; t < T; t++) {
      const a = tris[t * 3] * 3, b = tris[t * 3 + 1] * 3, c = tris[t * 3 + 2] * 3;
      const ax = P[a], ay = P[a + 1], az = P[a + 2];
      const bx = P[b], by = P[b + 1], bz = P[b + 2];
      const cx = P[c], cy = P[c + 1], cz = P[c + 2];
      const al = Math.hypot(ax, ay, az), bl = Math.hypot(bx, by, bz), cl = Math.hypot(cx, cy, cz);
      const triple = ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
      const rel = triple / (al * bl * cl);
      if (rel < least) least = rel;
      const denom = al * bl * cl + (ax * bx + ay * by + az * bz) * cl + (bx * cx + by * cy + bz * cz) * al +
        (cx * ax + cy * ay + cz * az) * bl;
      sum += 2 * Math.atan2(triple, denom);
    }
    return { least, cover: sum / (4 * Math.PI) };
  };
  const s64 = star(positions);
  const s32 = star(f32);
  // Euler's count over the points the triangles use: a point of no
  // triangle (a corner of the skeleton on no face) is not on the surface.
  const used = new Set(tris);
  const V = used.size;
  return {
    watertight: manifold && open === 0 && V - directed.size / 2 + T === 2,
    /** Smallest d_a · (d_b × d_c) of a triangle (> 0 everywhere: star-shaped). */
    leastCone: s64.least,
    leastCone32: s32.least,
    cover: s64.cover,
    cover32: s32.cover,
    starShaped: s64.least > 0 && Math.abs(s64.cover - 1) < 1e-9,
    starShaped32: s32.least > 0 && Math.abs(s32.cover - 1) < 1e-6,
  };
}
