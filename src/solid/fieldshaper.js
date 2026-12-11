/**
 * Smooth on the radius field (field.js), as the surface buildShell moves its
 * shell onto: the interface of `smoothShaper` in form.js. Step 3 of the plan
 * in docs/research/surface-controls-review.md (section 11). Only a caller
 * that asks for it gets it (`smoothEngine: "field"`); the app does not yet.
 *
 * - **Outer skin.** The field softened at the Smooth asked for, refined
 *   where it still turns sharply between neighbouring samples
 *   (`softenedField`), and scaled so that its largest radius is the solid's
 *   (decision 3 of section 9.6). Between samples it is read on the sphere's
 *   own Delaunay triangles (`radialSkin`), by a Clough–Tocher interpolant:
 *   smooth (C1) across every edge, and exact for a plane.
 * - **Inner skin.** On the same rays: r − w / cos θ, the step along a ray
 *   that gives a wall w square to the surface (θ the angle between the ray
 *   and the surface normal). Then each sample of it is measured against the
 *   outer skin's triangles and moved along its ray until the wall there is
 *   w (to WALL_TOL over), twice (`innerSkin`). Both skins are one radius per
 *   direction, so neither can cross itself or the other.
 * - **Openings** are laid out on the plain faces as today and ride along
 *   their rays. Under this engine every side is Tapered (decision 2), so
 *   the Straight and Through members of the interface are not used.
 */

import { radiusField, softenRadius, FIELD_EDGE_MM, SMOOTH_SPAN } from "./field.js";
import { newell } from "../skeleton.js";
import { edgeInteriorFractions } from "../geom/edgesub.js";
import { closestOnTriangle } from "../geom/nearest.js";

/** Neighbouring triangles of the softened surface that turn by more than this (degrees) get finer samples. */
const FOLD_DEG = 10;
/**
 * Rounds of that refinement by Quality, each halving the edge length where
 * neighbouring triangles turn by more than its limit (degrees): Draft none
 * (3 mm), Normal one (1.5 mm), Fine two (0.75 mm); on a large shape, from
 * a longer edge (`fieldEdgeMm`). A second round on Normal
 * kept to the tips and sharpest ridges (over 25° after the first) was
 * tried: it cost twice the time and did not hold the wall better (section
 * 13 of the document).
 * @param {number} edgeDiv
 * @returns {number[]}
 */
export const refineRounds = (edgeDiv) => (edgeDiv <= 4 ? [] : edgeDiv <= 10 ? [FOLD_DEG] : [FOLD_DEG, FOLD_DEG]);
/** How fast the finer edge length grows back to the usual one away from where it is needed (mm per mm). */
const GRADE = 0.5;
/** No more refinement once the field has this many samples; and no more than about this many before it (`fieldEdgeMm`). */
const SAMPLES_MOST = 50000;
/**
 * A field's samples per mm² of the shape's surface, times its edge length
 * squared: from 2.3 to 4.2 on the bases at 100 and at 300 mm (the faces
 * are cut to edges between half that length and that length).
 */
const SAMPLES_PER_AREA = 4.3;
/** The wall's step along a ray stops growing where the surface lies flatter than this to it (cos θ). */
const COS_LEAST = 0.15;
/**
 * A look between samples stays within this share of its triangle's corners:
 * over the largest corner's radius, or under |q| times the least (where a
 * plane would be). On a steep skin (an inner flank of a tall spike at low
 * Smooth) a sample's slope N / (N · X) grows without bound and the cubic
 * swung the radius out to three times its corners'. The outer skin rises
 * at most 0.2 % over its corners at a sharp tip (section 15).
 */
const LOOK_SLACK = 0.01;
/**
 * Times the inner skin is measured against the outer one and moved, and the
 * share of the wall it may then be over by (never under: a sample is moved
 * to WALL_TOL over the wall when it is under it or over by twice that).
 */
const WALL_PASSES = 2;
const WALL_TOL = 0.005;
/** Relative residual the heat steps are solved to: under 10⁻⁶ mm on a part 100 mm across. */
const SOLVE_TOL = 1e-9;
/** Rings a band gets for its width alone, on top of those for its bend (as form.js). */
const RING_BASE = 1;
/** Most rings across one band, and most samples along one edge (as form.js). */
const RINGS_MAX = 32;
const EDGE_SAMPLES_MAX = 96;
/** Cube-map cells per side, for a first guess at a direction's triangle. */
const SEED_CELLS = 64;
/**
 * How far outside an edge's plane a direction may be and still count as
 * inside: one exactly on a sample comes out ±1e-17 on both its edges in
 * every triangle round it, and without this the walk circles the sample.
 */
const WALK_EPS = 1e-14;

const KEY = 2 ** 21;

/**
 * Triangles of a closed triangulation that share each edge: adj[t·3 + q] is
 * the triangle across the edge opposite corner q.
 * @param {Uint32Array} tris
 */
function adjacency(tris) {
  const T = tris.length / 3;
  const adj = new Int32Array(T * 3).fill(-1);
  /** @type {Map<number, number>} */
  const open = new Map();
  for (let t = 0; t < T; t++) {
    for (let q = 0; q < 3; q++) {
      const a = tris[t * 3 + ((q + 1) % 3)], b = tris[t * 3 + ((q + 2) % 3)];
      const back = open.get(b * KEY + a);
      if (back !== undefined) {
        adj[t * 3 + q] = Math.floor(back / 3);
        adj[back] = t;
        open.delete(b * KEY + a);
      } else open.set(a * KEY + b, t * 3 + q);
    }
  }
  if (open.size) throw new Error("fieldshaper: the sphere's triangulation is not closed");
  return adj;
}

/**
 * What every skin over one field shares: the directions, the sphere's
 * triangles and who is next to whom, each triangle's edge planes, and a
 * cube map of first guesses for finding the triangle of a direction.
 * @param {ReturnType<typeof radiusField>} field
 */
