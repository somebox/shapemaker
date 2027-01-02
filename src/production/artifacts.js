/**
 * Every file a production makes, as one list: what it is, how to name it and
 * how to get its bytes. The Export dialog shows this list and the CLI writes
 * it, so the two can't drift apart.
 */

import { writeBinaryStl } from "../export/stl.js";
import { exportSvg } from "../export/svg.js";
import { halfExportMatrices } from "../split.js";
import { apply } from "../sheet/geom2.js";
import { boardSvg, LAYERS } from "../sheet/svg.js";
import { plateMesh, PRINT_BEDS, CONNECTORS } from "../sheet/printclips.js";
import { foldTestStrip, FOLD_STRIP_MM } from "../sheet/fold.js";
import { GRIPS } from "../sheet/cut.js";
import { PLAYS } from "../sheet/printpanels.js";
import { packParts } from "../sheet/layout.js";
import { BASES } from "../bases.js";
import { serializeProjectV1 } from "../project-format.js";
import { VERSION } from "../version.js";
import { serializeJob } from "./job.js";
import { designStem } from "./names.js";
import { fmt, plural, sandAngle, summarize } from "./summary.js";

export { designStem };

/** What lies on a plate, its sprue last. */
const onPlate = (plate) => (plate.sprue ? [...plate.items, plate.sprue] : plate.items);
/** Does this plate wait for something to be made solid: its sprue, a connector, or a handle with a connector's tab? */
const waits = (plate) => (plate.sprue ? !plate.mesh : plate.items.some(({ part }) => (part.solids || part.body || part.kind === "connector") && !part.mesh));

/** What each cut-file layer does, in words. */
export const LAYER_NAMES = Object.freeze({ cut: "cut", mark: "engrave", valley: "valley fold", mountain: "mountain fold", score: "score" });

/** The list's groups: what to try first, on scraps, then the model itself. */
const TESTS = Object.freeze({ panels: "Fit test", cut: "Fit test", fold: "Score test" });
const MODEL = "Model files";

/** Thumbnail colours: a board's stock by process, then print beds. */
export const SHEET_FILL = Object.freeze({ cut: "#d8b98c", fold: "#f3f0e8", plate: "#2b2b31" });
export const PLATE_CLIP = "#e08040";
/** Printed panels, by which set of plates they're on: a tint each, as they can have a filament each. */
const PANEL_TINTS = ["#ece6d6", "#68aca4", "#8692ce", "#dab654"];
export const panelTint = (group) => PANEL_TINTS[group % PANEL_TINTS.length];
const CUT_STROKE = "#c0392b";

/**
 * The flat layouts of a production: each laser board, then each print
 * plate. The Flat view draws these and the sheet files come from them.
 * @param {ReturnType<import('./index.js').produce>} prod
 */
export function sheetViews(prod) {
  if (!prod.sheet) return [];
  const boards = prod.sheet.boards.map((b, i) => ({ kind: "board", id: `board${i + 1}`, label: `Board ${i + 1}`, items: b.items, size: prod.board }));
  const bed = PRINT_BEDS[prod.job[prod.process].printBed] ?? null, allPrinted = prod.process === "panels";
  const count = new Map();
  for (const p of prod.sheet.plates) count.set(p.letter, (count.get(p.letter) ?? 0) + 1);
  const seen = new Map();
  const plates = prod.sheet.plates.map((plate) => {
    const k = (seen.get(plate.letter) ?? 0) + 1;
    seen.set(plate.letter, k);
    const joined = plate.letter === CONNECTORS;
    const nth = count.get(plate.letter) > 1 ? k : "";
    const what = joined || plate.panels ? plate.letter : `clips${plate.letter}`;
    // Where everything is printed, a tab says what's on it.
    const label = allPrinted ? `${joined || plate.panels ? plate.letter[0].toUpperCase() + plate.letter.slice(1) : `Clips ${plate.letter}`}${nth && ` ${nth}`}` : `Print ${joined ? CONNECTORS : plate.letter}${nth && `-${nth}`}`;
    return { kind: "plate", plate, id: `${what}${k > 1 ? `-${k}` : ""}`, label, items: onPlate(plate), size: bed };
  });
  const tests = (prod.sheet.tests ?? []).map((plate) => ({ kind: "test", plate, id: plate.id, label: plate.label, items: plate.items, size: bed }));
  const { gripTest } = prod.sheet;
  const grip = gripTest ? [{ kind: "grip", plate: gripTest, id: "grip-test", label: "Print grip test", items: onPlate(gripTest), size: bed }] : [];
  return [...boards, ...grip, ...tests, ...plates];
}

