/**
 * Printed connectors: one piece where edges meet, holding every panel there
 * by one tab.
 *
 * A connector stands on a flat base that faces the middle of the shape, the
 * side nobody sees, and prints in that pose, without supports unless its tabs
 * are thin and lean far over (needsSupports). Seen along
 * its axis the panels round a vertex never overlap, so everything under
 * them is open and each part can rise straight up from the bed:
 *
 * - **Tabs** go through the panels, one each, square to it. Seen along
 *   itself a tab follows its panel's corner: two flanks beside the corner's
 *   sides and a back toward the opening, so it leaves the opening more room
 *   than a rectangle that holds as well.
 * - **Feet** carry the tabs: walls straight up from the base to a sloping
 *   shoulder the panel sits on.
 * - **The base** ties the feet together. It is thin, so it's strong in its
 *   own plane, where the panels pull, and bends a little out of it, which
 *   lets a panel find its tabs. A link runs between neighbouring feet: flat
 *   between low ones, and a wall partway up between tall ones, which would
 *   snap off on their own. Its underside carries the connector's letter.
 *
 * Local coordinates: x and y in the base, z along the axis toward the
 * vertex, z = 0 on the print bed.
 */

import { fromFaceFrame } from "../faceframe.js";
import { add, sub, mul, dot, unit, len, leftNormal, cutBy, area, centroid, convexHull, offsetPolygon, pointInPoly, cornerRadii, roundCorners } from "./geom2.js";
import { bodiesOverlap, hullBody } from "./bodies.js";
import { loft, strokeRings } from "./prism.js";
import { postTo } from "./sprues.js";
import { strokeText, textWidth } from "./font.js";

const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const add3 = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul3 = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit3 = (a) => mul3(a, 1 / Math.hypot(...a));

/** Base thickness, the links' height, and the links' width, mm. */
const BASE = 1.2, LINK = 2, LINK_W = 4;
/** How far up its foot a link reaches. */
const BRACE = 0.7;
/** Feet steeper than this get a ledge behind their crest. */
const LEDGE_LEAN = 0.7;
/** A tab leaning further than this from upright loses its underside. */
export const LEAN_MAX = (50 * Math.PI) / 180;
/** Panels steeper than this to the axis leave no room for a foot. */
const STEEP = Math.cos((85 * Math.PI) / 180);
/** A shoulder keeps this far from its panel's edges, mm. */
const EDGE_GAP = 0.3;
/** A slot is taken to be this much wider than its tab all round, whatever Fit says, so a new Fit moves no tab: the connectors printed still fit. */
const FIT_ROOM = 0.05;
/**
 * How a connector's tabs may be shaped, best for the openings first: to the
 * corner, and in a wide corner at most this many times as wide as a clip's
 * tab, or plain (0). Wide tabs crowd each other along a short edge, and in a
 * tab only `tw` deep they would leave too little depth.
 */
export const tabWidths = (tw) => [...new Set([...[1.8, 1.2].map((x) => Math.max(1, Math.min(x, tw / 2))), 0])];
/** Of a tab's width, the most its corners are eased by. */
const EASE = 0.15;
/** A corner tab's tip is no narrower than TIP, and its ends stand square for END, mm. */
const TIP = 1.6, END = 0.6;
/** A corner's side closer than this to the way down the slope, or to level (as cosines), can't be a flank. */
const SKEW = 0.2, LEVEL = 0.05;
/** Letter: how deep and how wide its strokes are cut into the base. */
const CUT = 0.4, STROKE = 0.7;
/** A bottom rim is drawn in by this, for the first layer's squash. */
export const RIM = 0.4;
/**
 * Half a layer of 0.2 mm. Slicers draw each layer as the shape is halfway up
 * it, so on a sloping side its edge stands out by what the side runs in over
 * this height.
 */
export const LAYER_STEP = 0.1, LAYER = 2 * LAYER_STEP;

/**
 * A collar round a tab's hole, mm: the least it stands out from the tab's
 * shape, how far it stays from the seam's plane, and the lowest worth making.
 */
export const COLLAR = 1;
const COLLAR_GAP = 0.2, COLLAR_LEAST = 0.6;
/** How much of a foot, down from its top, is tried against the collars beside it, mm. */
const DROP = 10;
/** A tab this long that hangs over further than this needs supports, in mm and from upright. */
const HANG_LONG = 2, HANG_MAX = (60 * Math.PI) / 180;

/** Shoulder round a tab, by clip size. */
export const LIPS = Object.freeze({ small: 1, medium: 1.5, large: 2 });