function skinGeometry(field) {
  const { dirs, sphereTris: tris, count: V } = field;
  const T = tris.length / 3;
  const adj = adjacency(tris);
  // Edge planes through the centre: d · planes[t·9 + 3q …] ≥ 0 on the inside
  // of the edge opposite corner q (b × c, c × a, a × b).
  const planes = new Float64Array(T * 9);
  for (let t = 0; t < T; t++) {
    for (let q = 0; q < 3; q++) {
      const b = tris[t * 3 + ((q + 1) % 3)] * 3, c = tris[t * 3 + ((q + 2) % 3)] * 3;
      planes[t * 9 + q * 3] = dirs[b + 1] * dirs[c + 2] - dirs[b + 2] * dirs[c + 1];
      planes[t * 9 + q * 3 + 1] = dirs[b + 2] * dirs[c] - dirs[b] * dirs[c + 2];
      planes[t * 9 + q * 3 + 2] = dirs[b] * dirs[c + 1] - dirs[b + 1] * dirs[c];
    }
  }
  // Triangles round each sample.
  const vtStart = new Int32Array(V + 1);
  for (let i = 0; i < tris.length; i++) vtStart[tris[i] + 1]++;
  for (let i = 0; i < V; i++) vtStart[i + 1] += vtStart[i];
  const vtList = new Int32Array(tris.length);
  {
    const fill = vtStart.slice(0, V);
    for (let i = 0; i < tris.length; i++) vtList[fill[tris[i]]++] = Math.floor(i / 3);
  }
  // A sample on no triangle is a corner of the skeleton on no face (Jitter
  // can leave a point inside the hull): it is not on any skin.
  const onSkin = new Uint8Array(V);
  for (let i = 0; i < V; i++) onSkin[i] = vtStart[i + 1] > vtStart[i] ? 1 : 0;
  // Each triangle's own plane (the flat triangle of its directions), for
  // the Clough–Tocher interpolant (`cloughTocher`): a frame u1, u2 in it
  // with the first corner at the origin, the other two corners in that
  // frame, and for each edge the share that makes the slope across it
  // linear along it, from where the neighbour's centroid lies.
  const flat = new Float64Array(T * 13);
  for (let t = 0; t < T; t++) {
    const a = tris[t * 3] * 3, b = tris[t * 3 + 1] * 3, c = tris[t * 3 + 2] * 3;
    const bx = dirs[b] - dirs[a], by = dirs[b + 1] - dirs[a + 1], bz = dirs[b + 2] - dirs[a + 2];
    const cx = dirs[c] - dirs[a], cy = dirs[c + 1] - dirs[a + 1], cz = dirs[c + 2] - dirs[a + 2];
    let nx = by * cz - bz * cy, ny = bz * cx - bx * cz, nz = bx * cy - by * cx;
    const nl = Math.hypot(nx, ny, nz);
    nx /= nl; ny /= nl; nz /= nl;
    const bl = Math.hypot(bx, by, bz);
    const u1 = [bx / bl, by / bl, bz / bl];
    const u2 = [ny * u1[2] - nz * u1[1], nz * u1[0] - nx * u1[2], nx * u1[1] - ny * u1[0]];
    const o = t * 13;
    flat[o] = u1[0]; flat[o + 1] = u1[1]; flat[o + 2] = u1[2];
    flat[o + 3] = u2[0]; flat[o + 4] = u2[1]; flat[o + 5] = u2[2];
    const xb = bl, yb = 0;
    const xc = cx * u1[0] + cy * u1[1] + cz * u1[2], yc = cx * u2[0] + cy * u2[1] + cz * u2[2];
    flat[o + 6] = xb; flat[o + 7] = yb; flat[o + 8] = xc; flat[o + 9] = yc;
    const det = xb * yc - xc * yb;
    const lift = nx * dirs[a] + ny * dirs[a + 1] + nz * dirs[a + 2];
    for (let k = 0; k < 3; k++) {
      const u = adj[t * 3 + k];
      const ua = tris[u * 3] * 3, ub = tris[u * 3 + 1] * 3, uc = tris[u * 3 + 2] * 3;
      let px = dirs[ua] + dirs[ub] + dirs[uc], py = dirs[ua + 1] + dirs[ub + 1] + dirs[uc + 1], pz = dirs[ua + 2] + dirs[ub + 2] + dirs[uc + 2];
      // The neighbour's centroid, along its ray onto this triangle's plane.
      const sc = lift / (nx * px + ny * py + nz * pz);
      px = px * sc - dirs[a]; py = py * sc - dirs[a + 1]; pz = pz * sc - dirs[a + 2];
      const X = px * u1[0] + py * u1[1] + pz * u1[2], Y = px * u2[0] + py * u2[1] + pz * u2[2];
      const l1 = (X * yc - xc * Y) / det, l2 = (xb * Y - X * yb) / det, l0 = 1 - l1 - l2;
      flat[o + 10 + k] = k === 0
        ? (2 * l2 + l1 - 1) / (2 - 3 * l2 - 3 * l1)
        : k === 1
          ? (2 * l0 + l2 - 1) / (2 - 3 * l0 - 3 * l2)
          : (2 * l1 + l0 - 1) / (2 - 3 * l1 - 3 * l0);
    }
  }
  const geo = { dirs, tris, adj, planes, flat, vtStart, vtList, onSkin, count: V, seeds: null, walked: 0 };
  // The cube map: each cell's centre found by walking from the last cell's triangle.
  const N = SEED_CELLS;
  const seeds = new Int32Array(6 * N * N);
  let t = 0;
  for (let f = 0; f < 6; f++) {
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const u = ((i + 0.5) / N) * 2 - 1, v = ((j + 0.5) / N) * 2 - 1;
        const d = cubeDir(f, u, v);
        t = walk(geo, d[0], d[1], d[2], t);
        seeds[(f * N + j) * N + i] = t;
      }
    }
  }
  geo.seeds = seeds;
  return geo;
}

/** The direction of a cube-map cell: face f (+x, −x, +y, −y, +z, −z), u and v in [−1, 1]. */
function cubeDir(f, u, v) {
  let x, y, z;
  switch (f) {
    case 0: x = 1; y = u; z = v; break;
    case 1: x = -1; y = u; z = v; break;
    case 2: x = u; y = 1; z = v; break;
    case 3: x = u; y = -1; z = v; break;
    case 4: x = u; y = v; z = 1; break;
    default: x = u; y = v; z = -1;
  }
  const l = Math.hypot(x, y, z);
  return [x / l, y / l, z / l];
}

/** The cube-map cell's triangle for a direction. */
function seedOf(geo, dx, dy, dz) {
  const ax = Math.abs(dx), ay = Math.abs(dy), az = Math.abs(dz);
  let f, u, v;
  if (ax >= ay && ax >= az) { f = dx > 0 ? 0 : 1; u = dy / ax; v = dz / ax; }
  else if (ay >= az) { f = dy > 0 ? 2 : 3; u = dx / ay; v = dz / ay; }
  else { f = dz > 0 ? 4 : 5; u = dx / az; v = dy / az; }
  const N = SEED_CELLS;
  const i = Math.min(N - 1, Math.max(0, Math.floor(((u + 1) / 2) * N)));
  const j = Math.min(N - 1, Math.max(0, Math.floor(((v + 1) / 2) * N)));
  return geo.seeds[(f * N + j) * N + i];
}

/**
 * The triangle of the sphere's triangulation a direction lies in, walking
 * from triangle `t` across the edge the direction lies furthest outside of.
 * On a Delaunay triangulation such a walk ends; past a cap it scans them all.
 */
function walk(geo, dx, dy, dz, t) {
  const { planes, adj } = geo;
  const T = adj.length / 3;
  const most = 64 + 4 * Math.sqrt(T);
  for (let s = 0; s < most; s++) {
    const o = t * 9;
    const e0 = dx * planes[o] + dy * planes[o + 1] + dz * planes[o + 2];
    const e1 = dx * planes[o + 3] + dy * planes[o + 4] + dz * planes[o + 5];
    const e2 = dx * planes[o + 6] + dy * planes[o + 7] + dz * planes[o + 8];
    let q = 0, e = e0;
    if (e1 < e) { q = 1; e = e1; }
    if (e2 < e) { q = 2; e = e2; }
    if (e >= -WALK_EPS) return t;
    t = adj[t * 3 + q];
    geo.walked++;
  }
  // A guard against a walk that cycles (before WALK_EPS, one on a sample did).
  let best = 0, bestE = -Infinity;
  for (let u = 0; u < T; u++) {
    const o = u * 9;
    const e = Math.min(
      dx * planes[o] + dy * planes[o + 1] + dz * planes[o + 2],
      dx * planes[o + 3] + dy * planes[o + 4] + dz * planes[o + 5],
      dx * planes[o + 6] + dy * planes[o + 7] + dz * planes[o + 8],
    );
    if (e > bestE) { bestE = e; best = u; }
  }
  return best;
}