/** A small SVG of parts on a board or bed, for the export list. */
function thumbSvg(items, size, fill, stroke, solid = false) {
  const d = items
    .map(({ part, tf }) => part.paths
      .filter((p) => p.layer === "cut")
      .map((p) => `M${p.pts.map((q) => apply(tf, q)).map(([x, y]) => `${fmt(x, 1)},${fmt(size.h - y, 1)}`).join("L")}${p.closed ? "Z" : ""}`)
      .join(""))
    .join("");
  const look = solid ? `fill="${stroke}" stroke="none"` : `fill="none" stroke="${stroke}" stroke-width="${fmt(Math.max(size.w, size.h) / 160, 2)}"`;
  return `<svg viewBox="0 0 ${fmt(size.w)} ${fmt(size.h)}" xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="${fill}"/><path d="${d}" fill-rule="evenodd" ${look}/></svg>`;
}

const isCoupon = (it) => it.part.kind === "coupon";

/** The design itself, to open again. The app's row saves the open project under this name. */
const projectFile = (prod, stem, name) => ({
  id: "project", group: MODEL, name: `${stem}.shapemaker.json`, mime: "application/json", detail: "The design and its settings, to open in Shapemaker",
  bytes: () => serializeProjectV1({ name: name || designStem(prod.state), state: prod.state, production: serializeJob(prod.job) }),
});