/** The direction closest to all of `normals`: the middle of the smallest cap that holds them. */
function axisOf(normals) {
  let best = null, least = -Infinity;
  const attempt = (n) => {
    const m = Math.min(...normals.map((p) => dot3(p, n)));
    if (m > least + 1e-9) [best, least] = [n, m];
  };
  for (let i = 0; i < normals.length; i++) {
    for (let j = i + 1; j < normals.length; j++) {
      const s = add3(normals[i], normals[j]);
      if (Math.hypot(...s) > 1e-6) attempt(unit3(s));
      for (let k = j + 1; k < normals.length; k++) {
        const c = cross3(sub3(normals[i], normals[j]), sub3(normals[k], normals[j]));
        if (Math.hypot(...c) < 1e-9) continue;
        attempt(unit3(c));
        attempt(mul3(unit3(c), -1));
      }
    }
  }
  return { axis: best, least };
}

/**
 * A tab's outline in its own axes, x down the slope and y across, about its
 * middle. `ring(inset, back)` is the outline drawn in by `inset` (out when
 * negative), its low side by `back` more: always as many points,
 * counter-clockwise from the high side, the first and last being its ends.
 * `flanks` are the ring's edges that take teeth, `radii` how far its corners
 * are eased.
 * @typedef {{ ring: (inset?: number, back?: number) => number[][], flanks: number[], deep: number, wide: number, radii?: number[] }} TabShape
 */

/** The corners of a slot for this tab: eased as the tab's are, about the same centres. `grow`: how far the slot stands clear of it. */
export const slotRadii = (shape, grow) => (shape.radii ?? shape.ring().map(() => 0)).map((r) => (r > 0 ? Math.max(0, r + grow) : 0));

/** A plain tab, tw down the slope and w across it. @returns {TabShape} */
export function plainTab(w, tw) {
  const ring = (inset = 0, back = 0) => {
    const x0 = inset - tw / 2, x1 = tw / 2 - inset - back, y = w / 2 - inset;
    return [[x0, -y], [x1, -y], [x1, y], [x0, y]];
  };
  return { ring, flanks: [0, 2], deep: tw, wide: w };
}

/**
 * A tab shaped to its corner, as large as a plain one: its flanks run along
 * the corner's two sides, its back lies square across, and what would be
 * sharp is cut off. Null where the slope runs too far to one side.
 * @param {{ a: number, b: number, e: number }[]} sides  each side's inward
 *   normal in the tab's axes, and how far from the side the flank stays
 * @returns {{ shape: TabShape, x: number, y: number } | null}  x, y: the
 *   tab's middle, from the panel's corner
 */
function cornerTab(sides, w, tw, wide) {
  const [lo, hi] = sides[0].b > 0 ? sides : [sides[1], sides[0]];
  if (!(lo.b > LEVEL && hi.b < -LEVEL && lo.a > SKEW && hi.a > SKEW)) return null;
  // Across, the tab lies between y = -(s·x - k) of one side and y = s·x - k of the other.
  const [L, H] = [lo, hi].map(({ a, b, e }) => ({ s: a / Math.abs(b), k: e / Math.abs(b), n: 1 / Math.abs(b) }));
  const xAt = (width) => (width + L.k + H.k) / (L.s + H.s);
  const x0 = xAt(TIP);
  const outline = (x1) => {
    const xe = Math.min(xAt(wide), x1 - END), end = [L, H].map(({ s, k }) => s * xe - k);
    return (inset, back) => {
      const low = x1 - inset - back, [l, h] = [L, H].map(({ s, k, n }, i) => {
        const y = (x) => s * x - k - n * inset, cap = end[i] - inset;
        // Where the flank meets the square end, or just short of the back.
        const x = Math.min((cap + k + n * inset) / s, low - 0.1);
        return { tip: y(x0 + inset), x, y: y(x), back: Math.min(cap, y(low)) };
      });
      return [[x0 + inset, -l.tip], [l.x, -l.y], [low, -l.back], [low, h.back], [h.x, h.y], [x0 + inset, h.tip]];
    };
  };
  let near = x0 + 2 * END, far = near + w * tw;
  for (let i = 0; i < 40; i++) {
    const x1 = (near + far) / 2;
    if (area(outline(x1)(0, 0)) < w * tw) near = x1;
    else far = x1;
  }
  const at = outline(far), [x, y] = centroid(at(0, 0)), ys = at(0, 0).map((q) => q[1]);
  return {
    x, y,
    shape: { ring: (inset = 0, back = 0) => at(inset, back).map(([p, q]) => [p - x, q - y]), flanks: [0, 4], deep: far - x0, wide: Math.max(...ys) - Math.min(...ys) },
  };
}

