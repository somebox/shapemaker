/**
 * Builds and measures for the shell bench on the radius field
 * (scripts/shell-bench.mjs) and its pictures (scripts/shell-pictures.mjs).
 * See docs/research/surface-controls-review.md, section 11.
 *
 * Every measure here reads the finished mesh, not what the shell meant to
 * build: which triangles are the outer skin, the inner skin and the rims;
 * the wall between the skins' triangles; each opening's outline, its width
 * and its border; the folds between neighbouring triangles.
 */
import { runPipeline, clearPipelineCache } from "../../src/pipeline.js";
import { DEFAULT_STATE } from "../../src/schema.js";
import { fieldSkins, fieldWall, clearFieldCache, refineRounds } from "../../src/solid/fieldshaper.js";
import { selfIntersections } from "../../src/geom/crossings.js";
import { skeletonOf, parentOf } from "./field-bench.mjs";

/** Wall of every bench part (the default). */
export const WALL_MM = DEFAULT_STATE.wallMm;

/**
 * One shell: `engine` "field" or "form" (today's), at a Smooth (0 to 100).
 * Returns the solid, or the validation error that refused it.
 */
export function buildFor(shape, { soften, engine = "field", openings = true, edgeDiv = 10, wallMm = WALL_MM, cold = false, borders = "measure", layout = "samples" }) {
  if (cold) {
    clearPipelineCache();
    clearFieldCache();
  }
  const state = {
    ...DEFAULT_STATE, base: shape.base, ...shape.state, soften, openings, edgeDiv, wallMm,
    ...(engine === "field" ? { smoothEngine: "field", fieldBorderRule: borders, fieldLayout: layout } : {}),
  };
  const t0 = performance.now();
  try {
    const { solid, skeleton, layout } = runPipeline(state);
    return { solid, skeleton, layout, ms: performance.now() - t0, state };
  } catch (err) {
    if (!err?.validation) throw err;
    return { error: err.message, ms: performance.now() - t0, state };
  }
}

/** The field's skins a field shell was moved onto (kept by fieldshaper.js, so this is a lookup). */
export function skinsFor(shape, soften, { edgeDiv = 10, wallMm = WALL_MM } = {}) {
  const sk = shape.state.subdiv > 0 ? parentOf(shape) : skeletonOf(shape);
  const made = fieldSkins(sk, soften / 100, refineRounds(edgeDiv));
  return { outer: made.outer, inner: fieldWall(made, wallMm).skin, made };
}

/**
 * Each vertex as 0 (on the outer skin), 1 (on the inner skin, or under it:
 * the shell can move an inner point deeper to hold the wall,
 * fieldshell.js's holdWall) or 2 (between them: a rim roundover), by its
 * radius against the skins along its ray;
 * each triangle as 0 or 1 when all its corners are on that skin, else 2 (a
 * rim). `scale`: what the shell was scaled by once laid on the skins
 * (`info.field.rescale`), which the skins are scaled by too.
 */
export function classify(mesh, outer, inner, scale = 1) {
  const P = mesh.positions64;
  const V = P.length / 3, T = mesh.indices.length / 3;
  const vk = new Uint8Array(V);
  for (let i = 0; i < V; i++) {
    const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2];
    const l = Math.hypot(x, y, z);
    const ro = scale * outer.exit(x / l, y / l, z / l);
    if (Math.abs(ro - l) < 1e-7 * ro) { vk[i] = 0; continue; }
    const ri = inner ? scale * inner.exit(x / l, y / l, z / l) : -1;
    vk[i] = inner && l < ri + 1e-7 * ro ? 1 : 2;
  }
  const tk = new Uint8Array(T);
  for (let t = 0; t < T; t++) {
    const a = vk[mesh.indices[t * 3]], b = vk[mesh.indices[t * 3 + 1]], c = vk[mesh.indices[t * 3 + 2]];
    tk[t] = a === b && b === c && a < 2 ? a : 2;
  }
  return { vk, tk };
}

