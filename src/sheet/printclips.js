/**
 * Printed clips: the same clip outlines as the laser cuts, made on a 3D
 * printer instead. Each clip is a prism (as thick as the sheet, or wider if
 * asked; the slots follow) with a 45° chamfer round both faces, which
 * softens what shows through an opening and takes up the first layer's
 * squash. Clips are grouped by shape, one
 * set of plates per shape, since printed clips carry no letter.
 */

import { packParts } from "./layout.js";
import { apply } from "./geom2.js";
import { clipPrism } from "./prism.js";
import { panelSolid } from "./printpanels.js";
import { faceFamilies } from "../face-families.js";
import { spruesFor, SPRUE_GAP, SPRUE_MARGIN } from "./sprues.js";

/** The `letter` of a plate of connectors. */
export const CONNECTORS = "connectors";

/** Print areas in mm, with room left for the skirt and purge line. */
export const PRINT_BEDS = Object.freeze({
  "prusa-core-one": { label: "Prusa Core One / One+", w: 250, h: 220 },
  "prusa-mk4": { label: "Prusa MK4 / MK4S", w: 250, h: 210 },
  "bambu-x1": { label: "Bambu X1 / P1", w: 256, h: 256 },
  "bambu-a1-mini": { label: "Bambu A1 mini", w: 180, h: 180 },
});

/**
 * Lay printed parts out on beds: one set of plates per clip shape, and the
 * connectors of every kind together, since each carries its letter.
 * @param {{ name: string, paths: object[] }[]} clips
 * @param {{ w: number, h: number }} bed
 * @param {boolean} [sprues]  join what's on a plate
 * @returns {{ letter: string, items: { part: object, tf: object }[], oversize: boolean, sprue?: object | null }[]}
 */
export function clipPlates(clips, bed, sprues = false) {
  const byLetter = new Map();
  for (const c of clips) {
    const letter = c.kind === "connector" ? CONNECTORS : c.name.replace(/^clip /, "");
    byLetter.set(letter, [...(byLetter.get(letter) ?? []), c]);
  }
  const plates = [];
  for (const [letter, set] of [...byLetter].sort(([a], [b]) => a.length - b.length || a.localeCompare(b))) {
    for (const board of onBed(set, bed, sprues)) plates.push({ letter, ...board, oversize: !!board.oversize });
  }
  return plates;
}

/**
 * Printed panels on beds, outside down: a set of plates for each number of
 * sides, so triangles and pentagons can have a filament each, or all of them
 * mixed.
 * @param {{ panel: number }[]} panels
 * @param {(part: object) => number} sidesOf
 * @returns {{ letter: string, panels: true, group: number, items: object[], oversize: boolean }[]}
 *   letter: what's on it, "triangles"; group: which set it's in, from 0
 */
export function panelPlates(panels, sidesOf, bed, together = false) {
  const sets = together
    ? [{ letter: "faces", parts: panels }]
    : faceFamilies(panels.map((p) => ({ length: sidesOf(p) }))).map(({ label, indices }) => ({ letter: `${label}s`, parts: indices.map((i) => panels[i]) }));
  return sets.flatMap(({ letter, parts }, group) => (parts.length ? onBed(parts, bed).map((board) => ({ letter, panels: true, group, ...board, oversize: !!board.oversize })) : []));
}

/**
 * Parts laid out on as many beds as they take, with sprues if asked. Clips are
 * held by their backs only, so on a sprue they don't turn to nest: one's back
 * would face away from the next one's. Unless that leaves fewer of them loose.
 */
export function onBed(parts, bed, sprues = false) {
  if (!sprues) return packParts(parts, bed, { marginMm: 5, gapMm: 3 }).boards;
  const laid = (turn) => packParts(parts, bed, { marginMm: SPRUE_MARGIN, gapMm: SPRUE_GAP, turn }).boards.map((board) => ({ ...board, sprue: spruesFor(board.items, bed) }));
  if (parts.every((p) => p.kind !== "clip")) return laid(true);
  const plates = laid(false), loose = looseParts(plates);
  const nested = loose ? laid(true) : plates;
  return looseParts(nested) < loose ? nested : plates;
}

/**
 * One plate as a mesh for writeBinaryStl, clips lying flat on z = 0, each
 * as thick as its part says (a printed clip's width), else t. Triangles
 * share a point where they meet, and every point is on one surface (a
 * clip is solid), so the writer can repair an edge float32 cannot hold.
 * A plate with sprues comes ready made, as one solid (buildConnectors).
 * @returns {{ positions: Float32Array, indices: Uint32Array, surface: Uint8Array }}
 */
export function plateMesh(plate, t) {
  if (plate.mesh) return { positions: new Float32Array(plate.mesh.positions), indices: plate.mesh.indices, surface: new Uint8Array(plate.mesh.positions.length / 3) };
  const tris = [], meshes = [];
  for (const { part, tf } of plate.items) {
    if (part.mesh) {
      // A connector, or a handle with its tab: already standing on its base.
      meshes.push({ mesh: part.mesh, tf });
      continue;
    }
    tris.push(...clipPrism(part, t, tf));
  }
  // One point per place, as computed (before float32 rounds it).
  const seen = new Map();
  const points = [];
  const indices = new Uint32Array(tris.length * 3 + meshes.reduce((n, { mesh }) => n + mesh.indices.length, 0));
  let o = 0;
  for (const tri of tris) {
    for (const p of tri) {
      const key = `${p[0]},${p[1]},${p[2]}`;
      if (!seen.has(key)) {
        seen.set(key, points.length / 3);
        points.push(p[0], p[1], p[2]);
      }
      indices[o++] = seen.get(key);
    }
  }
  // A connector keeps its own points: where two of its faces touch along a
  // line, points at one place are not one point.
  for (const { mesh: { positions: P, indices: I }, tf } of meshes) {
    const base = points.length / 3;
    for (let k = 0; k < P.length; k += 3) points.push(...apply(tf, [P[k], P[k + 1]]), P[k + 2]);
    for (const i of I) indices[o++] = base + i;
  }
  const positions = new Float32Array(points);
  return { positions, indices, surface: new Uint8Array(positions.length / 3) };
}