/**
 * The Clough–Tocher interpolant on one triangle (as scipy's
 * interpolate.CloughTocher2DInterpolator): C1 across every edge, from the
 * values and gradients at the corners; exact for quadratics. Corners at
 * (0, 0), (xb, yb), (xc, yc); g0 … g2 the shares from `skinGeometry`;
 * b1 … b3 the point's barycentric coordinates.
 */
function cloughTocher(f1, f2, f3, d1x, d1y, d2x, d2y, d3x, d3y, xb, yb, xc, yc, g0, g1, g2, b1, b2, b3) {
  const e23x = xc - xb, e23y = yc - yb;
  const df12 = d1x * xb + d1y * yb, df21 = -(d2x * xb + d2y * yb);
  const df23 = d2x * e23x + d2y * e23y, df32 = -(d3x * e23x + d3y * e23y);
  const df31 = -(d3x * xc + d3y * yc), df13 = d1x * xc + d1y * yc;
  const c3000 = f1, c2100 = (df12 + 3 * c3000) / 3, c2010 = (df13 + 3 * c3000) / 3;
  const c0300 = f2, c1200 = (df21 + 3 * c0300) / 3, c0210 = (df23 + 3 * c0300) / 3;
  const c0030 = f3, c1020 = (df31 + 3 * c0030) / 3, c0120 = (df32 + 3 * c0030) / 3;
  const c2001 = (c2100 + c2010 + c3000) / 3, c0201 = (c1200 + c0300 + c0210) / 3, c0021 = (c1020 + c0120 + c0030) / 3;
  const c0111 = (g0 * (-c0300 + 3 * c0210 - 3 * c0120 + c0030) + (-c0300 + 2 * c0210 - c0120 + c0021 + c0201)) / 2;
  const c1011 = (g1 * (-c0030 + 3 * c1020 - 3 * c2010 + c3000) + (-c0030 + 2 * c1020 - c2010 + c2001 + c0021)) / 2;
  const c1101 = (g2 * (-c3000 + 3 * c2100 - 3 * c1200 + c0300) + (-c3000 + 2 * c2100 - c1200 + c2001 + c0201)) / 2;
  const c1002 = (c1101 + c1011 + c2001) / 3, c0102 = (c1101 + c0111 + c0201) / 3, c0012 = (c1011 + c0111 + c0021) / 3;
  const c0003 = (c1002 + c0102 + c0012) / 3;
  // Which of the three cubic pieces (round the centroid) the point is in: one of B1 … B3 is 0.
  const m = Math.min(b1, b2, b3);
  const B1 = b1 - m, B2 = b2 - m, B3 = b3 - m, B4 = 3 * m;
  return B1 * B1 * B1 * c3000 + 3 * B1 * B1 * B2 * c2100 + 3 * B1 * B1 * B3 * c2010 + 3 * B1 * B1 * B4 * c2001 +
    3 * B1 * B2 * B2 * c1200 + 6 * B1 * B2 * B4 * c1101 + 3 * B1 * B3 * B3 * c1020 + 6 * B1 * B3 * B4 * c1011 +
    3 * B1 * B4 * B4 * c1002 + B2 * B2 * B2 * c0300 + 3 * B2 * B2 * B3 * c0210 + 3 * B2 * B2 * B4 * c0201 +
    3 * B2 * B3 * B3 * c0120 + 6 * B2 * B3 * B4 * c0111 + 3 * B2 * B4 * B4 * c0102 + B3 * B3 * B3 * c0030 +
    3 * B3 * B3 * B4 * c0021 + 3 * B3 * B4 * B4 * c0012 + B4 * B4 * B4 * c0003;
}

/**
 * A skin: one radius per sample over the sphere's triangles, read at any
 * direction. `exit(dx, dy, dz)` is the radius along that unit direction;
 * it leaves the skin's normal there in nx, ny, nz (the samples' normals
 * blended, which turn smoothly across every edge) and the triangle in
 * `last`, where the next look starts.
 *
 * Inside a triangle the ray meets the flat triangle of its directions at
 * q = Σ λ_i d_i. On that triangle G(q) = |q| / r is interpolated by
 * Clough–Tocher, and r = |q| / G. G is linear in q for a plane, so a plane
 * stays exactly a plane; its gradient at a sample, in any plane through
 * it, is N_i / (N_i · X_i) (N_i the sample's normal, X_i = r_i d_i), so
 * the skin is smooth (C1) across every edge and follows the samples'
 * normals; but a look is held within LOOK_SLACK of its triangle's corners
 * (only continuous where that holds it).
 *
 * @param {ReturnType<typeof skinGeometry>} geo
 * @param {Float64Array} r  per sample (mm)
 */
