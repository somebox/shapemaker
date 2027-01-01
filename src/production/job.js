/**
 * Production jobs: how a shape gets made. A job is plain JSON, separate from
 * the shape's state: which process, and each process's own settings, kept
 * while the others are in use.
 *
 * JOB_DEFS is the one table of those settings: defaults, bounds, labels and
 * when each applies. The panel builds its rows from it, the CLI its flags,
 * and normalizeJob checks saved jobs against it.
 */

import { BOARD_PROFILES } from "../sheet/layout.js";
import { GRIPS, MIN_TAB } from "../sheet/cut.js";
import { PRINT_BEDS } from "../sheet/printclips.js";
import { FITS, PLAYS, RIDGE_MM, TAB_PLAY } from "../sheet/printpanels.js";

export const PROCESSES = Object.freeze(["print", "panels", "cut", "fold"]);

/** Whether a process is laid out from the shape alone, with no printed shell. Anything unknown is Print, as normalizeJob reads it. */
export const shapeOnly = (process) => process !== "print" && PROCESSES.includes(process);

/** What each process works in, in words. */
export const PROCESS_STOCK = Object.freeze({ panels: "3D-printed faces and connectors, to put together", cut: "Rigid sheet: plywood, acrylic, MDF", fold: "Thin stock: paper, card, felt" });

const BOARD_MIN = 50, BOARD_MAX = 2000;

const range = (key, label, min, max, step, unit, dflt, more = {}) => ({ key, kind: "range", label, min, max, step, unit, default: dflt, ...more });
/** options: [value, text, hint?] */
const choice = (key, label, dflt, options, more = {}) => ({ key, kind: "choice", label, default: dflt, options, ...more });

const hasClips = (m) => m.join !== "ties";
/** Connectors take the place of clips, not of the few that fingers fall back to. */
export const usesConnectors = (m) => m.join === "clips" && m.clipPlace === "intersections";
const spreads = (m) => hasClips(m) && !usesConnectors(m);
/** Connectors can only be printed; clips can be cut from the sheet too. */
export const printsClips = (m) => hasClips(m) && (m.clipsBy === "print" || usesConnectors(m));
const sews = (m) => m.join === "sew";

const sprues = (more) => choice("sprues", "Sprues", false, [
  [false, "Off", "Every printed part stands by itself"],
  [true, "On", "Runners join the parts on a plate by points that snap off, so none comes loose; posts hold up steep tabs"],
], { wide: true, ...more });
const bed = (more) => ({ key: "printBed", kind: "bed", label: "Print bed", default: "prusa-core-one", ...more });
const LABELS = choice("labels", "Labels", true, [[true, "On"], [false, "Off"]], { group: "stock" });

/** Where a process's stock goes; both sheet processes share these. */
const stock = (board) => [
  { key: "board", kind: "board", label: "Board", default: board, group: "stock" },
  { key: "boardSize", kind: "size", label: "Size", default: { w: 300, h: 200 }, group: "stock", when: (m) => m.board === "custom" },
  LABELS,
  // Layout tolerances: flags and saved jobs only, no panel row.
  range("marginMm", "Margin", 0, 50, 0.5, "mm", 5, { group: null }),
  range("gapMm", "Gap", 0, 20, 0.5, "mm", 2, { group: null }),
];

/**
 * Groups: main, clips and advanced (collapsed), stock, null (no panel row).
 */
