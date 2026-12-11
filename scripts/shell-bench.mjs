#!/usr/bin/env node
/**
 * Bench for walls and openings on the radius field (section 11 of
 * docs/research/surface-controls-review.md). Every shape of the field bench
 * (scripts/lib/field-bench.mjs) at Smooth 10, 25, 50 and 100, hollow (Wall
 * 1.4 mm, Border 36 %, Tapered sides), with its openings and closed, built
 * by compile's pipeline on the field and on today's form. Measured on the
 * finished mesh (scripts/lib/shell-bench.mjs):
 *
 * - closed (the shell asserts it), crossings in double precision and after
 *   rounding to float32, and the largest radius against Size / 2;
 * - the wall between the skins' triangles, against the 1.4 mm asked for,
 *   and as the field measured it at its samples;
 * - openings: how many stay open (against the plain shell), the narrowest
 *   and the thinnest border, under the default rule (measure only), and the
 *   same with the rule that widens thin borders, with the faces it widens
 *   or closes;
 * - folds of the outer skin;
 * - time: a cold build (no field kept), and a build at a new Smooth on a
 *   shape whose field is kept (what moving the slider costs).
 *
 * Usage: node scripts/shell-bench.mjs [--out=test/out/shell-bench] [--only=cube,stella] [--smooth=10,25,50,100] [--runs=3] [--fine]
 *   [--layout=samples|rings] [--lean]
 * --layout: how the shell is laid out on the field (fieldshell.js, the
 * default, or rings round each face); --lean: without the widening rule and
 * today's form (half the time).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "./lib/flags.mjs";
import { faceFrames } from "../src/faceframe.js";
import { clearFieldCache } from "../src/solid/fieldshaper.js";
import { clearPipelineCache } from "../src/pipeline.js";
import { SHAPES, todayForm } from "./lib/field-bench.mjs";
import {
  WALL_MM, buildFor, classify, classifyForm, classifyPlain, crossingsOf, foldsOf, openingsOf, reachOf, skinsFor, wallOf,
} from "./lib/shell-bench.mjs";

const { flags } = parseArgs(process.argv.slice(2));
const outDir = flags.out ?? "test/out/shell-bench";
const only = flags.only ? String(flags.only).split(",") : null;
const smooths = String(flags.smooth ?? "10,25,50,100").split(",").map(Number);
const runs = Number(flags.runs ?? 3);
const edgeDiv = flags.fine ? 20 : 10;
const layout = String(flags.layout ?? "samples");
const lean = Boolean(flags.lean);
const shapes = SHAPES.filter((s) => !only || only.includes(s.id));
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const pct = (xs, f) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(f * xs.length))];
const least = (ops, k) => { let m = Infinity; for (const o of ops.values()) m = Math.min(m, o[k]); return m; };

const results = [];
for (const shape of shapes) {
  const plain = buildFor(shape, { soften: 0, edgeDiv });
  const plainOps = openingsOf(plain.solid.mesh, classifyPlain(plain.solid.mesh, faceFrames(plain.layout ?? plain.skeleton)).tk);
  for (const s of smooths) {
    for (const openings of [true, false]) {
      const row = { id: shape.id, kind: shape.kind, smooth: s, openings };
      // Cold: nothing kept.
      const cold = buildFor(shape, { soften: s, openings, edgeDiv, cold: true, layout });
      if (cold.error) {
        row.error = cold.error;
        results.push(row);
        process.stderr.write(`${shape.id} ${s} ${openings ? "open" : "closed"}: ${cold.error}\n`);
        continue;
      }
      row.coldMs = cold.ms;
      // Slider: the shape's field kept, this Smooth new to it.
      const slider = [];
      for (let k = 0; k < runs; k++) {
        clearPipelineCache();
        clearFieldCache();
        buildFor(shape, { soften: s - 0.5, openings, edgeDiv, cold: false, layout });
        slider.push(buildFor(shape, { soften: s, openings, edgeDiv, cold: false, layout }).ms);
      }
      row.sliderMs = median(slider);
      const b = buildFor(shape, { soften: s, openings, edgeDiv, layout });
      const mesh = b.solid.mesh;
      const { outer, inner } = skinsFor(shape, s, { edgeDiv });
      const { vk, tk } = classify(mesh, outer, inner, b.solid.info.field?.rescale ?? 1);
      row.tris = tk.length;
      // (Not the skin of each point, `skinOf`: the bench reads its own.)
      const { skinOf, ...field } = b.solid.info.field;
      row.field = field;
      // The wall at the field's samples, before the mends and the scale back
      // (`info.wall` is the finished shell's; the bench measures that as `wall`).
      row.wallSamples = field.sampleWall ?? b.solid.info.wall;
      row.wall = wallOf(mesh, tk, vk, 4 * WALL_MM);
      row.crossings = crossingsOf(mesh);
      row.reach = reachOf(mesh);
      row.folds = foldsOf(mesh, tk, 0);
      if (openings) {
        const ops = openingsOf(mesh, tk);
        row.openings = { open: ops.size, plain: plainOps.size, width: least(ops, "width"), border: least(ops, "border"),
          plainWidth: least(plainOps, "width"), plainBorder: least(plainOps, "border") };
        // (Lean: not built, and not reported as built.)
        if (!lean) {
          const w = buildFor(shape, { soften: s, openings, edgeDiv, borders: "widen" });
          const wt = classify(w.solid.mesh, outer, inner, w.solid.info.field?.rescale ?? 1).tk;
          const wops = openingsOf(w.solid.mesh, wt);
          row.widen = { open: wops.size, width: least(wops, "width"), border: least(wops, "border"),
            widened: w.solid.info.field.widenedFaces, closed: w.solid.info.field.narrowClosedFaces };
        }
      }
      // Today's engine, for comparison.
      const today = lean ? { error: "lean" } : buildFor(shape, { soften: s, openings, edgeDiv, engine: "form", cold: true });
      if (!today.error) {
        row.today = { ms: today.ms, tris: today.solid.mesh.indices.length / 3, fallback: today.solid.info.formFallback, share: today.solid.info.formShare };
        const exit = todayForm(shape, s / 100);
        if (exit && !today.solid.info.formFallback && (today.solid.info.formShare ?? 1) > 0.99) {
          const tt = classifyForm(today.solid.mesh, exit).tk;
          row.today.folds = foldsOf(today.solid.mesh, tt, 0);
          if (openings) {
            const tops = openingsOf(today.solid.mesh, tt);
            row.today.open = tops.size;
            row.today.width = least(tops, "width");
            row.today.border = least(tops, "border");
          }
        }
      } else row.today = { error: today.error };
      results.push(row);
      const o = row.openings;
      process.stderr.write(
        `${shape.id.padEnd(20)} ${String(s).padStart(3)} ${openings ? "open  " : "closed"} cold ${row.coldMs.toFixed(0).padStart(4)} slider ${row.sliderMs.toFixed(0).padStart(4)} ms` +
        ` samples ${row.field.samples} wall ${row.wall.min.toFixed(3)}/${row.wall.median.toFixed(3)}/${row.wall.max.toFixed(2)}` +
        ` x ${row.crossings.f64}/${row.crossings.f32} fold ${row.folds.max.toFixed(0)}/${row.folds.p99.toFixed(0)}` +
        (o ? ` open ${o.open}/${o.plain} w ${o.width.toFixed(2)} b ${o.border.toFixed(2)}` : "") +
        (o && row.widen ? ` widen ${row.widen.open} b ${row.widen.border.toFixed(2)} (+${row.widen.widened} −${row.widen.closed})` : "") +
        ` today ${row.today.ms?.toFixed(0) ?? "-"} ms${row.today.border != null ? ` b ${row.today.border.toFixed(2)}` : ""}\n`,
      );
    }
  }
}

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, `results${edgeDiv === 20 ? "-fine" : ""}${layout === "samples" ? "" : `-${layout}`}${lean ? "-lean" : ""}.json`), JSON.stringify(results, null, 1));

// Summary.
const ok = results.filter((r) => !r.error);
const line = (label, value) => console.log(`${label.padEnd(44)} ${value}`);
console.log(`\nShell bench, ${edgeDiv === 20 ? "Fine" : "Normal"}: ${ok.length} builds of ${results.length} (${results.length - ok.length} refused)`);
line("Crossings, double / float32", `${ok.filter((r) => r.crossings.f64).length} / ${ok.filter((r) => r.crossings.f32).length} builds with any`);
line("Largest radius off Size / 2 by more than 0.01 mm", `${ok.filter((r) => Math.abs(r.reach - 50) > 0.01).length}`);
line("Wall on the mesh: least, 1st pct (mm)", `${Math.min(...ok.map((r) => r.wall.min)).toFixed(3)}, ${pct(ok.map((r) => r.wall.p01), 0).toFixed(3)} (asked ${WALL_MM})`);
line("Wall at the samples: least (mm)", `${Math.min(...ok.map((r) => r.wallSamples.min)).toFixed(3)}`);
line("Wall on the mesh: largest median, largest (mm)", `${Math.max(...ok.map((r) => r.wall.median)).toFixed(3)}, ${Math.max(...ok.map((r) => r.wall.max)).toFixed(2)}`);
const slider = ok.map((r) => r.sliderMs), cold = ok.map((r) => r.coldMs);
line("Time, slider: median, p95, max (ms)", `${median(slider).toFixed(0)}, ${pct(slider, 0.95).toFixed(0)}, ${Math.max(...slider).toFixed(0)}`);
line("Time, cold: median, p95, max (ms)", `${median(cold).toFixed(0)}, ${pct(cold, 0.95).toFixed(0)}, ${Math.max(...cold).toFixed(0)}`);
const tms = ok.filter((r) => r.today?.ms).map((r) => r.today.ms);
if (tms.length) line("Today, cold: median, p95, max (ms)", `${median(tms).toFixed(0)}, ${pct(tms, 0.95).toFixed(0)}, ${Math.max(...tms).toFixed(0)}`);
const op = ok.filter((r) => r.openings);
// Widened and today's only where they were built (not --lean).
const wid = op.filter((r) => r.widen);
const widenClosed = lean ? "-" : `${wid.filter((r) => r.widen.open < r.openings.plain).length}`;
const widenBorder = lean ? "-" : Math.min(...wid.map((r) => r.widen.border)).toFixed(2);
const todayBorder = lean ? "-" : Math.min(...op.filter((r) => r.today?.border != null).map((r) => r.today.border)).toFixed(2);
line("Builds with openings closed: measure / widen", `${op.filter((r) => r.openings.open < r.openings.plain).length} / ${widenClosed} of ${op.length}`);
line("Thinnest border: measure / widen / today", `${Math.min(...op.map((r) => r.openings.border)).toFixed(2)} / ${widenBorder} / ${todayBorder} mm`);
