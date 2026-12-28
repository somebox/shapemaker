/**
 * Sprues for a print plate, as on a model kit: runners on the bed from part
 * to part or to each other, wide in the middle and drawn to a point where they
 * touch a part, so the plate prints as one piece and none of it comes loose.
 * They follow the plate's rows, so alike parts are held alike: one from each
 * part to the next, and the rows tied to each other at both ends. Posts under
 * steep tabs (connectors.js) are part of them.
 */

import { add, sub, mul, dot, unit, len, leftNormal, bbox, apply, convexHull, polysOverlap, compareMm } from "./geom2.js";
import { loft } from "./prism.js";

/** A runner's width and height, and those of the points it ends in, mm. */
const RUN = { w: 3, h: 1.6 }, GATE = { w: 0.8, h: 0.9 };
/** The gate's own length, the taper behind it, and how far it reaches into the part. */
const NECK = 0.4, TAPER = 1.1, BITE = 0.25;
/** Runners keep this far from everything else. */
const CLEAR = 0.4;
/** Parts further apart than this are not joined to each other. */
const REACH = 60;
/** The longest runner worth having for a second hold, and how far from the first it has to be. */
const SECOND = 20, SPREAD = 3;
/** How far a runner may go straight out from a part before it bends. */
const OUT = [3, 5, 8, 12];
/** Facing sides with this much in common, mm, are joined in the middle, unless a runner elsewhere is shorter by more than this. */
const WIDE = 2, MIDDLE = 1;
/**
 * Slack for comparing lengths that come out equal on regular shapes, mm. As
 * with compareMm, rounding noise must not decide which runners a plate gets.
 */
const SLACK = 1e-6;
/** Room to leave for runners: between parts, and to the edge of the bed. */
export const SPRUE_GAP = 5, SPRUE_MARGIN = 7;

/**
 * Cross-sections along a runner's path: at a bend they lie in the mitre. Each
 * has its middle, a vector to its left as long as half its width, and its
 * height. An end that meets another runner (`whole`) keeps its full size.
 */
function sections({ path, whole }, room = 0) {
  const legs = path.slice(1).map((q, i) => ({ from: path[i], l: len(sub(q, path[i])), u: unit(sub(q, path[i])) }));
  const last = legs.length - 1, back = NECK + TAPER;
  const at = (k, s) => {
    const { from, u, l } = legs[k];
    const grown = [k === 0 && !whole[0] && s, k === last && !whole[1] && l - s].map((d) => (d === false ? 1 : (d - NECK) / TAPER));
    const f = Math.max(0, Math.min(1, ...grown));
    return { at: add(from, mul(u, s)), left: mul(leftNormal(u), (GATE.w + f * (RUN.w - GATE.w)) / 2 + room), h: GATE.h + f * (RUN.h - GATE.h) };
  };
  const bends = legs.slice(1).map((leg, i) => {
    const m = unit(add(leftNormal(legs[i].u), leftNormal(leg.u)));
    return { at: leg.from, left: mul(m, (RUN.w / 2 + room) / dot(m, leftNormal(leg.u))), h: RUN.h };
  });
  const end = legs[last].l, starts = whole[0] ? [NECK] : [NECK, back], ends = whole[1] ? [end - NECK] : [end - back, end - NECK];
  if (!last && starts[starts.length - 1] >= ends[0]) return [NECK, ...(whole[0] || whole[1] ? [] : [end / 2]), end - NECK].map((s) => at(0, s));
  return [...starts.map((s) => at(0, s)), ...bends, ...ends.map((s) => at(last, s))];
}

const outlineOf = (list) => [...list.map((s) => sub(s.at, s.left)), ...list.map((s) => add(s.at, s.left)).reverse()];

/** A runner as a closed solid, reaching into what it joins, its outline from above, and its sides, for others to join. */
function runner(way) {
  const { path, whole } = way, list = sections(way);
  const end = (s, p, q, k) => ({ ...s, at: add(p, mul(unit(sub(p, q)), whole[k] ? RUN.w / 2 : BITE)) });
  const all = [end(list[0], path[0], path[1], 0), ...list, end(list[list.length - 1], path[path.length - 1], path[path.length - 2], 1)];
  const sides = list.slice(1).flatMap((q, i) => {
    const p = list[i];
    return p.h < RUN.h || q.h < RUN.h ? [] : [[sub(p.at, p.left), sub(q.at, q.left)], [add(q.at, q.left), add(p.at, p.left)]];
  });
  return {
    solid: loft(all.map(({ at, left, h }) => [[...sub(at, left), 0], [...add(at, left), 0], [...add(at, left), h], [...sub(at, left), h]])),
    outline: outlineOf(all), sides,
  };
}