function sheetArtifacts(prod, stem0, name0) {
  const m = prod.job[prod.process], cutting = prod.process === "cut";
  const stem = `${stem0}_${prod.process}_${m.join}${cutting ? `_${fmt(m.sheetMm)}mm` : ""}`;
  const views = sheetViews(prod);
  const boards = views.filter((v) => v.kind === "board");
  const size = prod.board;
  const tests = TESTS[prod.process];
  const fill = SHEET_FILL[prod.process];
  const file = (group, id, name, items, detail, sheet = size) => ({
    id, group, name: `${name}.svg`, mime: "image/svg+xml", detail,
    thumb: () => thumbSvg(items, sheet, fill, CUT_STROKE),
    bytes: () => boardSvg({ items }, sheet, { title: name }),
    preview: () => boardSvg({ items }, sheet, { title: name, preview: true }),
  });
  // The fit strip keeps its place in the layout but is its own file, cut
  // first; the model files leave its spot empty, so the sheet needn't move.
  const strip = boards.flatMap((b) => b.items).filter(isCoupon);
  const files = strip.length ? [file(tests, "fit-strip", `${stem}_fit-strip`, strip, `Cut this first · ${prod.sheet.plates.length ? "slots for a printed tab" : "slots and a key"}, on ${fmt(size.w)} × ${fmt(size.h)} mm`)] : [];
  // Scoring power varies by machine and stock, so Score gets a test strip.
  if (!cutting && m.foldStyle === "score" && m.join !== "sew") {
    const pack = (sheet) => packParts([foldTestStrip()], sheet, { marginMm: m.marginMm, gapMm: m.gapMm });
    // It goes on a scrap, so a board too small for it doesn't bound it.
    const scrap = pack(size).oversize.length
      ? { w: Math.max(size.w, FOLD_STRIP_MM.w + 2 * m.marginMm), h: Math.max(size.h, FOLD_STRIP_MM.h + 2 * m.marginMm) }
      : size;
    files.push(file(tests, "fold-strip", `${stem}_fold-strip`, pack(scrap).boards[0].items, "Cut this first, on a scrap, to tune the score power", scrap));
  }
  const bed = cutting ? PRINT_BEDS[m.printBed] : null;
  const grip = views.find((v) => v.kind === "grip");
  if (grip && !waits(grip.plate)) {
    const name = `${stem}_grip-test`;
    files.push({
      id: grip.id, group: tests, name: `${name}.stl`, mime: "model/stl",
      detail: `Print this first · notches: ${GRIPS.map(([g], i) => `${i + 1} ${g}`).join(", ")} · ${bed.label}`,
      thumb: () => thumbSvg(grip.items, bed, SHEET_FILL.plate, PLATE_CLIP, true),
      bytes: () => writeBinaryStl(plateMesh(grip.plate, prod.sheet.dims.t), { header: name }),
    });
  }
  boards.forEach((view, i) => {
    const items = view.items.filter((it) => !isCoupon(it));
    if (!items.length) return;
    const name = boards.length > 1 ? `${stem}_board${i + 1}` : stem;
    const used = new Set(items.flatMap((it) => it.part.paths.map((p) => p.layer)));
    const layers = Object.keys(LAYERS).filter((k) => used.has(k)).reverse().map((k) => LAYER_NAMES[k]);
    files.push(file(MODEL, view.id, name, items, `${plural(items.length, "part")} on ${fmt(size.w)} × ${fmt(size.h)} mm · ${layers.join(", ")}`));
  });
  // One STL per print plate: …_clipsA.stl, …_clipsA-2.stl, …_connectors.stl.
  // The hyphen numbers a plate; a clip class may end in a digit of its own.
  for (const view of views.filter((v) => v.kind === "plate")) {
    const { plate } = view;
    if (waits(plate)) continue;
    const name = `${stem}_${view.id}`;
    const n = plate.items.length;
    const letters = [...new Set(plate.items.map((it) => it.part.name.replace(/^connector /, "")))];
    files.push({
      id: view.id, group: MODEL, name: `${name}.stl`, mime: "model/stl",
      detail: plate.letter === CONNECTORS
        ? `${plural(n, "connector")}${letters.length <= 6 ? ` (${letters.join(", ")})` : ""}, base down, ${prod.sheet.connectorKinds.some((k) => k.hangs) ? "supports under steep tabs" : "no supports"}${plate.sprue ? ", on a sprue" : ""} · ${bed.label}`
        : `${plural(n, "clip")} ${plate.letter}, flat, ${fmt(plate.items[0].part.thick ?? prod.sheet.dims.t)} mm thick${plate.sprue ? ", on a sprue" : ""} · ${bed.label}`,
      thumb: () => thumbSvg(view.items, bed, SHEET_FILL.plate, PLATE_CLIP, true),
      bytes: () => writeBinaryStl(plateMesh(plate, prod.sheet.dims.t), { header: name }),
    });
  }
  return withPapers(files, prod, stem, name0);
}

/** Files, with the project and what to do with them at the end. */
function withPapers(files, prod, stem, name0) {
  files.push(projectFile(prod, stem, name0));
  // Print files still being made would be missing from it, and follow shortly.
  if (exportNotes(prod).length && !prod.connectors?.pending) {
    const listed = [...files];
    files.push({
      id: "instructions", group: MODEL, name: `${stem}_instructions.md`, mime: "text/markdown", detail: "What to do with these files, step by step",
      bytes: () => instructions(prod, listed),
    });
  }
  return files;
}