function radialSkin(geo, r) {
  const { dirs, tris, planes, flat } = geo;
  const V = geo.count, T = tris.length / 3;
  const X = new Float64Array(V * 3);
  for (let i = 0; i < V; i++) {
    X[i * 3] = dirs[i * 3] * r[i];
    X[i * 3 + 1] = dirs[i * 3 + 1] * r[i];
    X[i * 3 + 2] = dirs[i * 3 + 2] * r[i];
  }
  // Area-weighted normals at the samples.
  const N = new Float64Array(V * 3);
  for (let t = 0; t < T; t++) {
    const a = tris[t * 3] * 3, b = tris[t * 3 + 1] * 3, c = tris[t * 3 + 2] * 3;
    const ux = X[b] - X[a], uy = X[b + 1] - X[a + 1], uz = X[b + 2] - X[a + 2];
    const vx = X[c] - X[a], vy = X[c + 1] - X[a + 1], vz = X[c + 2] - X[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const v of [a, b, c]) {
      N[v] += nx; N[v + 1] += ny; N[v + 2] += nz;
    }
  }
  /** G's gradient at each sample, N / (N · X). */
  const grad = new Float64Array(V * 3);
  for (let i = 0; i < V; i++) {
    // (One on no triangle takes its ray.)
    if (!geo.onSkin[i]) { N[i * 3] = dirs[i * 3]; N[i * 3 + 1] = dirs[i * 3 + 1]; N[i * 3 + 2] = dirs[i * 3 + 2]; }
    const l = Math.hypot(N[i * 3], N[i * 3 + 1], N[i * 3 + 2]);
    N[i * 3] /= l; N[i * 3 + 1] /= l; N[i * 3 + 2] /= l;
    const k = N[i * 3] * X[i * 3] + N[i * 3 + 1] * X[i * 3 + 1] + N[i * 3 + 2] * X[i * 3 + 2];
    grad[i * 3] = N[i * 3] / k; grad[i * 3 + 1] = N[i * 3 + 1] / k; grad[i * 3 + 2] = N[i * 3 + 2] / k;
  }
  let rMax = 0;
  for (let i = 0; i < V; i++) if (geo.onSkin[i]) rMax = Math.max(rMax, r[i]);
  const g2 = (v, o, out) => {
    const gx = grad[v * 3], gy = grad[v * 3 + 1], gz = grad[v * 3 + 2];
    out[0] = gx * flat[o] + gy * flat[o + 1] + gz * flat[o + 2];
    out[1] = gx * flat[o + 3] + gy * flat[o + 4] + gz * flat[o + 5];
  };
  const da = [0, 0], db = [0, 0], dc = [0, 0];
  const skin = {
    r, X, N, geo,
    rMax,
    /** Never 0: a field is curved everywhere (form.js's skins have a radius; 0 is flat). */
    radius: Infinity,
    last: 0,
    nx: 0, ny: 0, nz: 1,
    /**
     * Radius along the unit direction (dx, dy, dz); sets nx, ny, nz and
     * last. `from`: a triangle near it to start from (both skins of one
     * field share their triangles), else the last one looked at or the
     * cube map.
     */
    exit(dx, dy, dz, from = -1) {
      let t = from >= 0 ? from : skin.last;
      const a0 = tris[t * 3] * 3;
      // Far from where it starts: from the cube map instead.
      if (dx * dirs[a0] + dy * dirs[a0 + 1] + dz * dirs[a0 + 2] < 0.999) t = seedOf(geo, dx, dy, dz);
      t = walk(geo, dx, dy, dz, t);
      skin.last = t;
      const o = t * 9;
      let la = dx * planes[o] + dy * planes[o + 1] + dz * planes[o + 2];
      let lb = dx * planes[o + 3] + dy * planes[o + 4] + dz * planes[o + 5];
      let lc = dx * planes[o + 6] + dy * planes[o + 7] + dz * planes[o + 8];
      if (la < 0) la = 0;
      if (lb < 0) lb = 0;
      if (lc < 0) lc = 0;
      const ls = la + lb + lc;
      la /= ls; lb /= ls; lc /= ls;
      const a = tris[t * 3], b = tris[t * 3 + 1], c = tris[t * 3 + 2];
      const qx = la * dirs[a * 3] + lb * dirs[b * 3] + lc * dirs[c * 3];
      const qy = la * dirs[a * 3 + 1] + lb * dirs[b * 3 + 1] + lc * dirs[c * 3 + 1];
      const qz = la * dirs[a * 3 + 2] + lb * dirs[b * 3 + 2] + lc * dirs[c * 3 + 2];
      const f = t * 13;
      g2(a, f, da); g2(b, f, db); g2(c, f, dc);
      const G = cloughTocher(
        1 / r[a], 1 / r[b], 1 / r[c], da[0], da[1], db[0], db[1], dc[0], dc[1],
        flat[f + 6], flat[f + 7], flat[f + 8], flat[f + 9], flat[f + 10], flat[f + 11], flat[f + 12], la, lb, lc,
      );
      const nx = la * N[a * 3] + lb * N[b * 3] + lc * N[c * 3];
      const ny = la * N[a * 3 + 1] + lb * N[b * 3 + 1] + lc * N[c * 3 + 1];
      const nz = la * N[a * 3 + 2] + lb * N[b * 3 + 2] + lc * N[c * 3 + 2];
      const nl = Math.hypot(nx, ny, nz);
      skin.nx = nx / nl; skin.ny = ny / nl; skin.nz = nz / nl;
      const ql = Math.hypot(qx, qy, qz);
      const hi = Math.max(r[a], r[b], r[c]) * (1 + LOOK_SLACK), lo = ql * Math.min(r[a], r[b], r[c]) * (1 - LOOK_SLACK);
      const rr = ql / G;
      return !(G > 0) || rr > hi ? hi : rr < lo ? lo : rr;
    },
  };
  return skin;
}

/**
 * Samples at the corners of neighbouring triangles of the surface r·d (on
 * the sphere's triangles) whose normals differ by more than `foldDeg`.
 * @param {ReturnType<typeof radiusField>} field
 * @param {Float64Array} r
 * @param {number} foldDeg
 */
function foldedSamples(field, r, foldDeg) {
  const { dirs, sphereTris: tris } = field;
  const T = tris.length / 3;
  const n = new Float64Array(T * 3);
  for (let t = 0; t < T; t++) {
    const a = tris[t * 3], b = tris[t * 3 + 1], c = tris[t * 3 + 2];
    const ax = dirs[a * 3] * r[a], ay = dirs[a * 3 + 1] * r[a], az = dirs[a * 3 + 2] * r[a];
    const ux = dirs[b * 3] * r[b] - ax, uy = dirs[b * 3 + 1] * r[b] - ay, uz = dirs[b * 3 + 2] * r[b] - az;
    const vx = dirs[c * 3] * r[c] - ax, vy = dirs[c * 3 + 1] * r[c] - ay, vz = dirs[c * 3 + 2] * r[c] - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    n[t * 3] = nx / l; n[t * 3 + 1] = ny / l; n[t * 3 + 2] = nz / l;
  }
  const adj = adjacency(tris);
  const cosMax = Math.cos((foldDeg * Math.PI) / 180);
  const marked = new Uint8Array(field.count);
  for (let t = 0; t < T; t++) {
    for (let q = 0; q < 3; q++) {
      const u = adj[t * 3 + q];
      if (u < t) continue;
      const c = n[t * 3] * n[u * 3] + n[t * 3 + 1] * n[u * 3 + 1] + n[t * 3 + 2] * n[u * 3 + 2];
      if (c >= cosMax) continue;
      for (let p = 0; p < 3; p++) {
        marked[tris[t * 3 + p]] = 1;
        marked[tris[u * 3 + p]] = 1;
      }
    }
  }
  const out = [];
  for (let i = 0; i < field.count; i++) if (marked[i]) out.push(i);
  return out;
}

/**
 * Edge length by place: `h_j + GRADE · distance` from the nearest fine
 * place j, never over `edgeMm`, kept on a grid of cells a third of
 * `edgeMm` wide (each cell holds the least over the cell, so a look is one
 * read).
 * @param {number[]} P  xyz of the fine places
 * @param {number[]} H  their edge lengths
 * @param {number} edgeMm
 * @param {number} reach  the largest distance of any point from the centre (mm)
 */