/** What has to stay free for a runner: its outline and some room, but for its two ends. */
const wayFor = (way) => outlineOf(sections(way, CLEAR));

/**
 * Places along edges, what they bound on their left, for a runner to start:
 * each with the way out. Edges that go on from one another count as one line,
 * so a curve has places too.
 */
function spotsOn(edges) {
  const lines = [];
  for (const [p, q] of edges) {
    const l = len(sub(q, p));
    if (l < 1e-6) continue;
    const u = unit(sub(q, p)), on = lines[lines.length - 1], prev = on?.[on.length - 1];
    if (prev && len(sub(prev.q, p)) < 1e-6 && dot(prev.u, u) > 0.8) on.push({ p, q, u, l });
    else lines.push([{ p, q, u, l }]);
  }
  return lines.flatMap((line) => {
    const total = line.reduce((n, e) => n + e.l, 0) + SLACK, n = Math.floor((total - 1) / 2) || (total >= 1.5 ? 1 : 0);
    return Array.from({ length: n }, (_, i) => {
      let s = ((i + 0.5) / n) * total, k = 0;
      while (k < line.length - 1 && s > line[k].l + 2 * SLACK) s -= line[k++].l;
      const { p, u } = line[k];
      return { at: add(p, mul(u, s)), out: [u[1], -u[0]] };
    });
  });
}

/**
 * A place moved along its way out onto what the part covers: a printed clip's
 * chamfer can put its back a little off the outline it's drawn with. Null when
 * there's nothing near.
 */
function settle({ at, out }, rings) {
  const cross = (a, b) => a[0] * b[1] - a[1] * b[0];
  let off = Infinity;
  for (const ring of rings) for (const [i, p] of ring.entries()) {
    const e = sub(ring[(i + 1) % ring.length], p), c = cross(out, e), d = sub(p, at);
    if (Math.abs(c) < 1e-9) continue;
    const along = cross(d, e) / c, on = cross(d, out) / c;
    if (on > -SLACK && on < 1 + SLACK && Math.abs(along) < Math.abs(off)) off = along;
  }
  if (Math.abs(off) > 1) return null;
  return Math.abs(off) < SLACK ? { at, out } : { at: add(at, mul(out, off)), out };
}

/** The middle of what two edges have in common, seen square across the gap between them; null when they don't face each other. */
function facing([p, q], [r, s]) {
  const l = len(sub(q, p)), u = unit(sub(q, p)), v = unit(sub(s, r));
  if (dot(u, v) > -0.99) return null;
  const [from, to] = [Math.max(0, dot(sub(s, p), u)), Math.min(l, dot(sub(r, p), u))];
  if (to - from < WIDE - SLACK) return null;
  const at = add(p, mul(u, (from + to) / 2)), k = dot(sub(at, r), v) / len(sub(s, r));
  return [{ at, out: [u[1], -u[0]] }, { at: add(r, mul(sub(s, r), k)), out: [v[1], -v[0]] }];
}

/** Halfway along a path. */
function middle(path) {
  const legs = path.slice(1).map((q, i) => len(sub(q, path[i])));
  let k = 0, s = legs.reduce((n, l) => n + l, 0) / 2;
  while (k < legs.length - 1 && s > legs[k]) s -= legs[k++];
  return add(path[k], mul(unit(sub(path[k + 1], path[k])), s));
}

/** What a leg needs at a bend with this cosine: the mitre's length along it. */
const mitre = (cos) => (RUN.w / 2) * Math.sqrt((1 - cos) / (1 + cos));

/**
 * @param {{ part: { grab: number[][][], feet: number[][][], posts?: { solids: number[][][][], foot: number[][], link: number[][] }[] }, tf: { a: number, t: number[] }, row?: number }[]} items
 *   grab: edges a runner may touch, the part on their left; feet: what the
 *   part covers near the bed; row: which of the plate's rows it's in
 * @param {{ w: number, h: number }} bed
 * @returns {null | { part: object, tf: object, solids: number[][][][], runners: number, posts: number, loose: number }}
 *   a part to draw with the rest; loose: groups that no runner could join
 */
