/**
 * Sheet engine behind the Cut and Fold processes. Callers go through
 * src/production/, which turns a job into these options.
 *
 *   skeleton (mm) → panels + joints → parts (cut | fold) → boards → SVG
 *                                       └ printed clips → plates → STL
 */

import { extractPanels } from "./panels.js";
import { buildCut, fitCoupon, gripGauges, connectorGauges, END_PLAY } from "./cut.js";
import { buildFold } from "./fold.js";
import { packParts, BOARD_PROFILES } from "./layout.js";
import { boardSvg, LAYERS } from "./svg.js";
import { clipPlates, onBed, bedWarning, looseParts, looseWarning, PRINT_BEDS } from "./printclips.js";

export { BOARD_PROFILES, PRINT_BEDS, LAYERS, boardSvg };

/**
 * @param {{ positions: Float64Array, faces: number[][] }} skeleton  in mm
 * @param {{
 *   mode: 'cut'|'fold',
 *   board: { w: number, h: number },
 *   coupon?: boolean,
 *   printBed?: { w: number, h: number },  for printed clips (clipsBy: 'print')
 *   marginMm?: number, gapMm?: number,
 * } & object} opts  plus the mode's own options (see buildCut / buildFold)
 */
export function buildSheet(skeleton, opts) {
  const extracted = extractPanels(skeleton);
  const res = opts.mode === "cut" ? buildCut(extracted, opts) : buildFold(extracted, opts);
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