function sizingFrom(P, H, edgeMm, reach) {
  const cell = edgeMm / 3;
  const n = Math.ceil((2 * reach) / cell) + 3;
  const lo = -reach - cell;
  const grid = new Float32Array(n * n * n).fill(edgeMm);
  const half = (GRADE * cell * Math.sqrt(3)) / 2;
  /** Fine places in one cell with one length count once. */
  const done = new Set();
  for (let p = 0; p < H.length; p++) {
    const x = P[p * 3], y = P[p * 3 + 1], z = P[p * 3 + 2], h = H[p];
    const ci = Math.floor((x - lo) / cell), cj = Math.floor((y - lo) / cell), ck = Math.floor((z - lo) / cell);
    const tag = ((ci * n + cj) * n + ck) * 8 + Math.round(Math.log2(edgeMm / h));
    if (done.has(tag)) continue;
    done.add(tag);
    const span = Math.ceil((edgeMm - h) / GRADE / cell) + 1;
    for (let i = Math.max(0, ci - span); i <= Math.min(n - 1, ci + span); i++) {
      const gx = lo + (i + 0.5) * cell - x;
      for (let j = Math.max(0, cj - span); j <= Math.min(n - 1, cj + span); j++) {
        const gy = lo + (j + 0.5) * cell - y;
        const row = (i * n + j) * n;
        for (let k = Math.max(0, ck - span); k <= Math.min(n - 1, ck + span); k++) {
          const gz = lo + (k + 0.5) * cell - z;
          const v = h + GRADE * Math.sqrt(gx * gx + gy * gy + gz * gz) - half;
          if (v < grid[row + k]) grid[row + k] = v;
        }
      }
    }
  }
  let least = Infinity;
  for (const h of H) least = Math.min(least, h);
  return (x, y, z) => {
    const i = Math.floor((x - lo) / cell), j = Math.floor((y - lo) / cell), k = Math.floor((z - lo) / cell);
    if (i < 0 || j < 0 || k < 0 || i >= n || j >= n || k >= n) return edgeMm;
    return Math.max(least, grid[(i * n + j) * n + k]);
  };
}

/**
 * The field softened at a Smooth, with finer samples where the softened
 * surface still turns by more than `foldDeg` between neighbouring triangles:
 * each round halves the edge length round those samples and solves again
 * (section 10.8 of the document: 3 mm leaves 50° folds at softened tips).
 *
 * @param {{ positions: ArrayLike<number>, faces: number[][] }} skeleton  in mm
 * @param {number} smoothFrac  0 to 1
 * @param {{ edgeMm?: number, rounds?: number[], base?: ReturnType<typeof radiusField> | null }} [opts]
 *   rounds: each round's fold limit in degrees (`refineRounds`)
 *   base: the field at `edgeMm` with no refinement, where the caller has it
 */
export function softenedField(skeleton, smoothFrac, { edgeMm = FIELD_EDGE_MM, rounds = [FOLD_DEG], base = null } = {}) {
  let field = base ?? radiusField(skeleton, { edgeMm });
  let { r, iterations } = softenRadius(field, smoothFrac, { tol: SOLVE_TOL });
  const fineP = [], fineH = [];
  let level = 0;
  for (; level < rounds.length && smoothFrac > 0 && field.count < SAMPLES_MOST; level++) {
    const marks = foldedSamples(field, r, rounds[level]);
    if (!marks.length) break;
    const h = edgeMm / 2 ** (level + 1);
    for (const i of marks) {
      fineP.push(field.positions[i * 3], field.positions[i * 3 + 1], field.positions[i * 3 + 2]);
      fineH.push(h);
    }
    field = radiusField(skeleton, { edgeMm, sizing: sizingFrom(fineP, fineH, edgeMm, field.rMax) });
    const soft = softenRadius(field, smoothFrac, { tol: SOLVE_TOL });
    r = soft.r;
    iterations += soft.iterations;
  }
  return { field, r, level, iterations };
}

/**
 * For each point (one per sample, on that sample's ray), the distance to
 * the flat triangles of a skin and the unit direction from the point to
 * its closest place on them. A search outward over neighbouring triangles
 * from those round the sample, while a triangle's bounding sphere is nearer
 * than the closest place found.
 * @param {ReturnType<typeof radialSkin>} skin
 * @param {Float64Array} Y  xyz per sample
 * @param {Int32Array} which  the samples to measure; the results are in this order
 */
function distancesTo(skin, Y, which) {
  const { geo, X } = skin;
  const { tris, adj, vtStart, vtList } = geo;
  const T = tris.length / 3, V = geo.count;
  const cx = new Float64Array(T), cy = new Float64Array(T), cz = new Float64Array(T), cr = new Float64Array(T);
  for (let t = 0; t < T; t++) {
    const a = tris[t * 3] * 3, b = tris[t * 3 + 1] * 3, c = tris[t * 3 + 2] * 3;
    cx[t] = (X[a] + X[b] + X[c]) / 3; cy[t] = (X[a + 1] + X[b + 1] + X[c + 1]) / 3; cz[t] = (X[a + 2] + X[b + 2] + X[c + 2]) / 3;
    cr[t] = Math.sqrt(Math.max(
      (X[a] - cx[t]) ** 2 + (X[a + 1] - cy[t]) ** 2 + (X[a + 2] - cz[t]) ** 2,
      (X[b] - cx[t]) ** 2 + (X[b + 1] - cy[t]) ** 2 + (X[b + 2] - cz[t]) ** 2,
      (X[c] - cx[t]) ** 2 + (X[c + 1] - cy[t]) ** 2 + (X[c + 2] - cz[t]) ** 2,
    ));
  }
  const dist = new Float64Array(which.length);
  const toward = new Float64Array(which.length * 3);
  const seen = new Int32Array(T).fill(-1);
  const queue = new Int32Array(T);
  const q = [0, 0, 0];
  for (let w = 0; w < which.length; w++) {
    const i = which[w];
    const px = Y[i * 3], py = Y[i * 3 + 1], pz = Y[i * 3 + 2];
    let best = Infinity, bx = 0, by = 0, bz = 0;
    let head = 0, tail = 0;
    for (let s = vtStart[i]; s < vtStart[i + 1]; s++) {
      const t = vtList[s];
      if (seen[t] !== i) { seen[t] = i; queue[tail++] = t; }
    }
    /** True when triangle u's bounding sphere comes nearer than `limit`. */
    const within = (u, limit) => {
      const ex = cx[u] - px, ey = cy[u] - py, ez = cz[u] - pz, reach = limit + cr[u];
      return ex * ex + ey * ey + ez * ez < reach * reach;
    };
    while (head < tail) {
      const t = queue[head++];
      // (Queued before a nearer place was found, it may no longer matter.)
      if (best < Infinity && !within(t, best)) continue;
      closestOnTriangle(px, py, pz, X, tris[t * 3] * 3, tris[t * 3 + 1] * 3, tris[t * 3 + 2] * 3, q);
      const qx = q[0] - px, qy = q[1] - py, qz = q[2] - pz;
      const d = Math.sqrt(qx * qx + qy * qy + qz * qz);
      if (d < best) { best = d; bx = q[0]; by = q[1]; bz = q[2]; }
      for (let e = 0; e < 3; e++) {
        const u = adj[t * 3 + e];
        if (seen[u] === i) continue;
        // (A triangle whose sphere is nearer than the best so far may hold a nearer place.)
        if (within(u, best)) { seen[u] = i; queue[tail++] = u; }
      }
    }
    dist[w] = best;
    const l = best || 1;
    toward[w * 3] = (bx - px) / l; toward[w * 3 + 1] = (by - py) / l; toward[w * 3 + 2] = (bz - pz) / l;
  }
  return { dist, toward };
}

