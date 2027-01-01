/**
 * Sheet engine behind the Cut and Fold processes. Callers go through
 * src/production/, which turns a job into these options.
 *
 *   skeleton (mm) → panels + joints → parts (cut | fold) → boards → SVG
 *                                       └ printed clips and panels → plates → STL
 */

import { extractPanels } from "./panels.js";
import { buildCut, fitCoupon, gripGauges, connectorGauges, toothProfile, END_PLAY } from "./cut.js";
import { buildFold } from "./fold.js";
import { packParts, BOARD_PROFILES } from "./layout.js";
import { boardSvg, LAYERS } from "./svg.js";
import { clipPlates, panelPlates, onBed, bedWarning, looseParts, looseWarning, PRINT_BEDS } from "./printclips.js";

import { cornerPanels, fitTile } from "./printpanels.js";

export { BOARD_PROFILES, PRINT_BEDS, LAYERS, boardSvg };

/**
 * @param {{ positions: Float64Array, faces: number[][] }} skeleton  in mm
 * @param {{
 *   mode: 'cut'|'fold',
 *   board: { w: number, h: number },
 *   coupon?: boolean,
 *   printBed?: { w: number, h: number },  for printed clips (clipsBy: 'print') and panels
 *   plates?: 'shape'|'together',  printed panels: a plate for each number of sides, or mixed
 *   marginMm?: number, gapMm?: number,
 * } & object} opts  plus the mode's own options (see buildCut / buildFold)
 */
export function buildSheet(skeleton, opts) {
  const extracted = extractPanels(skeleton);
  const res = opts.mode === "cut" ? buildCut(extracted, opts) : buildFold(extracted, opts);
  if (opts.panelsBy === "print") return printedSheet(extracted, res, opts);
  // Printed clips are tried in the strip themselves, so it takes their tabs.
  const onPlates = res.parts.some((p) => p.print);
  const tabbed = onPlates ? { slotMm: res.dims.tw, slotLongMm: res.dims.w + END_PLAY, key: false, tab: res.dims.tab } : {};
  // Teeth can't be judged from numbers, so a clip with Grip brings gauges of
  // every tooth height, made the way the clips are.
  const gauges = opts.coupon && res.dims.grip > 0 && res.parts.some((p) => p.kind === "clip" || p.kind === "connector")
    ? (res.dims.tab ? connectorGauges(res.dims) : gripGauges(res.dims, { printed: onPlates, kerfMm: opts.kerfMm })) : null;
  if (gauges) Object.assign(tabbed, { slotLongMm: res.dims.w + END_PLAY, gauges: onPlates ? [] : gauges });
  const parts = [...res.parts, ...(opts.mode === "cut" && opts.coupon ? [fitCoupon({ ...opts, slotCornerMm: res.dims.slotCorner, ...tabbed })] : [])];
  // Printed clips go to print plates instead of the boards.
  const printed = parts.filter((p) => p.print);
  const { boards, oversize } = packParts(parts.filter((p) => !p.print), opts.board, { marginMm: opts.marginMm, gapMm: opts.gapMm });
  const plates = printed.length ? clipPlates(printed, opts.printBed ?? PRINT_BEDS["prusa-core-one"], opts.sprues) : [];
  const gripTest = gauges && onPlates ? onBed(gauges, opts.printBed ?? PRINT_BEDS["prusa-core-one"], opts.sprues)[0] : null;
  const warnings = [...res.warnings];
  if (oversize.length) warnings.push(`${oversize.length} parts are larger than the board (${oversize.slice(0, 3).join(", ")}…)`);
  const loose = looseParts([...plates, ...(gripTest ? [gripTest] : [])]);
  warnings.push(...[bedWarning(plates), looseWarning(loose)].filter(Boolean));
  return {
    mode: opts.mode,
    extracted,
    parts,
    boards,
    plates,
    gripTest,
    joins: res.joins,
    connectorKinds: res.connectorKinds ?? [],
    dims: res.dims,
    warnings,
    filledFaces: res.filledFaces ?? [],
    stats: { ...res.stats, boards: boards.length, plates: plates.length, looseParts: loose },
  };
}

/** The same where the panels are printed: everything goes on plates, and what to try first with it. */
function printedSheet(extracted, res, opts) {
  const bed = opts.printBed ?? PRINT_BEDS["prusa-core-one"], { parts, dims, connectorKinds } = res;
  const panels = parts.filter((p) => p.kind === "panel");
  const plates = [
    ...panelPlates(panels, (p) => extracted.panels[p.panel].outline.length, bed, opts.plates === "together"),
    ...clipPlates(parts.filter((p) => p.kind !== "panel"), bed, opts.sprues),
  ];
  const tests = [];
  // On as many beds as it takes, a file each, so no part is ever left out.
  const toTry = (test, label, parts, more) => onBed(parts, bed).forEach((plate, i, all) =>
    tests.push({ id: i ? `${test}-${i + 1}` : test, test, label: all.length > 1 ? `${label} ${i + 1}` : label, ...more, ...plate }));
  if (opts.coupon) {
    toTry("fit-tile", "Fit tile", fitTile(dims, (long, grip) => toothProfile(long, grip, dims.teeth)));
    // The corner most of the design's are like.
    const kind = connectorKinds.reduce((best, k) => (best && best.uses.length >= k.uses.length ? best : k), null);
    if (kind) {
      const { con } = kind.uses[0], round = cornerPanels(con, (id) => panels.find((p) => p.panel === id));
      const connector = parts.find((p) => p.kind === "connector" && p.vertex === con.vertex);
      // By itself, whatever Sprues says: it's to be tried straight away.
      toTry("corner-test", "Corner test", [connector, ...round], { vertex: con.vertex });
    }
  }
  const loose = looseParts(plates);
  return {
    mode: opts.mode, extracted, parts, boards: [], plates, gripTest: null, tests,
    joins: res.joins, connectorKinds, dims,
    warnings: [...res.warnings, ...[bedWarning(plates), looseWarning(loose)].filter(Boolean)],
    filledFaces: [],
    stats: { ...res.stats, boards: 0, plates: plates.length, looseParts: loose },
  };
}
