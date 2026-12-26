/**
 * Cut mode: rigid sheet panels joined by clips, zip-tie holes or finger
 * joints.
 *
 * Geometry follows docs/research/sheet-output.md §3 and §7. The skeleton is the
 * *inner* surface and the sheet grows outward, so at a convex edge the two
 * panels' inner corners meet and the face polygon is the panel outline. A
 * reflex (valley) edge would make the outer halves collide, so both panels
 * step back by −t·cot(θ/2) there.
 *
 * Every along-edge position is symmetric about the edge midpoint, so the two
 * panels of a joint agree on where its slots and holes go without knowing
 * which end the other one started from.
 *
 * Joints and openings follow one rule: each joint has a footprint on its
 * panels (slot, clip arm, tie hole, plus a bridge of sheet), and a face
 * whose opening would cross a footprint is cut closed instead.
 *
 * Panels are emitted seen from inside: the sheet's top face, where labels
 * are engraved, ends up inside the model.
 */

import {
  add, sub, mul, dot, unit, leftNormal, offsetEdges, offsetPolygon, area,
  edgeRect, convexHull, convexOverlap, compareMm, bbox, centroid, len, filletCorners, circle, pointInPoly,
} from "./geom2.js";
import { insideView, panelOpenings, clearOpenings, MAX_BORDER } from "./panels.js";
import { armBody, plateBody, bodyIndex } from "./bodies.js";
import { chamferOf } from "./prism.js";
import { strokeText, textWidth } from "./font.js";

const D2R = Math.PI / 180;

/** Fingers only where square-cut ends leave little play (|cot θ| ≤ 0.6). */
const FINGER_PLAY_MAX = 0.6;
/** Widest Border the app allows (schema borderFraction max), as a fraction. */
export { MAX_BORDER };
const fmt = (n) => String(Math.round(n * 10) / 10);

/**
 * Clip proportions by size, from the sheet thickness t: w is the tab that
 * goes through the slot, reach how far the arm runs past it, D the depth of
 * the clip's body behind the arms.
 */
const CLIP_SIZES = Object.freeze({
  small: (t) => ({ w: Math.max(1.5 * t, 4), reach: Math.max(0.5 * t, 1.5), D: Math.max(1.5 * t, 4.5) }),
  medium: (t) => ({ w: Math.max(2 * t, 5), reach: Math.max(t, 3), D: Math.max(2 * t, 6) }),
  large: (t) => ({ w: Math.max(3 * t, 7), reach: Math.max(1.5 * t, 4), D: Math.max(3 * t, 8) }),
});

/**
 * @typedef {{ layer: 'cut'|'score'|'valley'|'mountain'|'mark', pts: number[][], closed: boolean }} SheetPath
 * @typedef {{ name: string, kind: string, paths: SheetPath[] }} SheetPart
 */

/**
 * @param {{ panels: object[], joints: object[] }} extracted  from extractPanels
 * @param {{
 *   sheetMm: number,
 *   join: 'clips'|'ties'|'fingers',
 *   clipsBy?: 'cut'|'print',
 *   clipSize?: 'auto'|'small'|'medium'|'large',
 *   clipsPerEdge?: 'auto'|number,  in the middle only
 *   clipPlace?: 'middle'|'intersections',  intersections: clips by both ends of
 *     each edge, always printed; those that meet at a vertex become one piece
 *   clipWidthMm?: number,  printed clips only; laser clips are the sheet's thickness
 *   clearanceMm?: number,
 *   kerfMm?: number,
 *   gripMm?: number,  how far the teeth on a clip's tabs stand out; 0 for none
 *   tieHoleMm?: number,
 *   labels?: boolean,
 *   openings?: { generator: object, borderFraction: number, filletMm: number } | null,
 * }} opts
 */