/**
 * The connector for some of the panel corners at a vertex; null when it
 * can't be made (fewer than two, or a panel too steep).
 * @param {{ panel: object, k: number, trims: number[], most?: number, seams?: object[] }[]} corners
 *   panel, its corner's index, and how far the two sides there (before the
 *   corner, after it) are cut back; most: how high a collar the panel may
 *   have there, and seams: what it has to clear (collarOf)
 * @param {{ w: number, tw: number, c: number, web: number, lip: number, wide: number, corner?: number, longOf: (raise: number) => number }} d
 *   w × tw: what a tab has to hold with; c: how much wider its slot is;
 *   wide: one of tabWidths; corner: how far to ease a tab's corners, mm,
 *   less on a narrow tab, whose flanks need their length for teeth;
 *   longOf: a tab's length, by the height of its hole's collar
 * @param {object[]} [around]  every corner at the vertex, with those left out
 */
export function connectorAt(vertex, corners, d, around = corners) {
  if (corners.length < 2) return null;
  const { axis, least } = axisOf(corners.map((q) => q.panel.frame.normal));
  if (!axis || least < STEEP) return null;
  const origin = fromFaceFrame(corners[0].panel.frame, ...corners[0].panel.outline[corners[0].k]);
  const ax = unit3(cross3(Math.abs(axis[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0], axis)), ay = cross3(axis, ax);
  // Heights are from the vertex until the base's depth is known.
  const flat = (p) => { const q = sub3(p, origin); return [dot3(q, ax), dot3(q, ay), dot3(q, axis)]; };
  const turn = (q) => [dot3(q, ax), dot3(q, ay), dot3(q, axis)];

  const arms = corners.map(({ panel, k, trims, most = 0, seams }) => {
    const P = panel.outline, n = P.length, v = P[k], f = panel.frame;
    const into = unit(sub(P[(k + 1) % n], v)), back = unit(sub(P[(k - 1 + n) % n], v));
    // Inward normals of the corner's two sides, and the way between them.
    const m1 = [-into[1], into[0]], m0 = [back[1], -back[0]];
    const mid = unit(len(add(m0, m1)) > 1e-6 ? add(m0, m1) : into), rise = dot(mid, m0);
    // The tab stands square to the slope, so its foot's low side is level;
    // on a slope too slight to matter it faces the vertex.
    const lean = Math.acos(Math.min(1, dot3(f.normal, axis)));
    const down = [-dot3(axis, f.u), -dot3(axis, f.w)];
    const g = lean > 0.17 ? unit(down) : mid, h = [-g[1], g[0]];
    const on = ([x, y]) => add(mul(g, x), mul(h, y));
    // As near the vertex as it goes with wood beside the slot, and the
    // shoulder clear of the next panel.
    const sides = [[m0, trims[0]], [m1, trims[1]]];
    const fitted = d.wide > 0 && cornerTab(sides.map(([m, trim]) => ({ a: dot(m, g), b: dot(m, h), e: Math.max(trim + d.web + FIT_ROOM, EDGE_GAP + d.lip) })),
      d.w, d.tw, d.w * (lean > LEAN_MAX ? 1 : d.wide));
    const shape = fitted ? fitted.shape : plainTab(d.w, d.tw);
    if (d.corner > 0) shape.radii = cornerRadii(shape.ring(), Math.min(d.corner, EASE * d.tw));
    let off = fitted && on([fitted.x, fitted.y]);
    if (!off) {
      const past = (ring, m) => Math.max(...ring.map((q) => -dot(on(q), m)));
      off = mul(mid, Math.max(...sides.flatMap(([m, trim]) => [trim + d.web + past(shape.ring(-FIT_ROOM), m), EDGE_GAP + past(shape.ring(-d.lip), m)])) / rise);
    }
    const center = add(v, off), at = (q) => add(center, on(q));
    const pad = shape.ring(-d.lip).map(at);
    // Round a raised hole the shoulder is lower, by the collar that stands on it.
    const risen = most > 0 && collarOf(most, d.lip, (out) => shape.ring(-out).map(at), seams);
    const collar = risen && !hangsOver({ lean, shape, long: d.longOf(risen.high) }) ? risen : null, raise = collar?.high ?? 0, out = collar?.out ?? d.lip;
    const rim = collar ? shape.ring(-out).map(at) : pad, below = (q) => sub3(fromFaceFrame(f, ...q), mul3(f.normal, raise));
    return {
      panel, k, center, mid, shape, slot: shape.ring(-d.c / 2).map(at), pad, rim, out, raise, long: d.longOf(raise), top: rim.map((q) => flat(below(q))), lean,
      far: len(off), corner: v, sides: [{ along: back, m: m0, trim: trims[0] }, { along: into, m: m1, trim: trims[1] }],
      // The tab's own axes, in local directions.
      c3: flat(below(center)),
      g3: turn(add3(mul3(f.u, g[0]), mul3(f.w, g[1]))), h3: turn(add3(mul3(f.u, h[0]), mul3(f.w, h[1]))), n3: turn(f.normal),
    };
  });
  arms.sort((p, q) => Math.atan2(p.c3[1], p.c3[0]) - Math.atan2(q.c3[1], q.c3[0]));

  // The panels' inside faces over the base, as wedges round the vertex.
  const wedges = around.map(({ panel: { outline: P, frame: f }, k }) => {
    const [into, back] = [P[(k + 1) % P.length], P[(k - 1 + P.length) % P.length]].map((q) => {
      const [x, y] = sub(q, P[k]);
      return turn(add3(mul3(f.u, x), mul3(f.w, y)));
    });
    return { into, back, n: turn(f.normal) };
  });
  const roof = roofOf(wedges);
  const collars = arms.map((a) => (a.raise ? hullBody(a.pad.map((q) => flat(fromFaceFrame(a.panel.frame, ...q))), a.top) : null));
  arms.forEach((a, i) => { a.ledge = ledgeBehind(a, roof, collars.filter((x, j) => x && j !== i)); });

  const plate = convexHull(arms.flatMap((a) => [...a.top, ...a.ledge].map(([x, y]) => [x, y])));
  // The base goes as high as the panels over it allow: lowest at a corner of
  // the plate, or where an edge of the shape leaves it.
  let low = Math.min(0, ...arms.flatMap((a) => a.top.map((p) => p[2])));
  for (const { into: [x, y, z] } of wedges) {
    const r = rayOut(plate, [x, y]);
    if (r !== null) low = Math.min(low, r * z);
  }
  const z0 = low - LINK;
  for (const a of arms) {
    a.top = a.top.map(([x, y, z]) => [x, y, z - z0]);
    a.ledge = a.ledge.map(([x, y, z]) => [x, y, z - z0]);
    a.c3 = [a.c3[0], a.c3[1], a.c3[2] - z0];
  }
  const world = ([x, y, z]) => add3(origin, add3(add3(mul3(ax, x), mul3(ay, y)), mul3(axis, z + z0)));
  return { vertex, arms, plate, world, roof: (q) => roof(q) - z0 };
}

/**
 * How high a collar the hole for a tab can have, `most` or less by whole
 * layers, and how far it stands out from the tab's shape at the top. Inward,
 * the panels either side of a seam close in on each other, so beside a sharp
 * edge it's lower, and narrower than the shoulder's lip. Null where there's
 * no room for one.
 * @param {(out: number) => number[][]} ringAt  the tab's outline on its panel, let out by this much
 * @param {{ from: number[], m: number[], trim: number, slope: number }[]} seams
 *   the panel's sides: a point, the way in, how far it's cut back, and how
 *   much further in the seam's plane is for each mm below the inside face
 */
function collarOf(most, lip, ringAt, seams) {
  const clear = (high, out) => ringAt(out).every((q) => seams.every(({ from, m, trim, slope }) => dot(sub(q, from), m) > trim + slope * high + COLLAR_GAP - 1e-6));
  for (let n = 0, high; (high = Math.round((most - n * LAYER) * 1e6) / 1e6) >= COLLAR_LEAST; n++) {
    if (!clear(high, COLLAR)) continue;
    let out = COLLAR, over = lip;
    if (clear(high, lip)) return { high, out: lip };
    for (let i = 0; i < 12; i++) {
      const half = (out + over) / 2;
      if (clear(high, half)) out = half;
      else over = half;
    }
    return { high, out };
  }
  return null;
}

/** Height of the panels' inside faces over a point of the base, from the vertex; as low as can be where there is none. */
function roofOf(wedges) {
  const turnTo = ([ax, ay], [bx, by]) => {
    const a = Math.atan2(ax * by - ay * bx, ax * bx + ay * by);
    return a < 0 ? a + 2 * Math.PI : a;
  };
  return ([x, y]) => {
    if (Math.hypot(x, y) < 1e-9) return 0;
    // Counter-clockwise from the side after the corner to the one before.
    const w = wedges.find(({ into, back }) => turnTo(into, [x, y]) <= turnTo(into, back) + 1e-9);
    return w && w.n[2] > 0.02 ? -(w.n[0] * x + w.n[1] * y) / w.n[2] : -Infinity;
  };
}

/**
 * A steep foot would end in a blade at its high side. The two corners of a
 * flat ledge behind it, toward the vertex, as large as the panels and the
 * other holes' collars allow; none on a gentle slope.
 */
function ledgeBehind(a, roof, collars) {
  if (a.lean < LEDGE_LEAN) return [];
  const [p, q] = [a.top[0], a.top.at(-1)], back = unit([-a.g3[0], -a.g3[1]]);
  // Narrower than the foot where the next panels close in on it.
  const mid = mul3(add3(p, q), 0.5);
  let best = [], most = 0;
  for (const deep of [1.5, 1.2, 0.9, 0.6]) {
    for (const wide of [1, 0.75, 0.5, 0.25]) {
      if (deep * (0.5 + wide) <= most) continue;
      const ends = [p, q].map((r) => {
        const at = add3(mid, mul3(sub3(r, mid), wide));
        return [...add(at.slice(0, 2), mul(back, deep)), r[2]];
      });
      const ring = [ends[0], p, q, ends[1]], under = collars.length && hullBody(ring.map(([x, y, z]) => [x, y, z - DROP]), ring);
      if ([...ends, mul3(add3(...ends), 0.5)].every((r) => roof(r) > r[2] + 0.2) && !collars.some((x) => bodiesOverlap(under, x, -COLLAR_GAP))) [best, most] = [ends, deep * (0.5 + wide)];
    }
  }
  return best;
}

/** How far along `dir` (not a unit) from the origin the polygon's edge is; null when the origin is outside. */
function rayOut(poly, dir) {
  let far = null;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], e = sub(poly[(i + 1) % poly.length], a), den = dir[0] * e[1] - dir[1] * e[0];
    if (Math.abs(den) < 1e-12) continue;
    const r = (a[0] * e[1] - a[1] * e[0]) / den, s = (a[0] * dir[1] - a[1] * dir[0]) / den;
    if (r > 0 && s >= -1e-9 && s <= 1 + 1e-9) far = Math.max(far ?? 0, r);
  }
  return far;
}