/** A uniform grid of triangles (by their boxes), for nearest-triangle searches. */
function triangleGrid(P, I, tris, cell) {
  /** @type {Map<string, number[]>} */
  const grid = new Map();
  for (const t of tris) {
    let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let q = 0; q < 3; q++) {
      const v = I[t * 3 + q] * 3;
      for (let c = 0; c < 3; c++) {
        lo[c] = Math.min(lo[c], P[v + c]);
        hi[c] = Math.max(hi[c], P[v + c]);
      }
    }
    lo = lo.map((x) => Math.floor(x / cell));
    hi = hi.map((x) => Math.floor(x / cell));
    for (let i = lo[0]; i <= hi[0]; i++) for (let j = lo[1]; j <= hi[1]; j++) for (let k = lo[2]; k <= hi[2]; k++) {
      const key = `${i},${j},${k}`;
      let list = grid.get(key);
      if (!list) grid.set(key, (list = []));
      list.push(t);
    }
  }
  return grid;
}

/** Squared distance from p to triangle abc (flat xyz arrays, corner offsets a, b, c). */
export function dist2Tri(px, py, pz, P, a, b, c) {
  const ax = P[a], ay = P[a + 1], az = P[a + 2];
  const abx = P[b] - ax, aby = P[b + 1] - ay, abz = P[b + 2] - az;
  const acx = P[c] - ax, acy = P[c + 1] - ay, acz = P[c + 2] - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
  const sq = (x, y, z) => (px - x) ** 2 + (py - y) ** 2 + (pz - z) ** 2;
  if (d1 <= 0 && d2 <= 0) return sq(ax, ay, az);
  const bpx = px - P[b], bpy = py - P[b + 1], bpz = pz - P[b + 2];
  const d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return sq(P[b], P[b + 1], P[b + 2]);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1 / (d1 - d3); return sq(ax + v * abx, ay + v * aby, az + v * abz); }
  const cpx = px - P[c], cpy = py - P[c + 1], cpz = pz - P[c + 2];
  const d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return sq(P[c], P[c + 1], P[c + 2]);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2 / (d2 - d6); return sq(ax + w * acx, ay + w * acy, az + w * acz); }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return sq(P[b] + w * (P[c] - P[b]), P[b + 1] + w * (P[c + 1] - P[b + 1]), P[b + 2] + w * (P[c + 2] - P[b + 2]));
  }
  const den = 1 / (va + vb + vc), v = vb * den, w = vc * den;
  return sq(ax + abx * v + acx * w, ay + aby * v + acy * w, az + abz * v + acz * w);
}

/**
 * The wall as the mesh has it: from every vertex of each skin, the distance
 * to the nearest triangle of the other skin (looked for within `reach`).
 * Returns the least, the 1st percentile, the median and the largest, over
 * both skins' vertices, and where the least is.
 */
export function wallOf(mesh, tk, vk, reach) {
  const P = mesh.positions64, I = mesh.indices;
  const T = I.length / 3;
  const outerT = [], innerT = [];
  for (let t = 0; t < T; t++) (tk[t] === 0 ? outerT : tk[t] === 1 ? innerT : []).push(t);
  if (!innerT.length) return null;
  const cell = reach / 2;
  const gO = triangleGrid(P, I, outerT, cell), gI = triangleGrid(P, I, innerT, cell);
  const all = [];
  let least = Infinity, at = null;
  const look = (grid, i) => {
    const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2];
    const ci = Math.floor(x / cell), cj = Math.floor(y / cell), ck = Math.floor(z / cell);
    let best = Infinity;
    const seen = new Set();
    for (let a = ci - 2; a <= ci + 2; a++) for (let b = cj - 2; b <= cj + 2; b++) for (let c = ck - 2; c <= ck + 2; c++) {
      const list = grid.get(`${a},${b},${c}`);
      if (!list) continue;
      for (const t of list) {
        if (seen.has(t)) continue;
        seen.add(t);
        const d = dist2Tri(x, y, z, P, I[t * 3] * 3, I[t * 3 + 1] * 3, I[t * 3 + 2] * 3);
        if (d < best) best = d;
      }
    }
    return Math.sqrt(best);
  };
  for (let i = 0; i < vk.length; i++) {
    if (vk[i] > 1) continue;
    const d = look(vk[i] === 0 ? gI : gO, i);
    if (!Number.isFinite(d)) continue;
    all.push(d);
    if (d < least) { least = d; at = [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]]; }
  }
  all.sort((a, b) => a - b);
  const q = (f) => all[Math.min(all.length - 1, Math.floor(f * all.length))];
  return { min: least, p01: q(0.01), median: q(0.5), max: all[all.length - 1], at };
}