export function buildCut(extracted, opts) {
  const want = opts.clipSize ?? "auto";
  // Auto takes the largest clip whose footprint clears every opening; when
  // even the small one doesn't, the clashing faces are closed.
  // With nothing to clear it starts at medium. Either way it goes smaller
  // while an edge has no room for its clips.
  const tries = want !== "auto" ? [want] : opts.join === "ties" ? ["medium"] : opts.openings ? ["large", "medium", "small"] : ["medium", "small"];
  let best = null;
  for (const size of tries) {
    const res = cutWith(extracted, opts, size);
    // Fewest edges left to glue, then fewest that miss their intersections,
    // then fewest closed faces; on a tie, the clip that needs the narrower
    // Border, so the fix offered for them is the smallest one.
    const rank = [res.stats.glued, res.stats.offIntersection, res.stats.filledPanels, res.stats.minBorderFraction];
    const k = best ? rank.findIndex((x, i) => Math.abs(x - best.rank[i]) > 1e-9) : 0;
    if (!best || (k >= 0 && rank[k] < best.rank[k])) best = { ...res, rank };
    if (!rank[0] && !rank[1] && !rank[2]) break;
  }
  // Closed faces come first: they are what the app offers a fix for.
  const { filledPanels: n, minBorderFraction: need, clipSize } = best.stats;
  if (n) {
    const smaller = want !== "auto" && clipSize !== "small" && best.stats.joints > best.stats.ties;
    best.warnings.unshift(
      need <= MAX_BORDER
        ? `${n} faces are cut closed so their openings stay clear of the joints: raise Border to ${Math.ceil(need * 100)}% to open them`
        : `${n} faces are cut closed so their openings stay clear of the joints${smaller ? "; smaller clips may open some" : ""}`,
    );
  }
  return best;
}