/** The connector's parts as convex bodies in the model, to test for overlaps. */
export function connectorBodies(con) {
  const low = (ring) => ring.map(([x, y]) => con.world([x, y, 0]));
  return [
    ...con.arms.map((a) => hullBody(low(a.top), a.top.map(con.world))),
    ...con.arms.filter((a) => a.ledge.length).map((a) => {
      const ring = [a.ledge[0], a.top[0], a.top.at(-1), a.ledge[1]];
      return hullBody(low(ring), ring.map(con.world));
    }),
    hullBody(low(con.plate), con.plate.map(([x, y]) => con.world([x, y, BASE]))),
    ...linksOf(con).map(({ strip, top }) => hullBody(low(strip), top.map(con.world))),
  ];
}

/** The collars its tabs' holes have, the same way. */
export const collarBodies = (con) => con.arms.filter((a) => a.raise).map(({ panel: { frame: f }, pad, rim, raise }) =>
  hullBody(pad.map((q) => fromFaceFrame(f, ...q)), rim.map((q) => sub3(fromFaceFrame(f, ...q), mul3(f.normal, raise)))));

/**
 * Sort connectors into kinds: the same piece, turned. A mirror image is
 * another kind.
 * @returns {{ letter: string, con: object, uses: { con: object, first: number }[], even: boolean }[]}
 *   first: which of the use's arms stands where the kind's first arm does;
 *   even: every arm is like every other, so it fits whichever way it's turned
 */
