/**
 * Production: from a shape to the files that make it. The only API the app
 * and the CLI use, as compile() is for the shape. Nothing here touches the
 * DOM, a file system or a viewer.
 *
 *   state → compile / compileShape → produce(shape, job) → finishProduction
 *     → listArtifacts (files) · summarize (words) · sheetViews (pictures)
 *
 * print needs compile()'s mesh; cut and fold need only the skeleton, so give
 * them compileShape()'s result.
 */

import { compile, compileShape } from "../compile.js";
import { OPENING_GENERATORS } from "../solid/shell.js";
import { loadCsg, needsCsg, weldTouching } from "../solid/csg.js";
import { DEFAULT_STATE, patchState } from "../schema.js";
import { buildSheet } from "../sheet/index.js";
import { buildAssembly } from "../sheet/assembly.js";
import { weldPlates, bedWarning, PRINT_BEDS } from "../sheet/printclips.js";
import { MAX_BORDER } from "../sheet/cut.js";
import { normalizeJob, boardOf, printsClips } from "./job.js";

export { JOB_DEFS, PROCESSES, PROCESS_STOCK, normalizeJob, serializeJob, settingsOf, settingApplies, validSetting, boardOf, printsClips } from "./job.js";
export { designStem, listArtifacts, pinnedArtifacts, sheetViews, exportNotes, LAYER_NAMES, PLATE_CLIP, SHEET_FILL } from "./artifacts.js";
export { summarize, headline, fmt, plural } from "./summary.js";
export { BOARD_PROFILES } from "../sheet/layout.js";
export { LAYERS } from "../sheet/svg.js";
export { PRINT_BEDS };
export { apply as placePoint } from "../sheet/geom2.js";

/** The state's openings, as the sheet engine takes them; null when closed. */
function openingSpec(state) {
  return state.openings
    ? { generator: OPENING_GENERATORS[state.openingStyle], borderFraction: state.borderFraction ?? DEFAULT_STATE.borderFraction, filletMm: state.filletMm }
    : null;
}

/**
 * buildSheet options for a job on a shape. Settings pass straight through,
 * so a new row in JOB_DEFS reaches the engine; these are the ones that need
 * resolving first.
 */
export function sheetOptions(job, state) {
  const m = job[job.process];
  const common = { mode: job.process, board: boardOf(m), openings: openingSpec(state) };
  return job.process === "cut"
    ? { ...m, ...common, coupon: true, printBed: PRINT_BEDS[m.printBed] }
    : { ...m, ...common, foldStyle: m.join === "sew" ? "mark" : m.foldStyle, rootFace: m.rootFace >= 0 ? m.rootFace : state.faceIndex }; // felt and cloth take no score line
}

/** The parts of a production put together, as tagged triangles any renderer can draw. */
export function assemblyOf(prod) {
  return buildAssembly(prod.skeleton, prod.sheet, { openings: prod.openings });
}

/**
 * Changes to the shape that would answer a warning, in the app's fix
 * pattern: closed faces offer the Border that opens them, when one exists.
 */
function shapeFixes(sheet) {
  const { filledPanels, minBorderFraction } = sheet.stats;
  if (!filledPanels) return [];
  const need = Math.ceil(minBorderFraction * 100);
  return need <= MAX_BORDER * 100 ? [{ label: `Use ${need}% border`, patch: { borderFraction: need / 100 } }] : [];
}

/**
 * Plan a job on a shape. Everything is computed here but joining the clips
 * at each intersection, which finishProduction does once the mesh library is
 * in. Bad input comes back as ok: false, never as a throw.
 * @param {{ skeleton: object, state: object }} shape  from compileShape, or compile for print
 * @param {object} [rawJob]
 */
