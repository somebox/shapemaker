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
 * @returns {{ letter: string, items: { part: object, tf: object }[], oversize: boolean }[]}
 */
export function clipPlates(clips, bed) {
  const byLetter = new Map();
  for (const c of clips) {
    const letter = c.kind === "connector" ? CONNECTORS : c.name.replace(/^clip /, "");
    byLetter.set(letter, [...(byLetter.get(letter) ?? []), c]);
  }
  const plates = [];
  for (const [letter, set] of [...byLetter].sort(([a], [b]) => a.length - b.length || a.localeCompare(b))) {
    for (const board of packParts(set, bed, { marginMm: 5, gapMm: 3 }).boards) plates.push({ letter, items: board.items, oversize: !!board.oversize });
  }
  return plates;
}

/**
 * One plate as a mesh for writeBinaryStl, clips lying flat on z = 0, each
 * as thick as its part says (a printed clip's width), else t. Triangles
 * share a point where they meet, and every point is on one surface (a
 * clip is solid), so the writer can repair an edge float32 cannot hold.
 * @returns {{ positions: Float32Array, indices: Uint32Array, surface: Uint8Array }}
 */
export function plateMesh(plate, t) {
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

/** What to say about parts too big for the bed; null when they all fit. */
export function bedWarning(plates) {
  const n = plates.filter((p) => p.oversize).length;
  return n ? `${n} printed ${n === 1 ? "part is" : "parts are"} larger than the print bed` : null;
}

/**
 * Build each kind of connector's mesh, once, and hand it to every part of
 * that kind; and the grip test's, where its handles carry a connector's tab.
 * @param {ReturnType<import('./index.js').buildSheet>} sheet
 * @param {(solids: number[][][][], cuts: number[][][][]) => { positions: Float64Array, indices: Uint32Array }} buildSolid
 *   from solid/csg.js, loaded
 */
export function buildConnectors(sheet, buildSolid) {
  const connectorKinds = sheet.connectorKinds.map((kind) => ({ ...kind, mesh: buildSolid(kind.solids, kind.cuts) }));
  const withMesh = (it) => (it.part.kind === "connector" ? { ...it, part: { ...it.part, mesh: connectorKinds[it.part.connector].mesh } } : it);
  const solid = (it) => (it.part.solids ? { ...it, part: { ...it.part, mesh: buildSolid(it.part.solids, it.part.cuts) } } : it);
  const gripTest = sheet.gripTest && { ...sheet.gripTest, items: sheet.gripTest.items.map(solid) };
  return { ...sheet, connectorKinds, gripTest, plates: sheet.plates.map((p) => ({ ...p, items: p.items.map(withMesh) })) };
}