export function spruesFor(items, bed) {
  const posts = items.flatMap(({ part, tf }, of) => (part.posts ?? []).map(({ solids, foot, link }) => ({
    of,
    foot: foot.map((p) => apply(tf, p)), link: link.map((p) => apply(tf, p)),
    solids: solids.map((tris) => tris.map((tri) => tri.map(([x, y, z]) => [...apply(tf, [x, y]), z]))),
  })));
  const covers = items.map(({ part, tf }) => part.feet.map((ring) => ring.map((p) => apply(tf, p))));
  const inWay = [...covers.flat(), ...posts.map((x) => x.link), ...posts.map((x) => x.foot)]
    .map((ring) => ({ ring, box: bbox(ring) }));
  const parts = items.map((_, i) => i);
  // What a runner can start from: the parts, their posts, the runners themselves.
  const nodes = [...items.map(({ part, tf }, i) => {
    const edges = part.grab.map((e) => e.map((p) => apply(tf, p))), onto = (x) => settle(x, covers[i]);
    return { edges, onto, spots: spotsOn(edges).map(onto).filter(Boolean), box: bbox(covers[i].flat()), whole: false, held: [] };
  }), ...posts.map(({ foot }, k) => {
    const self = inWay[inWay.length - posts.length + k], edges = foot.map((p, i) => [p, foot[(i + 1) % foot.length]]);
    return { edges, onto: (x) => x, spots: spotsOn(edges), box: self.box, whole: true, held: [], self };
  })];
  const apart = (a, b) => Math.hypot(Math.max(0, a.minX - b.maxX, b.minX - a.maxX), Math.max(0, a.minY - b.maxY, b.minY - a.maxY));

  const blocked = (ring, ...but) => {
    const box = bbox(ring);
    if (Math.min(box.minX, box.minY, bed.w - box.maxX, bed.h - box.maxY) < 1) return true;
    return inWay.some((o) => !but.includes(o) && apart(o.box, box) === 0 && polysOverlap(ring, o.ring));
  };
  /** A node's places with room to leave by; one that has none never gets any. */
  const open = (n) => {
    if (n.seen !== inWay.length) {
      n.spots = n.spots.filter(({ at, out }) => {
        const side = mul(leftNormal(out), GATE.w / 2 + CLEAR), [p, q] = [NECK, 2].map((s) => add(at, mul(out, s)));
        return !blocked([sub(p, side), sub(q, side), add(q, side), add(p, side)], n.self);
      });
      n.seen = inWay.length;
    }
    return n.spots;
  };
  /** The best of the ways between two nodes that nothing is in, but for the runners it joins. */
  const firstFree = (ways, a, b, tries) => {
    const whole = [a.whole, b.whole];
    return ways.sort((x, y) => compareMm(x.cost, y.cost)).slice(0, tries).map(({ path }) => ({ path, whole }))
      .find((way) => !blocked(wayFor(way), a.self, b.self));
  };
  /** Is this place away from the runners that hold a part already? */
  const away = (n, { at }) => n.whole || n.held.every((p) => len(sub(p, at)) > SPREAD - SLACK);
  /** The shortest free runner between two nodes, straight and square to both if it can be, from the middle of sides that face each other. */
  const straight = (a, b, { reach = REACH, fresh = false } = {}) => {
    const ways = [];
    const add = (p, q, less = 0) => {
      const d = sub(q.at, p.at), l = len(d);
      if (l < 2 - SLACK || l > reach + SLACK || (fresh && !(away(a, p) && away(b, q)))) return;
      const [x, y] = [dot(d, p.out) / l, -dot(d, q.out) / l];
      if (x > 0.7 && y > 0.7) ways.push({ path: [p.at, q.at], cost: l * (3 - x - y) - less });
    };
    for (const e of a.edges) for (const f of b.edges) {
      const mid = facing(e, f), p = mid && a.onto(mid[0]), q = mid && b.onto(mid[1]);
      if (p && q) add(p, q, MIDDLE);
    }
    for (const p of open(a)) for (const q of open(b)) add(p, q);
    return firstFree(ways, a, b, 40);
  };
  /** One that leaves both square and bends on the way, once or twice. */
  const bent = (a, b) => {
    const ways = [], least = (n) => (n.whole ? NECK : NECK + TAPER);
    for (const p of open(a)) for (const q of open(b)) {
      const d = sub(q.at, p.at);
      if (len(d) > REACH + SLACK) continue;
      const cos = -dot(p.out, q.out), sin = p.out[0] * q.out[1] - p.out[1] * q.out[0];
      if (Math.abs(sin) > 0.49 && cos > -0.3) {
        const k = (d[0] * q.out[1] - d[1] * q.out[0]) / sin, n = (d[0] * p.out[1] - d[1] * p.out[0]) / sin;
        if (k > least(a) + mitre(cos) - SLACK && n > least(b) + mitre(cos) - SLACK) ways.push({ path: [p.at, add(p.at, mul(p.out, k)), q.at], cost: k + n });
      }
      for (const k of OUT) for (const n of OUT) {
        const from = add(p.at, mul(p.out, k)), to = add(q.at, mul(q.out, n)), leg = sub(to, from), l = len(leg);
        const x = dot(leg, p.out) / l, y = -dot(leg, q.out) / l;
        if (!(x > -0.3 && y > -0.3) || k < least(a) + mitre(x) - SLACK || n < least(b) + mitre(y) - SLACK || l < mitre(x) + mitre(y) - SLACK) continue;
        ways.push({ path: [p.at, from, to, q.at], cost: k + l + n });
      }
    }
    return firstFree(ways, a, b, 40);
  };

  /** Straight from the middle of one runner to the middle of another, where others may meet too. */
  const trunk = (a, b) => {
    const l = a.mid && b.mid ? len(sub(b.mid, a.mid)) : 0;
    if (l < 2 || l > REACH + SLACK) return undefined;
    const way = { path: [a.mid, b.mid], whole: [true, true], mids: true };
    return blocked(wayFor(way), a.self, b.self, ...a.met, ...b.met) ? undefined : way;
  };

  const runners = [], group = [...parts, ...posts.map((x) => x.of)], tried = new Set();
  const root = (i) => (group[i] === i ? i : root(group[i]));
  const join = (i, j, way) => {
    const run = runner(way), self = { ring: run.outline, box: bbox(run.outline) }, a = nodes[i], b = nodes[j];
    runners.push(run);
    inWay.push(self);
    a.held.push(way.path[0]);
    b.held.push(way.path[way.path.length - 1]);
    if (way.mids) for (const n of [a, b]) n.met.push(self);
    group[root(i)] = root(j);
    group.push(root(j));
    nodes.push({ edges: run.sides, onto: (x) => x, spots: spotsOn(run.sides), box: self.box, whole: true, held: [], self, mid: middle(way.path), met: [] });
    return nodes.length - 1;
  };
  const pairs = (from, reach) => from.flatMap((i) => nodes.map((n, j) => ({ i, j, d: apart(nodes[i].box, n.box) })))
    .filter(({ i, j, d }) => i < j && d < reach - SLACK).sort((a, b) => compareMm(a.d, b.d) || a.i - b.i || a.j - b.j);
  const link = (i, j, ...how) => {
    for (const by of how) {
      const way = by(nodes[i], nodes[j]);
      if (way) return join(i, j, way);
    }
    return null;
  };
  const fresh = (a, b) => straight(a, b, { fresh: true });
  // By rows first, so that a plate's runners make a pattern: each part to the
  // next in its row, then each row to the one before it at both ends, from
  // part to part or, where parts can't be touched there, runner to runner.
  const rows = [];
  for (const i of parts) (rows[items[i].row ?? 0] ??= []).push(i);
  const across = ({ box }) => (box.minX + box.maxX) / 2;
  const nearest = (i, list) => [...list].sort((j, k) => compareMm(apart(nodes[i].box, nodes[j].box), apart(nodes[i].box, nodes[k].box))
    || compareMm(Math.abs(across(nodes[i]) - across(nodes[j])), Math.abs(across(nodes[i]) - across(nodes[k]))) || j - k)[0];
  const between = rows.map((row) => {
    row.sort((i, j) => compareMm(nodes[i].box.minX, nodes[j].box.minX) || i - j);
    return row.slice(1).map((j, k) => link(row[k], j, fresh, bent)).filter((k) => k !== null);
  });
  for (let r = 1; r < rows.length; r++) {
    const tied = new Set();
    for (const end of rows[r].length > 1 ? [0, -1] : [0]) {
      const i = rows[r].at(end), run = between[r].at(end);
      if (link(nearest(i, rows[r - 1]), i, fresh) !== null || run === undefined || tied.has(run)) continue;
      const to = nearest(run, between[r - 1]);
      if (to !== undefined && link(to, run, trunk) !== null) tied.add(run);
    }
  }
  // Then what is still on its own: straight or round corners, also by way of
  // the runners there are, for as long as that helps.
  for (let had = -1; had < runners.length;) {
    had = runners.length;
    for (const { i, j } of pairs(nodes.map((_, k) => k), REACH)) {
      if (root(i) === root(j) || tried.has(`${i} ${j}`)) continue;
      tried.add(`${i} ${j}`);
      link(i, j, straight, trunk, bent);
    }
  }
  // Then a second hold for what has one, away from the first. Not to a
  // runner: only some parts would find one near, here and there on the plate.
  for (const { i, j } of pairs(parts, SECOND)) {
    if (nodes[j].mid) continue;
    if (nodes[i].held.length > 1 && (nodes[j].whole || nodes[j].held.length > 1)) continue;
    const way = straight(nodes[i], nodes[j], { reach: SECOND, fresh: true });
    if (way) join(i, j, way);
  }

  const outlines = [...runners.map((r) => r.outline), ...posts.map((x) => x.foot)];
  if (!outlines.length) return null;
  return {
    part: { name: "sprue", kind: "sprue", print: true, paths: outlines.map((pts) => ({ layer: "cut", closed: true, pts })) },
    tf: { a: 0, t: [0, 0] },
    solids: [...runners.map((r) => r.solid), ...posts.flatMap((x) => x.solids)],
    runners: runners.length, posts: posts.length, loose: new Set(parts.map(root)).size - 1,
  };
}