/** How many pieces of a plate with sprues no runner joins to the rest. */
const looseOn = (plate) => ("sprue" in plate ? plate.sprue?.loose ?? plate.items.length - 1 : 0);

/** How many printed parts sprues leave loose, on all of these plates. */
export const looseParts = (plates) => plates.reduce((n, p) => n + looseOn(p), 0);

/** What to say about them; null when there are none. */
export const looseWarning = (n) =>
  (n ? `${n} printed ${n === 1 ? "part has" : "parts have"} no clear way for a runner to the rest of the plate and will print loose: give ${n === 1 ? "it" : "them"} a brim` : null);

/** What to say about parts too big for the bed; null when they all fit. */
export function bedWarning(plates) {
  const over = plates.filter((p) => p.oversize), n = over.length;
  if (n && over.every((p) => p.panels)) return `${n} ${n === 1 ? "face is" : "faces are"} larger than the print bed: try a smaller Size, or a larger bed`;
  return n ? `${n} printed ${n === 1 ? "part is" : "parts are"} larger than the print bed` : null;
}

/** How long to work on panels before letting others have a turn, ms. */
const SLICE_MS = 40;

/** A printed panel, or the like, with its mesh. */
const withSolid = (part, buildSolid) => {
  const { solids, cuts } = panelSolid(part.body);
  return { ...part, mesh: buildSolid(solids, cuts) };
};

/**
 * The printed panels made solid, by part, for buildConnectors: in slices,
 * since a globe has hundreds.
 * @param {ReturnType<import('./index.js').buildSheet>} sheet
 * @param {(solids: object[], cuts: object[]) => object} buildSolid
 * @param {() => Promise<boolean>} pause  between slices; false to give up
 * @returns {Promise<Map<object, object> | null>}  null when given up
 */
export async function panelMeshes(sheet, buildSolid, pause) {
  const made = new Map();
  let since = performance.now();
  for (const part of sheet.parts.filter((p) => p.body)) {
    if (performance.now() - since > SLICE_MS) {
      if (!(await pause())) return null;
      since = performance.now();
    }
    made.set(part, withSolid(part, buildSolid));
  }
  return made;
}

/**
 * Build each kind of connector's mesh, once, and hand it to every part of
 * that kind; the grip test's, where its handles carry a connector's tab; and
 * the printed panels'.
 * Then join every plate that has sprues to them.
 * @param {ReturnType<import('./index.js').buildSheet>} sheet
 * @param {(solids: number[][][][], cuts: number[][][][]) => { positions: Float64Array, indices: Uint32Array }} buildSolid
 *   from solid/csg.js, loaded
 * @param {(meshes: object[], solids: number[][][][]) => { positions: Float64Array, indices: Uint32Array }} [joinSolids]
 *   from there too
 * @param {Map<object, object>} [panels]  from panelMeshes, if they're made already
 */
export function buildConnectors(sheet, buildSolid, joinSolids, panels = new Map()) {
  const connectorKinds = sheet.connectorKinds.map((kind) => ({ ...kind, mesh: buildSolid(kind.solids, kind.cuts) }));
  const withMesh = (it) => (it.part.kind === "connector" ? { ...it, part: { ...it.part, mesh: connectorKinds[it.part.connector].mesh } } : it);
  // Once for each: a panel is on a plate and in the model.
  const panelMesh = (part) => panels.get(part) ?? panels.set(part, withSolid(part, buildSolid)).get(part);
  const solid = (it) => (it.part.body ? { ...it, part: panelMesh(it.part) } : it.part.solids ? { ...it, part: { ...it.part, mesh: buildSolid(it.part.solids, it.part.cuts) } } : it);
  const placed = ({ mesh: { positions: P, indices }, tf }) => {
    const positions = new Float64Array(P.length);
    for (let k = 0; k < P.length; k += 3) positions.set([...apply(tf, [P[k], P[k + 1]]), P[k + 2]], k);
    return { positions, indices };
  };
  const onSprue = (plate) => {
    if (!plate?.sprue) return plate;
    const made = plate.items.filter(({ part }) => part.mesh).map(({ part, tf }) => placed({ mesh: part.mesh, tf }));
    const flat = plate.items.filter(({ part }) => !part.mesh).map(({ part, tf }) => clipPrism(part, sheet.dims.t, tf));
    return { ...plate, mesh: joinSolids(made, [...flat, ...plate.sprue.solids]) };
  };
  const gripTest = sheet.gripTest && onSprue({ ...sheet.gripTest, items: sheet.gripTest.items.map(solid) });
  return { ...sheet, connectorKinds, gripTest, plates: sheet.plates.map((p) => onSprue({ ...p, items: p.items.map(withMesh).map(solid) })),
    ...(sheet.tests && { tests: sheet.tests.map((p) => ({ ...p, items: p.items.map(withMesh).map(solid) })), parts: sheet.parts.map((p) => panels.get(p) ?? p) }) };
}