function cutWith(extracted, opts, size) {
  const t = opts.sheetMm;
  const c = opts.clearanceMm ?? 0;
  const kerf = opts.kerfMm ?? 0;
  const tieD = opts.tieHoleMm ?? 4;
  const labels = opts.labels ?? true;
  const place = opts.clipPlace ?? "middle";
  const printed = opts.clipsBy === "print" || place === "intersections";
  // A printed clip can be wider than the sheet; its slots follow it.
  const tw = printed ? Math.max(t, opts.clipWidthMm ?? t) : t;
  const web = Math.max(t, 2);
  const { w, reach, D } = CLIP_SIZES[size](t);
  const bridge = Math.max(1, 0.5 * t);
  // Shorter edges have no room for a slot or hole clear of the corners;
  // they are glued (the valley inset still applies).
  const minJoinMm = 2 * w + 2 * t;
  const { panels, joints } = extracted;
  const warnings = [];

  // Corner angles at each end of each panel side, for corner placement.
  const cornerAngles = new Map();
  for (const panel of panels) {
    const P = panel.outline, n = P.length;
    const angleAt = (k) => {
      const a = unit(sub(P[(k - 1 + n) % n], P[k])), b = unit(sub(P[(k + 1) % n], P[k]));
      return Math.acos(Math.max(-1, Math.min(1, dot(a, b))));
    };
    for (let k = 0; k < n; k++) cornerAngles.set(`${panel.id}:${k}`, [angleAt(k), angleAt((k + 1) % n)]);
  }

  // Per-joint plan: the join actually used, offsets and positions.
  let fingerFallbacks = 0, hingingTies = 0, glued = 0, fewer = 0;
  const plans = joints.map((j) => {
    const th = j.dihedralDeg * D2R;
    const trim = j.reflex ? -t / Math.tan(th / 2) : 0;
    const L = j.lengthMm;
    if (L < minJoinMm) {
      glued++;
      return { joint: j, kind: "glue", th, trim, at: [] };
    }
    let kind = opts.join;
    if (kind === "fingers" && (j.reflex || Math.abs(1 / Math.tan(th)) > FINGER_PLAY_MAX)) {
      kind = "clips";
      fingerFallbacks++;
    }
    if (kind === "ties" && (j.dihedralDeg < 130 || j.dihedralDeg > 230)) hingingTies++;
    const plan = { joint: j, kind, th, trim, at: [] };
    if (kind === "ties") {
      const n = Math.max(1, Math.round(L / 45));
      plan.at = Array.from({ length: n }, (_, i) => ((i + 0.5) / n) * L);
    } else if (kind === "fingers") {
      // Finger tips reach the outer corner of the two plates.
      plan.s = t / Math.tan(th / 2);
      const m0 = Math.max(2 * t, 1.5 * plan.s);
      const span = L - 2 * m0;
      let n = Math.max(1, Math.round(span / Math.max(3 * t, 8)));
      if (n % 2 === 0) n++;
      plan.fingers = Array.from({ length: n }, (_, i) => [m0 + (i * span) / n, m0 + ((i + 1) * span) / n]);
    }
    return plan;
  });

  // Clips next: where they go depends on their neighbours.
  const { crowded, offIntersection, links } = placeClips(plans.filter((p) => p.kind === "clips"), panels, {
    place, per: opts.clipsPerEdge ?? "auto", t, c, w, web, reach, D, tw, cornerAngles, onFewer: () => fewer++,
  });
  const planBySide = new Map();
  plans.forEach((p) => {
    planBySide.set(`${p.joint.a}:${p.joint.ea}`, { plan: p, role: "a" });
    planBySide.set(`${p.joint.b}:${p.joint.eb}`, { plan: p, role: "b" });
  });

  // Clip classes by angle, lettered A, B, … in angle order.
  const classOf = new Map();
  const classKeys = [...new Set(plans.filter((p) => p.kind === "clips").map((p) => clipKey(p.joint)))].sort((x, y) => x - y);
  classKeys.forEach((k, i) => classOf.set(k, classLetter(i)));

  const dims = { t, c, w, web, reach, D, tw, tieD, size, grip: opts.gripMm ?? 0 };
  const linksOn = new Map();
  for (const link of links) linksOn.set(link.panel, [...(linksOn.get(link.panel) ?? []), link.poly]);
  const parts = [];
  let filledPanels = 0, labelsSkipped = 0, thinPanels = 0, needBorder = 0;
  let smallestSide = Infinity;

  for (const panel of panels) {
    const view = insideView(panel);
    const M = view.outline, n = M.length;
    const sides = M.map((p0, k) => {
      const p1 = M[(k + 1) % n], u = unit(sub(p1, p0));
      const sp = planBySide.get(`${panel.id}:${view.sideOf(k)}`);
      return { p0, p1, u, m: leftNormal(u), L: len(sub(p1, p0)), ...sp };
    });
    const d = [], holes = [], tabs = [], marks = [], footprints = [];
    for (const [k, s] of sides.entries()) {
      smallestSide = Math.min(smallestSide, s.L);
      const f = sideFeatures(s, dims, classOf);
      d.push(f.offset);
      holes.push(...f.holes);
      for (const tab of f.tabs) tabs.push({ k, ...tab });
      footprints.push(...f.footprints.map(([a0, a1, d1]) => edgeRect(s.p0, s.p1, a0 - bridge, a1 + bridge, -1, d1 + bridge)));
      s.depth = f.depth;
      s.reach = f.reach;
      s.busy = f.busy;
      s.labelAt = f.labelAt;
    }

    let outline = offsetEdges(M, d);
    if (area(outline) <= 0) thinPanels++;
    outline = spliceTabs(outline, sides, d, tabs);

    footprints.push(...(linksOn.get(panel.id) ?? []).map((poly) => offsetPolygon(view.flipPoly(poly), bridge)));

    let openings = [];
    if (opts.openings) {
      const { generator, borderFraction, filletMm } = opts.openings;
      const cleared = clearOpenings((b) => panelOpenings(panel, generator, b, filletMm).map(view.flipPoly), footprints, borderFraction);
      openings = cleared.openings;
      if (cleared.closed) {
        filledPanels++;
        needBorder = Math.max(needBorder, cleared.needBorder);
      }
    }

    if (labels) {
      for (const s of sides) {
        if (!s.plan) continue;
        const text = String(s.plan.joint.id);
        const placed = placeLabel(s, text, openings);
        if (placed) marks.push(...placed);
        else labelsSkipped++;
      }
      if (!openings.length) {
        const id = panelIdLabel(`P${panel.id + 1}`, outline, sides);
        if (id) marks.push(...id);
      }
    }

    parts.push({
      name: `P${panel.id + 1}`,
      kind: "panel",
      panel: panel.id,
      filled: Boolean(opts.openings) && !openings.length,
      paths: [
        { layer: "cut", closed: true, pts: offsetPolygon(outline, kerf / 2) },
        ...[...holes, ...openings].map((h) => ({ layer: "cut", closed: true, pts: offsetPolygon(h, -kerf / 2) })),
        ...marks.map((pts) => ({ layer: "mark", closed: false, pts })),
      ],
    });
  }

  // One clip part per clip instance, grouped by class.
  const clipCounts = {};
  for (const p of plans) {
    if (p.kind !== "clips") continue;
    const letter = classOf.get(clipKey(p.joint));
    clipCounts[letter] = (clipCounts[letter] ?? 0) + p.at.length;
    // Printed clips skip the kerf and the engraved letter; they leave the
    // boards for print plates grouped by letter (printclips.js).
    for (const [i, at] of p.at.entries()) {
      // The intersection this clip belongs to, if any.
      const vertex = p.ends && (i === 0 ? p.ends[0] : i === p.at.length - 1 ? p.ends[1] : undefined);
      const part = printed
        ? { ...clipPart(p, letter, { ...dims, kerf: 0, labels: false, printed }), print: true }
        : clipPart(p, letter, { ...dims, kerf, labels });
      parts.push({ ...part, joint: p.joint.id, at, thick: tw, ...(vertex !== undefined && { vertex }) });
    }
  }

  if (fingerFallbacks) warnings.push(`${fingerFallbacks} edges are too far from 90° for fingers and use clips`);
  if (hingingTies) warnings.push(`${hingingTies} edges are sharper than 130° or deeper than 230°: ties will hinge there, add glue`);
  if (glued) warnings.push(`${glued} edges are shorter than ${fmt(minJoinMm)} mm, too short for a joint: glue them`);
  const roomier = `${size === "small" ? "" : "a smaller clip, "}${printed && tw > t ? "a narrower clip, " : ""}a thinner sheet or a larger shape`;
  if (offIntersection) warnings.push(`${offIntersection} edges are too short to reach their intersections and get a loose clip in the middle: try ${roomier}`);
  if (crowded) warnings.push(`${crowded} edges have no room for a clip clear of its neighbours: glue them, or try ${roomier}`);
  if (fewer) warnings.push(`${fewer} edges have room for fewer clips than asked`);
  if (labelsSkipped) warnings.push(`${labelsSkipped} edge labels didn't fit on their panels`);
  if (thinPanels) warnings.push(`${thinPanels} panels vanish after the valley insets`);

  return {
    parts,
    warnings,
    // What each joint got, for the 3D assembly view.
    joins: plans.map((p) => ({ joint: p.joint, kind: p.kind, at: p.at, trim: p.trim, th: p.th })),
    links,
    dims,
    stats: {
      panels: panels.length,
      joints: joints.length,
      clips: clipCounts,
      clipSize: size,
      ties: plans.filter((p) => p.kind === "ties").reduce((s, p) => s + p.at.length, 0),
      fingers: plans.filter((p) => p.kind === "fingers").length,
      glued: glued + crowded,
      offIntersection,
      filledPanels,
      smallestSideMm: smallestSide,
      minBorderFraction: needBorder,
      dihedralDeg: [Math.min(...joints.map((j) => j.dihedralDeg)), Math.max(...joints.map((j) => j.dihedralDeg))],
    },
  };
}

