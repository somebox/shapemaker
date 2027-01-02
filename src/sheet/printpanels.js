/**
 * Printed panels: the faces made on a 3D printer too, to go with the
 * connectors.
 *
 * A panel prints with its outside face on the bed. Its edges stand at the
 * angle that closes the seam, so over an outward edge they lean in as they
 * rise and hang over nothing, whatever the angle; at a valley they are
 * upright. What the inside needs, pockets for the tabs and the numbers, opens
 * upward.
 *
 * Local coordinates: x and y as the panel is seen from inside, as in cut.js,
 * z up from the bed: 0 at the outside face, the panel's thickness at the
 * inside one.
 */

import { triangulate as earcut } from "../../vendor/earcut/earcut.js";
import { add, sub, mul, dot, len, unit, area, bbox, cutBy, insetEdges, isConvex, leftNormal, offsetPolygon, pointInPoly, roundCorners } from "./geom2.js";
import { strokeRings } from "./prism.js";
import { plainTab, slotRadii, tabHandle, COLLAR, LAYER, LAYER_STEP, RIM } from "./connectors.js";
import { strokeText } from "./font.js";

/** Joints are sized as for a sheet this thick, whatever the panels are: thicker ones don't need a wider border. */
export const JOINT_MM = 2;
/** What a hidden tab's pocket leaves of the panel, and the deepest it goes, mm. */
const SKIN = 1, DEEPEST = 3;
/** A hidden tab stops this short of its pocket's floor, mm. */
const TIP_GAP = 0.2;
/** With a collar round it on the inside, a hole is this deep in all, and its tab stops two layers short: one blob on the floor then holds nothing up. */
const RAISED_DEEP = 4, RAISED_GAP = 0.4;
/** How far a collar is sunk into its panel, to be one with it, mm. */
const ROOT = 0.5;
/**
 * Each panel stays this far back from the seam once printed, mm. It's the same
 * at every Fit: printed outlines come out true, on two printers whose slots
 * differ by 0.2 mm, and faces made at different Fits then go together.
 */
const SEAM_GAP = 0.05;
/**
 * How much smaller all round than its shape a connector's tab is, mm; larger
 * when negative. The fit tile's are always Normal's, so the slot one is snug
 * in there is the Fit to set. Each step is one of Fit's, and changes the
 * connectors alone.
 */
export const PLAYS = Object.freeze([["Tightest", -0.05], ["Tighter", 0], ["Normal", 0.05], ["Looser", 0.1]]);
export const TAB_PLAY = 0.05;
/** How far a pocket's mouth is opened, to lead the tab in, mm. */
const LEAD = 0.2;
/** What that leaves of a collar at least, two lines of a 0.4 mm nozzle, mm. */
const COLLAR_WALL = 0.8;
/** Numbers: how wide and how deep their strokes are, mm. */
const STROKE = 0.6, RECESS = 0.4;
/** Corners of openings, tabs and pockets are eased by this, mm. */
export const EASE_MM = 0.5;
/** Seams sharper than this can't close, in degrees from square: the edges would be blades. */
export const CLOSE_MOST = 65;

/** How deep the slots go into a panel t thick, and how long the tabs are. */
export function slotDepth(t, hidden) {
  const deep = hidden ? Math.min(t - SKIN, DEEPEST) : t;
  return { deep, long: hidden ? deep - TIP_GAP : t };
}

/** The highest collar a hidden tab's hole gets, where the seams leave it room: its top is on a whole layer, or it would print half a one higher. */
export const collarMost = (t, deep) => Math.floor((t + RAISED_DEEP - deep) / LAYER + 1e-6) * LAYER - t;

/** How far the mouth of a hole is opened whose collar is `wall` thick at the top, mm. */
export const collarLead = (wall) => Math.max(0, Math.min(LEAD, wall - COLLAR_WALL));

/** How long a tab is whose hole goes `deep` into the panel and has a collar. */
export const raisedLong = (deep, raise) => deep + raise - RAISED_GAP;

/**
 * A panel as it's printed, for panelSolid.
 * @typedef {{
 *   t: number, outer: number[][], inner: number[][],  its outside and inside faces
 *   openings: number[][][], pockets: number[][][], deep: number,
 *   collars: { slot: number[][], base: number[][], top: number[][], high: number, lead: number }[],
 *     what stands round some of the pockets on the inside: which one, its
 *     outline at the panel and at its top, how high it is, and how far the
 *     pocket's mouth is opened there
 *   strokes: number[][][],
 * }} PanelBody
 */