export const JOB_DEFS = Object.freeze({
  print: [],
  panels: [
    range("sheetMm", "Thickness", 2.5, 6, 0.5, "mm", 3, { group: "main" }),
    choice("tabs", "Tabs", "hidden", [
      ["hidden", "Hidden", "The slots stop 1 mm short of the outside. Once pushed home, a tab is hard to get out again"],
      ["through", "Through", "The slots go right through: the tabs show outside, and can be pushed back out"],
    ], { group: "main", wide: true }),
    choice("raisedHoles", "Raised holes", true, [
      [true, "On", "A collar round each hole, inside, and longer tabs: faces sit firmer. Faces and connectors made with this on don't go with ones made with it off"],
      [false, "Off", "Holes only as deep as the faces allow. Use this to add to a model whose parts were printed without collars"],
    ], { group: "main", when: (m) => m.tabs === "hidden", wide: true }),
    choice("plates", "Plates", "shape", [
      ["shape", "By shape", "Triangles, pentagons and so on have files of their own, so each can have its own filament"],
      ["together", "Together", "All the faces mixed, on as few plates as they take"],
    ], { group: "main" }),
    choice("clipSize", "Size", "auto", [
      ["auto", "Auto", "The largest connectors that stay clear of the openings"],
      ["small", "S"], ["medium", "M"], ["large", "L"],
    ], { group: "clips" }),
    range("clipWidthMm", "Width", MIN_TAB, 6, 0.5, "mm", 2.5, { group: "clips" }),
    choice("gripMm", "Grip", 0, [
      [0, "Off", "Smooth tabs"],
      [RIDGE_MM, "Ridge", `A ridge ${RIDGE_MM} mm high on each side of a tab presses on its slot`],
    ], { group: "clips" }),
    // Tenths of a millimetre, as the fit tile's slots are marked.
    choice("clearanceMm", "Fit", 0.2, FITS.map((mm) => [mm, String(Math.round(mm * 10)), `The slot marked ${Math.round(mm * 10)} on the fit tile; each step is 0.1 mm wider. Changes the faces only: connectors already printed still fit`]), { group: "clips" }),
    choice("tabPlayMm", "Play", TAB_PLAY, PLAYS.map(([name, mm]) => [mm, name, `Tabs ${mm === TAB_PLAY ? "the same size as" : `${Math.abs(mm - TAB_PLAY)} mm ${mm < TAB_PLAY ? "larger" : "smaller"} on every side than`} the fit tile's. Changes the connectors only: faces already printed still fit`]), { group: "clips" }),
    sprues({ group: "clips" }),
    bed({ group: "stock" }),
    LABELS,
  ],
  cut: [
    range("sheetMm", "Sheet", 0.5, 8, 0.5, "mm", 3, { group: "main" }),
    choice("join", "Join", "clips", [
      ["clips", "Clips", "A small clip in the plane square to each edge, through a slot in each panel; holds any angle"],
      ["ties", "Ties", "Pairs of holes along each edge for zip ties or wire"],
      ["fingers", "Fingers", "Finger joints: the two edges interlock, flush, glued; near-90° edges only, others get clips"],
    ], { group: "main" }),
    choice("edges", "Edges", "square", [
      ["square", "Square", "As cut: seams stay open on the outside"],
      ["sanded", "Sanded", "Panels are cut larger, to sand their edges to the angle that closes the seams"],
    ], { group: "main", when: (m) => m.join !== "fingers", wide: true }),
    choice("clipSize", "Size", "auto", [
      ["auto", "Auto", "The largest clip whose arms stay clear of the openings"],
      ["small", "S"], ["medium", "M"], ["large", "L"],
    ], { group: "clips", when: hasClips }),
    choice("clipsPerEdge", "Per edge", "auto", [
      ["auto", "Auto", "One, or two on edges of 70 mm and more"],
      [1, "1"], [2, "2"], [3, "3"],
    ], { group: "clips", when: spreads }),
    choice("clipPlace", "Place", "middle", [
      ["middle", "Middle", "Loose clips, spread along each edge"],
      ["intersections", "Intersections", "One 3D-printed connector where edges meet, with a tab for every panel there. Prints without supports, unless thin tabs lean far over"],
    ], { group: "clips", when: (m) => m.join === "clips" }),
    choice("clipsBy", "Made by", "cut", [
      ["cut", "Laser", "Cut from the sheet with the panels"],
      ["print", "Print", "3D-printed with chamfered edges, one STL per clip shape"],
    ], { group: "clips", when: spreads }),
    // A clip is never thinner than the sheet; a connector's tab may be.
    range("clipWidthMm", "Width", 1, 12, 0.5, "mm", 3, { group: "clips", when: printsClips, floor: (m) => (usesConnectors(m) ? MIN_TAB : m.sheetMm) }),
    // How far the teeth stand out, by the sheet they suit (GRIPS in cut.js).
    choice("gripMm", "Grip", 0, [
      [0, "Off", "Smooth tabs. Use this for acrylic (plexi): teeth can crack it"],
      ...GRIPS.map(([name, mm]) => [mm, name, `Teeth ${mm} mm high: the tab slides in and resists coming out`]),
    ], { group: "clips", when: hasClips }),
    sprues({ group: "clips", when: printsClips }),
    range("kerfMm", "Kerf", 0, 0.4, 0.01, "mm", 0, { group: "advanced" }),
    // Square slots grip their offcuts, and sharp corners tear.
    range("cornerMm", "Ease corners", 0, 2, 0.1, "mm", 0.5, { group: "advanced" }),
    // Tenths of a millimetre, as the fit strip's slots are labelled.
    choice("clearanceMm", "Fit", 0.1, [
      [-0.2, "−2", "The slot marked −2 on the fit strip"],
      [-0.1, "−1", "The slot marked −1 on the fit strip"],
      [0, "0", "The slot marked 0 on the fit strip"],
      [0.1, "+1", "The slot marked +1 on the fit strip"],
      [0.2, "+2", "The slot marked +2 on the fit strip"],
    ], { group: "advanced" }),
    bed({ group: "advanced", when: printsClips }),
    ...stock("falcon-a1"),
  ],
  fold: [
    choice("join", "Join", "tape", [
      ["tape", "Tape", "Plain open edges; tape them inside"],
      ["flaps", "Flaps", "Glue flaps on one side of each open edge"],
      ["sew", "Sew", "Seams: an allowance on both pieces, sewn face to face from the inside. Leave the last seam open to turn it right side out"],
    ], { group: "main" }),
    range("seamMm", "Allowance", 3, 15, 0.5, "mm", 6, { group: "main", when: sews }),
    choice("sewHoles", "Holes", false, [
      [false, "Off", "Dashed stitch line, for a needle through felt or cloth"],
      [true, "On", "Holes along the stitch line, for leather or thick felt"],
    ], { group: "main", when: sews }),
    choice("foldStyle", "Fold lines", "score", [
      ["score", "Score", "Low-power lines, valley and mountain on their own layers"],
      ["perforate", "Perforate", "Dashed through-cuts; folds easily, weaker"],
      ["mark", "Mark", "Engraved only; fold by hand"],
    ], { group: "main", when: (m) => !sews(m) }),
    ...stock("a4"),
    // The face the first net centres on; -1 takes the face the shape rests on.
    { key: "rootFace", kind: "face", label: "Net centre", default: -1 },
  ],
});