export function connectorKinds(cons, letterOf) {
  const kinds = [];
  for (const con of cons) {
    const first = kinds.map((kind) => turnOnto(kind.con, con)).findIndex((r) => r >= 0);
    if (first >= 0) kinds[first].uses.push({ con, first: turnOnto(kinds[first].con, con) });
    else kinds.push({ con, uses: [{ con, first: 0 }], even: con.arms.every((_, r) => matches(con, con, r)) });
  }
  return kinds.map((kind, i) => ({ ...kind, letter: letterOf(i) }));
}

const turnOnto = (a, b) => (a.arms.length === b.arms.length ? b.arms.findIndex((_, r) => matches(a, b, r)) : -1);

/** Is `b`, from its arm r on, the same piece as `a`, to 0.02 mm? */
function matches(a, b, r) {
  const turned = (con, from) => {
    const [x, y] = unit(con.arms[from].c3.slice(0, 2));
    return (p) => [p[0] * x + p[1] * y, p[1] * x - p[0] * y, p[2]];
  };
  const ta = turned(a, 0), tb = turned(b, r), n = a.arms.length;
  return a.arms.every((arm, i) => {
    const { top } = b.arms[(i + r) % n];
    return arm.top.length === top.length && arm.top.every((p, k) => Math.hypot(...sub3(ta(p), tb(top[k]))) < 0.02);
  });
}

