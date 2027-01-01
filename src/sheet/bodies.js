/**
 * The space a clip or a connector takes up inside the model, as
 * convex prisms, to tell whether two of them run into each other. Parts on
 * different panels can still meet in the hollow behind a sharp or dimpled
 * vertex, which no check on one flat panel sees.
 */

import { triangulate as earcut } from "../../vendor/earcut/earcut.js";
import { fromFaceFrame } from "../faceframe.js";
import { add, sub, mul, unit, leftNormal } from "./geom2.js";

const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** A convex prism from its two end rings, with what the overlap test needs. */
function prism(r0, r1) {
  const pts = [...r0, ...r1], n = r0.length;
  const axis = sub3(r1[0], r0[0]);
  const sides = r0.map((p, i) => sub3(r0[(i + 1) % n], p)).filter((d) => dot3(d, d) > 1e-12);
  const c = [0, 1, 2].map((k) => pts.reduce((a, p) => a + p[k], 0) / pts.length);
  return {
    pts, c, r: Math.max(...pts.map((p) => Math.hypot(...sub3(p, c)))),
    normals: [cross3(sides[0], sides[1]), ...sides.map((d) => cross3(d, axis))],
    edges: [axis, ...sides],
  };
}

/** A convex body between two rings of as many points, whose sides are flat. */
export function hullBody(r0, r1) {
  const base = prism(r0, r1), n = r0.length;
  const top = r1.map((p, i) => sub3(r1[(i + 1) % n], p)), low = r0.map((p, i) => sub3(r0[(i + 1) % n], p));
  return {
    ...base,
    normals: [cross3(low[0], low[1]), cross3(top[0], top[1]), ...low.map((d, i) => cross3(d, sub3(r1[i], r0[i])))],
    edges: [...low, ...top, ...r0.map((p, i) => sub3(r1[i], p))],
  };
}

/** hullBody for two triangles whose sides may be twisted: each side counts as the four triangles across it. */
function skewBody(r0, r1) {
  const body = hullBody(r0, r1), n = r0.length;
  for (let i = 0; i < n; i++) {
    const k = (i + 1) % n, [a, b, c, d] = [r0[i], r0[k], r1[k], r1[i]];
    for (const [p, q, r] of [[a, b, c], [a, c, d], [a, b, d], [b, c, d]]) body.normals.push(cross3(sub3(q, p), sub3(r, p)));
    body.edges.push(sub3(c, a), sub3(d, b));
  }
  return body;
}

/**
 * A panel's sheet, t thick and outward of its face, in triangles; with `up`,
 * and the way it takes when it's lifted that far. `top`: the outline of its
 * outer face, point for point, where its edges are sanded to an angle.
 */
export function panelBodies({ outline, frame, top = null }, t, up = 0) {
  const at = (ring, z) => (i) => fromFaceFrame(frame, ...ring[i]).map((v, k) => v + z * frame.normal[k]);
  const outer = top ?? outline, idx = earcut(outer.flat()), out = [];
  for (let i = 0; i < idx.length; i += 3) {
    const tri = [idx[i], idx[i + 1], idx[i + 2]];
    if (!top) {
      out.push(prism(tri.map(at(outline, 0)), tri.map(at(outline, t + up))));
      continue;
    }
    // From the outer face: at the corners the inner one can come to a point.
    out.push(skewBody(tri.map(at(top, t)), tri.map(at(outline, 0))));
    if (up) out.push(prism(tri.map(at(top, t)), tri.map(at(top, t + up))));
  }
  return out;
}

/**
 * Panels that can't be put together: how many overlap another, and how many
 * pairs block each other. A panel goes onto its tabs from outside, straight
 * along its own normal, over the length of a tab; where two would each pass
 * through the other on the way, neither can be the second one in.
 * @param {{ panel: object, outline: number[][], top?: number[][] | null }[]} cut
 *   outlines as cut, in each panel's frame
 * @param {(panel: object) => number} [longOn]  how long the tabs on a panel are
 */