/**
 * The inner skin of a wall `wallMm` thick under an outer skin, on the same
 * rays. First the step along each ray that gives the wall square to the
 * surface, w / cos θ (at most w / COS_LEAST). Then, WALL_PASSES times, each
 * sample of the inner skin is measured against the outer skin's triangles;
 * one under the wall, or over it by more than 2 · WALL_TOL, is moved along
 * its ray to WALL_TOL over it: by what is missing, divided by how squarely
 * the ray meets the way to the closest place (exact for a plane and for a
 * cone's tip). Only the samples moved are measured again: a sample's wall
 * depends on that sample alone.
 *
 * @param {ReturnType<typeof radialSkin>} outer
 * @param {number} wallMm
 * @returns {{ skin: ReturnType<typeof radialSkin>, wallMinMm: number, wallMaxMm: number, thinnest: number }}
 *   thinnest: the least inner radius as a share of the outer one on its ray
 */
function innerSkin(outer, wallMm) {
  const { geo, r, N } = outer;
  const { dirs } = geo;
  const V = geo.count;
  const ri = new Float64Array(V);
  for (let i = 0; i < V; i++) {
    const c = N[i * 3] * dirs[i * 3] + N[i * 3 + 1] * dirs[i * 3 + 1] + N[i * 3 + 2] * dirs[i * 3 + 2];
    ri[i] = r[i] - wallMm / Math.max(COS_LEAST, c);
  }
  const Y = new Float64Array(V * 3);
  const place = (i) => {
    Y[i * 3] = dirs[i * 3] * ri[i];
    Y[i * 3 + 1] = dirs[i * 3 + 1] * ri[i];
    Y[i * 3 + 2] = dirs[i * 3 + 2] * ri[i];
  };
  for (let i = 0; i < V; i++) place(i);
  // A sample's distance from the outer skin depends on that sample alone:
  // only the ones a pass moved are measured again.
  let which = Int32Array.from({ length: V }, (_, i) => i).filter((i) => geo.onSkin[i]);
  const dist = new Float64Array(V);
  const aim = (1 + WALL_TOL) * wallMm;
  for (let pass = 0; pass <= WALL_PASSES && which.length; pass++) {
    const found = distancesTo(outer, Y, which);
    const moved = [];
    for (let q = 0; q < which.length; q++) {
      const i = which[q];
      dist[i] = found.dist[q];
      if (pass === WALL_PASSES || (dist[i] >= wallMm && dist[i] <= (1 + 2 * WALL_TOL) * wallMm)) continue;
      const along = found.toward[q * 3] * dirs[i * 3] + found.toward[q * 3 + 1] * dirs[i * 3 + 1] + found.toward[q * 3 + 2] * dirs[i * 3 + 2];
      let move = (aim - dist[i]) / Math.max(0.2, along);
      if (move > 3 * wallMm) move = 3 * wallMm;
      if (move < -wallMm) move = -wallMm;
      ri[i] = Math.min(ri[i] - move, r[i] - 0.5 * wallMm);
      place(i);
      moved.push(i);
    }
    which = Int32Array.from(moved);
  }
  let wallMinMm = Infinity, wallMaxMm = 0, thinnest = Infinity;
  for (let i = 0; i < V; i++) {
    if (!geo.onSkin[i]) continue;
    wallMinMm = Math.min(wallMinMm, dist[i]);
    wallMaxMm = Math.max(wallMaxMm, dist[i]);
    thinnest = Math.min(thinnest, ri[i] / r[i]);
  }
  return { skin: radialSkin(geo, ri), wallMinMm, wallMaxMm, thinnest };
}

/**
 * A cheap fingerprint of a skeleton (FNV-1a over its corner bits and
 * faces): where a field is kept. Two skeletons can share one (two
 * tetrahedra of different sizes do), so a field is taken only for the
 * skeleton it was made of (`sameSkeleton`).
 */
function fingerprint(skeleton) {
  let h = 0x811c9dc5;
  const mix = (x) => {
    h ^= x;
    h = Math.imul(h, 0x01000193) >>> 0;
  };
  const bits = new Uint32Array(Float64Array.from(skeleton.positions).buffer);
  for (let i = 0; i < bits.length; i++) mix(bits[i]);
  for (const f of skeleton.faces) {
    mix(f.length);
    for (const v of f) mix(v);
  }
  return `${h.toString(16)}:${skeleton.positions.length}:${skeleton.faces.length}`;
}

/** A skeleton as kept with its field: its corners and faces, exactly. */
const keptSkeleton = (skeleton) => ({
  positions: Float64Array.from(skeleton.positions),
  faces: Int32Array.from(skeleton.faces.flatMap((f) => [f.length, ...f])),
});

/** Whether a skeleton is the one kept (to the bit, as the fingerprint reads it). */
const sameSkeleton = (kept, skeleton) => {
  const { positions, faces } = keptSkeleton(skeleton);
  if (positions.length !== kept.positions.length || faces.length !== kept.faces.length) return false;
  for (let i = 0; i < positions.length; i++) if (!Object.is(positions[i], kept.positions[i])) return false;
  for (let i = 0; i < faces.length; i++) if (faces[i] !== kept.faces[i]) return false;
  return true;
};

/**
 * Kept between builds: per shape, the unrefined field (it does not depend
 * on Smooth) and the softened skins of the last few Smooths; per Smooth,
 * the inner skins of the last few walls. A slider that moves Smooth costs
 * a solve, not a field.
 */
const kept = new Map();
const SHAPES_KEPT = 4, SMOOTHS_KEPT = 6, WALLS_KEPT = 3;
const remember = (map, key, slots, make) => {
  if (map.has(key)) {
    const v = map.get(key);
    map.delete(key);
    map.set(key, v);
    return v;
  }
  const v = make();
  if (map.size >= slots) map.delete(map.keys().next().value);
  map.set(key, v);
  return v;
};

/**
 * The field's edge length for a shape: FIELD_EDGE_MM, or longer on a shape
 * whose surface would take more than SAMPLES_MOST samples at that (a large
 * Size: the count grows with its square, and is only looked at after the
 * first field is made).
 * @param {{ positions: ArrayLike<number>, faces: number[][] }} skeleton
 * @returns {number}
 */
export function fieldEdgeMm(skeleton) {
  let area = 0;
  for (const ring of skeleton.faces) area += newell(skeleton.positions, ring).area;
  return Math.max(FIELD_EDGE_MM, Math.sqrt((SAMPLES_PER_AREA * area) / SAMPLES_MOST));
}

/** Forget every field kept between builds (tests, benches). */
export function clearFieldCache() {
  kept.clear();
}

/**
 * The outer skin for a shape and a Smooth (kept), and what it took.
 * @param {{ positions: ArrayLike<number>, faces: number[][] }} skeleton
 * @param {number} smoothFrac
 * @param {number[]} [rounds]  the refinement's rounds (`refineRounds`)
 */