/** Processes with settings of their own. */
const SETTLED = PROCESSES.filter((p) => JOB_DEFS[p].length);

/** Does def accept value v? */
export function validSetting(def, v) {
  switch (def.kind) {
    case "range": return typeof v === "number" && v >= def.min && v <= def.max;
    case "choice": return def.options.some(([value]) => value === v);
    case "board": return typeof v === "string" && (v === "custom" || Object.hasOwn(BOARD_PROFILES, v));
    case "bed": return typeof v === "string" && Object.hasOwn(PRINT_BEDS, v);
    case "face": return Number.isInteger(v) && v >= -1;
    case "size": return [v?.w, v?.h].every((n) => typeof n === "number" && n >= BOARD_MIN && n <= BOARD_MAX);
    default: return false;
  }
}

/**
 * Cut settings from an older version, in today's terms. Up to 0.17 a clip
 * could sit by the corners without joining its neighbours (Place: Corners,
 * Weld off). Printed ones become intersections; laser-cut ones stay
 * laser-cut, two to an edge.
 *
 * Settings saved for later leave out what's at its default, so this has to
 * see them before any others are mixed in: without a Made by they were
 * laser-cut, whatever the browser last used.
 * @param {object} [cut]
 */
export function upgradeCut(cut) {
  if (cut?.clipPlace !== "corners") return cut;
  return { ...cut, ...(cut.clipsBy === "print" ? { clipPlace: "intersections" } : { clipPlace: "middle", clipsPerEdge: 2 }) };
}

