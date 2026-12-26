/**
 * Sheet engine behind the Cut and Fold processes. Callers go through
 * src/production/, which turns a job into these options.
 *
 *   skeleton (mm) → panels + joints → parts (cut | fold) → boards → SVG
 *                                       └ printed clips → plates → STL
 */

import { extractPanels } from "./panels.js";
import { buildCut, fitCoupon } from "./cut.js";
import { buildFold } from "./fold.js";
import { packParts, BOARD_PROFILES } from "./layout.js";
import { boardSvg, LAYERS } from "./svg.js";
import { clipPlates, bedWarning, PRINT_BEDS } from "./printclips.js";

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
  const tabbed = res.parts.some((p) => p.print) ? { slotMm: res.dims.tw, slotLongMm: res.dims.w + res.dims.c, key: false } : {};
  const parts = [...res.parts, ...(opts.mode === "cut" && opts.coupon ? [fitCoupon({ ...opts, ...tabbed })] : [])];
  // Printed clips go to print plates instead of the boards.
  const printed = parts.filter((p) => p.print);
  const { boards, oversize } = packParts(parts.filter((p) => !p.print), opts.board, { marginMm: opts.marginMm, gapMm: opts.gapMm });
  const plates = printed.length ? clipPlates(printed, opts.printBed ?? PRINT_BEDS["prusa-core-one"]) : [];
  const warnings = [...res.warnings];
  if (oversize.length) warnings.push(`${oversize.length} parts are larger than the board (${oversize.slice(0, 3).join(", ")}…)`);
  const offBed = bedWarning(plates);
  if (offBed) warnings.push(offBed);
  return {
    mode: opts.mode,
    extracted,
    parts,
    boards,
    plates,
    joins: res.joins,
    links: res.links ?? [],
    dims: res.dims,
    warnings,
    filledFaces: res.filledFaces ?? [],
    stats: { ...res.stats, boards: boards.length, plates: plates.length },
  };
}