export function panelClashes(cut, t, longOn = () => t) {
  const bodies = (upOf) => cut.map(({ panel, outline, top }) => (outline.length ? panelBodies({ outline, top, frame: panel.frame }, t, upOf(panel)) : []));
  const still = bodies(() => 0), lifted = bodies(longOn);
  const index = bodyIndex();
  still.forEach((list, i) => list.forEach((body) => index.add(Object.assign(body, { owner: i }))));
  const hit = (list, i, eps) => new Set(list.flatMap((body) => index.near(body).filter((o) => o.owner !== i && bodiesOverlap(body, o, eps)).map((o) => o.owner)));
  const blocked = lifted.map((list, i) => hit(list, i, 0.35));
  let locked = 0;
  blocked.forEach((set, i) => { for (const j of set) if (j > i && blocked[j].has(i)) locked++; });
  return { overlap: still.filter((list, i) => hit(list, i, 0.2).size).length, locked };
}

/** One arm of a clip: `s` a panel side, x0..x1 along it, `th` the dihedral. */
export function armBody({ panel, k }, x0, x1, { b, D, th }) {
  const P = panel.outline, p0 = P[k], u = unit(sub(P[(k + 1) % P.length], p0)), m = leftNormal(u);
  const at = (x) => ([depth, z]) => {
    const q = fromFaceFrame(panel.frame, ...add(add(p0, mul(u, x)), mul(m, depth)));
    return q.map((v, i) => v + z * panel.frame.normal[i]);
  };
  // The clip's section on this side of the edge, its arm end's rounding cut
  // straight: panel face out to the end, back along D, up from the heel.
  const heel = Math.min(D / Math.tan(th / 2), b);
  const ring = [[0, 0], [b, 0], [b, -0.41 * D], [Math.max(b - 0.59 * D, heel), -D], [heel, -D]];
  return prism(ring.map(at(x0)), ring.map(at(x1)));
}

/**
 * Bodies placed so far, found by where they are, so a shape of hundreds of
 * edges needn't try every pair.
 */
export function bodyIndex(cell = 25) {
  const cells = new Map();
  const reach = ({ c, r }) => {
    const [x, y, z] = c.map((q) => [Math.floor((q - r) / cell), Math.floor((q + r) / cell)]);
    const keys = [];
    for (let i = x[0]; i <= x[1]; i++) for (let j = y[0]; j <= y[1]; j++) for (let k = z[0]; k <= z[1]; k++) keys.push(`${i},${j},${k}`);
    return keys;
  };
  return {
    add(body) {
      for (const key of reach(body)) cells.set(key, [...(cells.get(key) ?? []), body]);
    },
    near: (body) => [...new Set(reach(body).flatMap((key) => cells.get(key) ?? []))],
    /** Does this body run into any of them? */
    hits: (body) => reach(body).some((key) => (cells.get(key) ?? []).some((o) => bodiesOverlap(body, o))),
  };
}

/** Do two bodies overlap by more than `eps` mm, or if that's negative, come closer than it? Separating axis test. */
export function bodiesOverlap(a, b, eps = 0.01) {
  if (Math.hypot(...sub3(a.c, b.c)) >= a.r + b.r - Math.min(0, eps)) return false;
  const apart = (n) => {
    const l = Math.hypot(...n);
    if (l < 1e-9) return false;
    let aMin = Infinity, aMax = -Infinity, bMin = Infinity, bMax = -Infinity;
    for (const p of a.pts) { const v = dot3(p, n); aMin = Math.min(aMin, v); aMax = Math.max(aMax, v); }
    for (const p of b.pts) { const v = dot3(p, n); bMin = Math.min(bMin, v); bMax = Math.max(bMax, v); }
    return aMax <= bMin + eps * l || bMax <= aMin + eps * l;
  };
  if (a.normals.some(apart) || b.normals.some(apart)) return false;
  return !a.edges.some((d) => b.edges.some((e) => apart(cross3(d, e))));
}