/**
 * Panels settings from before 0.22, which had no raised holes: a design saved
 * then has every other setting written out, and new parts for it have to go
 * with the ones already printed.
 * @param {object} [panels]
 */
function upgradePanels(panels) {
  if (!panels || typeof panels !== "object" || "raisedHoles" in panels) return panels;
  return JOB_DEFS.panels.every(({ key }) => key === "raisedHoles" || key in panels) ? { ...panels, raisedHoles: false } : panels;
}

/** What an older version's settings of a process are today. */
const UPGRADES = { cut: upgradeCut, panels: upgradePanels };

/**
 * A complete job from anything: missing or invalid settings take their
 * defaults, so an old or hand-edited file still opens.
 * @param {object} [raw]
 */
export function normalizeJob(raw) {
  const job = { process: PROCESSES.includes(raw?.process) ? raw.process : "print" };
  for (const process of SETTLED) {
    const from = (UPGRADES[process] ? UPGRADES[process](raw?.[process]) : raw?.[process]) ?? {};
    job[process] = Object.fromEntries(
      JOB_DEFS[process].map((def) => [def.key, validSetting(def, from[def.key]) ? structuredClone(from[def.key]) : structuredClone(def.default)]),
    );
  }
  return job;
}

/**
 * A project's job over the settings in use here. The file decides its own
 * process and whatever it sets of the others; the rest stay as they are.
 * @param {object} [job]  as saved; none means Print, as in a file without one
 * @param {object} own  a complete job
 */
export function mergeJob(job, own) {
  const { process } = normalizeJob(job), theirs = { ...job, cut: upgradeCut(job?.cut) };
  const merged = { ...theirs, process };
  for (const p of PROCESSES) if (p !== process && own[p]) merged[p] = { ...own[p], ...theirs[p] };
  // A net centre belongs to the design that picked it: only the file's own.
  if (merged.fold) merged.fold = { ...merged.fold, rootFace: job?.fold?.rootFace ?? -1 };
  return normalizeJob(merged);
}

/**
 * Canonical JSON form. The process in use is written out in full, as state
 * is, so a later change of default can't change an existing design; the
 * others keep only what differs from their defaults.
 * @param {object} job
 */
export function serializeJob(job) {
  const n = normalizeJob(job);
  const out = { process: n.process };
  for (const process of SETTLED) {
    const kept = JOB_DEFS[process].filter((def) => process === n.process || JSON.stringify(n[process][def.key]) !== JSON.stringify(def.default));
    if (kept.length) out[process] = Object.fromEntries(kept.map((def) => [def.key, n[process][def.key]]));
  }
  return out;
}

/** The settings of the job's own process; null for print. */
export const settingsOf = (job) => job[job.process] ?? null;

/** Does this setting apply, given the process's other settings? */
export const settingApplies = (def, settings) => !def.when || def.when(settings);

/** The board of a process's settings, or the bed where all of it is printed, as { label, w, h }. */
export function boardOf(settings) {
  if (!settings.board) return PRINT_BEDS[settings.printBed];
  if (settings.board !== "custom") return BOARD_PROFILES[settings.board];
  const { w, h } = settings.boardSize;
  return { label: `${w} × ${h} mm`, w, h };
}
