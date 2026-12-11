#!/usr/bin/env node
/**
 * Bench for the radius-field Smooth prototype (src/solid/field.js) against
 * the kill lines of docs/research/surface-controls-review.md 9.3.6. Results
 * are in section 10 of that document.
 *
 * Usage: node scripts/field-bench.mjs [--out=DIR] [--only=substring] [--runs=5] [--metric=surface,sphere] [--steps=1]
 *
 * Each shape runs at Smooth 25, 50 and 100 under each Laplacian: "surface"
 * (cotangents on the solid's own surface, as 9.3.2 proposes) and "sphere"
 * (cotangents on the sphere of directions, on its own Delaunay
 * triangulation; the mass is the solid's surface area in both), in
 * `steps` implicit steps (one, by default). Prints the
 * tables and writes results.json to DIR (test/out/field-bench).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "./lib/flags.mjs";
import {
  fieldChecks, fieldGradient, fieldPositions, radiusField, softenRadius,
} from "../src/solid/field.js";
import { selfIntersections } from "../src/geom/crossings.js";
import {
  SHAPES, SIZE_MM, atSize, flatness, folds, onRays, parentOf, radialDistance, sampleForm, skeletonOf, todayForm,
} from "./lib/field-bench.mjs";

const { flags } = parseArgs(process.argv.slice(2));
const out = flags.out ?? "test/out/field-bench";
const runs = Number(flags.runs ?? 5);
const SETTINGS = [0.25, 0.5, 1];
const shapes = SHAPES.filter((s) => !flags.only || s.id.includes(flags.only));
const METRICS = String(flags.metric ?? "surface,sphere").split(",");
const STEPS = Number(flags.steps ?? 1);
const soften = (field, s) => softenRadius(field, s, { steps: STEPS });

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};
const quantile = (xs, q) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)];
};
const minMax = (r) => {
  let lo = Infinity, hi = -Infinity;
  for (const x of r) {
    if (x < lo) lo = x;
    if (x > hi) hi = x;
  }
  return [lo, hi];
};
const f1 = (x) => (x == null ? "–" : x.toFixed(1));
const f2 = (x) => (x == null ? "–" : x.toFixed(2));
const pct = (x) => (x == null ? "–" : `${(100 * x).toFixed(0)} %`);

/**
 * Corners of the solid that are a strict local maximum of r0 (tips), over
 * their neighbours on the surface triangles. (Those index samples, as r0
 * does; the solve's rows index nodes, which merge samples close together.)
 */
function tipsOf(field) {
  const { tris, r0, corners } = field;
  const top = new Array(corners).fill(true);
  for (let t = 0; t < tris.length; t += 3) {
    for (let q = 0; q < 3; q++) {
      const a = tris[t + q];
      if (a >= corners) continue;
      for (let e = 1; e < 3; e++) if (!(r0[tris[t + ((q + e) % 3)]] < r0[a])) top[a] = false;
    }
  }
  const out = [];
  for (let i = 0; i < corners; i++) if (top[i]) out.push(i);
  return out;
}

/** The whole build of one Smooth setting, as the app would run it, timed. */
function timed(sk, s, metric) {
  const t0 = performance.now();
  const field = radiusField(sk, { metric });
  const t1 = performance.now();
  const { r } = soften(field, s);
  const t2 = performance.now();
  fieldPositions(field, r, SIZE_MM);
  const t3 = performance.now();
  return { field: t1 - t0, solve: t2 - t1, total: t3 - t0 };
}

// Warm the JIT on every shape first, so the first shape timed is not the slowest.
for (const shape of shapes) for (const metric of METRICS) timed(skeletonOf(shape), 0.5, metric);