/** What one plate of a Panels job holds, in words. */
function plateDetail(plate, prod, bed) {
  const n = plate.items.length, tail = `${plate.sprue ? ", on a sprue" : ""} · ${bed.label}`;
  if (plate.panels) return `${plural(n, plate.letter.replace(/s$/, ""))}, outside down, no supports${tail}`;
  if (plate.letter !== CONNECTORS) return `${plural(n, "clip")} ${plate.letter}, flat, ${fmt(plate.items[0].part.thick)} mm thick${tail}`;
  const letters = [...new Set(plate.items.map((it) => it.part.name.replace(/^connector /, "")))];
  return `${plural(n, "connector")}${letters.length > 1 && letters.length <= 6 ? ` (${letters.join(", ")})` : ""}, base down, ${prod.sheet.connectorKinds.some((k) => k.hangs) ? "supports under steep tabs" : "no supports"}${tail}`;
}

const TEST_DETAIL = Object.freeze({
  "fit-tile": "Print this first · slots marked 0 to 4, and two tabs to try in them",
  "corner-test": "Then this · one connector and the panels round it, trimmed",
});

/** What Play is called where it stands. */
const playOf = ({ tabPlayMm }) => PLAYS.find(([, mm]) => mm === tabPlayMm)[0];

function panelArtifacts(prod, stem0, name0) {
  const m = prod.job.panels, stem = `${stem0}_panels_${fmt(m.sheetMm)}mm`, bed = PRINT_BEDS[m.printBed];
  // Parts with raised holes and parts without don't go together.
  const raised = prod.sheet.stats.raisedMm ? "_raised" : "";
  const play = playOf(m), at = play === "Normal" ? "" : `_${play.toLowerCase()}`;
  const files = sheetViews(prod).filter(({ plate }) => !waits(plate)).map((view) => {
    const test = view.kind === "test", corner = view.plate.test === "corner-test";
    // Faces depend on Fit, and one model can have some at each of two.
    // Connectors and loose clips depend on Play, and the corner test on both.
    const name = `${stem}${raised}_${view.id}${view.plate.panels || corner ? `_fit${Math.round(m.clearanceMm * 10)}` : ""}${corner || !(test || view.plate.panels) ? at : ""}`;
    return {
      id: view.id, group: test ? TESTS.panels : MODEL, name: `${name}.stl`, mime: "model/stl",
      detail: test ? `${TEST_DETAIL[view.plate.test]} · ${bed.label}` : plateDetail(view.plate, prod, bed),
      thumb: () => thumbSvg(view.items, bed, SHEET_FILL.plate, view.plate.panels ? panelTint(view.plate.group) : PLATE_CLIP, true),
      bytes: () => writeBinaryStl(plateMesh(view.plate, prod.sheet.dims.t), { header: name }),
    };
  });
  return withPapers(files, prod, stem, name0);
}

function printArtifacts(prod, stem, { split, camera, name: name0 }) {
  const { mesh, orientation } = prod.compiled;
  const stl = (id, name, source, matrix, detail) => ({
    id, group: MODEL, name: `${name}.stl`, mime: "model/stl", detail,
    bytes: () => writeBinaryStl(source, { header: `shapemaker_${name}`, matrix }),
  });
  const matrices = split && halfExportMatrices(split.planeZ);
  return [
    ...(split
      ? [
          stl("half-a", `${stem}_half-a`, split.a, matrices.matrixA, "First half of the split shell"),
          stl("half-b", `${stem}_half-b`, split.b, matrices.matrixB, "Second half of the split shell"),
        ]
      : [stl("shell", stem, mesh, orientation.matrix, "The shell as shown")]),
    {
      id: "drawing", group: MODEL, name: `${stem}.svg`, mime: "image/svg+xml", detail: "Line drawing of the model from the current view",
      bytes: () => exportSvg({ mesh, orientation, camera, label: stem }),
    },
    projectFile(prod, stem, name0),
  ];
}