/** Where use `first` of a kind stands: kind's local coordinates to the model. */
export function standing(kind, { con, first }) {
  const [x0, y0] = unit(kind.con.arms[0].c3.slice(0, 2)), [x1, y1] = unit(con.arms[first].c3.slice(0, 2));
  const c = x0 * x1 + y0 * y1, s = x0 * y1 - y0 * x1;
  return ([x, y, z]) => con.world([x * c - y * s, x * s + y * c, z]);
}

/**
 * A connector as closed convex solids to join, and the strokes of its letter
 * to cut out of the base, as triangles in local coordinates.
 * @param {{ con: object, letter: string, even: boolean }} kind
 * @param {{ tw: number, teethOn: (long: number) => number[][], sprues?: boolean }} d
 *   teethOn: a tab's tooth profile from the shoulder up, by its length, as
 *   [height, how far out]; sprues: with posts that hold up the ends of
 *   steep tabs; made: for printed panels, where leaning tabs are thinned by
 *   what their layers add, so Fit means the same however far one leans;
 *   play: how much smaller than its shape a tab is all round
 */
export function connectorSolids({ con, letter, even }, { tw, teethOn, sprues = false, made = false, play = 0 }) {
  const posts = [];
  const add_ = [upright(con.plate, ringAt(con.plate, BASE))];
  for (const a of con.arms) {
    const [l0, l1] = a.ledge, n = a.top.length;
    const top = l0 ? [l0, ...a.top, l1] : a.top;
    add_.push(upright(top.map(([x, y]) => [x, y]), top, l0 && [[0, 1, n, n + 1], a.top.map((_, i) => i + 1)]));
    const place = (x, y, z) => add3(a.c3, add3(add3(mul3(a.g3, x), mul3(a.h3, y)), mul3(a.n3, z)));
    const slope = undercut(a);
    add_.push(...tabSolids(a.shape, place, { t: a.long, tw, teeth: teethOn(a.long), slope, thin: made ? thinning(a.lean) : 0, play }));
    if (sprues && a.lean > LEAN_MAX) posts.push(...postsFor(con, a, slope, place));
  }
  for (const { strip, top } of linksOf(con)) add_.push(loft([ringAt(strip, RIM), top]));
  return { solids: add_, cuts: letterCuts(con, letter, even), posts };
}

/** Posts under a steep tab: one near its end, two when it's wide. */
function postsFor(con, a, slope, place) {
  // The tab as it is where the points go in: cut back below, and narrower there on a corner tab.
  const z = a.long - 0.45, ring = a.shape.ring(0.15, slope * z), low = Math.max(...ring.map((q) => q[0]));
  const ys = ring.filter((q) => q[0] > low - 0.3).map((q) => q[1]), lo = Math.min(...ys), hi = Math.max(...ys);
  const out = unit(a.g3.slice(0, 2));
  return (hi - lo > 5 ? [lo + 1, hi - 1] : [(lo + hi) / 2]).map((y) => postTo(place(low - 0.25, y, z), out, con.plate));
}

/** A flat ring at height z. */
const ringAt = (ring, z) => ring.map(([x, y]) => [x, y, z]);

/** Up from the bed to `top` with its rim drawn in, if it's wide enough to spare it. */
function upright(ring, top, caps) {
  const inner = offsetPolygon(ring, -RIM);
  const spare = area(inner) > 0.3 * area(ring) && inner.every((q) => pointInPoly(q, ring));
  return loft([ringAt(spare ? inner : ring, 0), ringAt(ring, RIM), top], caps);
}

/** What a tab leaning this far loses from its high side and its low one, mm: the steps its layers leave there. */
const thinning = (lean) => LAYER_STEP * Math.sin(lean);

/**
 * A tab like a connector's on a handle, to try in the fit strip: it prints
 * standing, as a connector does, so its teeth come out the same. Its outline
 * from above, and the solids to join and to cut.
 * @param {TabShape} shape
 * @param {{ long: number, tw: number, teeth: number[][], notches: number, lean?: number, play?: number }} d
 *   lean: how far the tab leans from upright, as on the connector;
 *   play: how much smaller than its shape it is all round
 */