/**
 * The closed solid between flat rings of as many points at rising heights.
 * Points may coincide; what that leaves without an area is dropped.
 * @param {number[][][]} rings  [x, y, z], counter-clockwise from above
 */
function stack(rings) {
  const cap = (ring) => {
    const flat = ring.map(([x, y]) => [x, y]);
    if (isConvex(flat)) return ring.slice(1, -1).map((_, i) => [0, i + 1, i + 2]);
    const idx = earcut(flat.flat());
    return Array.from({ length: idx.length / 3 }, (_, i) => [idx[3 * i], idx[3 * i + 1], idx[3 * i + 2]]);
  };
  const tris = [], low = rings[0], high = rings.at(-1);
  // earcut's triangles turn as the ring does, whichever way it's given.
  for (const [a, b, c] of cap(low)) tris.push([low[a], low[c], low[b]]);
  for (const [a, b, c] of cap(high)) tris.push([high[a], high[b], high[c]]);
  for (let r = 0; r + 1 < rings.length; r++) {
    const lo = rings[r], hi = rings[r + 1];
    lo.forEach((_, i) => {
      const j = (i + 1) % lo.length;
      tris.push([lo[i], lo[j], hi[j]], [lo[i], hi[j], hi[i]]);
    });
  }
  const same = (p, q) => p[0] === q[0] && p[1] === q[1] && p[2] === q[2];
  return tris.filter(([a, b, c]) => !same(a, b) && !same(b, c) && !same(c, a));
}

const atHeight = (ring, z) => ring.map(([x, y]) => [x, y, z]);

/** Two sides that point the same way to this angle are one, in radians. */
const PARALLEL = 1e-4;

/**
 * Convex polygons as rings of as many points, in step: one side for every way
 * a side of any of them faces, of no length where a polygon has none. Joined
 * point for point they make the convex hull of the lot.
 */
function inStep(polys) {
  const ways = polys.flatMap((poly) => poly.map((p, i) => { const d = sub(poly[(i + 1) % poly.length], p); return Math.atan2(-d[0], d[1]); }))
    .sort((a, b) => a - b).filter((a, i, all) => !i || a - all[i - 1] > PARALLEL);
  // The last and the first may be one way too, either side of a half turn.
  if (ways.length > 1 && ways[0] + 2 * Math.PI - ways.at(-1) <= PARALLEL) ways.pop();
  return polys.map((poly) => ways.map((a, i) => {
    const b = i + 1 < ways.length ? ways[i + 1] : ways[0] + 2 * Math.PI, m = [Math.cos((a + b) / 2), Math.sin((a + b) / 2)];
    return poly.reduce((best, p) => (dot(p, m) > dot(best, m) ? p : best));
  }));
}

const between = (a, b, f) => a.map((p, i) => add(p, mul(sub(b[i], p), f)));

/** A panel's block: its two faces and the sides between them, the bed's rim drawn in. */
function block({ t, outer, inner }) {
  const drawn = insetEdges(outer, outer.map(() => RIM));
  const low = drawn.length > 2 && area(drawn) > 0.3 * area(outer) ? drawn : outer;
  if ([low, outer, inner].every(isConvex)) {
    const [a, b, c] = inStep([low, outer, inner]);
    return stack([atHeight(a, 0), atHeight(between(b, c, RIM / t), RIM), atHeight(c, t)]);
  }
  // Dented, its faces are in step as they come.
  const rim = low.length === outer.length ? low : outer;
  return stack([atHeight(rim, 0), atHeight(between(outer, inner, RIM / t), RIM), atHeight(inner, t)]);
}

/** A hole right through, wider at the bed by the same rim as the panel's. */
function through(ring, t) {
  const poly = area(ring) < 0 ? ring.slice().reverse() : ring;
  return stack([atHeight(offsetPolygon(poly, RIM + 1), -1), atHeight(poly, RIM), atHeight(poly, t + 1)]);
}

