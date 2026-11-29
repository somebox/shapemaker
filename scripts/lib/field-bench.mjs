/**
 * Shapes and measures for the radius-field bench (scripts/field-bench.mjs)
 * and its pictures (scripts/field-pictures.mjs). See
 * docs/research/surface-controls-review.md, section 10.
 */
import { hullSkeletonForBase, scaleSkeleton } from "../../src/pipeline.js";
import { faceFrames } from "../../src/faceframe.js";
import { ballForm, insetBody, smoothShaper } from "../../src/solid/form.js";
import { firstStellationT } from "../../src/solid/spike.js";
import { triangleNormals } from "../../src/solid/field.js";

/** Size of every bench part: 100 mm across. */
export const SIZE_MM = 100;

const stella = firstStellationT(hullSkeletonForBase("octahedron", {}));

/**
 * The bench shapes. `state` is the shape's part of a design; `kind` is what
 * today's form path makes of it.
 */
export const SHAPES = [
  { id: "cube", kind: "convex", base: "cube", state: {} },
  { id: "tetra", kind: "convex", base: "tetrahedron", state: {} },
  { id: "dodeca", kind: "convex", base: "dodecahedron", state: {} },
  { id: "icosidodeca", kind: "convex", base: "icosidodeca", state: {} },
  { id: "rhombicosi", kind: "convex", base: "rhombicosidodeca", state: {} },
  { id: "cubocta-jitter", kind: "convex", base: "cuboctahedron", state: { jitter: 0.35 } },
  { id: "globe", kind: "convex", base: "globe", state: {} },
  { id: "random", kind: "convex", base: "random", state: {} },
  { id: "stella", kind: "spiked", base: "octahedron", state: { spike: stella } },
  { id: "icosa-spike2", kind: "spiked", base: "icosahedron", state: { spike: 2 } },
  { id: "dodeca-spike1.4", kind: "spiked", base: "dodecahedron", state: { spike: 1.4 } },
  { id: "trunc-icosa-spike", kind: "spiked", base: "icosahedron", state: { truncate: 33, spike: 1.3 } },
  { id: "cube-dimple", kind: "dimpled", base: "cube", state: { spike: 0.35 } },
  { id: "icosidodeca-dimple", kind: "dimpled", base: "icosidodeca", state: { spike: 0.6 } },
  { id: "dodeca-dimple", kind: "dimpled", base: "dodecahedron", state: { spike: 0.55 } },
  { id: "cubocta-mixed", kind: "mixed", base: "cuboctahedron", state: { spike: 0.76 } },
  { id: "random-mixed", kind: "mixed", base: "random", state: { spike: 0.85 } },
  { id: "icosa-subdiv", kind: "subdivided", base: "icosahedron", state: { subdiv: 1 } },
  { id: "cube-spike-subdiv", kind: "subdivided", base: "cube", state: { spike: 1.2, subdiv: 1 } },
  { id: "dodeca-jitter-spike", kind: "spiked", base: "dodecahedron", state: { jitter: 0.3, spike: 1.4 } },
];

/** The skeleton after Spike (and Subdivide, where the shape has it), in mm at SIZE_MM. */
export function skeletonOf(shape) {
  return scaleSkeleton(hullSkeletonForBase(shape.base, shape.state), SIZE_MM / 2);
}

/** The same shape without Subdivide: the solid today's form is made from. */
export function parentOf(shape) {
  return scaleSkeleton(hullSkeletonForBase(shape.base, { ...shape.state, subdiv: 0 }), SIZE_MM / 2);
}

/**
 * Today's form at a Smooth fraction, as a ray-exit function, or null where
 * the shape gets none (mixed shapes take the fillet pass). With `gold`, a
 * convex shape's exact rolling-ball form K_R ⊕ B_R built here directly,
 * with R as `smoothShaper` sets it.
 */
export function todayForm(shape, s, { gold = false } = {}) {
  const sk = parentOf(shape);
  const frames = faceFrames(sk);
  if (gold) {
    const planes = frames.map((f) => ({ n: f.normal, d: f.inradius }));
    let rEnd = Infinity;
    for (const p of planes) rEnd = Math.min(rEnd, p.d);
    const R = Math.min(s * rEnd, 0.99 * rEnd);
    const form = ballForm(insetBody(planes, R), R);
    return (dx, dy, dz) => form.exit(dx, dy, dz, form.last);
  }
  const shaper = smoothShaper(sk, frames, {
    smoothFrac: s, roundingMm: 0, edgeDiv: 10, hollow: false, even: true, wallMm: 1.4, scale: null,
  });
  if (!shaper) return null;
  const form = shaper.outer;
  return (dx, dy, dz) => form.exit(dx, dy, dz, form.last);
}

/** A form's radius at every sample direction of a field. */
export function sampleForm(field, exit) {
  const r = new Float64Array(field.count);
  for (let i = 0; i < field.count; i++) r[i] = exit(field.dirs[i * 3], field.dirs[i * 3 + 1], field.dirs[i * 3 + 2]);
  return r;
}