/**
 * @param {ReturnType<import('./index.js').produce>} prod
 * @param {{ split?: { a: object, b: object, planeZ: number } | null, camera?: object | null, name?: string | null }} [opts]
 *   print only: a chosen split, and the view for the drawing. The name goes
 *   in the project file
 * @returns {{ id: string, group: string, name: string, mime: string, detail: string, thumb?: () => string, preview?: () => string, bytes: () => string | ArrayBuffer }[]}
 */
export function listArtifacts(prod, { split = null, camera = null, name = null } = {}) {
  if (!prod.ok) return [];
  const stem = designStem(prod.state);
  if (prod.process === "print") return printArtifacts(prod, stem, { split, camera, name });
  return (prod.process === "panels" ? panelArtifacts : sheetArtifacts)(prod, stem, name);
}

/**
 * The files of one production and cut, so a later change can't mix a batch.
 * Each one's `atDownload()` takes the view then, which is what the drawing shows.
 * @param {ReturnType<import('./index.js').produce>} prod
 * @param {{ split?: { a: object, b: object, planeZ: number } | null, view?: () => object | null }} [opts]
 */
export function pinnedArtifacts(prod, { split = null, view = () => null } = {}) {
  const list = (camera) => listArtifacts(prod, { split, camera });
  return list(null).map((f) => ({ ...f, atDownload: () => list(view()).find((x) => x.id === f.id) }));
}

const PUT_TOGETHER = "Put each connector on with the first panel that reaches it, from the inside. Once two of its panels are in place it can't go in any more. Then push every further panel straight onto its tabs.";

/** How to take printed parts off their sprues, if they're on any. */
function sprueNotes({ sheet: { plates } }, what) {
  if (!plates.some((p) => p.sprue)) return [];
  const posts = plates.some((p) => p.sprue?.posts);
  return [`Leave the ${what} on their sprues until you need them, then snip or twist each off at the points and trim what stays behind.${posts ? " Trim the posts' points off the tabs especially: a tab with a burr won't go into its slot." : ""}`];
}

/** Which edges the loose clips go on, where there's more than one kind to tell apart. */
function clipEdges({ sheet: { parts } }) {
  const on = new Map();
  for (const p of parts) if (p.kind === "clip") on.set(p.name.replace(/^clip /, ""), (on.get(p.name.replace(/^clip /, "")) ?? new Set()).add(p.joint));
  return on.size > 1 ? ` ${[...on].map(([kind, edges]) => `${kind}: ${edges.size > 1 ? "edges" : "edge"} ${[...edges].sort((a, b) => a - b).join(", ")}`).join("; ")}.` : "";
}

const ALONE = "and print the connector again by itself: the panels still fit it";
const PANELS = "and print the test's panels again: they still go on the same connector";
/** What to change after the corner test, by what Play is: Play first, as it spares the panels, then Fit, which spares the connector. */
const PLAY_ADVICE = Object.freeze({
  Tightest: `If they need force, set Play, beside Fit, back to Tighter ${ALONE}. If they sit loosely, take the next Fit down ${PANELS}.`,
  Tighter: `If they need force, set Play, beside Fit, back to Normal ${ALONE}. If they sit loosely, set it to Tightest in the same way.`,
  Normal: `If they need force, set Play, beside Fit, to Looser ${ALONE}. If they sit loosely, set it to Tighter, then Tightest, in the same way.`,
  Looser: `If they still need force, take the next Fit up ${PANELS}. If they sit loosely, set Play, beside Fit, back to Normal ${ALONE}.`,
});