/** A pocket from its mouth at height `top` down to `floor`, the mouth opened by `lead`. */
function pocket(ring, top, floor, lead = LEAD) {
  const poly = area(ring) < 0 ? ring.slice().reverse() : ring;
  if (lead < 1e-6) return stack([atHeight(poly, floor), atHeight(poly, top + 1)]);
  return stack([atHeight(poly, floor), atHeight(poly, top - lead), atHeight(offsetPolygon(poly, lead + 1), top + 1)]);
}

/** A collar on the inside face, one with the panel. */
function collarSolid({ base, top, high }, t) {
  const [low, rim] = area(base) < 0 ? [base, top].map((ring) => ring.slice().reverse()) : [base, top];
  return stack([atHeight(low, t - ROOT), atHeight(low, t), atHeight(rim, t + high)]);
}

/**
 * A panel as closed solids to join, and what to cut out of them, as triangles.
 * @param {PanelBody} body
 */
export function panelSolid(body) {
  const { t, deep, openings, pockets, collars, strokes } = body, above = new Map(collars.map((x) => [x.slot, x]));
  return {
    solids: [block(body), ...collars.map((x) => collarSolid(x, t))],
    cuts: [
      ...openings.map((h) => through(h, t)),
      ...pockets.flatMap((h) => (deep < t ? [pocket(h, t + (above.get(h)?.high ?? 0), t - deep, above.get(h)?.lead)] : [through(h, t), pocket(h, t, t / 2)])),
      ...(strokes.length ? [{ rings: strokeRings(strokes, STROKE), z0: t - RECESS, z1: t + 1 }] : []),
    ],
  };
}

/**
 * The faces a panel is printed between, seen from inside, back from the seams
 * by a hair, and on a sloping side by its layers' steps too. `cut` is the
 * outside outline where that is larger. A dented panel whose two outlines
 * don't match keeps upright sides.
 * @param {number} t  the panel's thickness
 * @returns {{ outer: number[][], inner: number[][] }}
 */
export function panelFaces(outline, cut, t) {
  const reach = (poly, m) => Math.max(...poly.map((q) => dot(q, m)));
  const back = (poly) => {
    const out = insetEdges(poly, poly.map((p, i) => {
      const m = mul(leftNormal(unit(sub(poly[(i + 1) % poly.length], p))), -1);
      return SEAM_GAP + (cut ? LAYER_STEP * Math.max(0, reach(cut, m) - reach(outline, m)) / t : 0);
    }));
    return out.length > 2 ? out : poly;
  };
  const inner = back(outline), outer = cut ? back(cut) : inner;
  return isConvex(inner) && isConvex(outer) ? { outer, inner } : { outer: outer.length === inner.length ? outer : inner, inner };
}

/** Fit's steps, mm: how much wider a slot is than its tab's shape. The fit tile has one of each. */
export const FITS = Object.freeze([0, 0.1, 0.2, 0.3, 0.4]);
/** How far a ridge on a tab stands out, mm. */
export const RIDGE_MM = 0.2;

/**
 * What to try the fit with: a tile with a slot for each step, marked in
 * tenths, once for a smooth tab and once for a ridged one, and a handle with
 * each of those, marked with as many notches as its row has strokes.
 * The handles' tabs lean as the connectors' do and are as much smaller, and the
 * slots have the collars that most of the panels' do, so what fits here fits there.
 * @param {{ t: number, deep: number, tab: import('./connectors.js').TabShape | null, tabLean: number, tabLong: number, tabRaise: number, w: number, tw: number }} dims
 * @param {(long: number, high: number) => number[][]} teethAt  toothProfile, from cut.js
 */