const rows = [];
for (const shape of shapes) for (const metric of METRICS) {
  const sk = skeletonOf(shape);
  const f3 = radiusField(sk, { edgeMm: 3, metric });
  const f15 = radiusField(sk, { edgeMm: 1.5, metric });

  // Smooth 0 is the solid itself, sample for sample.
  const zero = softenRadius(f3, 0);
  const zeroPos = fieldPositions(f3, zero.r, SIZE_MM).positions;
  let zeroMove = 0;
  for (let i = 0; i < zeroPos.length; i++) zeroMove = Math.max(zeroMove, Math.abs(zeroPos[i] - f3.positions[i]));
  const zeroFlat = flatness(f3, zeroPos);
  const zeroFolds = folds(f3, zeroPos);

  // Today's form, on the same directions, at Size (it is not rescaled today;
  // here it is, so the two are compared at the same printed size).
  const today = {};
  for (const s of SETTINGS) {
    const exit = shape.kind === "convex" ? todayForm(shape, s, { gold: true }) : todayForm(shape, s);
    today[s] = exit ? atSize(sampleForm(f3, exit)) : null;
  }

  const tips = tipsOf(f3);
  for (const s of SETTINGS) {
    const times = [];
    for (let k = 0; k < runs; k++) times.push(timed(sk, s, metric));
    const a = soften(f3, s);
    const b = soften(f15, s);
    const [lo3, hi3] = minMax(a.r);
    const [lo15, hi15] = minMax(b.r);
    const over = Math.max(hi3 - f3.rMax, hi15 - f15.rMax);
    const under = Math.max(f3.rMin - lo3, f15.rMin - lo15);
    const risen = tips.filter((i) => a.r[i] > f3.r0[i] + 1e-9).length;
    const p3 = fieldPositions(f3, a.r, SIZE_MM);
    const p15 = fieldPositions(f15, b.r, SIZE_MM);
    const c3 = fieldChecks(f3, p3.positions);
    const c15 = fieldChecks(f15, p15.positions);
    const x64 = selfIntersections({ positions: p3.positions, indices: f3.tris }, 10).length;
    const x32 = selfIntersections({ positions: Float32Array.from(p3.positions), indices: f3.tris }, 10).length;
    const flat = flatness(f3, p3.positions);
    const fold3 = folds(f3, p3.positions);
    const fold15 = folds(f15, p15.positions);
    const { slope } = fieldGradient(f3, p3.positions);
    let slopeMax = 0;
    for (const x of slope) if (x > slopeMax) slopeMax = x;

    const row = {
      shape: shape.id, kind: shape.kind, metric, steps: STEPS, smooth: s * 100,
      vertices: f3.count, verticesFine: f15.count, unknowns: f3.nodes, clamped: f3.clamped, t: a.t,
      iterations: a.iterations, iterationsFine: b.iterations, residual: Math.max(a.residual, b.residual),
      ms: { field: median(times.map((x) => x.field)), solve: median(times.map((x) => x.solve)), total: median(times.map((x) => x.total)) },
      overshootMm: over, undershootMm: under, tips: tips.length, tipsRisen: risen,
      watertight: c3.watertight && c15.watertight,
      starShaped: c3.starShaped && c15.starShaped, starShaped32: c3.starShaped32 && c15.starShaped32,
      crossings: x64, crossings32: x32,
      flatShare: flat.share, worstFaceFlat: flat.worstFace, flatFaces: flat.flatFaces, faces: flat.faces,
      foldMaxDeg: fold3.maxDeg, foldMaxDegFine: fold15.maxDeg, foldsOver20: fold3.over, foldsOver20Fine: fold15.over,
      zeroFoldMaxDeg: zeroFolds.maxDeg, zeroFlatShare: zeroFlat.share, zeroMoveMm: zeroMove,
      slopeMax, slopeMax0: null,
      roundness: hi3 / lo3, roundness0: f3.rMax / f3.rMin, tipIn: hi3 / f3.rMax, scale: p3.scale,
    };
    // Steepest the plain solid is to the ray, for the walls (9.3.3).
    {
      const { slope: s0 } = fieldGradient(f3, zeroPos);
      let m = 0;
      for (const x of s0) if (x > m) m = x;
      row.slopeMax0 = m;
    }
    if (today[s]) {
      const todayPos = onRays(f3, today[s]);
      const tf = flatness(f3, todayPos);
      row.today = { flatShare: tf.share, worstFaceFlat: tf.worstFace, flatFaces: tf.flatFaces };
      row.today.distance = radialDistance(f3, atSize(a.r), today[s]);
      if (shape.kind === "convex") {
        // The field setting closest to today's form, and how close it gets.
        let best = null;
        for (let q = 0; q <= 40; q++) {
          const d = radialDistance(f3, atSize(soften(f3, q / 40).r), today[s]);
          if (!best || d.rms < best.rms) best = { smooth: (100 * q) / 40, ...d };
        }
        row.today.closest = best;
      }
    }
    if (shape.kind === "subdivided") {
      // Subdivide splits faces flat: the field should not see it. Compare
      // at the parent's corners, which both sample meshes hold.
      const pf = radiusField(parentOf(shape), { edgeMm: 3, metric });
      const pr = atSize(soften(pf, s).r);
      const mine = atSize(a.r);
      let dMax = 0;
      for (let i = 0; i < pf.corners; i++) {
        let at = -1;
        for (let j = 0; j < f3.count && at < 0; j++) {
          const c = pf.dirs[i * 3] * f3.dirs[j * 3] + pf.dirs[i * 3 + 1] * f3.dirs[j * 3 + 1] + pf.dirs[i * 3 + 2] * f3.dirs[j * 3 + 2];
          if (c > 1 - 1e-12) at = j;
        }
        if (at >= 0) dMax = Math.max(dMax, Math.abs(mine[at] - pr[i]));
      }
      row.parentCornerDiffMm = dMax;
    }
    rows.push(row);
    process.stderr.write(`${shape.id} ${metric} ${s * 100}: ${row.ms.total.toFixed(1)} ms\n`);
  }
}

mkdirSync(out, { recursive: true });
writeFileSync(join(out, "results.json"), JSON.stringify(rows, null, 1));

// Tables, per Laplacian.
const line = (cells) => `| ${cells.join(" | ")} |`;
for (const metric of METRICS) report(rows.filter((r) => r.metric === metric), metric);