/** The same for Panels. */
function panelNotes(prod) {
  const m = prod.job.panels, { stats, connectorKinds, plates, tests } = prod.sheet;
  const corner = tests.some((x) => x.id === "corner-test"), hangs = connectorKinds.some((k) => k.hangs);
  const play = playOf(m);
  const notes = [`Print the fit tile and its two tabs on the printer you'll use for the faces, in the same filament: the slot that fits differs from one to another. They are separate parts in one file: if the connectors will be made on another printer or in another filament, split them in the slicer and print the tabs as the connectors will be. Try the tab with one notch in the row marked with one line, and the one with two, which has a ridge, in the row marked with two. Set Fit, under Connectors, to the slot that takes a tab snugly by hand; the connectors' own tabs are ${play === "Normal" ? "the same size" : `${play === "Tightest" ? "two steps tighter" : `a step ${play.toLowerCase()}`} while Play is ${play}`}. If the ridged one holds better, set Grip to Ridge and Fit to its slot, which may be a wider one.`];
  if (corner) notes.push(`Then print the corner test, which uses that Fit, and push its panels onto the connector. They should go home by hand, the seams close on the outside but for a fine groove, and the ends of the pieces line up. ${PLAY_ADVICE[play]} If the panels' edges meet before they're home, or seams stay open, look for a squashed first layer or blobs along the edges, or a tab that doesn't go all the way in: Fit doesn't move the edges.`);
  if (stats.raisedMm) notes.push("The holes have collars round them on the inside, and the connectors' tabs are longer to match. Only files with \"raised\" in their names go together: parts made with Raised holes off, or in a version without it, don't fit these. To add to a model printed like that, turn Raised holes off.");
  notes.push("Faces from two printers or filaments go in one model: make each lot at the Fit its own tile gives, which is in the names of the faces' files. The connectors are the same at every Fit, so if only one lot is loose or tight, change its Fit and leave Play. The names of the connectors' files, and the corner test's, say what Play is when it isn't Normal.");
  notes.push(`Panels print as they lie, outside down, without supports or a brim: a brim leaves a burr on the edges that close the seams. ${m.plates === "shape" && new Set(plates.filter((p) => p.panels).map((p) => p.letter)).size > 1 ? "Each shape of face has its own files, so give each the filament you like. " : ""}The bed's surface is the finish you'll see.`);
  if (stats.connectors) {
    const letters = connectorKinds.length > 1 && m.labels, dots = connectorKinds.some((k) => !k.even) && m.labels && !stats.alike;
    notes.push(`Connectors print standing on their flat side${hangs ? "" : ", without supports"}. ${letters ? "The letter there matches the ones by the slots" : connectorKinds.length > 1 ? "The letter there tells the kinds apart; turn Labels on to mark the slots to match" : `They are all the same${stats.alike && !connectorKinds[0].even ? "; the narrower tabs go in the panels with the sharper corners" : ""}`}${dots ? "; a dot marks the tab for the slot whose letter has one" : ""}.`);
  }
  notes.push(...sprueNotes(prod, "connectors"));
  notes.push(stats.alike
    ? "Any panel goes in any place for its shape, so none is numbered."
    : m.labels ? "The number by an edge matches the same number on the next panel." : "Turn Labels on to number the edges that go together.");
  if (stats.connectors) {
    notes.push(`${PUT_TOGETHER}${m.tabs === "hidden" ? " Hidden tabs are hard to get out again, so try each part dry before pushing it home. A drop of glue in the slot holds a loose one." : ""}`);
  }
  if (Object.keys(stats.clips).length) notes.push(`A loose clip goes on the same way: into the slot in the first of its two panels, then push the second onto it.${m.labels ? clipEdges(prod) : ""}`);
  if (stats.glued) notes.push(`${plural(stats.glued, "edge")} ${stats.glued === 1 ? "has" : "have"} nothing to join them: glue those as you go.`);
  return notes;
}