const clipKey = (j) => Math.round(j.dihedralDeg * 2) / 2;
const classLetter = (i) => (i < 26 ? String.fromCharCode(65 + i) : `${String.fromCharCode(65 + (i % 26))}${Math.floor(i / 26)}`);

/** Clear space between one clip's arm and the next, mm. */
const ARM_GAP = 0.2;

/**
 * Where each edge's clips go. Sets `at` on every plan, and turns a plan to
 * glue when nothing fits.
 *
 * Middle: spread along the edge, each clear of the neighbouring sides'
 * clips. Intersections: one by each end, as near the vertex as the slots
 * can stay apart (the clips there may overlap, since they become one
 * piece), plus one in the middle of a long edge. An edge too short for both
 * ends gets one loose clip in the middle.
 *
 * A clip is placed only where its arms and slots lie inside both panels and
 * it stays clear of every other clip. Long edges choose first.
 *
 * @returns {{ crowded: number, offIntersection: number, links: { v: number, panel: number, joints: number[], poly: number[][], h: number }[] }}
 *   links: a plate under a panel's corner, joining the two clips beside it,
 *   as a convex outline in the panel's own frame, h thick
 */
function placeClips(plans, panels, { place, per, t, c, w, web, reach, D, tw, cornerAngles, onFewer }) {
  const ends = place === "intersections";
  const along = tw + c;
  // Panel sides of a joint: along(at) counts from the side's own start.
  const sidesOf = (j) => [
    { panel: panels[j.a], k: j.ea, pos: (at) => at },
    { panel: panels[j.b], k: j.eb, pos: (at) => j.lengthMm - at },
  ];
  const rect = ({ panel: { outline: P }, k, pos }, at, d0, d1) => {
    const x = pos(at);
    return edgeRect(P[k], P[(k + 1) % P.length], x - along / 2, x + along / 2, d0, d1);
  };
  // How far from an end a clip must stay to keep `depth` of it on its own
  // half of each panel's corner, where the next side's clip can't be.
  const clear = (angles, depth) => Math.max(...angles.map((phi) => (depth * (1 + Math.cos(phi)) + t) / Math.max(Math.sin(phi), 0.2))) + along / 2;

  /** Arms already placed on each panel, and every body, with their vertex. */
  const taken = panels.map(() => []), bodies = bodyIndex();
  const bodiesOf = (p, at) => sidesOf(p.joint).map((s) =>
    armBody(s, s.pos(at) - along / 2, s.pos(at) + along / 2, { b: p.trim + web + w + reach, D, th: p.th }));
  const strange = (o, v) => v === null || o.v !== v;
  const hitsArm = (panel, poly, v) => taken[panel].some((o) => strange(o, v) && convexOverlap(poly, o.arm, -ARM_GAP));
  const fits = (p, at, v) => sidesOf(p.joint).every((s) => {
    const hc = p.trim + web, arm = rect(s, at, 0.1, hc + w + reach);
    return [...arm, ...rect(s, at, hc, hc + w + c)].every((q) => pointInPoly(q, s.panel.outline)) &&
      !hitsArm(s.panel.id, arm, v);
  }) && !bodiesOf(p, at).some((body) => bodies.hits(body, v));
  const take = (p, at, v) => {
    for (const s of sidesOf(p.joint)) taken[s.panel.id].push({ v, arm: rect(s, at, 0.1, p.trim + web + w + reach) });
    for (const body of bodiesOf(p, at)) bodies.add(body, v);
  };

  let crowded = 0, offIntersection = 0;
  const byLength = plans.slice().sort((p, q) => compareMm(q.joint.lengthMm, p.joint.lengthMm) || p.joint.id - q.joint.id);
  const middles = [];
  for (const p of byLength) {
    const j = p.joint, L = j.lengthMm;
    const a = cornerAngles.get(`${j.a}:${j.ea}`), b = cornerAngles.get(`${j.b}:${j.eb}`);
    // Panel B's side runs from v1 to v0.
    p.angles = [[a[0], b[1]], [a[1], b[0]]];
    if (!ends) {
      middles.push(p);
      continue;
    }
    const [g0, g1] = p.angles.map((phi) => clear(phi, p.trim + web + w + c));
    if (L - g0 - g1 >= along + t && fits(p, g0, j.v0) && fits(p, L - g1, j.v1)) {
      p.at = [g0, L - g1];
      p.ends = [j.v0, j.v1];
      take(p, g0, j.v0);
      take(p, L - g1, j.v1);
      if (L - g0 - g1 > 70) middles.push(p);
    } else {
      offIntersection++;
      middles.push(p);
    }
  }
  // The plates that make each intersection one piece.
  const links = [];
  for (const link of ends ? cornerLinks(plans, sidesOf, rect, { web, w, D }) : []) {
    const { v, panel, poly, h } = link, body = plateBody(panels[panel], poly, h);
    if (hitsArm(panel, poly, v) || bodies.hits(body, v)) continue;
    links.push(link);
    taken[panel].push({ v, arm: poly });
    bodies.add(body, v);
  }

  for (const p of middles) {
    const L = p.joint.lengthMm;
    if (p.ends) {
      if (fits(p, L / 2, null)) {
        p.at.splice(1, 0, L / 2);
        take(p, L / 2, null);
      }
      continue;
    }
    const want = ends ? 1 : per === "auto" ? (L >= 70 ? 2 : 1) : per;
    const [g0, g1] = p.angles.map((phi) => clear(phi, p.trim + web + w + reach));
    let at = [];
    for (let n = want; n > 0 && !at.length; n--) {
      const even = Array.from({ length: n }, (_, i) => ((i + 0.5) / n) * L);
      // Moved in from the ends where the neighbours' clips need it.
      const lo = Math.max(even[0], g0), hi = Math.min(even[n - 1], L - g1);
      const moved = n === 1 ? [lo <= hi ? Math.min(Math.max(L / 2, g0), L - g1) : L / 2] : even.map((_, i) => lo + (i * (hi - lo)) / (n - 1));
      if (n > 1 && (hi - lo) / (n - 1) < along + t) continue;
      for (const spots of [even, moved]) {
        if (spots.every((x) => fits(p, x, null))) { at = spots; break; }
      }
    }
    if (!at.length) {
      crowded++;
      p.kind = "glue";
      continue;
    }
    if (!ends && per !== "auto" && at.length < per) onFewer();
    p.at = at;
    for (const x of at) take(p, x, null);
  }
  return { crowded, offIntersection, links };
}