/** Directed edge key → the triangle that has it. */
function directedEdges(I) {
  const m = new Map();
  for (let t = 0; t < I.length / 3; t++) {
    for (let q = 0; q < 3; q++) m.set(`${I[t * 3 + q]},${I[t * 3 + ((q + 1) % 3)]}`, t);
  }
  return m;
}

/**
 * Openings and borders on the outer skin. An opening's outline is the
 * outer skin's edges whose other side is a rim triangle; a face's boundary
 * is the outer skin's edges between two faces. Per face with an opening:
 * its outline's least width (the narrowest of 90 directions across it, in
 * the outline's own plane), its border (the least distance from the
 * outline to the face's boundary) and the outline's length.
 * @returns {Map<number, { width: number, border: number, length: number, points: number[][] }>}
 */
export function openingsOf(mesh, tk) {
  const P = mesh.positions64, I = mesh.indices, F = mesh.faceId;
  const de = directedEdges(I);
  /** Outline segments per face, and boundary segments per face. */
  const outline = new Map(), boundary = new Map();
  const add = (map, f, a, b) => {
    let l = map.get(f);
    if (!l) map.set(f, (l = []));
    l.push([a, b]);
  };
  for (let t = 0; t < I.length / 3; t++) {
    if (tk[t] !== 0) continue;
    for (let q = 0; q < 3; q++) {
      const a = I[t * 3 + q], b = I[t * 3 + ((q + 1) % 3)];
      const u = de.get(`${b},${a}`);
      if (u === undefined) continue;
      if (tk[u] === 2) add(outline, F[t], a, b);
      else if (tk[u] === 0 && F[u] !== F[t]) add(boundary, F[t], a, b);
    }
  }
  const pt = (v) => [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]];
  const out = new Map();
  for (const [f, segs] of outline) {
    const pts = segs.map(([a]) => pt(a));
    const c = pts.reduce((s, p) => [s[0] + p[0] / pts.length, s[1] + p[1] / pts.length, s[2] + p[2] / pts.length], [0, 0, 0]);
    // The outline's plane: its mean normal.
    let n = [0, 0, 0];
    for (const [a, b] of segs) {
      const p = pt(a), q = pt(b);
      const u = [p[0] - c[0], p[1] - c[1], p[2] - c[2]], v = [q[0] - c[0], q[1] - c[1], q[2] - c[2]];
      n = [n[0] + u[1] * v[2] - u[2] * v[1], n[1] + u[2] * v[0] - u[0] * v[2], n[2] + u[0] * v[1] - u[1] * v[0]];
    }
    const nl = Math.hypot(...n);
    n = n.map((x) => x / nl);
    const e1 = Math.abs(n[0]) < 0.9 ? [0, -n[2], n[1]] : [-n[2], 0, n[0]];
    const l1 = Math.hypot(...e1);
    const u1 = e1.map((x) => x / l1);
    const u2 = [n[1] * u1[2] - n[2] * u1[1], n[2] * u1[0] - n[0] * u1[2], n[0] * u1[1] - n[1] * u1[0]];
    let width = Infinity;
    for (let k = 0; k < 90; k++) {
      const a = (k * Math.PI) / 90, ca = Math.cos(a), sa = Math.sin(a);
      let lo = Infinity, hi = -Infinity;
      for (const p of pts) {
        const s = ((p[0] - c[0]) * u1[0] + (p[1] - c[1]) * u1[1] + (p[2] - c[2]) * u1[2]) * ca +
          ((p[0] - c[0]) * u2[0] + (p[1] - c[1]) * u2[1] + (p[2] - c[2]) * u2[2]) * sa;
        lo = Math.min(lo, s);
        hi = Math.max(hi, s);
      }
      width = Math.min(width, hi - lo);
    }
    let length = 0;
    for (const [a, b] of segs) length += Math.hypot(...pt(a).map((x, i) => x - pt(b)[i]));
    // Border: outline points to the boundary segments.
    let border = Infinity;
    const bsegs = boundary.get(f) ?? [];
    for (const p of pts) {
      for (const [a, b] of bsegs) {
        const A = pt(a), B = pt(b);
        const ab = [B[0] - A[0], B[1] - A[1], B[2] - A[2]], ap = [p[0] - A[0], p[1] - A[1], p[2] - A[2]];
        const s = Math.max(0, Math.min(1, (ab[0] * ap[0] + ab[1] * ap[1] + ab[2] * ap[2]) / (ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2 || 1)));
        border = Math.min(border, Math.hypot(ap[0] - s * ab[0], ap[1] - s * ab[1], ap[2] - s * ab[2]));
      }
    }
    out.set(f, { width, border, length, points: pts });
  }
  return out;
}