export function tabHandle(shape, { long, tw, teeth, notches, lean = 0, play = 0 }) {
  const W = Math.max(18, shape.wide + 8) / 2, D = Math.max(12, shape.deep + 6) / 2, step = 4;
  // The top slopes down to the notches, the tab square to it.
  const c = Math.cos(lean), s = Math.sin(lean), H = lean ? 5 + D * (s / c) : 8, high = H + D * (s / c);
  const block = [[-W, -D], [W, -D], [W, D], [-W, D]];
  const grooves = Array.from({ length: notches }, (_, i) => (i - (notches - 1) / 2) * step);
  // Across the handle, tip away from the notches.
  const place = (x, y, z) => [y, -x * c - z * s, H - x * s + z * c];
  return {
    outline: [[-W, -D], ...grooves.flatMap((x) => [[x - 1, -D], [x - 1, 1.5 - D], [x + 1, 1.5 - D], [x + 1, -D]]), [W, -D], [W, D], [-W, D]],
    solids: [upright(block, block.map(([x, y]) => [x, y, H + y * (s / c)])), ...tabSolids(shape, place, { t: long, tw, teeth, thin: thinning(lean), play })],
    cuts: grooves.map((x) => {
      const ring = [[x - 1, -D - 1], [x + 1, -D - 1], [x + 1, 1.5 - D], [x - 1, 1.5 - D]];
      return loft([ringAt(ring, -1), ringAt(ring, high + 1)]);
    }),
  };
}

/** The links between neighbouring feet: each one's outline on the base, and its top. */
function linksOf(con) {
  const n = con.arms.length, out = [];
  for (let i = 0; i < (n === 2 ? 1 : n); i++) {
    const a = con.arms[i], b = con.arms[(i + 1) % n], p = a.c3.slice(0, 2), q = b.c3.slice(0, 2), pq = sub(q, p);
    if (len(pq) < 1e-6) continue;
    const side = mul(unit([-pq[1], pq[0]]), LINK_W / 2);
    const strip = clipTo([sub(p, side), sub(q, side), add(q, side), add(p, side)], con.plate);
    if (strip.length < 3 || area(strip) < 0.1) continue;
    // Its top runs straight from one foot's height to the other's.
    const [zp, zq] = [a, b].map(braceOf), tall = roofOver(con, a, b, zp, zq);
    const height = (r) => (tall ? Math.max(LINK, zp + (zq - zp) * Math.min(1, Math.max(0, dot(sub(r, p), pq) / dot(pq, pq)))) : LINK);
    out.push({ strip, top: strip.map((r) => [...r, height(r)]) });
  }
  return out;
}

/** How high a link meets a foot, when the panels leave it room. */
const braceOf = (a) => Math.max(LINK, BRACE * Math.min(...a.top.map((r) => r[2])));

/** Would every foot stand up to use: no post rising free more than four times its thickness? */
export function sturdy(con) {
  const n = con.arms.length;
  return con.arms.every((a, i) => {
    // On average, from its high side to its low one.
    const plan = a.top.map(([x, y]) => [x, y]), level = plan.map((q) => dot(q, leftNormal(unit(a.g3.slice(0, 2)))));
    const thick = area(plan) / (Math.max(...level) - Math.min(...level)) + (a.ledge.length ? 0.6 : 0);
    const h = Math.min(...a.top.map((r) => r[2]));
    const held = [con.arms[(i + 1) % n], con.arms[(i - 1 + n) % n]].some((b) => b !== a && roofOver(con, a, b, braceOf(a), braceOf(b)));
    return h - (held ? braceOf(a) : LINK) <= 4 * thick;
  });
}

/** Do the panels stay clear above a wall from height zp at one arm to zq at another? */
function roofOver(con, a, b, zp, zq) {
  const p = a.c3, q = b.c3, side = mul(unit([p[1] - q[1], q[0] - p[0]]), LINK_W / 2);
  return Array.from({ length: 13 }, (_, i) => i / 12).every((f) => [-1, 0, 1].every((k) => {
    const at = add(add(mul(p.slice(0, 2), 1 - f), mul(q.slice(0, 2), f)), mul(side, k));
    return zp + (zq - zp) * f < con.roof(at) - 0.3;
  }));
}

/** How fast the underside of a steep tab, `deep` down the slope, is cut back, so it prints on its own; less where too little tab would be left. */
function undercut({ lean, long, shape: { deep } }) {
  const over = lean - LEAN_MAX;
  return over > 0 ? Math.min(Math.tan(over), Math.max(0, deep - Math.max(1.2, 0.4 * deep)) / long) : 0;
}

