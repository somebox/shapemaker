/**
 * Truncated icosahedron — Archimedean solid with 12 pentagons and 20
 * hexagons (60 vertices, 90 equal edges, vertex figure 5.6.6): the soccer
 * ball.
 *
 * Every icosahedron edge gives the two points an exact third in from its
 * ends, so what is left of the edge is as long as the cuts across it and the
 * hexagons are regular. Truncate, which moves in whole percents, only comes
 * near: at 33 the longer sides are 3% longer than the shorter.
 */

import { icosahedronVerts, normalizePoints } from "./platonic.js";

/** @returns {Float64Array} flat xyz, unit circumradius; edge = 2/√(9φ+10) */
export function truncatedIcosaPoints() {
  const ico = icosahedronVerts();
  const pts = [];
  for (const a of ico) {
    for (const b of ico) {
      // Neighbours are 2 apart; the next nearest vertices are 2φ apart.
      const d = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
      if (d < 1 || d > 2.5) continue;
      // (2a + b) / 3, before normalize.
      pts.push([2 * a[0] + b[0], 2 * a[1] + b[1], 2 * a[2] + b[2]]);
    }
  }
  return normalizePoints(pts);
}