/**
 * Triangles less wide than this (mm) as seen from the centre have no normal
 * worth comparing: slivers the layout leaves on tiny faces (Jitter's split
 * corners), which a curved skin can stand up along the ray.
 */
export const SLIVER_MM = 0.01;

/**
 * Folds of a skin: the turn between every two neighbouring triangles of it
 * (degrees), leaving out slivers. Returns the largest, the 99th percentile,
 * the share over 10° and how many slivers were left out.
 */
export function foldsOf(mesh, tk, which = 0) {
  const P = mesh.positions64, I = mesh.indices;
  const de = directedEdges(I);
  const T = I.length / 3;
  const n = new Float64Array(T * 3);
  const sliver = new Uint8Array(T);
  let slivers = 0;
  for (let t = 0; t < T; t++) {
    const a = I[t * 3] * 3, b = I[t * 3 + 1] * 3, c = I[t * 3 + 2] * 3;
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
    const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
    const l = Math.hypot(x, y, z) || 1;
    n[t * 3] = x / l; n[t * 3 + 1] = y / l; n[t * 3 + 2] = z / l;
    // Seen from the centre: the triangle on the plane square to its centroid's ray.
    const mx = P[a] + P[b] + P[c], my = P[a + 1] + P[b + 1] + P[c + 1], mz = P[a + 2] + P[b + 2] + P[c + 2];
    const ml = Math.hypot(mx, my, mz);
    const rx = mx / ml, ry = my / ml, rz = mz / ml;
    const flatOf = (x, y, z) => { const d = x * rx + y * ry + z * rz; return [x - d * rx, y - d * ry, z - d * rz]; };
    const fu = flatOf(ux, uy, uz), fv = flatOf(vx, vy, vz), fw = [fv[0] - fu[0], fv[1] - fu[1], fv[2] - fu[2]];
    const seen = Math.abs((fu[1] * fv[2] - fu[2] * fv[1]) * rx + (fu[2] * fv[0] - fu[0] * fv[2]) * ry + (fu[0] * fv[1] - fu[1] * fv[0]) * rz);
    const longest = Math.sqrt(Math.max(fu[0] ** 2 + fu[1] ** 2 + fu[2] ** 2, fv[0] ** 2 + fv[1] ** 2 + fv[2] ** 2, fw[0] ** 2 + fw[1] ** 2 + fw[2] ** 2));
    if (!(seen / longest >= SLIVER_MM)) {
      sliver[t] = 1;
      if (tk[t] === which) slivers++;
    }
  }
  const all = [];
  for (let t = 0; t < T; t++) {
    if (tk[t] !== which || sliver[t]) continue;
    for (let q = 0; q < 3; q++) {
      const a = I[t * 3 + q], b = I[t * 3 + ((q + 1) % 3)];
      if (a > b) continue;
      const u = de.get(`${b},${a}`);
      if (u === undefined || tk[u] !== which || sliver[u]) continue;
      const c = n[t * 3] * n[u * 3] + n[t * 3 + 1] * n[u * 3 + 1] + n[t * 3 + 2] * n[u * 3 + 2];
      all.push((Math.acos(Math.max(-1, Math.min(1, c))) * 180) / Math.PI);
    }
  }
  all.sort((a, b) => a - b);
  return {
    max: all[all.length - 1] ?? 0,
    p99: all[Math.floor(0.99 * all.length)] ?? 0,
    over10: all.length ? all.filter((x) => x > 10).length / all.length : 0,
    slivers,
  };
}