export function produce(shape, rawJob) {
  const job = normalizeJob(rawJob);
  const base = { process: job.process, job, state: shape.state, skeleton: shape.skeleton };
  if (!shape.skeleton) return { ...base, ok: false, error: "No model to lay out" };
  if (job.process === "print") {
    // compileShapeView() has a mesh too, but only of the bare faces.
    return shape.mesh && shape.metrics
      ? { ...base, ok: true, compiled: shape, warnings: shape.validation.warnings.map((w) => w.message), fixes: [], weld: null }
      : { ...base, ok: false, error: "Print needs the compiled shell" };
  }
  const faces = shape.skeleton.faces.length;
  if (job.process === "fold" && job.fold.rootFace >= faces) {
    return { ...base, ok: false, error: `The net centre is face ${job.fold.rootFace}, and this shape has faces 0–${faces - 1}` };
  }
  try {
    const opts = sheetOptions(job, shape.state);
    const sheet = buildSheet(shape.skeleton, opts);
    const m = job.cut;
    const pending = job.process === "cut" && m.clipPlace === "intersections" && sheet.links.length > 0;
    // Sheet openings scale with each face, so a border in mm can't apply.
    const mmBorder = opts.openings && shape.state.borderMm != null
      ? [{ key: "borderMm", message: `Border is set in millimetres, which sheet openings can't use: using ${Math.round(opts.openings.borderFraction * 100)}%` }]
      : [];
    // Of the shape's own warnings; the rest are about the printed shell.
    const shapeWarnings = (shape.validation?.warnings ?? []).filter((w) => w.stage === "orient");
    const problems = [...shapeWarnings, ...mmBorder, ...sheet.warnings.map((message) => ({ key: "sheet", message }))];
    return {
      ...base, ok: true, sheet, board: opts.board, openings: opts.openings,
      warnings: problems.map((p) => p.message), problems, fixes: shapeFixes(sheet), weld: pending ? { pending: true } : null,
    };
  } catch (err) {
    console.error("produce:", err);
    return { ...base, ok: false, error: `Couldn't lay this shape out: ${err.message}` };
  }
}

/**
 * The steps that can't run straight away: joining the clips at
 * each intersection, which waits for the mesh library. Returns a new
 * production.
 * @param {ReturnType<typeof produce>} prod
 */
export async function finishProduction(prod) {
  if (!prod.weld?.pending) return prod;
  try {
    await loadCsg();
    const res = weldPlates(prod.sheet, prod.skeleton, weldTouching, PRINT_BEDS[prod.job.cut.printBed]);
    // The pieces replaced the plates, so what's said about the bed changes too.
    const stale = bedWarning(prod.sheet.plates), offBed = bedWarning(res.plates);
    const problems = [...prod.problems.filter((w) => w.message !== stale), ...[
      offBed, res.split && `${res.split} intersections came out as more than one piece`,
    ].filter(Boolean).map((message) => ({ key: "sheet", message }))];
    return {
      ...prod,
      warnings: problems.map((w) => w.message),
      problems,
      sheet: { ...prod.sheet, plates: res.plates, welds: res.welds, stats: { ...prod.sheet.stats, plates: res.plates.length } },
      weld: { pieces: res.welds.length, clips: res.weldedClips },
    };
  } catch (err) {
    console.error("weld:", err);
    const message = `The clips at each intersection weren't joined, so the print files are loose clips that overlap: don't print them: ${err.message}`;
    return { ...prod, warnings: [...prod.warnings, message], problems: [...prod.problems, { key: "sheet", message }], weld: { error: err.message } };
  }
}

/**
 * State and job to finished production, in one call, for headless callers.
 * Applies a production's fixes when asked, as a user pressing them would.
 * @param {object} state
 * @param {object} [rawJob]
 * @param {{ applyFixes?: boolean }} [opts]
 */
export async function runJob(state, rawJob, { applyFixes = false } = {}) {
  const job = normalizeJob(rawJob);
  let shape;
  if (job.process === "print") {
    if (needsCsg({ ...DEFAULT_STATE, ...state })) await loadCsg();
    shape = compile(state);
  } else {
    shape = compileShape(state);
  }
  if (!shape.validation.ok || !shape.skeleton) {
    return { ok: false, process: job.process, job, state: shape.state, error: shape.validation.errors.map((e) => e.message).join("; ") };
  }
  let prod = produce(shape, job);
  if (applyFixes && prod.ok && prod.fixes.length) {
    const patch = Object.assign({}, ...prod.fixes.map((f) => f.patch));
    prod = produce(compileShape(patchState(state, patch)), job);
  }
  return prod.ok ? finishProduction(prod) : prod;
}