/**
 * One plate per panel corner whose two sides both have a clip there: thinner
 * than the clips, and thin enough to stay under a neighbour that leans in.
 */
function cornerLinks(plans, sidesOf, rect, { web, w, D }) {
  const at = new Map();
  for (const p of plans) {
    if (!p.ends) continue;
    p.ends.forEach((v, e) => {
      for (const s of sidesOf(p.joint)) {
        const key = `${s.panel.id}:${v}`;
        at.set(key, [...(at.get(key) ?? []), { joint: p.joint, rect: rect(s, p.at[e], p.trim + web, p.trim + web + w) }]);
      }
    });
  }
  const links = [];
  for (const [key, pair] of at) {
    if (pair.length !== 2) continue;
    const [panel, v] = key.split(":").map(Number);
    links.push({
      v, panel, joints: pair.map((x) => x.joint.id), poly: convexHull(pair.flatMap((x) => x.rect)),
      h: Math.max(0.8, Math.min(0.6 * D, ...pair.filter((x) => x.joint.dihedralDeg < 90).map((x) => 0.9 * web * Math.tan(x.joint.dihedralDeg * D2R)))),
    });
  }
  return links;
}

/** Inward depth of point q from side s's skeleton line. */
const depthOf = (s, q) => dot(sub(q, s.p0), s.m);
const alongOf = (s, q) => dot(sub(q, s.p0), s.u);
const inSpan = (s, q) => { const a = alongOf(s, q); return a > 0 && a < s.L; };

