/**
 * Chamfered prism over a flat outline: a printed clip's solid, shared by the
 * print plates and the 3D assembly. And lofts, which connectors and sprues
 * are made of.
 */

import { add, sub, mul, unit, area, apply, offsetPolygon } from "./geom2.js";
import { triangulate as earcut } from "../../vendor/earcut/earcut.js";

/** Chamfer on a printed clip's faces, mm. */
export const chamferOf = (t) => Math.min(0.6, 0.2 * t);

/**
 * The outline a chamfered prism really has, CCW. An edge shorter than the
 * inset would turn inside out once inset: it's folded into its neighbour,
 * which can move a long edge beside it by a fraction of a millimetre. The
 * limit stays under the 1.5 mm shoulder beside a small clip's tab: at 1.5
 * itself, rounding folded some shoulders into ramps that hit the panel.
 */
export const chamferedOutline = (outline, e) =>
  dropShortEdges(area(outline) < 0 ? outline.slice().reverse() : outline, 2.4 * e);

/**
 * Triangles of a chamfered prism over a CCW outline, in local coordinates
 * [x, y, z] with z from 0 to t. Rings share vertices exactly, so the
 * result is closed.
 *
 * Teeth stand out from an edge of the outline between the two chamfers, so
 * neither the chamfer nor the short-edge pass below can wear them away.
 * @param {number[][]} outline
 * @param {{ a: number[], b: number[], pts: number[][] }[]} [teeth]  an edge
 *   from a to b, and the points of its profile between them, all outside it
 * @returns {number[][][]}
 */
export function chamferedPrism(outline, t, e, teeth = []) {
  const P = chamferedOutline(outline, e);
  const inner = offsetPolygon(P, -e);
  const rings = [
    inner.map(([x, y]) => [x, y, 0]),
    P.map(([x, y]) => [x, y, e]),
    P.map(([x, y]) => [x, y, t - e]),
    inner.map(([x, y]) => [x, y, t]),
  ];
  const tris = [];
  const idx = earcut(inner.flat());
  for (let i = 0; i < idx.length; i += 3) {
    const [a, b, c] = [idx[i], idx[i + 1], idx[i + 2]];
    tris.push([rings[0][a], rings[0][c], rings[0][b]]);
    tris.push([rings[3][a], rings[3][b], rings[3][c]]);
  }
  const n = P.length;
  for (let r = 0; r < 3; r++) {
    const lo = rings[r], hi = rings[r + 1];
    for (let k = 0; k < n; k++) {
      const k1 = (k + 1) % n;
      const mids = r === 1 && teethOn(teeth, P[k], P[k1]);
      if (mids) {
        tris.push(...toothedWall([P[k], ...mids.pts, P[k1]], mids.back, e, t - e));
        continue;
      }
      tris.push([lo[k], lo[k1], hi[k1]], [lo[k], hi[k1], hi[k]]);
    }
  }
  return tris;
}

/** A printed clip part's solid, its outline and teeth moved by `tf` first. */
export function clipPrism(part, t, tf = null) {
  const at = tf ? (q) => apply(tf, q) : (q) => q;
  const thick = part.thick ?? t;
  const outline = part.paths.find((p) => p.layer === "cut" && p.closed).pts.map(at);
  const teeth = (part.teeth ?? []).map(({ a, b, pts }) => ({ a: at(a), b: at(b), pts: pts.map(at) }));
  return chamferedPrism(outline, thick, part.chamfer ?? chamferOf(thick), teeth);
}

/** The teeth on the edge p→q, in that order, and whether that's b to a; null when it has none. */
function teethOn(teeth, p, q) {
  const same = (u, v) => Math.abs(u[0] - v[0]) + Math.abs(u[1] - v[1]) < 1e-9;
  for (const { a, b, pts } of teeth) {
    if (same(a, p) && same(b, q)) return { pts, back: false };
    if (same(b, p) && same(a, q)) return { pts: pts.slice().reverse(), back: true };
  }
  return null;
}

/**
 * Walls along a toothed edge, with the two shelves that close it. From a to
 * b the profile goes root, point, root, point, …; `back` when it's given
 * from b to a.
 */
function toothedWall(line, back, z0, z1) {
  const tris = [], lo = line.map(([x, y]) => [x, y, z0]), hi = line.map(([x, y]) => [x, y, z1]);
  for (let i = 0; i + 1 < line.length; i++) tris.push([lo[i], lo[i + 1], hi[i + 1]], [lo[i], hi[i + 1], hi[i]]);
  // The roots lie in one line, which a general triangulation may join into
  // a triangle with no area: one triangle a tooth, then a fan from a, which
  // is off that line.
  const last = line.length - 1, shelf = [];
  for (let root = 1; root < last; root += 2) {
    const next = Math.min(root + 2, last);
    shelf.push([root, root + 1, next], [0, root, next]);
  }
  for (const tri of shelf) {
    let [a, b, c] = back ? tri.map((i) => last - i) : tri;
    if (area([line[a], line[b], line[c]]) < 0) [b, c] = [c, b];
    tris.push([lo[a], lo[c], lo[b]], [hi[a], hi[b], hi[c]]);
  }
  return tris;
}

/** Drop vertices until no edge of the polygon is shorter than `min`. */
function dropShortEdges(P, min) {
  const out = P.slice();
  for (let i = 0; i < out.length && out.length > 3; ) {
    const a = out[i], b = out[(i + 1) % out.length];
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < min) out.splice((i + 1) % out.length, 1);
    else i++;
  }
  return out;
}

/**
 * The closed solid through rings of as many points, bottom to top,
 * counter-clockwise from above. `caps`: the flat pieces the end rings are
 * made of, when they aren't one.
 */
export function loft(rings, caps = null) {
  const tris = [], n = rings[0].length, a = rings[0], b = rings[rings.length - 1];
  for (const cap of caps ?? [rings[0].map((_, i) => i)]) {
    for (let i = 1; i + 1 < cap.length; i++) {
      const [p, q, r] = [cap[0], cap[i], cap[i + 1]];
      tris.push([a[p], a[r], a[q]], [b[p], b[q], b[r]]);
    }
  }
  for (let r = 0; r + 1 < rings.length; r++) {
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, lo = rings[r], hi = rings[r + 1];
      tris.push([lo[i], lo[j], hi[j]], [lo[i], hi[j], hi[i]]);
    }
  }
  return tris;
}

/** Lines drawn `width` across: an outline for each straight piece, overlapping where they meet. */
export const strokeRings = (lines, width) =>
  lines.flatMap((line) => line.slice(1).map((q, i) => {
    const p = line[i], u = mul(unit(sub(q, p)), width / 2), m = [-u[1], u[0]];
    return [sub(sub(p, u), m), sub(add(q, u), m), add(add(q, u), m), add(sub(p, u), m)];
  }));