export function fieldSkins(skeleton, smoothFrac, rounds = [FOLD_DEG]) {
  const key = fingerprint(skeleton);
  // Another skeleton with the same fingerprint: its field is not this one's.
  if (kept.has(key) && !sameSkeleton(kept.get(key).skeleton, skeleton)) kept.delete(key);
  const shape = remember(kept, key, SHAPES_KEPT, () => {
    const t0 = performance.now();
    const edgeMm = fieldEdgeMm(skeleton);
    const base = radiusField(skeleton, { edgeMm });
    return { skeleton: keptSkeleton(skeleton), edgeMm, base, baseMs: performance.now() - t0, smooths: new Map() };
  });
  return remember(shape.smooths, `${smoothFrac}:${rounds.join("/")}`, SMOOTHS_KEPT, () => {
    const t0 = performance.now();
    const soft = softenedField(skeleton, smoothFrac, { edgeMm: shape.edgeMm, base: shape.base, rounds });
    const t1 = performance.now();
    const geo = skinGeometry(soft.field);
    // Decision 3: the largest radius is the solid's.
    let rMax = 0, r0Max = 0;
    for (let i = 0; i < soft.field.count; i++) {
      if (!geo.onSkin[i]) continue;
      rMax = Math.max(rMax, soft.r[i]);
      r0Max = Math.max(r0Max, soft.field.r0[i]);
    }
    const scale = r0Max / rMax;
    const r = Float64Array.from(soft.r, (x) => x * scale);
    const outer = radialSkin(geo, r);
    return {
      field: soft.field, outer, scale, level: soft.level, iterations: soft.iterations, walls: new Map(),
      ms: { field: shape.baseMs, soften: t1 - t0, skin: performance.now() - t1 },
      sigmaMm: smoothFrac * SMOOTH_SPAN * shape.base.meanRadius,
    };
  });
}

/**
 * The inner skin of a wall under the outer skin of `fieldSkins` (kept).
 * @param {ReturnType<typeof fieldSkins>} made
 * @param {number} wallMm
 */
export function fieldWall(made, wallMm) {
  return remember(made.walls, wallMm, WALLS_KEPT, () => {
    const t = performance.now();
    const w = innerSkin(made.outer, wallMm);
    return { ...w, ms: performance.now() - t };
  });
}

/**
 * The shaper buildShell moves its shell onto under the field engine (the
 * interface of `smoothShaper`).
 *
 * @param {{ positions: ArrayLike<number>, faces: number[][] }} skeleton  the solid after Spike, in mm
 * @param {{ normal: number[], inradius: number }[]} frames  its faces' frames
 * @param {{ smoothFrac: number, edgeDiv: number, hollow: boolean, wallMm: number }} opts
 */