/**
 * Offset, holes, outward tabs, slot depth, footprints (along-edge span and
 * depth of whatever sits on or in the panel there) and occupied along-edge
 * intervals for one panel side.
 */
function sideFeatures(s, { t, c, w, web, reach, tw, tieD }) {
  const out = { offset: 0, holes: [], tabs: [], depth: 0, reach: 0, footprints: [], busy: [], labelAt: 1 };
  if (!s.plan) return out;
  const p = s.plan, { p0, p1 } = s;
  out.offset = p.trim;
  // Labels sit beside the joint features, just inside the cut edge.
  out.labelAt = Math.max(0, p.trim) + 1;
  if (p.kind === "clips") {
    const hc = p.trim + web, arm = hc + w + reach;
    // `at` runs from v0 to v1. Seen from inside, panel A's side runs back.
    for (const a of s.role === "a" ? p.at.map((x) => s.L - x) : p.at) {
      out.holes.push(edgeRect(p0, p1, a - (tw + c) / 2, a + (tw + c) / 2, hc, hc + w + c));
      // The clip's arm lies on the panel's inside face out to `arm`.
      out.footprints.push([a - (tw + c) / 2, a + (tw + c) / 2, arm]);
      out.busy.push([a - web - 3, a + web + 3]);
    }
    out.depth = hc + w + c;
    out.reach = arm;
  } else if (p.kind === "ties") {
    const h = p.trim + web + tieD / 2;
    for (const a of p.at) {
      out.holes.push(circle(add(add(p0, mul(s.u, a)), mul(s.m, h)), tieD / 2, 24));
      out.footprints.push([a - tieD, a + tieD, h + tieD]);
      out.busy.push([a - tieD, a + tieD]);
    }
    out.depth = out.reach = h + tieD / 2;
  } else if (p.kind === "fingers") {
    // Alternate fingers: A takes the even ones, B the odd ones (the count
    // is odd, so the pattern reads the same from either end).
    p.fingers.forEach(([a0, a1], i) => {
      if ((i % 2 === 0) === (s.role === "a")) out.tabs.push({ a0: a0 + c / 2, a1: a1 - c / 2, out: p.s });
    });
    out.footprints.push([0, s.L, 0]);
  } else {
    // Glue: only the valley inset, nothing cut along the edge.
    out.footprints.push([0, s.L, 0]);
  }
  return out;
}

/** Insert outward tabs into the offset outline, in order along each side. */
function spliceTabs(outline, sides, d, tabs) {
  if (!tabs.length) return outline;
  const res = [];
  outline.forEach((pt, k) => {
    res.push(pt);
    const s = sides[k];
    for (const tab of tabs.filter((x) => x.k === k).sort((x, y) => x.a0 - y.a0)) {
      const base = (a) => add(add(s.p0, mul(s.u, a)), mul(s.m, d[k]));
      const q0 = base(tab.a0), q1 = base(tab.a1), o = mul(s.m, -tab.out);
      res.push(q0, add(q0, o), add(q1, o), q1);
    }
  });
  return res;
}

/**
 * Engrave the joint number beside a side, away from its slots and clear of
 * openings; tries a few heights and positions, null when nothing fits.
 */
function placeLabel(s, text, openings) {
  for (const h of [4, 3, 2.5]) {
    const wd = textWidth(text, h), depth = s.labelAt + h / 2;
    for (const f of [0.5, 0.35, 0.65, 0.2, 0.8]) {
      const a = f * s.L;
      if (a - wd / 2 < depth || a + wd / 2 > s.L - depth) continue;
      if (s.busy.some(([b0, b1]) => a + wd / 2 > b0 && a - wd / 2 < b1)) continue;
      const box = [[a - wd / 2, depth - h / 2], [a + wd / 2, depth - h / 2], [a + wd / 2, depth + h / 2], [a - wd / 2, depth + h / 2]]
        .map(([x, y]) => add(add(s.p0, mul(s.u, x)), mul(s.m, y)));
      if (openings.some((o) => box.some((q) => pointInPoly(q, o)) || o.some((q) => pointInPoly(q, box)))) continue;
      return strokeText(text, h, add(add(s.p0, mul(s.u, a)), mul(s.m, depth)), s.u, s.m);
    }
  }
  return null;
}