/** What to do with the files, in order: the instructions file and the CLI's report. */
export function exportNotes(prod) {
  if (!prod.ok) return [];
  if (prod.process === "panels") return panelNotes(prod);
  const notes = [];
  if (prod.process === "cut") {
    const gauge = prod.sheet.stats.connectors ? "a connector's tab" : prod.sheet.plates.length ? "a printed clip's tab" : "the key";
    notes.push(`Cut the fit strip first and push ${gauge} into its slots; set Fit under Advanced to the slot that takes it snugly. Rub the char off the slots first: it wears away and leaves them loose.`);
    if (prod.sheet.dims.grip > 0 && (prod.sheet.stats.connectors || Object.keys(prod.sheet.stats.clips).length)) {
      const from = prod.sheet.gripTest ? "on the grip test print" : "cut beside the strip";
      notes.push(`Then try the notched handles ${from} in fresh slots of that width (${GRIPS.map(([g], i) => `${i + 1} notch${i ? "es" : ""} ${g}`).join(", ")}), and set Grip to the highest that still goes in by hand. A panel pushes onto all its tabs at once, so go lower if in doubt.`);
      notes.push("Teeth mark the slots when a tab is pulled out: check the order of assembly before pushing them home.");
    }
  }
  const sanding = prod.process === "cut" && prod.sheet.stats.sanding;
  if (sanding && sanding.on && sanding.angles.length) {
    notes.push(`Sand the panels' edges ${sandAngle(sanding)} from square${sanding.marked && prod.job.cut.labels ? ", each to the angle engraved beside it" : ""}: take the inside back until the slope just reaches the outside face, and no further. The engraved side is the inside. Try two scraps first, and check that they close.`);
    // One of an edge's two panels carries the angle where the other has no room.
    if (sanding.marked && prod.job.cut.labels) {
      notes.push("The number in a box is the edge's: it matches the same number on the next panel. The one with a ° is the angle. An edge with only a number, boxed or not where there's little room, takes the angle beside the same number on the other panel. If neither has one, leave that edge square.");
    }
  }
  if (prod.process === "cut" && prod.sheet.stats.connectors) {
    notes.push(`Connectors print standing on their flat side${prod.sheet.connectorKinds.some((k) => k.hangs) ? "" : ", without supports"}. ${prod.job.cut.labels ? `The letter there matches the ones by the slots${prod.sheet.connectorKinds.some((k) => !k.even) ? "; a dot marks the tab for the slot whose letter has one" : ""}.` : "The letter there tells the kinds apart; turn Labels on to mark the slots to match."} PETG bends further than PLA before it breaks.`);
    notes.push(PUT_TOGETHER);
  }
  if (prod.process === "cut") notes.push(...sprueNotes(prod, "printed parts"));
  if (prod.process === "fold" && prod.job.fold.foldStyle === "score" && prod.job.fold.join !== "sew") {
    notes.push("Cut the fold strip on a scrap first: V and M should fold cleanly without cutting through; P is a perforated line for comparison.");
  }
  if (prod.process === "fold" && prod.job.fold.join === "sew") {
    notes.push("Sew each seam face to face from the inside, leaving the last one or two open. Turn it right side out, then close the gap with a ladder stitch.");
  }
  return notes;
}

/** The instructions that come with the files, as Markdown. */
function instructions(prod, files) {
  const { base, circumdiameterMm } = prod.state;
  const list = (items) => items.map((x) => `- ${x}`).join("\n");
  const project = files.find((f) => f.id === "project").name;
  const groups = [...new Set(files.map((f) => f.group))];
  return `${[
    `# ${BASES[base].label}, ${fmt(circumdiameterMm)} mm`,
    `\`\`\`text\n${summarize(prod).join("\n")}\n\`\`\``,
    ...(prod.warnings.length ? ["## Warnings", list(prod.warnings)] : []),
    "## Steps",
    exportNotes(prod).map((n, i) => `${i + 1}. ${n}`).join("\n"),
    `To change a setting, open \`${project}\` in Shapemaker, set it in the Build tab and download the model files again.`,
    "## Files",
    ...groups.flatMap((g) => [`### ${g}`, list(files.filter((f) => f.group === g).map((f) => `\`${f.name}\`: ${f.detail}`))]),
    `Made with Shapemaker ${VERSION}.`,
  ].join("\n\n")}\n`;
}