export function fieldShaper(skeleton, frames, opts) {
  const { smoothFrac, edgeDiv, hollow, wallMm } = opts;
  const t0 = performance.now();
  const made = fieldSkins(skeleton, smoothFrac, refineRounds(edgeDiv));
  const outer = made.outer;
  const walled = hollow ? fieldWall(made, wallMm) : null;
  const inner = walled?.skin ?? null;
  if (walled && !(walled.thinnest > 0.02)) {
    const err = new Error(`Wall ${wallMm} mm is too thick for this shape at this Smooth`);
    err.validation = { stage: "solid", key: "wallMm", message: err.message, clampTo: 0.5 * wallMm };
    throw err;
  }
  const size = outer.rMax;
  const snap = 1e-12 * size;
  const step = (Math.max(5, Math.min(15, 75 / Math.max(1, edgeDiv))) * Math.PI) / 180;
  const fine = 0.5;

  /** Cumulative turning of a skin's normal along the plain segment a→b, from the looks at `base` and between. */
  const profile = (skin, a, b, base) => {
    const us = [base[0]], ts = [0];
    let cum = 0;
    const at = (u) => {
      const x = a[0] + (b[0] - a[0]) * u, y = a[1] + (b[1] - a[1]) * u, z = a[2] + (b[2] - a[2]) * u;
      const l = Math.hypot(x, y, z);
      skin.exit(x / l, y / l, z / l);
      return [skin.nx, skin.ny, skin.nz];
    };
    const walkTurn = (u0, n0, u1, n1, depth) => {
      const c = n0[0] * n1[0] + n0[1] * n1[1] + n0[2] * n1[2];
      const ang = Math.acos(Math.max(-1, Math.min(1, c)));
      if (ang > fine * step && depth < 6) {
        const um = 0.5 * (u0 + u1), nm = at(um);
        walkTurn(u0, n0, um, nm, depth + 1);
        walkTurn(um, nm, u1, n1, depth + 1);
      } else {
        cum += ang;
        us.push(u1);
        ts.push(cum);
      }
    };
    let n0 = at(base[0]);
    for (let i = 1; i < base.length; i++) {
      const n1 = at(base[i]);
      walkTurn(base[i - 1], n0, base[i], n1, 0);
      n0 = n1;
    }
    return { us, ts };
  };
  /** u at which the piecewise-linear measure ms(us) reaches each of n equal shares (as form.js). */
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

  const onto = (skin, p) => {
    const l = Math.hypot(p[0], p[1], p[2]);
    const t = skin.exit(p[0] / l, p[1] / l, p[2] / l);
    if (Math.abs(t - l) <= snap) return p;
    const f = t / l;
    return [p[0] * f, p[1] * f, p[2] * f];
  };
  const radiusAt = (skin, p) => {
    const l = Math.hypot(p[0], p[1], p[2]);
    return skin.exit(p[0] / l, p[1] / l, p[2] / l);
  };
  /** Per-vertex normals of the skins as moved, for chordGap. */
  let normals = new Float64Array(0);
  const notTapered = () => {
    throw new Error("fieldshaper: Straight and Through sides are Tapered under the field (decision 2)");
  };

  return {
    /** The field's length scale at this Smooth (mm): s · SMOOTH_SPAN · the mean radius. */
    radiusMm: made.sigmaMm,
    share: 1,
    heldProud: false,
    smoothFrac,
    /** Curved everywhere: quads take the diagonal nearer the surface (chordGap). */
    spiked: true,
    dimpled: false,
    valleyBlends: false,
    blendClusters: false,
    blendFaces: new Set(),
    roundingMm: 0,
    stepRad: step,
    outer,
    inner,
    /** The thinnest and thickest wall at the field's samples, as measured (null for a solid shell). */
    wallMinMm: walled ? walled.wallMinMm : null,
    wallMaxMm: walled ? walled.wallMaxMm : null,
    /** For the bench and the info: what the field took. */
    fieldInfo: {
      samples: made.field.count,
      level: made.level,
      iterations: made.iterations,
      scale: made.scale,
      sigmaMm: made.sigmaMm,
      ms: { ...made.ms, wall: walled?.ms ?? 0, shaper: performance.now() - t0 },
    },

    /** The field the skins come from: its samples lie on the solid's faces (fieldshell.js lays the shell out on them). */
    field: made.field,

    /** How far apart the field's samples are round sample v (mm): the longest edge of a triangle of it. */
    spacingAtSample(v) {
      const t = outer.geo.vtList[outer.geo.vtStart[v]];
      const P = made.field.positions, T = outer.geo.tris;
      const a = T[t * 3] * 3, b = T[t * 3 + 1] * 3, c = T[t * 3 + 2] * 3;
      return Math.sqrt(Math.max(
        (P[a] - P[b]) ** 2 + (P[a + 1] - P[b + 1]) ** 2 + (P[a + 2] - P[b + 2]) ** 2,
        (P[b] - P[c]) ** 2 + (P[b + 1] - P[c + 1]) ** 2 + (P[b + 2] - P[c + 2]) ** 2,
        (P[c] - P[a]) ** 2 + (P[c + 1] - P[a + 1]) ** 2 + (P[c + 2] - P[a + 2]) ** 2,
      ));
    },

    /** Sample v of the field on the outer skin, and on the inner one (null for a solid shell): its own radius, no lookup. */
    outerSample: (v) => {
      const d = outer.geo.dirs, r = outer.r[v];
      return [d[v * 3] * r, d[v * 3 + 1] * r, d[v * 3 + 2] * r];
    },
    innerSample: (v) => {
      if (!inner) return null;
      const d = inner.geo.dirs, r = inner.r[v];
      return [d[v * 3] * r, d[v * 3 + 1] * r, d[v * 3 + 2] * r];
    },

    /** How far apart the field's samples are round a point of the solid (mm): the longest edge of its triangle there. */
    spacingAt(p) {
      radiusAt(outer, p);
      const t = outer.last;
      const P = made.field.positions, T = outer.geo.tris;
      const a = T[t * 3] * 3, b = T[t * 3 + 1] * 3, c = T[t * 3 + 2] * 3;
      return Math.sqrt(Math.max(
        (P[a] - P[b]) ** 2 + (P[a + 1] - P[b + 1]) ** 2 + (P[a + 2] - P[b + 2]) ** 2,
        (P[b] - P[c]) ** 2 + (P[b + 1] - P[c + 1]) ** 2 + (P[b + 2] - P[c + 2]) ** 2,
        (P[c] - P[a]) ** 2 + (P[c + 1] - P[a + 1]) ** 2 + (P[c + 2] - P[a + 2]) ** 2,
      ));
    },

    edgeFractions(a, b) {
      const { us, ts } = profile(outer, a, b, edgeBase);
      const spread = (u) => (edgeDiv * Math.acos(Math.max(-1, Math.min(1, 1 - 2 * u)))) / Math.PI;
      // Curved along most of every edge: stretch by stretch, the denser of
      // the usual spread and a sample per step of turning (form.js's rule
      // for spiked forms).
      const ms = [0];
      for (let i = 1; i < us.length; i++) {
        ms.push(ms[i - 1] + Math.max(spread(us[i]) - spread(us[i - 1]), (ts[i] - ts[i - 1]) / step));
      }
      const n = Math.min(EDGE_SAMPLES_MAX, Math.max(1, Math.ceil(ms[ms.length - 1] - 1e-9)));
      const out = new Float64Array(n - 1);
      equalShares(us, ms, n, out, 0);
      return out;
    },

    rings(p0, p1, innerSkin = false) {
      const skin = innerSkin ? inner : outer;
      if (!skin) return { n: 1, frac: null };
      const m = p0.length;
      const profs = new Array(m);
      let n = 1;
      for (let k = 0; k < m; k++) {
        const { us, ts } = profile(skin, p0[k], p1[k], quarters);
        const ms = us.map((u, i) => ts[i] / step + RING_BASE * u);
        profs[k] = { us, ms };
        n = Math.max(n, Math.ceil(ms[ms.length - 1] - 1e-9));
      }
      n = Math.min(RINGS_MAX, n);
      const frac = new Float64Array(m * (n - 1));
      for (let k = 0; k < m; k++) equalShares(profs[k].us, profs[k].ms, n, frac, k * (n - 1));
      return { n, frac };
    },

    outerPoint: (p) => onto(outer, p),
    outerNormal(p) {
      radiusAt(outer, p);
      return [outer.nx, outer.ny, outer.nz];
    },
    innerPoint: (p) => (inner ? onto(inner, p) : p),
    /** How squarely a wall from o (outer skin) to i (inner skin) meets both skins. */
    wallRise(o, i) {
      const wx = o[0] - i[0], wy = o[1] - i[1], wz = o[2] - i[2];
      const wl = Math.hypot(wx, wy, wz);
      if (!(wl > snap) || !inner) return 0;
      radiusAt(outer, o);
      let rise = (wx * outer.nx + wy * outer.ny + wz * outer.nz) / wl;
      radiusAt(inner, i);
      rise = Math.min(rise, (wx * inner.nx + wy * inner.ny + wz * inner.nz) / wl);
      return rise;
    },
    inWall(p) {
      const l = Math.hypot(p[0], p[1], p[2]);
      if (!(l > snap)) return false;
      const d = [p[0] / l, p[1] / l, p[2] / l];
      if (!(l < outer.exit(d[0], d[1], d[2]))) return false;
      return !inner || l > inner.exit(d[0], d[1], d[2]);
    },
    below: notTapered,
    crossings: notTapered,

    chordGap(verts, i, j) {
      const a = verts[i], c = verts[j];
      return 0.125 * Math.abs(
        (c[0] - a[0]) * (normals[i * 3] - normals[j * 3]) +
        (c[1] - a[1]) * (normals[i * 3 + 1] - normals[j * 3 + 1]) +
        (c[2] - a[2]) * (normals[i * 3 + 2] - normals[j * 3 + 2]),
      );
    },

    /**
     * Move every laid-out vertex onto the skins, in place: kind 0 onto the
     * outer skin, kind 1 onto the inner one, kind 2 (inside the wall: rim
     * roundovers) along its ray as far from the outer skin toward the inner
     * one as it lay below its face, as a share of the plain wall there.
     */
    apply(verts, kinds, faceOf, wallOf, laidOut = frames) {
      normals = new Float64Array(verts.length * 3);
      const keep = (i, skin) => {
        normals[i * 3] = skin.nx; normals[i * 3 + 1] = skin.ny; normals[i * 3 + 2] = skin.nz;
      };
      for (let i = 0; i < verts.length; i++) {
        const p = verts[i];
        const kind = kinds[i];
        if (kind === 0) {
          verts[i] = onto(outer, p);
          keep(i, outer);
        } else if (kind === 1) {
          if (!inner) throw new Error("fieldshaper: an inner-skin vertex on a solid shell");
          verts[i] = onto(inner, p);
          keep(i, inner);
        } else {
          const fr = laidOut[faceOf[i]];
          const n = fr.normal, d = fr.inradius;
          const wall = wallOf[i];
          const depth = d - (n[0] * p[0] + n[1] * p[1] + n[2] * p[2]);
          const tau = wall > 0 ? Math.max(0, Math.min(1, depth / wall)) : 0;
          const l = Math.hypot(p[0], p[1], p[2]);
          const dx = p[0] / l, dy = p[1] / l, dz = p[2] / l;
          const ro = outer.exit(dx, dy, dz);
          const ri = inner ? inner.exit(dx, dy, dz) : ro;
          const r = (1 - tau) * ro + tau * ri;
          verts[i] = [dx * r, dy * r, dz * r];
        }
      }
    },
  };
}