/**
 * Panel number at the centroid, only where it clears the band the edge
 * labels and joints use; null when the panel is too small for it.
 */
function panelIdLabel(text, outline, sides) {
  const c = centroid(outline);
  const room = Math.min(...sides.map((s) => depthOf(s, c) - (s.plan ? s.depth + 1.5 + 4 : 0))) - 0.5;
  const h = Math.min(6, 0.5 * room);
  if (h < 3 || Math.hypot(textWidth(text, h) / 2, h / 2) > room) return null;
  return strokeText(text, h, c, [1, 0], [0, 1]);
}

/**
 * The clip for one joint, drawn in the plane square to the edge: the two
 * panels' inner surfaces leave the edge point O at the dihedral θ, the clip
 * sits on the inside and sends one tab through each panel's slot.
 */
function clipPart(plan, letter, { t, w, web, reach, D, tw, kerf, labels, grip, printed }) {
  const a = plan.th;
  const dA = [-1, 0], nA = [0, 1], dB = [-Math.cos(a), -Math.sin(a)], nB = [Math.sin(a), -Math.cos(a)];
  const bisIn = [Math.cos(Math.PI + a / 2), Math.sin(Math.PI + a / 2)];
  const hc = plan.trim + web, b = hc + w + reach;
  const A = (s) => mul(dA, s), B = (s) => mul(dB, s);
  const Q = mul(bisIn, D / Math.sin(a / 2));
  let poly = [
    A(b), A(hc + w), add(A(hc + w), mul(nA, t)), add(A(hc), mul(nA, t)), A(hc), [0, 0],
    B(hc), add(B(hc), mul(nB, t)), add(B(hc + w), mul(nB, t)), B(hc + w), B(b),
    add(B(b), mul(nB, -D)), Q, add(A(b), mul(nA, -D)),
  ];
  // Round what shows through an opening: the arm ends' back corners and
  // the heel. Corners against the panels and the slot tabs stay square.
  poly = filletCorners(poly, poly.map((_, i) => (i === 11 || i === 13 ? D : i === 12 ? D / 3 : 0)));
  if (area(poly) < 0) poly = poly.reverse();
  const teeth = [[A, dA, nA], [B, dB, nB]].flatMap(([on, d, n]) => tabTeeth(on(hc), on(hc + w), d, n, t, grip));
  if (!printed) poly = withTeeth(poly, teeth);
  const paths = [{ layer: "cut", closed: true, pts: offsetPolygon(poly, kerf / 2) }];
  if (labels) {
    const at = mul(bisIn, (0.5 * D) / Math.sin(a / 2));
    for (const pts of strokeText(letter, Math.min(3, 0.4 * D), at, [1, 0], [0, 1])) paths.push({ layer: "mark", closed: false, pts });
  }
  return { name: `clip ${letter}`, kind: "clip", paths, ...(printed && { teeth, chamfer: tabChamfer(tw, t) }) };
}

/** A printed clip's chamfer, small enough to leave a thin sheet's tab whole. */
const tabChamfer = (tw, t) => Math.min(chamferOf(tw), 0.4 * t);

/**
 * Teeth on a tab's two flanks, so it slides into its slot and resists coming
 * out: from the tip each one ramps outward, then drops back almost square,
 * facing the clip. `inner` and `outer` are the feet of the flanks, d points
 * from one to the other and n along the tab, t long.
 */
function tabTeeth(inner, outer, d, n, t, grip) {
  if (!(grip > 0)) return [];
  // The first back stands clear of the slot's rim; at most four teeth, by
  // the tip, no closer than a printer or a laser can draw them.
  const rim = Math.min(0.3, 0.25 * t), count = Math.min(4, Math.max(1, Math.floor((t - rim) / 0.8)));
  const pitch = Math.min(1.2, (t - rim) / count), start = t - count * pitch;
  const profile = Array.from({ length: count }, (_, i) => start + i * pitch).flatMap((y) => [[y, 0.03], [y + 0.1, grip]]);
  return [[inner, mul(d, -1)], [outer, d]].map(([foot, out]) => ({
    a: foot, b: add(foot, mul(n, t)), pts: profile.map(([y, x]) => add(add(foot, mul(n, y)), mul(out, x))),
  }));
}