/** Crossing triangle pairs, in double precision and after rounding to float32 (up to `limit` each). */
export function crossingsOf(mesh, limit = 20) {
  return {
    f64: selfIntersections({ positions: mesh.positions64, indices: mesh.indices }, limit).length,
    f32: selfIntersections({ positions: mesh.positions, indices: mesh.indices }, limit).length,
  };
}

/** Largest distance of the mesh from the centre (mm). */
export function reachOf(mesh) {
  const P = mesh.positions64;
  let m = 0;
  // (Over the points of its triangles: a corner of the skeleton on no face
  // is a point of none.)
  for (const v of mesh.indices) m = Math.max(m, Math.hypot(P[v * 3], P[v * 3 + 1], P[v * 3 + 2]));
  return m;
}

/**
 * classify() for a shell with no Smooth: a vertex is on the outer skin
 * where it lies in the plane of a face it belongs to (the layout's faces).
 * Only the outer skin is told apart; the rest counts as 2.
 * @param {{ normal: number[], inradius: number }[]} frames  of the faces the shell was laid out on
 */
export function classifyPlain(mesh, frames) {
  const P = mesh.positions64, I = mesh.indices, F = mesh.faceId;
  const V = P.length / 3, T = I.length / 3;
  const vk = new Uint8Array(V).fill(2);
  for (let t = 0; t < T; t++) {
    const { normal: n, inradius: d } = frames[F[t]];
    for (let q = 0; q < 3; q++) {
      const v = I[t * 3 + q];
      if (Math.abs(n[0] * P[v * 3] + n[1] * P[v * 3 + 1] + n[2] * P[v * 3 + 2] - d) < 1e-7 * d) vk[v] = 0;
    }
  }
  const tk = new Uint8Array(T);
  for (let t = 0; t < T; t++) {
    const a = vk[I[t * 3]], b = vk[I[t * 3 + 1]], c = vk[I[t * 3 + 2]];
    // (On the plain shell, also the triangle's own plane: an inner corner can lie in a neighbour's outer plane.)
    const { normal: n, inradius: d } = frames[F[t]];
    let inPlane = true;
    for (let q = 0; q < 3 && inPlane; q++) {
      const v = I[t * 3 + q];
      inPlane = Math.abs(n[0] * P[v * 3] + n[1] * P[v * 3 + 1] + n[2] * P[v * 3 + 2] - d) < 1e-7 * d;
    }
    tk[t] = a === 0 && b === 0 && c === 0 && inPlane ? 0 : 2;
  }
  return { vk, tk };
}

/** classify() for today's form: the outer skin only (`exit` from todayForm). */
export function classifyForm(mesh, exit) {
  const P = mesh.positions64, I = mesh.indices;
  const V = P.length / 3, T = I.length / 3;
  const vk = new Uint8Array(V).fill(2);
  for (let i = 0; i < V; i++) {
    const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2];
    const l = Math.hypot(x, y, z);
    if (Math.abs(exit(x / l, y / l, z / l) - l) < 1e-7 * l) vk[i] = 0;
  }
  const tk = new Uint8Array(T);
  for (let t = 0; t < T; t++) tk[t] = vk[I[t * 3]] === 0 && vk[I[t * 3 + 1]] === 0 && vk[I[t * 3 + 2]] === 0 ? 0 : 2;
  return { vk, tk };
}
