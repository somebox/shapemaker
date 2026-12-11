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
import { meshTopology, placeForStl } from "../../src/mesh.js";
import { compile } from "../../src/compile.js";
import { selfIntersections } from "../../src/geom/crossings.js";
import { leastEdgeGap } from "../../src/geom/nearest.js";
import { dist2Tri, foldsOf, reachOf } from "./shell-bench.mjs";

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
 * with a hole per opening, crossing nothing (in double as built, and as its
 * STL holds it: rested and placed as compile() places it, in float32), its
 * reach against Size, and under the field the wall between its skins'
 * triangles (`wallUnmeasured` where the build does not say which point is
 * on which skin: today's Smooth) and, on the sample layout, the folds of
 * its outer skin.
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
  // Every layout reports a closed face with no opening (0 across); only the
  // sample layout also flags it.
  const open = (info.faceMetrics ?? []).filter((f) => !f.closed && f.openingMinDiameterMm > 0).length;
  out.open = state.openings ? open : 0;
  out.closedFaces = info.closedFaces ?? 0;
  // As built, in double; and as the STL holds it, placed for its resting
  // face by compile() (which refuses a mesh that cannot be written so) and
  // rounded to float32.
  out.crossings = { f64: selfIntersections({ positions: mesh.positions64, indices: mesh.indices }, 1).length, f32: null };
  try {
    const result = compile(state);
    if (!result.validation.ok) out.placeRefused = result.validation.errors.map((e) => e.message).join("; ");
    else {
      const placed = placeForStl(result.mesh, result.orientation.matrix);
      out.crossings.f32 = selfIntersections({ positions: Float32Array.from(placed.positions), indices: placed.indices }, 1).length;
    }
  } catch (err) {
    out.placeError = String(err?.message ?? err);
  }
  out.reach = reachOf(mesh);
  out.size = state.circumdiameterMm;
  out.wallMm = state.depth === "hollow" ? state.wallMm : null;
  const field = info.field;
  const hollow = state.depth === "hollow";
  if (engine === "field" && field?.skinOf) {
    out.layout = field.layout ?? "rings";
    out.wallHeld = field.wallHeld?.min ?? null;
    // Which skin each point is on (2: neither, inside the wall), as the
    // build says: a triangle is on one skin when all its corners are.
    const vk = Uint8Array.from(field.skinOf);
    const T = out.tris, tk = new Uint8Array(T);
    for (let t = 0; t < T; t++) {
      const a = vk[mesh.indices[t * 3]], b = vk[mesh.indices[t * 3 + 1]], c = vk[mesh.indices[t * 3 + 2]];
      tk[t] = a === b && b === c && a < 2 ? a : 2;
    }
    // Points on no triangle (corners of the skeleton on no face, which
    // Jitter can leave inside the hull; today's shell keeps them too)
    // are not measured.
    const used = new Uint8Array(V);
    for (const v of mesh.indices) used[v] = 1;
    out.unused = 0;
    for (let i = 0; i < V; i++) if (!used[i]) { vk[i] = 2; out.unused++; }
    if (hollow) {
      const w = wallUnder(mesh, tk, vk, state.wallMm);
      if (w) out.wall = w;
    }
    if (out.layout === "samples") {
      const f = foldsOf(mesh, tk, 0);
      out.fold = { p99: f.p99, max: f.max };
    }
  }
  if (hollow && !out.wall) out.wallUnmeasured = true;
  return out;
}

/**
 * The wall as the mesh has it, where it is thinner than `wallMm`: from every
 * vertex of each skin (vk 0 outer, 1 inner, else not measured), the distance
 * to the nearest triangle of the other skin (tk 0 or 1), looked for within
 * `wallMm` only, so a vertex further than that counts as `wallMm`. (The
 * bench's wallOf looks within four walls, too slowly for meshes of
 * hundreds of thousands of triangles.) The least, the 1st percentile and
 * how many vertices fall under 0.9 of it; null if there is no inner skin.
 * The least is between an edge of each skin too (`leastEdgeGap`), where a
 * ridge passes a groove nearer than any corner.
 */