/** An outline with its teeth drawn in, for a clip cut from the sheet. */
function withTeeth(poly, teeth) {
  const same = (u, v) => len(sub(u, v)) < 1e-9;
  return poly.flatMap((p, i) => {
    const q = poly[(i + 1) % poly.length];
    for (const { a, b, pts } of teeth) {
      if (same(a, p) && same(b, q)) return [p, ...pts];
      if (same(b, p) && same(a, q)) return [p, ...pts.slice().reverse()];
    }
    return [p];
  });
}

/** Tooth heights on offer, mm, by what they suit; Grip in job.js lists them. */
export const GRIPS = Object.freeze([["MDF", 0.1], ["Ply", 0.2], ["Card", 0.35]]);

/**
 * Handles with one clip tab each, a tooth height apiece, to push into the fit
 * strip: one notch in the back for the lowest teeth, two for the next, three
 * for the highest.
 */
export function gripGauges({ t, w, tw }, { printed, kerfMm = 0 }) {
  const W = Math.max(18, w + 6), H = 10, step = 4;
  return GRIPS.map(([name, grip], i) => {
    const x0 = -w / 2, n = i + 1;
    const notches = Array.from({ length: n }, (_, k) => (k - (n - 1) / 2) * step)
      .flatMap((x) => [[x - 1, -H], [x - 1, 1.5 - H], [x + 1, 1.5 - H], [x + 1, -H]]);
    const poly = [[-W / 2, -H], ...notches, [W / 2, -H], [W / 2, 0], [w / 2, 0], [w / 2, t], [x0, t], [x0, 0], [-W / 2, 0]];
    const teeth = tabTeeth([x0, 0], [w / 2, 0], [1, 0], [0, 1], t, grip);
    const pts = printed ? poly : offsetPolygon(withTeeth(poly, teeth), kerfMm / 2);
    return {
      name: `grip ${name}`, kind: "gauge", thick: tw,
      paths: [{ layer: "cut", closed: true, pts }],
      ...(printed && { teeth, chamfer: tabChamfer(tw, t) }),
    };
  });
}

/**
 * A fit-test strip: slots at slotMm − 0.2 … + 0.2 mm (labelled in tenths;
 * slotMm is the sheet thickness, or a printed clip's width, and slotLongMm
 * its tab's span; a printed tab is the gauge then, so no key), a tie hole,
 * and a key cut from the same sheet to push into them. One part, so the key
 * can't be packed away from its strip. With `gauges` (grip on) the slots are
 * exactly a tab long, for the teeth to bite, and gauges cut from the sheet
 * lie beside the key.
 */
export function fitCoupon({ sheetMm: t, kerfMm = 0, tieHoleMm = 4, slotMm = t, slotLongMm = 0, key = true, gauges = null }) {
  const w = gauges ? slotLongMm : Math.max(2 * t, 5, slotLongMm), pitch = Math.max(12, w + 7, slotMm + 7);
  const deltas = [-0.2, -0.1, 0, 0.1, 0.2];
  const W = pitch * (deltas.length + 1) + 6, H = w + 18;
  const paths = [{ layer: "cut", closed: true, pts: offsetPolygon([[0, 0], [W, 0], [W, H], [0, H]], kerfMm / 2) }];
  deltas.forEach((dlt, i) => {
    const x = 6 + pitch * (i + 0.5), sw = slotMm + dlt;
    const slot = [[x - sw / 2, 4], [x + sw / 2, 4], [x + sw / 2, 4 + w], [x - sw / 2, 4 + w]];
    paths.push({ layer: "cut", closed: true, pts: offsetPolygon(slot, -kerfMm / 2) });
    const lab = dlt === 0 ? "0" : `${dlt > 0 ? "+" : "-"}${Math.round(Math.abs(dlt) * 10)}`;
    for (const pts of strokeText(lab, 3.5, [x, 4 + w + 6], [1, 0], [0, 1])) paths.push({ layer: "mark", closed: false, pts });
  });
  paths.push({ layer: "cut", closed: true, pts: offsetPolygon(circle([W - pitch / 2, H / 2], tieHoleMm / 2, 24), -kerfMm / 2) });
  if (key) paths.push({ layer: "cut", closed: true, pts: offsetPolygon([[0, H + 3], [24, H + 3], [24, H + 3 + w], [0, H + 3 + w]], kerfMm / 2) });
  let x = 0;
  for (const g of gauges ?? []) {
    const b = bbox(g.paths[0].pts);
    paths.push({ ...g.paths[0], pts: g.paths[0].pts.map((p) => add(p, [x - b.minX, H + 6 + w - b.minY])) });
    x += b.maxX - b.minX + 3;
  }
  return { name: "fit strip", kind: "coupon", paths };
}
