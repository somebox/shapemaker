/**
 * Designs and measures for the sweeps of the radius field
 * (scripts/field-sweep.mjs): step 5 of the plan in
 * docs/research/surface-controls-review.md 9.5, recorded in section 15.
 *
 * A design is a whole state, as a link holds it. Each is built on today's
 * Smooth (the form, or the fillet pass where the form declines) and on the
 * field (`smoothEngine: "field"`), and each build is measured on its mesh.
 */
import { runPipeline, clearPipelineCache, hullSkeletonForBase } from "../../src/pipeline.js";
import { DEFAULT_STATE, normalizeState } from "../../src/schema.js";
import { BASE_IDS } from "../../src/bases.js";
import { sfc32 } from "../../src/points/random.js";
import { clearFieldCache } from "../../src/solid/fieldshaper.js";
import { firstStellationT } from "../../src/solid/spike.js";
import { meshTopology } from "../../src/mesh.js";
import { crossingsOf, foldsOf, reachOf, wallOf } from "./shell-bench.mjs";

const stella = firstStellationT(hullSkeletonForBase("octahedron", {}));

/**
 * The slice: 20 designs, each a whole state, between them every base family
 * and every control the field reads. Built at the Smooth settings of
 * `SLICE_SMOOTH`.
 */
export const SLICE = [
  { id: "default", state: {} },
  { id: "cube", state: { base: "cube" } },
  { id: "tetra-solid", state: { base: "tetrahedron", depth: "solid", openings: false } },
  { id: "dodeca-ellipse", state: { base: "dodecahedron", openingStyle: "ellipse", borderFraction: 0.3 } },
  { id: "rhombicosi-closed", state: { base: "rhombicosidodeca", openings: false } },
  { id: "globe", state: { base: "globe", filletMm: 1.5 } },
  { id: "twistedglobe", state: { base: "twistedglobe", filletMm: 1, points: 16, separation: 0.56 } },
  { id: "sphere-through", state: { base: "sphere", filletMm: 1.5, openingAxis: "through", breakOut: true } },
  { id: "random", state: { base: "random", filletMm: 1.5, points: 36, seed: 7, separation: 0.45 } },
  { id: "rhombicennea", state: { base: "rhombicenneaconta", filletMm: 2 } },
  { id: "icosa-spike2", state: { base: "icosahedron", spike: 2 } },
  { id: "icosidodeca-dimple", state: { base: "icosidodeca", spike: 0.6 } },
  { id: "stella-straight", state: { base: "octahedron", spike: stella, openingAxis: "normal" } },
  { id: "cube-truncate", state: { base: "cube", truncate: 30, wallMm: 2.5 } },
  { id: "dodeca-dual-jitter", state: { base: "dodecahedron", dual: true, jitter: 15, seed: 11 } },
  { id: "cubocta-jitter", state: { base: "cuboctahedron", jitter: 25, jitterMode: "both", seed: 3 } },
  { id: "icosa-subdiv-spike", state: { base: "icosahedron", subdiv: 1, spike: 1.4 } },
  { id: "cube-subdiv2-grid", state: { base: "cube", subdiv: 2, subdivStyle: "grid", roundingMm: 1 } },
  { id: "rhombicdodeca-draft", state: { base: "rhombicdodeca", wallMm: 3, wallMode: "scaled", edgeDiv: 4 } },
  { id: "rhombictria-fine", state: { base: "rhombictriaconta", edgeDiv: 20, circumdiameterMm: 60, borderFraction: 0.5, filletMm: 1 } },
];

/** Smooth settings each slice design is built at. */
export const SLICE_SMOOTH = [15, 40, 80];

/** The slice as designs: each design at each setting. */
export function sliceDesigns() {
  const out = [];
  for (const d of SLICE) for (const soften of SLICE_SMOOTH) out.push({ id: `${d.id}@${soften}`, state: normalizeState({ ...DEFAULT_STATE, ...d.state, soften }) });
  return out;
}

/**
 * `n` random designs with Smooth above 0, from `seed`: every base, and each
 * control drawn over its range, weighted toward what people use (most parts
 * hollow, open, Normal, at 100 mm).
 */
export function randomDesigns(n, seed = 1) {
  const rnd = sfc32(seed);
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const chance = (p) => rnd() < p;
  const between = (a, b, step = 0) => {
    const v = a + rnd() * (b - a);
    return step ? Math.round(v / step) * step : v;
  };
  const out = [];
  for (let k = 0; k < n; k++) {
    const base = pick(BASE_IDS);
    const parametric = ["globe", "twistedglobe", "sphere", "random"].includes(base);
    const hollow = chance(0.85);
    const state = {
      ...DEFAULT_STATE,
      base,
      circumdiameterMm: chance(0.8) ? 100 : between(40, 250, 5),
      ...(parametric ? { points: Math.round(between(8, 48)), seed: Math.floor(rnd() * 100000) } : {}),
      jitter: chance(0.3) ? between(0.5, 30, 0.5) : 0,
      jitterMode: pick(["surface", "radial", "both"]),
      dual: chance(0.15),
      truncate: chance(0.25) ? between(5, 45, 1) : 0,
      // Dimples below the face inradius, spikes above it (in circumradius units).
      spike: chance(0.5) ? (chance(0.35) ? between(0.3, 0.95, 0.01) : between(1.05, 3, 0.01)) : 0,
      subdiv: chance(0.2) ? (chance(0.8) ? 1 : 2) : 0,
      subdivStyle: pick(["radial", "grid"]),
      // Low Smooth is where the field works hardest.
      soften: chance(0.3) ? between(1, 20, 1) : between(1, 100, 1),
      depth: hollow ? "hollow" : "solid",
      wallMm: chance(0.7) ? 1.4 : between(0.8, 4, 0.1),
      wallMode: chance(0.8) ? "even" : "scaled",
      roundingMm: chance(0.2) ? between(0.3, 2, 0.1) : 0,
      // (Openings need a hollow shell.)
      openings: hollow && chance(0.8),
      openingStyle: chance(0.8) ? "polygon" : "ellipse",
      borderFraction: between(0.15, 0.6, 0.01),
      filletMm: parametric ? between(0, 2, 0.1) : between(0, 8, 0.1),
      openingAxis: pick(["center", "center", "normal", "through"]),
      breakOut: chance(0.1),
      edgeDiv: chance(0.7) ? 10 : pick([4, 20]),
    };
    out.push({ id: `r${seed}-${k}`, state: normalizeState(state) });
  }
  return out;
}