/** Does a tab hang over too far to print without supports? Short ones do without. */
const hangsOver = (a) => a.long >= HANG_LONG && a.lean - Math.atan(undercut(a)) > HANG_MAX;

/** Does any of the connector's? */
export const needsSupports = (con) => con.arms.some(hangsOver);

/**
 * A tab, sunk into its foot, with teeth on its flanks. The teeth bite over
 * the same length on every shape of tab, that of a plain one's side, so Grip
 * means the same on each.
 * @param {TabShape} shape
 * @param {(x: number, y: number, z: number) => number[]} stand  from the tab's axes, z up from its foot
 * @param {{ t: number, tw: number, teeth: number[][], slope?: number, thin?: number, play?: number }} d
 *   slope: how fast its low side draws in; thin: how far its high side and its low one are moved in;
 *   play: how far all of its sides are
 */
function tabSolids(shape, stand, { t, tw, teeth, slope = 0, thin = 0, play = 0 }) {
  const lead = Math.min(0.5, 0.3 * t), nip = 0.3;
  const { radii } = shape, eased = (ring) => (radii ? roundCorners(ring, radii) : ring);
  // The low side comes in by twice `thin` and the whole tab moves down by it, so each side loses it once.
  const place = (x, y, z) => stand(x + thin, y, z), back = (z) => slope * Math.max(0, z) + 2 * thin;
  const ring = (z, inset) => eased(shape.ring(play + inset, back(z))).map(([x, y]) => place(x, y, z));
  const out = [loft([ring(-0.8, 0), ring(0, 0), ring(t - lead, 0), ring(t, nip)])];
  const tip = shape.ring(play, back(t));
  for (const i of teeth.length ? shape.flanks : []) {
    const p = tip[i], q = tip[(i + 1) % tip.length], u = unit(sub(q, p)), o = [u[1], -u[0]];
    // Clear of the eased corners.
    const mid = mul(add(p, q), 0.5), half = Math.min(len(sub(q, p)), tw) / 2 - Math.max(nip, ...(radii ?? []));
    if (half < 0.3) continue;
    for (let k = 0; k < teeth.length; k += 2) {
      const [y0] = teeth[k], [y1, high] = teeth[k + 1], y2 = teeth[k + 2]?.[0] ?? t;
      const prof = [[-0.4, y0], [0, y0], [high, y1], [0, y2], [-0.4, y2]];
      out.push(loft([half, -half].map((s) => prof.map(([x, z]) => place(...add(mid, add(mul(u, s), mul(o, x))), z)))));
    }
  }
  return out;
}

/** The letter, readable from below, as large as the base has room for; a dot by the first arm when it matters which way round it goes. */
function letterCuts(con, letter, even) {
  const room = offsetPolygon(con.plate, -1);
  if (area(room) <= 0) return [];
  const middle = mul(con.plate.reduce(add, [0, 0]), 1 / con.plate.length), feet = con.arms.map((a) => a.c3.slice(0, 2));
  // In the middle and upright if it can be; else wherever it fits.
  const spots = [middle, ...feet.map((p) => mul(add(p, middle), 0.5)), ...feet];
  const strokes = [];
  search: for (const h of [8, 7, 6, 5, 4, 3, 2.5]) {
    const x = textWidth(letter, h) / 2, y = h / 2;
    for (const [i, c] of (h > 4 ? [middle] : spots).entries()) {
      for (let turn = 0; turn < (h > 4 && !i ? 1 : 6); turn++) {
        // Seen from under the bed, left and right change places.
        const a = (turn * Math.PI) / 6, u = [-Math.cos(a), Math.sin(a)], up = [Math.sin(a), Math.cos(a)];
        if (![[-x, -y], [x, -y], [x, y], [-x, y]].every(([p, q]) => pointInPoly(add(c, add(mul(u, p), mul(up, q))), room))) continue;
        strokes.push(...strokeText(letter, h, c, u, up));
        break search;
      }
    }
  }
  if (!even && strokes.length) {
    const p = con.arms[0].c3.slice(0, 2);
    if (pointInPoly(p, room)) strokes.push([add(p, [-0.4, 0]), add(p, [0.4, 0])]);
  }
  return strokeRings(strokes, STROKE).map((ring) => loft([ringAt(ring, -1), ringAt(ring, CUT)]));
}

/** A convex polygon cut down to what lies inside another, both counter-clockwise. */
const clipTo = (poly, by) =>
  by.reduce((out, p, i) => cutBy(out, p, leftNormal(sub(by[(i + 1) % by.length], p))), poly);