export function wallUnder(mesh, tk, vk, wallMm) {
  const P = mesh.positions64, I = mesh.indices, T = I.length / 3;
  const cell = wallMm;
  // Each skin's triangles by the cells their boxes meet (number keys), and their boxes.
  const box = new Float64Array(T * 6);
  const grids = [new Map(), new Map()];
  const key = (i, j, k) => ((i + 4096) * 8192 + (j + 4096)) * 8192 + (k + 4096);
  let inner = 0;
  for (let t = 0; t < T; t++) {
    if (tk[t] > 1) continue;
    if (tk[t] === 1) inner++;
    let lx = Infinity, ly = Infinity, lz = Infinity, hx = -Infinity, hy = -Infinity, hz = -Infinity;
    for (let q = 0; q < 3; q++) {
      const v = I[t * 3 + q] * 3;
      lx = Math.min(lx, P[v]); ly = Math.min(ly, P[v + 1]); lz = Math.min(lz, P[v + 2]);
      hx = Math.max(hx, P[v]); hy = Math.max(hy, P[v + 1]); hz = Math.max(hz, P[v + 2]);
    }
    box.set([lx, ly, lz, hx, hy, hz], t * 6);
    const g = grids[tk[t]];
    for (let i = Math.floor(lx / cell); i <= Math.floor(hx / cell); i++)
      for (let j = Math.floor(ly / cell); j <= Math.floor(hy / cell); j++)
        for (let k = Math.floor(lz / cell); k <= Math.floor(hz / cell); k++) {
          const c = key(i, j, k);
          let l = g.get(c);
          if (!l) g.set(c, (l = []));
          l.push(t);
        }
  }
  if (!inner) return null;
  const seen = new Int32Array(T).fill(-1);
  const lim2 = wallMm * wallMm;
  const all = [];
  let least = Infinity;
  const near = new Float64Array(vk.length).fill(wallMm);
  for (let v = 0; v < vk.length; v++) {
    if (vk[v] > 1) continue;
    const g = grids[1 - vk[v]];
    const x = P[v * 3], y = P[v * 3 + 1], z = P[v * 3 + 2];
    const ci = Math.floor(x / cell), cj = Math.floor(y / cell), ck = Math.floor(z / cell);
    let best = lim2;
    for (let i = ci - 1; i <= ci + 1; i++) for (let j = cj - 1; j <= cj + 1; j++) for (let k = ck - 1; k <= ck + 1; k++) {
      const l = g.get(key(i, j, k));
      if (!l) continue;
      for (const t of l) {
        if (seen[t] === v) continue;
        seen[t] = v;
        const o = t * 6;
        const dx = Math.max(box[o] - x, 0, x - box[o + 3]), dy = Math.max(box[o + 1] - y, 0, y - box[o + 4]), dz = Math.max(box[o + 2] - z, 0, z - box[o + 5]);
        if (dx * dx + dy * dy + dz * dz >= best) continue;
        const d = dist2Tri(x, y, z, P, I[t * 3] * 3, I[t * 3 + 1] * 3, I[t * 3 + 2] * 3);
        if (d < best) best = d;
      }
    }
    const d = Math.sqrt(best);
    near[v] = d;
    all.push(d);
    if (d < least) least = d;
  }
  least = Math.min(least, leastEdgeGap(P, I, tk, wallMm, undefined, near));
  all.sort((a, b) => a - b);
  return { min: least, p01: all[Math.floor(0.01 * all.length)], under90: all.filter((d) => d < 0.9 * wallMm).length, measured: all.length };
}

/**
 * What a build's record says is wrong with it (empty: nothing). `wall:
 * false` leaves the wall out, to compare with a build whose wall was not
 * measured by the same test.
 */
export function faultsOf(r, { wallFloor = 0.9, wall = true } = {}) {
  if (r.refused) return [];
  if (r.error) return ["error"];
  if (r.timeout) return ["timeout"];
  const faults = [];
  if (r.placeRefused) faults.push(`refused when placed: ${r.placeRefused}`);
  if (r.placeError) faults.push(`cannot be placed: ${r.placeError}`);
  if (!r.watertight) faults.push("open mesh");
  if (r.bodies !== bodiesOf(r)) faults.push(`${r.bodies} bodies`);
  const expected = r.open > 0 ? r.open - 1 : 0;
  if (r.genus !== expected) faults.push(`genus ${r.genus}, ${r.open} openings`);
  if (r.crossings?.f64) faults.push("crosses");
  else if (r.crossings?.f32) faults.push("crosses in float32");
  // Decision 3: the largest radius is half of Size. An opening where the
  // field is widest can leave the printed part a little short of it.
  if (r.engine === "field" && (r.reach > r.size / 2 + 0.01 || r.reach < 0.99 * (r.size / 2))) faults.push(`reach ${r.reach.toFixed(2)} of ${(r.size / 2).toFixed(2)}`);
  if (wall && r.wall && r.wallMm && r.wall.min < wallFloor * r.wallMm) faults.push(`wall ${r.wall.min.toFixed(2)} of ${r.wallMm}`);
  return faults;
}

/** Bodies a sound build has: a closed hollow shell is two, its outside and its inside. */
export function bodiesOf(r) {
  return r.wallMm != null && !(r.open > 0) ? 2 : 1;
}