/**
 * One design built on one engine ("form": today's Smooth; "field") and
 * measured: refused by validation, threw, or built; then closed, one piece
 * with a hole per opening, crossing nothing (in double and in float32),
 * its reach against Size, and on the field's sample layout the wall between
 * its skins' triangles and the folds of its outer skin.
 */
export function measureDesign(design, engine) {
  clearPipelineCache();
  clearFieldCache();
  const state = engine === "field" ? { ...design.state, smoothEngine: "field" } : design.state;
  const out = { id: design.id, engine };
  const t0 = performance.now();
  let solid;
  try {
    solid = runPipeline(state).solid;
  } catch (err) {
    out.ms = performance.now() - t0;
    if (err?.validation) out.refused = err.message;
    else out.error = String(err?.stack ?? err).split("\n").slice(0, 4).join(" | ");
    return out;
  }
  out.ms = performance.now() - t0;
  const { mesh, info } = solid;
  const V = mesh.positions64.length / 3;
  out.tris = mesh.indices.length / 3;
  out.watertight = Boolean(info.watertight);
  const top = meshTopology(mesh.indices, V);
  out.bodies = top.bodies;
  out.genus = top.genus;
  const open = (info.faceMetrics ?? []).filter((f) => !f.closed).length;
  out.open = state.openings ? open : 0;
  out.closedFaces = info.closedFaces ?? 0;
  out.crossings = crossingsOf(mesh, 1);
  out.reach = reachOf(mesh);
  out.size = state.circumdiameterMm;
  out.wallMm = state.depth === "hollow" ? state.wallMm : null;
  const field = info.field;
  if (engine === "field" && field) {
    out.layout = field.layout ?? "rings";
    out.wallHeld = field.wallHeld?.min ?? null;
    // The sample layout keeps the outer skin's points first and the inner
    // skin's after them: a triangle is on one skin when all its corners are.
    if (out.layout === "samples") {
      const hollow = state.depth === "hollow";
      const P = hollow ? V / 2 : V;
      const vk = new Uint8Array(V);
      for (let i = P; i < V; i++) vk[i] = 1;
      const T = out.tris, tk = new Uint8Array(T);
      for (let t = 0; t < T; t++) {
        const a = vk[mesh.indices[t * 3]], b = vk[mesh.indices[t * 3 + 1]], c = vk[mesh.indices[t * 3 + 2]];
        tk[t] = a === b && b === c ? a : 2;
      }
      // Points on no triangle (corners of the skeleton on no face, which
      // Jitter can leave inside the hull; today's shell keeps them too)
      // are not measured.
      const used = new Uint8Array(V);
      for (const v of mesh.indices) used[v] = 1;
      out.unused = 0;
      for (let i = 0; i < V; i++) if (!used[i]) { vk[i] = 2; out.unused++; }
      if (hollow) {
        // (Searched within four walls, as the bench does.)
        const w = wallOf(mesh, tk, vk, 4 * state.wallMm);
        if (w) out.wall = { min: w.min, p01: w.p01, median: w.median };
      }
      const f = foldsOf(mesh, tk, 0);
      out.fold = { p99: f.p99, max: f.max };
    }
  }
  return out;
}

/** What a field build's record says is wrong with it (empty: nothing). */
export function faultsOf(r, { wallFloor = 0.9 } = {}) {
  if (r.refused) return [];
  if (r.error) return ["error"];
  if (r.timeout) return ["timeout"];
  const faults = [];
  if (!r.watertight) faults.push("open mesh");
  if (r.bodies !== bodiesOf(r)) faults.push(`${r.bodies} bodies`);
  const expected = r.open > 0 ? r.open - 1 : 0;
  if (r.genus !== expected) faults.push(`genus ${r.genus}, ${r.open} openings`);
  if (r.crossings?.f64) faults.push("crosses");
  else if (r.crossings?.f32) faults.push("crosses in float32");
  // Decision 3: the largest radius is half of Size. An opening where the
  // field is widest can leave the printed part a little short of it.
  if (r.engine === "field" && (r.reach > r.size / 2 + 0.01 || r.reach < 0.99 * (r.size / 2))) faults.push(`reach ${r.reach.toFixed(2)} of ${(r.size / 2).toFixed(2)}`);
  if (r.wall && r.wallMm && r.wall.min < wallFloor * r.wallMm) faults.push(`wall ${r.wall.min.toFixed(2)} of ${r.wallMm}`);
  return faults;
}

/** Bodies a sound build has: a closed hollow shell is two, its outside and its inside. */
export function bodiesOf(r) {
  return r.wallMm != null && !(r.open > 0) ? 2 : 1;
}