function report(rows, metric) {
console.log(`\n## Laplacian: ${metric}, ${STEPS} implicit step${STEPS > 1 ? "s" : ""}`);
console.log("\n### Checks and timing (3 mm samples; folds also at 1.5 mm)\n");
console.log(line(["Shape", "Kind", "Smooth", "Samples", "Over / under (mm)", "Tips risen", "Closed, star (f32), crossings",
  "Fold max 3 / 1.5 mm", "Flat area (worst face)", "Field + solve (ms)"]));
console.log(line(Array(10).fill("---")));
for (const r of rows) {
  console.log(line([
    r.shape, r.kind, r.smooth, `${r.vertices} / ${r.verticesFine}`,
    `${r.overshootMm.toExponential(0)} / ${r.undershootMm.toExponential(0)}`,
    `${r.tipsRisen} of ${r.tips}`,
    `${r.watertight ? "yes" : "NO"}, ${r.starShaped && r.starShaped32 ? "yes" : "NO"}, ${r.crossings}/${r.crossings32}`,
    `${f1(r.foldMaxDeg)}° / ${f1(r.foldMaxDegFine)}°`,
    `${pct(r.flatShare)} (${pct(r.worstFaceFlat)})`,
    `${f1(r.ms.field)} + ${f1(r.ms.solve)} = ${f1(r.ms.total)}`,
  ]));
}

console.log("\n### Shape (before the rescale) and today's form\n");
console.log(line(["Shape", "Smooth", "r max/min (plain)", "Tips come in to", "Rescale", "tan θ max (plain)",
  "Today: flat area", "Today vs field, max / RMS (mm)", "Closest field setting (RMS mm)"]));
console.log(line(Array(9).fill("---")));
for (const r of rows) {
  console.log(line([
    r.shape, r.smooth, `${f2(r.roundness)} (${f2(r.roundness0)})`, pct(r.tipIn), f2(r.scale),
    `${f2(r.slopeMax)} (${f2(r.slopeMax0)})`,
    r.today ? `${pct(r.today.flatShare)} (${pct(r.today.worstFaceFlat)})` : "no form",
    r.today ? `${f1(r.today.distance.max)} / ${f2(r.today.distance.rms)}` : "–",
    r.today?.closest ? `${r.today.closest.smooth} % (${f2(r.today.closest.rms)})` : "–",
  ]));
}

// Kill lines (9.3.6).
const at50 = rows.filter((r) => r.smooth === 50);
const flatAt50 = at50.filter((r) => r.flatFaces > 0);
const overshoot = rows.filter((r) => r.overshootMm > 1e-6 || r.undershootMm > 1e-6);
const spikeRisen = rows.filter((r) => r.tipsRisen > 0 && (r.kind === "spiked" || r.kind === "subdivided"));
const otherRisen = rows.filter((r) => r.tipsRisen > 0 && !(r.kind === "spiked" || r.kind === "subdivided"));
const totals = rows.map((r) => r.ms.total);
const p95 = quantile(totals, 0.95);
const broken = rows.filter((r) => !r.watertight || !r.starShaped || !r.starShaped32 || r.crossings || r.crossings32);
const zeroMoved = rows.filter((r) => r.zeroMoveMm > 1e-9);
console.log("\n### Kill lines\n");
console.log(`- Faces still flat at 50 % (a face with over a quarter of its area flat): ${flatAt50.length} of ${at50.length} shapes` +
  (flatAt50.length ? ` (${flatAt50.map((r) => `${r.shape} ${r.flatFaces}/${r.faces}`).join(", ")})` : "") +
  ` → ${flatAt50.length ? "FAIL" : "pass"}`);
console.log(`- Overshoot past the solid's least or greatest radius: ${overshoot.length} of ${rows.length} runs; a spike tip that rises: ${spikeRisen.length} runs → ${overshoot.length || spikeRisen.length ? "FAIL" : "pass"}`);
console.log(`  (Other corners that are a peak at the sample spacing and rise, as the hollow they sit in fills: ${otherRisen.map((r) => `${r.shape} ${r.smooth} (${r.tipsRisen})`).join(", ") || "none"})`);
console.log(`- Build time p95 ${p95.toFixed(1)} ms, max ${Math.max(...totals).toFixed(1)} ms, median ${median(totals).toFixed(1)} ms → ${p95 > 500 ? "FAIL" : "pass"}`);
console.log(`- Not closed, not star-shaped or crossing (double or float32): ${broken.length} of ${rows.length} runs`);
console.log(`- Smooth 0 moved a sample: ${new Set(zeroMoved.map((r) => r.shape)).size} of ${shapes.length} shapes`);
const stuck = rows.filter((r) => !(r.residual < 1e-10));
console.log(`- Solves that did not converge (relative residual over 1e-10): ${stuck.length} of ${rows.length} runs; most iterations ${Math.max(...rows.map((r) => r.iterations))} (3 mm), ${Math.max(...rows.map((r) => r.iterationsFine))} (1.5 mm)`);
const creases = rows.filter((r) => r.foldMaxDegFine > 0.85 * r.foldMaxDeg && r.foldMaxDeg > 10);
console.log(`- Folds over 10° that keep more than 85 % of their angle at half the edge (a crease, not a coarse mesh): ${creases.length} of ${rows.length} runs`);
}