const adjacency = new WeakMap();
/** Interior edges of a field's triangles: the two triangles beside each. */
function edgesOf(field) {
  let e = adjacency.get(field);
  if (e) return e;
  const { tris } = field;
  const seen = new Map();
  const t1 = [], t2 = [];
  for (let t = 0; t < tris.length / 3; t++) {
    for (let q = 0; q < 3; q++) {
      const a = tris[t * 3 + q], b = tris[t * 3 + ((q + 1) % 3)];
      const k = a < b ? a * 2 ** 21 + b : b * 2 ** 21 + a;
      const at = seen.get(k);
      if (at === undefined) {
        seen.set(k, t1.length);
        t1.push(t);
        t2.push(-1);
      } else t2[at] = t;
    }
  }
  e = { t1: Int32Array.from(t1), t2: Int32Array.from(t2) };
  adjacency.set(field, e);
  return e;
}

/**
 * Turn between neighbouring triangles (rad) and the distance between their
 * centroids (mm), for every edge.
 */
export function turns(field, positions) {
  const { normals, area } = triangleNormals(field, positions);
  const { tris } = field;
  const T = area.length;
  const cen = new Float64Array(T * 3);
  for (let t = 0; t < T; t++) {
    for (let q = 0; q < 3; q++) {
      const v = tris[t * 3 + q] * 3;
      cen[t * 3] += positions[v] / 3; cen[t * 3 + 1] += positions[v + 1] / 3; cen[t * 3 + 2] += positions[v + 2] / 3;
    }
  }
  const { t1, t2 } = edgesOf(field);
  const turn = new Float64Array(t1.length);
  const dist = new Float64Array(t1.length);
  for (let e = 0; e < t1.length; e++) {
    const a = t1[e], b = t2[e];
    const c = normals[a * 3] * normals[b * 3] + normals[a * 3 + 1] * normals[b * 3 + 1] + normals[a * 3 + 2] * normals[b * 3 + 2];
    turn[e] = Math.acos(Math.max(-1, Math.min(1, c)));
    dist[e] = Math.hypot(cen[a * 3] - cen[b * 3], cen[a * 3 + 1] - cen[b * 3 + 1], cen[a * 3 + 2] - cen[b * 3 + 2]);
  }
  return { turn, dist, area, t1, t2 };
}

/** Curvature under which a surface counts as flat: a radius over 1 m (a sag under 0.1 mm across 30 mm). */
export const FLAT_KAPPA = 1e-3;

/**
 * Flat area: triangles all of whose edges turn by less than FLAT_KAPPA per
 * mm between centroids. Per face of the solid (field.triFace), the share of
 * its area that is flat.
 * @returns {{ share: number, worstFace: number, flatFaces: number, faces: number, flat: Uint8Array }}
 */
export function flatness(field, positions, kappa = FLAT_KAPPA) {
  const { turn, dist, area, t1, t2 } = turns(field, positions);
  const T = area.length;
  const flat = new Uint8Array(T).fill(1);
  for (let e = 0; e < turn.length; e++) {
    if (!(turn[e] < kappa * dist[e])) {
      flat[t1[e]] = 0;
      flat[t2[e]] = 0;
    }
  }
  const faceArea = new Map(), faceFlat = new Map();
  let total = 0, flatArea = 0;
  for (let t = 0; t < T; t++) {
    const f = field.triFace[t];
    faceArea.set(f, (faceArea.get(f) ?? 0) + area[t]);
    total += area[t];
    if (flat[t]) {
      faceFlat.set(f, (faceFlat.get(f) ?? 0) + area[t]);
      flatArea += area[t];
    }
  }
  let worst = 0, flatFaces = 0;
  for (const [f, a] of faceArea) {
    const share = (faceFlat.get(f) ?? 0) / a;
    if (share > worst) worst = share;
    if (share > 0.25) flatFaces++;
  }
  return { share: flatArea / total, worstFace: worst, flatFaces, faces: faceArea.size, flat };
}

/** Sharpest fold between neighbouring triangles (degrees), and how many edges fold more than `limitDeg`. */
export function folds(field, positions, limitDeg = 20) {
  const { turn } = turns(field, positions);
  let max = 0, over = 0;
  const lim = (limitDeg * Math.PI) / 180;
  for (let e = 0; e < turn.length; e++) {
    if (turn[e] > max) max = turn[e];
    if (turn[e] > lim) over++;
  }
  return { maxDeg: (max * 180) / Math.PI, over };
}

/** Radii scaled so that the largest is SIZE_MM / 2. */
export function atSize(r) {
  let m = 0;
  for (const x of r) if (x > m) m = x;
  const k = SIZE_MM / 2 / m;
  return Float64Array.from(r, (x) => x * k);
}

/** Largest and area-weighted RMS radial distance between two radii over a field (mm). */
export function radialDistance(field, a, b) {
  let max = 0, s2 = 0, w = 0;
  for (let i = 0; i < field.count; i++) {
    const d = Math.abs(a[i] - b[i]);
    if (d > max) max = d;
    s2 += field.mass[i] * d * d;
    w += field.mass[i];
  }
  return { max, rms: Math.sqrt(s2 / w) };
}

/** Positions on a field's directions for a radius per sample. */
export function onRays(field, r) {
  const out = new Float64Array(field.count * 3);
  for (let i = 0; i < field.count; i++) {
    out[i * 3] = field.dirs[i * 3] * r[i];
    out[i * 3 + 1] = field.dirs[i * 3 + 1] * r[i];
    out[i * 3 + 2] = field.dirs[i * 3 + 2] * r[i];
  }
  return out;
}