/**
 * A post on the bed to hold a steep tab up by a point near its end, joined
 * by another to the part it belongs to. In the part's own coordinates.
 * @param {number[]} tip  a point just inside the tab's underside
 * @param {number[]} out  away from the part, along the bed
 * @param {number[][]} base  what the part covers at the bed
 * @returns {{ solids: number[][][][], foot: number[][], link: number[][] }}  the
 *   post and what joins it to the base, and the outline of each from above
 */
export function postTo(tip, out, base) {
  const across = leftNormal(out), at = tip.slice(0, 2);
  const rect = (c, w, d, z) => [[-d, -w], [d, -w], [d, w], [-d, w]].map(([x, y]) => [...add(c, add(mul(out, x / 2), mul(across, y / 2))), z]);
  const flat = (ring) => ring.map((p) => p.slice(0, 2));
  // Out from under the tab until it's clear of the base.
  const roomy = convexHull(base).map((p, i, P) => {
    const a = unit(sub(p, P[(i - 1 + P.length) % P.length])), b = unit(sub(P[(i + 1) % P.length], p));
    return add(p, mul(add([a[1], -a[0]], [b[1], -b[0]]), 0.5 / (1 + dot(a, b))));
  });
  let k = 0;
  while (k < 12 && polysOverlap(flat(rect(add(at, mul(out, k)), 3, 2.4, 0)), roomy)) k += 0.25;
  const c = add(at, mul(out, k)), neck = Math.max(1, tip[2] - Math.max(1.5, k));
  const post = loft([rect(c, 3, 2.4, 0), rect(c, 2.2, 1.8, neck), rect(at, GATE.w, 0.6, tip[2])]);
  // The nearest of the base, straight back.
  let back = 0;
  while (back < 20 && !polysOverlap(flat(rect(sub(c, mul(out, back)), 0.2, 0.2, 0)), base)) back += 0.1;
  const cross = (s, w, h) => [[w / 2, 0], [-w / 2, 0], [-w / 2, h], [w / 2, h]].map(([x, z]) => [...add(sub(c, mul(out, s)), mul(across, x)), z]);
  const rings = [cross(0, 2, RUN.h), cross(Math.max(0.6, back - NECK), GATE.w, GATE.h), cross(back + BITE, GATE.w, GATE.h)];
  return { solids: [post, loft(rings)], foot: flat(rect(c, 3, 2.4, 0)), link: convexHull(flat(rings.flat())) };
}