export function fitTile({ t, deep, tab, tabLean, tabLong: long, tabRaise, w, tw }, teethAt) {
  const shape = tab ?? plainTab(w, tw);
  // Lying across the tile, its high side down.
  const across = (ring) => ring.map(([x, y]) => [-y, x]), slotAt = (c) => across(roundCorners(shape.ring(-c / 2), slotRadii(shape, c / 2)));
  const pitch = Math.max(12, shape.wide + 6), row = shape.deep + 6, left = 8;
  const W = left + pitch * FITS.length + 2, H = 2 * row + 10;
  const strokes = [], pockets = [], collars = [];
  FITS.forEach((c, i) => {
    const x = left + pitch * (i + 0.5);
    for (const r of [0, 1]) {
      const b = bbox(slotAt(c)), put = (ring) => ring.map((q) => add(q, [x - (b.minX + b.maxX) / 2, 2 + row * (r + 0.5) - (b.minY + b.maxY) / 2]));
      const slot = put(slotAt(c)), round = put(across(shape.ring(-COLLAR)));
      pockets.push(slot);
      if (tabRaise) collars.push({ slot, base: round, top: round, high: tabRaise, lead: collarLead(COLLAR - c / 2) });
    }
    strokes.push(...strokeText(String(Math.round(c * 10)), 4.5, [x, H - 5], [1, 0], [0, 1]));
  });
  // The rows count up from the top, under the numbers.
  for (const r of [0, 1]) for (let k = 0; k <= r; k++) {
    const x = 3 + 1.8 * k, y = 2 + row * (1.5 - r);
    strokes.push([[x, y - 2], [x, y + 2]]);
  }
  const outline = roundCorners([[0, 0], [W, 0], [W, H], [0, H]], 2);
  const tile = {
    name: "fit tile", kind: "tile", print: true,
    paths: [{ layer: "cut", closed: true, pts: outline }, ...marked(pockets, strokes)],
    body: { t, outer: outline, inner: outline, openings: [], pockets, collars, deep, strokes },
  };
  const handles = [0, RIDGE_MM].map((high, i) => {
    const { outline: pts, solids, cuts } = tabHandle(shape, { long, tw, teeth: teethAt(long, high), notches: i + 1, lean: tabLean, play: TAB_PLAY });
    return { name: high ? "ridged tab" : "smooth tab", kind: "gauge", print: true, paths: [{ layer: "cut", closed: true, pts }], solids, cuts };
  });
  return [tile, ...handles];
}

/** A panel's slots and numbers as lines, for the Flat view. */
export const marked = (pockets, strokes) => [
  ...pockets.map((pts) => ({ layer: "mark", closed: true, pts })),
  ...strokes.map((pts) => ({ layer: "mark", closed: false, pts })),
];

/** How much of each seam the corner test keeps, from the corner, and how much panel it leaves beside a slot, mm. */
const CORNER_MM = 20, BESIDE = 4;

/**
 * One corner of the design to print before the rest: the panels round a
 * connector, trimmed, their openings left out so the pieces hold together.
 * @param {object} con  a connector, from connectorAt
 * @param {(panel: number) => { body: PanelBody, name: string }} partOf
 */
export function cornerPanels(con, partOf) {
  const flip = ([x, y]) => [-x, y];
  // Cut square to each seam, all at one distance, so the ends of both its panels line up.
  const far = Math.max(CORNER_MM, ...con.arms.flatMap(({ corner, slot, sides }) => slot.flatMap((q) => sides.map(({ along }) => dot(sub(q, corner), along) + BESIDE))));
  return con.arms.map(({ panel, corner, mid, center, sides }) => {
    const { body, name } = partOf(panel.id), from = flip(corner);
    // A wide corner's two cuts meet a long way in.
    const ways = [...sides.map(({ along }) => [flip(along), far]), [unit(flip(mid)), far + BESIDE]];
    const trim = (poly) => (isConvex(poly) ? ways.reduce((left, [way, d]) => cutBy(left, add(from, mul(way, d)), mul(way, -1)), poly) : poly);
    const outer = trim(body.outer), inner = trim(body.inner), c = flip(center);
    const pockets = body.pockets.filter((p) => pointInPoly(c, p)), collars = body.collars.filter((x) => pockets.includes(x.slot));
    const room = insetEdges(inner, inner.map(() => 1));
    const strokes = grouped(body.strokes).filter((g) => g.flat().every((q) => pointInPoly(q, room))).flat();
    return {
      name: `corner of ${name}`, kind: "corner", panel: panel.id, print: true,
      paths: [{ layer: "cut", closed: true, pts: outer }, ...marked(pockets, strokes)],
      body: { ...body, outer, inner, openings: [], pockets, collars, strokes },
    };
  });
}

/** Strokes in groups that lie together, so a number is kept or left whole. */
function grouped(strokes) {
  const groups = [];
  for (const line of strokes) {
    const near = (g) => g.some((o) => o.some((p) => line.some((q) => len(sub(p, q)) < 4)));
    const hits = groups.filter(near);
    for (const g of hits) groups.splice(groups.indexOf(g), 1);
    groups.push([...hits.flat(), line]);
  }
  return groups;
}
