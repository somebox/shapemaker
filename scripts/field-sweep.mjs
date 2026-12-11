#!/usr/bin/env node
/**
 * Sweeps for the radius field (step 5 of docs/research/surface-controls-review.md
 * 9.5; results in section 15): designs built on today's Smooth and on the
 * field, each build measured on its mesh (scripts/lib/sweep.mjs).
 *
 * Usage: node scripts/field-sweep.mjs [--slice] [--random=2000] [--seed=1]
 *   [--engines=field,form] [--workers=4] [--timeout=120] [--out=test/out/field-sweep]
 *
 * --slice: the 20 designs of the slice at Smooth 15, 40 and 80.
 * --random=N: N random designs with Smooth above 0, from --seed.
 * Builds run in --workers processes at once (so their times are a little
 * slow); one that takes longer than --timeout seconds is stopped and
 * recorded as a timeout, one that runs out of memory (4 GB) as an error.
 * Writes <name>.jsonl (a line per build, as it finishes) and
 * <name>-summary.txt.
 */
import { fork } from "node:child_process";
import { mkdirSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// A build runs in a process of its own, not a thread: one that runs out of
// memory ends the whole process it is in.
if (process.env.FIELD_SWEEP_WORKER) {
  const { loadCsg } = await import("../src/solid/csg.js");
  const { measureDesign } = await import("./lib/sweep.mjs");
  await loadCsg();
  process.on("message", ({ design, engine }) => {
    let r;
    try {
      r = measureDesign(design, engine);
    } catch (err) {
      r = { id: design.id, engine, error: `measure: ${String(err?.stack ?? err).split("\n").slice(0, 3).join(" | ")}` };
    }
    process.send(r);
  });
} else {
  const { parseArgs } = await import("./lib/flags.mjs");
  const { sliceDesigns, randomDesigns, faultsOf, bodiesOf } = await import("./lib/sweep.mjs");
  const { flags } = parseArgs(process.argv.slice(2));
  const out = flags.out ?? "test/out/field-sweep";
  const engines = String(flags.engines ?? "field,form").split(",");
  const workers = Number(flags.workers ?? 4);
  const timeoutMs = Number(flags.timeout ?? 120) * 1000;
  const seed = Number(flags.seed ?? 1);
  const designs = flags.slice ? sliceDesigns() : randomDesigns(Number(flags.random ?? 200), seed);
  const name = flags.slice ? "slice" : `random-${seed}-${designs.length}`;
  mkdirSync(out, { recursive: true });
  const lines = join(out, `${name}.jsonl`);
  writeFileSync(lines, "");

  const jobs = [];
  for (const design of designs) for (const engine of engines) jobs.push({ design, engine });
  const results = [];
  let next = 0, done = 0;
  const t0 = performance.now();
  const self = fileURLToPath(import.meta.url);

  await new Promise((finish) => {
    const start = () => {
      if (next >= jobs.length) return false;
      const job = jobs[next++];
      const w = fork(self, [], {
        env: { ...process.env, FIELD_SWEEP_WORKER: "1" },
        execArgv: ["--max-old-space-size=4096"],
        stdio: ["ignore", "ignore", "ignore", "ipc"],
      });
      let timer, busy = true;
      const settle = (r) => {
        clearTimeout(timer);
        busy = false;
        r.state = job.design.state;
        results.push(r);
        appendFileSync(lines, JSON.stringify(r) + "\n");
        done++;
        const faults = r.engine === "field" ? faultsOf(r) : [];
        if (faults.length || r.error) process.stderr.write(`${r.id} ${r.engine}: ${faults.join(", ") || r.error}\n`);
        if (done % 50 === 0) process.stderr.write(`${done} of ${jobs.length} (${((performance.now() - t0) / 1000).toFixed(0)} s)\n`);
      };
      const run = (j) => {
        busy = true;
        timer = setTimeout(() => {
          w.removeAllListeners("exit");
          w.kill("SIGKILL");
          settle({ id: j.design.id, engine: j.engine, timeout: true, ms: timeoutMs });
          if (!start() && done === jobs.length) finish();
        }, timeoutMs);
        w.send(j);
      };
      w.on("message", (r) => {
        // (An answer that comes after its job timed out: that job is settled, and this worker killed.)
        if (!busy) return;
        settle(r);
        if (next < jobs.length) {
          const j = jobs[next++];
          job.design = j.design; job.engine = j.engine;
          run(j);
        } else {
          w.removeAllListeners("exit");
          w.kill();
          if (done === jobs.length) finish();
        }
      });
      // A process that ends during a build ran out of memory (or crashed).
      w.on("exit", (code, signal) => {
        if (!busy) return;
        settle({ id: job.design.id, engine: job.engine, error: `worker: exited (${signal ?? `code ${code}`}), out of memory or crashed` });
        if (!start() && done === jobs.length) finish();
      });
      run(job);
      return true;
    };
    for (let k = 0; k < workers; k++) if (!start()) break;
    if (!jobs.length) finish();
  });

  writeFileSync(join(out, `${name}-summary.txt`), summarize(results, faultsOf, bodiesOf) + "\n");
  process.stdout.write(summarize(results, faultsOf, bodiesOf) + "\n");
}

/** A summary of the records: per engine, what built, what failed and how, and the times. */
function summarize(results, faultsOf, bodiesOf) {
  const lines = [];
  const pct = (xs, f) => {
    const s = [...xs].sort((a, b) => a - b);
    return s.length ? s[Math.min(s.length - 1, Math.floor(f * s.length))] : NaN;
  };
  for (const engine of [...new Set(results.map((r) => r.engine))]) {
    const rs = results.filter((r) => r.engine === engine);
    const built = rs.filter((r) => !r.refused && !r.error && !r.timeout);
    const count = (f) => built.filter(f).length;
    lines.push(`== ${engine}: ${rs.length} designs`);
    lines.push(`refused ${rs.filter((r) => r.refused).length}, threw ${rs.filter((r) => r.error).length}, timed out ${rs.filter((r) => r.timeout).length}, built ${built.length}`);
    lines.push(`open mesh ${count((r) => !r.watertight)}, bodies off ${count((r) => r.bodies !== bodiesOf(r))}, holes off ${count((r) => r.genus !== (r.open > 0 ? r.open - 1 : 0))}`);
    lines.push(`crossing ${count((r) => r.crossings?.f64)}, crossing in float32 only ${count((r) => !r.crossings?.f64 && r.crossings?.f32)} (as the STL holds it)`);
    lines.push(`refused when placed ${count((r) => r.placeRefused)}, cannot be placed ${count((r) => r.placeError)}`);
    const hollow = built.filter((r) => r.wallMm != null);
    lines.push(`wall measured on ${hollow.filter((r) => r.wall).length} of ${hollow.length} hollow builds`);
    const ms = built.map((r) => r.ms);
    lines.push(`time median ${pct(ms, 0.5).toFixed(0)} ms, p95 ${pct(ms, 0.95).toFixed(0)}, most ${Math.max(...ms).toFixed(0)}`);
    if (engine === "field") {
      const walls = built.filter((r) => r.wall).map((r) => r.wall.min / r.wallMm);
      if (walls.length) lines.push(`wall least / asked: worst ${Math.min(...walls).toFixed(3)}, 1st pct ${pct(walls, 0.01).toFixed(3)}, under 0.9 ${walls.filter((x) => x < 0.9).length} of ${walls.length}`);
      const folds = built.filter((r) => r.fold).map((r) => r.fold.p99);
      if (folds.length) lines.push(`fold p99 median ${pct(folds, 0.5).toFixed(1)}°, p95 ${pct(folds, 0.95).toFixed(1)}°, worst ${Math.max(...folds).toFixed(1)}°`);
      lines.push(`reach off Size/2 by > 0.01 mm ${count((r) => Math.abs(r.reach - r.size / 2) > 0.01)}`);
      lines.push(`ring layout (Rounding) ${count((r) => r.layout === "rings")}, samples ${count((r) => r.layout === "samples")}`);
      const faulty = rs.filter((r) => faultsOf(r).length);
      lines.push(`with a fault: ${faulty.length}`);
      for (const r of faulty.slice(0, 40)) lines.push(`  ${r.id}: ${faultsOf(r).join(", ")}`);
    }
  }
  // The same designs on both engines.
  const by = new Map();
  for (const r of results) by.set(`${r.id}:${r.engine}`, r);
  const ids = [...new Set(results.map((r) => r.id))];
  // Clean: built, with none of the faults the summary counts (open,
  // bodies, holes, crossings, placing, reach, wall), by the same test on
  // each engine: the wall only where both builds' walls were measured.
  const ok = (r, other) => r && !r.refused && !r.error && !r.timeout &&
    faultsOf(r, { wall: Boolean(r.wall && other?.wall) }).length === 0;
  if (by.size > ids.length) {
    const both = ids.filter((id) => by.get(`${id}:form`) && by.get(`${id}:field`));
    const okBoth = (id) => {
      const field = by.get(`${id}:field`), form = by.get(`${id}:form`);
      return [ok(field, form), ok(form, field)];
    };
    const fieldOnly = both.filter((id) => okBoth(id)[0] && !okBoth(id)[1]);
    const formOnly = both.filter((id) => !okBoth(id)[0] && okBoth(id)[1]);
    const refusedField = both.filter((id) => by.get(`${id}:field`).refused && !by.get(`${id}:form`).refused);
    lines.push(`== both: clean on the field only ${fieldOnly.length}, on today's only ${formOnly.length}, refused on the field only ${refusedField.length}`);
    for (const id of formOnly.slice(0, 20)) lines.push(`  today's clean, field not: ${id}`);
    for (const id of refusedField.slice(0, 10)) lines.push(`  field refused: ${id}: ${by.get(`${id}:field`).refused}`);
  }
  return lines.join("\n");
}
