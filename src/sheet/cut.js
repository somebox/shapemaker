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
 * Clips and ties are placed along an edge from its v0 end. The two panels of
 * a joint run along it in opposite directions, so one of them counts back.
 *
 * Joints and openings follow one rule: each joint has a footprint on its
 * panels (slot, clip arm, tie hole, plus a bridge of sheet), and a face
 * whose opening would cross a footprint is cut closed instead.
 *
 * Panels are emitted seen from inside: the sheet's top face, where labels
 * are engraved, ends up inside the model.
 *
 * With panelsBy "print" the panels are 3D-printed too, on plates instead of
 * boards: their edges come at the angle that closes the seam, and the slots
 * can stop short of the outside (printpanels.js).
 */

import {
  add, sub, mul, dot, unit, leftNormal, insetEdges, offsetPolygon, area,
  edgeRect, convexHull, convexOverlap, compareMm, bbox, polysOverlap, centroid, len, filletCorners, circle, pointInPoly,
  isConvex, cutBy, roundCorners, nearestIn, nearestOn,
} from "./geom2.js";
import { fromFaceFrame } from "../faceframe.js";
import { insideView, dividedOpenings, clearOpenings, MAX_BORDER } from "./panels.js";
import { armBody, bodyIndex, panelBodies, panelClashes } from "./bodies.js";
import { collarBodies, connectorAt, connectorBodies, connectorKinds, connectorSolids, needsSupports, slotRadii, sturdy, tabHandle, LEAN_MAX, LIPS, tabWidths } from "./connectors.js";
import { chamferOf, chamferedOutline } from "./prism.js";
import { strokeText, textWidth } from "./font.js";
import { CLOSE_MOST, EASE_MM, JOINT_MM, TAB_PLAY, collarLead, collarMost, marked, panelFaces, raisedLong, slotDepth } from "./printpanels.js";

const D2R = Math.PI / 180;

/** Fingers only where square-cut ends leave little play (|cot θ| ≤ 0.6). */
const FINGER_PLAY_MAX = 0.6;
/** Widest Border the app allows (schema borderFraction max), as a fraction. */
export { MAX_BORDER };
const fmt = (n) => String(Math.round(n * 10) / 10);

/** The thinnest tab a connector gets, mm. */
export const MIN_TAB = 2;

/**
 * A clip's slot is this much longer than its tab, whatever Fit says. Fit sets how
 * tightly the slot takes the tab's thickness, which is what the fit strip's
 * slots try; the teeth bite the slot's ends, so those stay the same for a
 * Grip chosen in any of the strip's slots to hold in the panels too.
 * A connector's slot is its tab's outline, let out all round by Fit, and the
 * strip has that same outline to try.
 */
export const END_PLAY = 0.1;

/**
 * How long a printed tab is, for a sheet t thick: a little proud of it.
 * Printed to the sheet's nominal thickness, tabs came out just short of the
 * outer face in 2 mm plywood.
 */
const tabLength = (t) => t + Math.min(0.2, 0.1 * t);

/**
 * How far both panels are cut back at a valley, so their outer faces meet.
 * In a valley narrower than a right angle each leans over the other, and
 * neither could be lifted onto its tabs past the one already there: with
 * `lift` they are cut back far enough to rise by the length of a tab.
 */
function valleyTrim(th, t, lift, long) {
  const gap = 2 * Math.PI - th;
  if (!lift || gap >= Math.PI / 2) return -t / Math.tan(th / 2);
  return (t + (t + long) * Math.cos(gap)) / Math.sin(gap);
}

/**
 * Panels meet along their inside faces, so a seam cut square gapes on the
 * outside. Sanding both edges to half the angle the panels turn through
 * closes it.
 */
const bevelOf = (j) => (j.reflex ? 0 : Math.PI / 2 - (j.dihedralDeg * D2R) / 2);
/** Flatter seams than this need no sanding, and past the other a disc sander's table doesn't tilt, in degrees. */
const SAND_LEAST = 0.5, SAND_MOST = 45;
/** Angles as they are marked and set, to half a degree. */
const inHalves = (rad) => Math.round((2 * rad) / D2R) / 2;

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
 *   panelsBy?: 'cut'|'print',  print: joined by printed connectors only
 *   tabs?: 'hidden'|'through',  printed panels only: whether their slots stop short of the outside
 *   raisedHoles?: boolean,  and with hidden ones, whether a collar inside makes them deeper
 *   clipsBy?: 'cut'|'print',
 *   clipSize?: 'auto'|'small'|'medium'|'large',
 *   clipsPerEdge?: 'auto'|number,  in the middle only
 *   clipPlace?: 'middle'|'intersections',  intersections: one printed connector
 *     at each vertex, with a tab for every panel there (connectors.js)
 *   clipWidthMm?: number,  printed clips only; laser clips are the sheet's thickness
 *   clearanceMm?: number,
 *   tabPlayMm?: number,  printed panels only: how much smaller all round than their shape the connectors' tabs are, larger when negative
 *   kerfMm?: number,
 *   gripMm?: number,  how far the teeth on a clip's tabs stand out; 0 for none
 *   tieHoleMm?: number,
 *   edges?: 'square'|'sanded',  sanded: panels are cut larger by what sanding
 *     their edges to the seam's angle takes off
 *   cornerMm?: number,  how far sharp corners are eased; 0 leaves them
 *   sprues?: boolean,  printed parts come with what a plate's sprues need (sprues.js)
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
    // Fewest panels badly held, then fewest edges left to glue, then fewest without a connector,
    // then fewest closed faces; on a tie, the clip that needs the narrower
    // Border, so the fix offered for them is the smallest one.
    const rank = [res.stats.weakPanels, res.stats.glued, res.stats.looseEdges, res.stats.shortConnectors, res.stats.filledPanels, res.stats.minBorderFraction];
    const k = best ? rank.findIndex((x, i) => Math.abs(x - best.rank[i]) > 1e-9) : 0;
    if (!best || (k >= 0 && rank[k] < best.rank[k])) best = { ...res, rank };
    if (rank.slice(0, 5).every((x) => !x)) break;
  }
  // Longer tabs take more room inside. Where that costs a joint, or panels then
  // lock each other out, the holes stay flat.
  if (best.stats.raisedMm && (best.stats.lockedPairs || best.rank.slice(0, 4).some(Boolean))) {
    const flat = buildCut(extracted, { ...opts, raisedHoles: false }), costs = ({ stats, rank }) => [stats.lockedPairs, ...rank.slice(0, 5)];
    const [a, b] = [costs(flat), costs(best)], k = a.findIndex((x, i) => x !== b[i]);
    if (k >= 0 && a[k] < b[k]) return flat;
  }
  // Closed faces come first: they are what the app offers a fix for.
  const { filledPanels: n, minBorderFraction: need, clipSize } = best.stats;
  if (n) {
    const closed = opts.panelsBy === "print" ? "closed" : "cut closed";
    const smaller = want !== "auto" && clipSize !== "small" && best.stats.joints > best.stats.ties;
    best.warnings.unshift(
      need <= MAX_BORDER
        ? `${n} faces are ${closed} so their openings stay clear of the joints: raise Border to ${Math.round(need * 100)}% to open them`
        : `${n} faces are ${closed} so their openings stay clear of the joints${smaller ? "; smaller clips may open some" : ""}`,
    );
  }
  return best;
}

function cutWith(extracted, opts, size) {
  const t = opts.sheetMm;
  const c = opts.clearanceMm ?? 0;
  const kerf = opts.kerfMm ?? 0;
  const tieD = opts.tieHoleMm ?? 4;
  const made = opts.panelsBy === "print";
  const corner = made ? EASE_MM : opts.cornerMm ?? 0;
  // Fingers interlock square. Printed panels come with the slope on.
  const sanded = made || (opts.edges === "sanded" && opts.join !== "fingers"), steepest = made ? CLOSE_MOST : SAND_MOST;
  const place = opts.clipPlace ?? "middle";
  // Only for clips by choice: the clips fingers fall back to are few.
  const joined = place === "intersections" && opts.join === "clips";
  const printed = opts.clipsBy === "print" || joined;
  // A printed clip can be wider than the sheet; its slots follow it.
  // A connector's tab needn't be as thick as the sheet, but thinner than
  // 2 mm it snaps.
  const tw = joined ? Math.max(MIN_TAB, opts.clipWidthMm ?? t) : printed ? Math.max(t, opts.clipWidthMm ?? t) : t;
  // What the joints are sized by.
  const jt = made ? JOINT_MM : t;
  // Thick sheet doesn't need connectors as big again.
  const web = joined ? Math.min(Math.max(jt, 2), 4) : Math.max(jt, 2);
  const sized = CLIP_SIZES[size](jt), { reach, D } = sized, w = joined ? Math.min(sized.w, 12) : sized.w;
  const bridge = Math.max(1, 0.5 * jt);
  // Shorter edges have no room for a slot or hole clear of the corners;
  // they are glued (the valley inset still applies).
  const minJoinMm = 2 * w + 2 * jt;
  // Clips cut from the sheet are as long as it is thick, like its panels.
  const slots = made ? slotDepth(t, opts.tabs !== "through") : { deep: t, long: printed ? tabLength(t) : t }, { long } = slots;
  const raise = made && opts.raisedHoles && opts.tabs !== "through" ? collarMost(t, slots.deep) : 0;
  const longOf = (high) => (high ? raisedLong(slots.deep, high) : long);
  // Between two prints a slot has Fit's room at its ends as well.
  const endPlay = made ? Math.max(c, END_PLAY) : END_PLAY;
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
  let fingerFallbacks = 0, fewer = 0;
  const plans = joints.map((j) => {
    const th = j.dihedralDeg * D2R;
    const trim = j.reflex ? valleyTrim(th, t, opts.join !== "ties", long) : 0;
    const L = j.lengthMm, bevel = bevelOf(j), deg = bevel / D2R;
    // What sanding takes off the inside face, which the panel gets extra.
    const grow = sanded && deg >= SAND_LEAST && deg <= steepest + 0.01 ? t * Math.tan(bevel) : 0;
    if (L < minJoinMm) {
      return { joint: j, kind: "glue", th, trim, bevel, grow, at: [] };
    }
    let kind = opts.join;
    if (kind === "fingers" && (j.reflex || Math.abs(1 / Math.tan(th)) > FINGER_PLAY_MAX)) {
      kind = "clips";
      fingerFallbacks++;
    }
    const plan = { joint: j, kind, th, trim, bevel, grow, at: [] };
    if (kind === "fingers") {
      // Finger tips reach the outer corner of the two plates.
      plan.s = t / Math.tan(th / 2);
      plan.fingers = fingersAlong(L, Math.max(2 * t, 1.5 * plan.s), t);
    }
    return plan;
  });

  // A valley beside an edge can take the wood at its ends: its fingers move
  // in, and where that leaves no room for one, it gets clips too.
  let cutShort = 0;
  if (plans.some((p) => p.kind === "fingers") && plans.some((p) => p.trim)) {
    const trimAt = new Map(plans.flatMap((p) => [[`${p.joint.a}:${p.joint.ea}`, p.trim], [`${p.joint.b}:${p.joint.eb}`, p.trim]]));
    const left = panels.map((panel) => insetEdges(panel.outline, panel.outline.map((_, k) => trimAt.get(`${panel.id}:${k}`) ?? 0)));
    for (const p of plans.filter((x) => x.kind === "fingers")) {
      const L = p.joint.lengthMm, first = p.fingers[0][0];
      // How much of either end is gone, on either panel.
      const gone = Math.max(...[[p.joint.a, p.joint.ea], [p.joint.b, p.joint.eb]].map(([id, k]) => {
        const P = panels[id].outline, u = unit(sub(P[(k + 1) % P.length], P[k])), m = leftNormal(u);
        const on = left[id].map((q) => sub(q, P[k])).filter((q) => Math.abs(dot(q, m)) < 1e-6).map((q) => dot(q, u));
        return on.length > 1 ? Math.max(Math.min(...on), L - Math.max(...on)) : L;
      }));
      // Never right at the corner that's left.
      const from = gone > 1e-6 ? gone + t / 2 : 0;
      if (from <= first) continue;
      if (L - 2 * from >= Math.max(3 * t, 8)) p.fingers = fingersAlong(L, from, t);
      else {
        p.kind = "clips";
        delete p.fingers;
        cutShort++;
      }
    }
  }

  const planBySide = new Map();
  plans.forEach((p) => {
    planBySide.set(`${p.joint.a}:${p.joint.ea}`, { plan: p, role: "a" });
    planBySide.set(`${p.joint.b}:${p.joint.eb}`, { plan: p, role: "b" });
  });
  // A panel's sides as seen from inside, each with its joint's plan.
  const sidesOf = (panel, view) => view.outline.map((p0, k, M) => {
    const p1 = M[(k + 1) % M.length], u = unit(sub(p1, p0));
    return { p0, p1, u, m: leftNormal(u), L: len(sub(p1, p0)), ...planBySide.get(`${panel.id}:${view.sideOf(k)}`) };
  });
  // Where a panel is cut to be sanded, seen from inside; null where it's cut to size.
  const around = sanded ? panelsAround(panels, joints, 4 * t) : null;
  const sandedFrom = (panel, sides) =>
    (sides.some((s) => s.plan?.grow) ? grownOutline(panel, sides, sides.map((s) => s.plan?.trim ?? 0), around, t) : null);

  // A Fillet smaller than the corners are eased by gives way to that. Nor can
  // it be tighter than the beam, or the kerf would turn its arcs inside out.
  const openingsIn = (panel, border) =>
    dividedOpenings(panel, opts.openings.generator, border, opts.openings.filletMm, web, corner && Math.max(corner, kerf / 2 + 0.05));
  // Whether something on a panel would cross its openings, and so close it.
  const crossesOpening = (panel, poly) =>
    Boolean(opts.openings) && openingsIn(panel, opts.openings.borderFraction).some((o) => polysOverlap(o, offsetPolygon(poly, bridge)));
  // Clips and ties next: where they go depends on their neighbours.
  const { crowded, loose, short, weak, connectors } = placeClips(plans, panels, {
    joined, corner, raise, longOf, lip: LIPS[size], per: joined ? 1 : opts.clipsPerEdge ?? "auto", t, c, w, endPlay, web, reach, D, tw, tieD, cornerAngles, onFewer: () => fewer++, crossesOpening,
    cutEdge: (panel) => {
      const view = insideView(panel), cut = sandedFrom(panel, sidesOf(panel, view));
      return cut && view.flipPoly(cut);
    },
  });

  // Clip classes by angle, lettered A, B, … in angle order.
  const classOf = new Map();
  const classKeys = [...new Set(plans.filter((p) => p.kind === "clips").map((p) => clipKey(p.joint)))].sort((x, y) => x - y);
  classKeys.forEach((k, i) => classOf.set(k, classLetter(i)));

  const dims = { t, c, w, web, reach, D, tw, tieD, size, long, deep: slots.deep, endPlay, made, play: made ? opts.tabPlayMm ?? TAB_PLAY : 0, grip: opts.gripMm ?? 0, teeth: toothCount(long), ...commonestTab(connectors, long), corner, sprues: printed && Boolean(opts.sprues),
    // A printed tab's chamfers clear an eased corner of its slot; one cut
    // from the sheet is square, and needs the slot square.
    slotCorner: printed ? Math.min(corner, tabChamfer(tw, t)) : 0,
  };
  const kinds = connectorKinds(connectors, classLetter).map((kind) => ({ ...kind, hangs: needsSupports(kind.con), ...connectorSolids(kind, { ...dims, teethOn: (on) => toothProfile(on, dims.grip, dims.teeth) }) }));
  // Where any panel goes in any place for its shape, numbers only cost print time.
  const alike = made && kinds.length < 2 && interchangeable(panels, joints), labels = (opts.labels ?? true) && !alike;
  const tabsOn = new Map();
  for (const kind of kinds) {
    for (const { con, first } of kind.uses) {
      con.arms.forEach((arm, i) => {
        // The arm that stands where the kind's first one does gets the dot.
        const text = `${kind.letter}${!kind.even && i === first ? "." : ""}`;
        tabsOn.set(arm.panel.id, [...(tabsOn.get(arm.panel.id) ?? []), { ...arm, text }]);
      });
    }
  }
  const sanding = sandingOf(plans, t, sanded && !made, steepest);
  const unmarked = new Map();
  const parts = [];
  const outlines = [];
  let filledPanels = 0, labelsSkipped = 0, marksSkipped = 0, thinPanels = 0, needBorder = 0, tooSmall = 0;
  let smallestSide = Infinity;

  for (const panel of panels) {
    const view = insideView(panel);
    const M = view.outline, sides = sidesOf(panel, view);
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

    // The panel as it is once sanded, at its inside face, and as it's cut.
    let outline = insetEdges(M, d);
    const cutTo = sandedFrom(panel, sides);
    const gone = outline.length < 3 || area(outline) <= 0;
    const inner = cutTo ? cutTo.map((q) => nearestIn(outline, q)) : outline;
    outlines.push({ panel, outline: gone ? [] : view.flipPoly(inner), top: cutTo && view.flipPoly(cutTo) });
    if (gone) {
      thinPanels++;
      continue;
    }
    outline = spliceTabs(outline, sides, d, tabs);

    const tabsHere = tabsOn.get(panel.id) ?? [];
    holes.push(...tabsHere.map((x) => ({
      pts: view.flipPoly(x.slot), radii: slotRadii(x.shape, c / 2).reverse(),
      ...(x.raise && { collar: { base: view.flipPoly(x.pad), top: view.flipPoly(x.rim), high: x.raise, lead: collarLead(x.out - c / 2) } }),
    })));
    footprints.push(...tabsHere.map((x) => offsetPolygon(view.flipPoly(x.pad), bridge)));

    let openings = [];
    if (opts.openings) {
      const cleared = clearOpenings((b) => openingsIn(panel, b).map(view.flipPoly), footprints, opts.openings.borderFraction);
      openings = cleared.openings;
      if (cleared.closed) {
        filledPanels++;
        needBorder = Math.max(needBorder, cleared.needBorder);
      } else tooSmall += panel.faces.length - openings.length;
    }

    if (labels) {
      // Numbers stay clear of every tie's hole, not just their own edge's.
      const pads = [...tabsHere.map((x) => view.flipPoly(x.pad)), ...(opts.join === "ties" ? holes.map((h) => h.pts) : [])];
      const lay = (boxed) => labelSides({ sides, tabs: tabsHere, view, outline, openings, pads, angles: sanding.marked, boxed, kinds: kinds.length });
      // Where angles stand beside the numbers, a box keeps the two apart, but
      // not at the cost of an angle or a letter there was room for without.
      const plain = lay(false), tagged = sanding.marked ? lay(true) : null;
      const laid = tagged && ["numbers", "angles", "letters"].every((k) => tagged.missing[k].every((x) => plain.missing[k].includes(x))) ? tagged : plain;
      marks.push(...laid.marks);
      labelsSkipped += laid.missing.numbers.length;
      marksSkipped += laid.missing.letters.length;
      for (const plan of laid.missing.angles) unmarked.set(plan, (unmarked.get(plan) ?? 0) + 1);
      if (!openings.length) {
        const id = panelIdLabel(`P${panel.id + 1}`, outline, sides);
        if (id) marks.push(...id);
      }
    }

    // Eased after the kerf is allowed for: a corner tighter than that would
    // turn inside out.
    const opened = openings.map((h) => roundCorners(offsetPolygon(h, -kerf / 2), Math.max(0, corner - kerf / 2)));
    const slotted = holes.map(({ pts, radii }) => easedHole(pts, radii, kerf));
    if (made) {
      const { outer, inner: face } = panelFaces(outline, cutTo, t);
      parts.push({
        name: `P${panel.id + 1}`, kind: "panel", panel: panel.id, print: true, filled: Boolean(opts.openings) && !openings.length,
        paths: [{ layer: "cut", closed: true, pts: outer }, ...opened.map((pts) => ({ layer: "cut", closed: true, pts })), ...marked(slotted, marks)],
        sanded: outer.map((q) => nearestIn(face, q)),
        body: {
          t, outer, inner: face, openings: opened, pockets: slotted, deep: slots.deep, strokes: marks,
          collars: holes.flatMap(({ collar }, i) => (collar ? [{ slot: slotted[i], ...collar }] : [])),
        },
      });
      continue;
    }
    const edge = roundCorners(offsetPolygon(cutTo ?? outline, kerf / 2), corner && corner + kerf / 2);
    parts.push({
      name: `P${panel.id + 1}`,
      kind: "panel",
      panel: panel.id,
      filled: Boolean(opts.openings) && !openings.length,
      paths: [
        { layer: "cut", closed: true, pts: edge },
        ...slotted.map((pts) => ({ layer: "cut", closed: true, pts })),
        ...opened.map((pts) => ({ layer: "cut", closed: true, pts })),
        ...marks.map((pts) => ({ layer: "mark", closed: false, pts })),
      ],
      // Where the cut edge ends up on the inside face, for the 3D view.
      ...(cutTo && { sanded: edge.map((q) => nearestIn(outline, q)) }),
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
    for (const at of p.at) {
      const part = printed
        ? { ...clipPart(p, letter, { ...dims, kerf: 0, labels: false, printed }), print: true }
        : clipPart(p, letter, { ...dims, kerf, labels });
      parts.push({ ...part, joint: p.joint.id, at, thick: tw - 2 * dims.play });
    }
  }

  // Connectors, for the print plates: what each covers of the bed.
  for (const [i, kind] of kinds.entries()) {
    const pts = convexHull([...kind.solids, ...kind.posts.flatMap((x) => x.solids)].flat(2).map(([x, y]) => [x, y]));
    const held = dims.sprues && { grab: edgesOf(kind.con.plate), feet: [kind.con.plate], posts: kind.posts };
    for (const { con } of kind.uses) {
      parts.push({ name: `connector ${kind.letter}`, kind: "connector", connector: i, vertex: con.vertex, print: true, paths: [{ layer: "cut", closed: true, pts }], ...held });
    }
  }

  if (fingerFallbacks) warnings.push(`${fingerFallbacks} edges are too far from 90° for fingers and use clips`);
  if (cutShort) warnings.push(`${cutShort} edges are cut short by a valley, with no room for fingers, and use clips`);
  const hingingTies = plans.filter((p) => p.kind === "ties" && (p.joint.dihedralDeg < 130 || p.joint.dihedralDeg > 230)).length;
  if (hingingTies) warnings.push(`${hingingTies} edges are sharper than 130° or deeper than 230°: ties will hinge there, add glue`);
  const tooShort = plans.filter((p) => p.kind === "glue").length - crowded;
  if (tooShort) warnings.push(`${tooShort} edges are shorter than ${fmt(minJoinMm)} mm, too short for a joint: glue them`);
  const roomier = made
    ? `${size === "small" ? "" : "smaller connectors, "}${tw > MIN_TAB ? "a smaller Width " : ""}${size === "small" && tw <= MIN_TAB ? "" : "or "}a larger shape`
    : `${size === "small" ? "" : "a smaller clip, "}${printed && tw > t ? "a narrower clip, " : ""}a thinner sheet or a larger shape`;
  if (short) warnings.push(`${short} intersections have no room for a whole connector${loose ? `, so ${loose} edges get a loose clip in the middle` : ""}: try ${roomier}`);
  if (weak) warnings.push(`${weak} panels are held in one place or not at all: glue their edges, or try ${roomier}`);
  if (joined && !made && t < 1) warnings.push("Tabs through a sheet this thin are too short to hold by themselves: add glue, or use Fold");
  if (crowded) warnings.push(`${crowded} edges have no room for a ${opts.join === "ties" ? "tie" : "clip"} clear of its neighbours: glue them, or try ${opts.join === "ties" ? "a thinner sheet or a larger shape" : roomier}`);
  if (fewer) warnings.push(`${fewer} edges have room for fewer clips than asked`);
  if (sanded && sanding.steep) {
    warnings.push(made
      ? `${sanding.steep} edges are too sharp to close: their panels would end in a blade, so they are square and the seams stay open`
      : `${sanding.steep} edges would need sanding past ${SAND_MOST}°, further than a disc sander tilts: they are cut square`);
  }
  const noAngle = [...unmarked.values()].filter((n) => n > 1).length;
  if (noAngle) warnings.push(`${noAngle} edges have no room to mark their sanding angle: a wider Border or a larger shape makes some`);
  if (labelsSkipped) warnings.push(`${labelsSkipped} edge labels didn't fit on their panels`);
  // Only a shape with valleys can have panels in each other's way.
  let lockedPairs = 0;
  if (joints.some((j) => j.reflex)) {
    const longest = new Map(connectors.flatMap((con) => con.arms).sort((a, b) => a.long - b.long).map((a) => [a.panel, a.long]));
    const { overlap, locked } = panelClashes(outlines, t, (panel) => longest.get(panel) ?? long);
    lockedPairs = locked;
    if (overlap) warnings.push(`${overlap} panels run into others at the bottom of a dimple or between spikes: ${made ? "they are" : "the sheet is"} too thick for this shape at this size`);
    if (locked && opts.join !== "ties") warnings.push(`${locked} pairs of panels lock each other out, so the second can't be pushed onto its tabs: try ${made ? "thinner panels" : "a thinner sheet"} or a larger shape, or cut the tabs off one of them and glue it`);
  }
  const noLetter = kinds.length > 1 ? kinds.filter((k) => !k.cuts.length).reduce((n, k) => n + k.uses.length, 0) : 0;
  if (noLetter) warnings.push(`${noLetter} connectors are too small to carry their letter: mark them as they come off the printer`);
  const hanging = kinds.filter((k) => k.hangs).reduce((n, k) => n + k.uses.length, 0);
  if (hanging) warnings.push(`${hanging} connectors have thin tabs that lean too far to print without supports: try a larger Width`);
  if (marksSkipped && kinds.length > 1) warnings.push(`${marksSkipped} connector letters didn't fit beside their slots`);
  if (tooSmall) warnings.push(`${tooSmall} sub-faces are too small to open between bars ${fmt(web)} mm wide: try less Subdivide, a narrower Border or a larger shape`);
  if (thinPanels) warnings.push(`${thinPanels} panels vanish after the valley insets`);

  const holesRaised = connectors.flatMap((con) => con.arms.map((a) => a.raise)), collars = holesRaised.filter(Boolean);

  return {
    parts,
    warnings,
    // What each joint got, for the 3D assembly view.
    joins: plans.map((p) => ({ joint: p.joint, kind: p.kind, at: p.at, trim: p.trim, th: p.th })),
    connectorKinds: kinds,
    dims,
    stats: {
      panels: panels.length,
      joints: joints.length,
      clips: clipCounts,
      clipSize: size,
      ties: plans.filter((p) => p.kind === "ties").reduce((s, p) => s + p.at.length, 0),
      fingers: plans.filter((p) => p.kind === "fingers").length,
      glued: plans.filter((p) => p.kind === "glue").length,
      connectors: connectors.length,
      shortConnectors: short,
      looseEdges: loose,
      weakPanels: weak,
      lockedPairs,
      raisedMm: collars.length ? [Math.min(...collars), Math.max(...collars)] : null,
      flatHoles: holesRaised.length - collars.length,
      filledPanels,
      smallestSideMm: smallestSide,
      minBorderFraction: needBorder,
      sanding,
      alike,
      dihedralDeg: [Math.min(...joints.map((j) => j.dihedralDeg)), Math.max(...joints.map((j) => j.dihedralDeg))],
    },
  };
}

/** Does every panel fit any place for one with as many sides, whichever way it's turned? */
function interchangeable(panels, joints) {
  const seen = new Map();
  const same = (key, value, eps) => Math.abs((seen.get(key) ?? seen.set(key, value).get(key)) - value) < eps;
  return joints.every((j) => [j.a, j.b].every((id) => {
    const n = panels[id].outline.length;
    return same(`${n} side`, j.lengthMm, 0.05) && same(`${n} angle`, j.dihedralDeg, 0.1);
  })) && panels.every((p) => {
    // Sides alike, its corners must be too.
    const c = centroid(p.outline);
    return p.outline.every((q) => same(`${p.outline.length} corner`, len(sub(q, c)), 0.05));
  });
}

/**
 * What the seams take to close: the angles to sand, from square, what that
 * takes off an edge, and how wide they gape if left square, each from least
 * to most. `steep`: edges past what a sander tilts to; `marked`: the angles
 * differ, or some edges stay square, so each needs its own on the panel.
 */
function sandingOf(plans, t, on, most = SAND_MOST) {
  const open = plans.filter((p) => p.bevel / D2R >= SAND_LEAST), fit = open.filter((p) => p.bevel / D2R <= most + 0.01);
  const span = (list, f) => (list.length ? [Math.min(...list.map(f)), Math.max(...list.map(f))] : null);
  const angles = [...new Set(fit.map((p) => inHalves(p.bevel)))].sort((x, y) => x - y);
  return {
    on, angles, steep: open.length - fit.length, marked: on && (angles.length > 1 || (angles.length > 0 && fit.length < plans.length)),
    addMm: span(fit, (p) => t * Math.tan(p.bevel)), gapMm: span(open, (p) => 2 * t * Math.sin(p.bevel)),
  };
}

/**
 * The panels round each vertex, and whether it's free of valleys. Vertices
 * an edge as short as `near` apart count as one: panels that only just miss
 * each other there meet once they are cut larger.
 */
function panelsAround(panels, joints, near) {
  const to = new Map(), root = (v) => (to.has(v) ? root(to.get(v)) : v);
  for (const { v0, v1, lengthMm } of joints) if (lengthMm < near && root(v0) !== root(v1)) to.set(root(v0), root(v1));
  const at = new Map(), of = (v) => at.get(root(v)) ?? at.set(root(v), { convex: true, panels: new Set() }).get(root(v));
  for (const panel of panels) for (const v of panel.ring) of(v).panels.add(panel);
  for (const j of joints) if (j.reflex) for (const v of [j.v0, j.v1]) of(v).convex = false;
  return of;
}

/**
 * A panel's outline with what sanding will take off, seen from inside: each
 * side moves out to where the seam's plane meets the outside face. Where
 * more than three panels meet, one across the vertex can come closer than
 * the two beside it, and cuts the corner. By a valley, or where the seam
 * runs on past the vertex, what lies behind it belongs to others: there a
 * sharp corner goes no further along. Null when a dented panel has a side too
 * short to move, or nothing is left of a sliver: it's cut to size.
 */
function grownOutline(panel, sides, d, around, t) {
  const out = sides.map((s, k) => d[k] - (s.plan?.grow ?? 0)), M = sides.map((s) => s.p0);
  if (!isConvex(M)) {
    const all = insetEdges(M, out);
    return all.length ? all : null;
  }
  const b = bbox(M), far = 50 * t;
  let left = [[b.minX - far, b.minY - far], [b.maxX + far, b.minY - far], [b.maxX + far, b.maxY + far], [b.minX - far, b.maxY + far]];
  for (const [k, s] of sides.entries()) left = cutBy(left, add(s.p0, mul(s.m, out[k])), s.m);
  // Into the view from inside, where x runs the other way.
  const cut = (p, m) => { left = cutBy(left, [-p[0], p[1]], [-m[0], m[1]]); };
  const f = panel.frame, P = panel.outline, dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const inLine = (x) => dot3(x.frame.normal, f.normal) > Math.cos(2 * SAND_LEAST * D2R);
  const beside = (x) => x.ring.filter((v) => panel.ring.includes(v)).length > 1;
  for (const [k, v] of panel.ring.entries()) {
    const { convex, panels } = around(v), corner = P[k];
    if (panels.size < 4) continue;
    const others = [...panels].filter((x) => x !== panel);
    if (!convex || others.some((x) => inLine(x) && !beside(x))) {
      const ends = [P[(k - 1 + P.length) % P.length], P[(k + 1) % P.length]].map((q) => unit(sub(q, corner)));
      if (dot(...ends) > 0) for (const end of ends) cut(corner, end);
      continue;
    }
    const here = fromFaceFrame(f, ...corner);
    for (const { frame } of others.filter((x) => !inLine(x))) {
      const n = frame.normal, slope = [-dot3(n, f.u), -dot3(n, f.w)], l2 = dot(slope, slope);
      // This panel's outside face stays under the other's.
      const under = dot3(n, fromFaceFrame(frame, 0, 0)) - dot3(n, here);
      cut(sub(corner, mul(slope, (under + t * (1 - dot3(n, f.normal))) / l2)), slope);
    }
  }
  left = left.filter((p, i) => len(sub(p, left[(i + 1) % left.length])) > 0.01);
  return left.length < 3 ? null : left;
}

/** The fingers of an edge L long, from `first` in to as far from its other end: an odd number, each [from, to]. */
function fingersAlong(L, first, t) {
  const span = L - 2 * first;
  let n = Math.max(1, Math.round(span / Math.max(3 * t, 8)));
  if (n % 2 === 0) n++;
  return Array.from({ length: n }, (_, i) => [first + (i * span) / n, first + ((i + 1) * span) / n]);
}

/** A polygon's edges as [from, to], the polygon on their left. */
const edgesOf = (poly) => poly.map((p, i) => [p, poly[(i + 1) % poly.length]]);

/** A hole as cut: the beam widens it, so it's drawn that much smaller. */
const easedHole = (pts, radii, kerf) =>
  roundCorners(offsetPolygon(pts, -kerf / 2), radii ? pts.map((_, i) => Math.max(0, (radii[i] ?? 0) - kerf / 2)) : 0);

/**
 * The tab most of the connectors' are like, for the fit strip or tile to try:
 * its outline, null without connectors, its length, how high its hole's collar
 * is, and how far those like it lean at most.
 */
function commonestTab(connectors, long) {
  const alike = new Map();
  for (const a of connectors.flatMap((con) => con.arms)) {
    const key = [...a.shape.ring().flat().map((x) => Math.round(x * 50)), a.raise].join(), { n = 0, most = 0 } = alike.get(key) ?? {};
    alike.set(key, { a, n: n + 1, most: Math.max(most, a.lean) });
  }
  const best = [...alike.values()].reduce((x, y) => (x && x.n >= y.n ? x : y), null);
  return { tab: best?.a.shape ?? null, tabLong: best?.a.long ?? long, tabRaise: best?.a.raise ?? 0, tabLean: Math.min(best?.most ?? 0, LEAN_MAX) };
}

/** Whether one of the connectors holds both sides of a joint at vertex v. */
function holdsBy(connectors) {
  const held = new Set(connectors.flatMap((con) => con.arms.map((x) => `${con.vertex}:${x.panel.id}`)));
  return (v, j) => held.has(`${v}:${j.a}`) && held.has(`${v}:${j.b}`);
}

const clipKey = (j) => Math.round(j.dihedralDeg * 2) / 2;
const classLetter = (i) => (i < 26 ? String.fromCharCode(65 + i) : `${String.fromCharCode(65 + (i % 26))}${Math.floor(i / 26)}`);

/** Clear space between one clip's arm and the next, mm. */
const ARM_GAP = 0.2;

/** A tab further from its vertex than this many times what it takes up is left out. */
const FAR = 4;

/** Two panels folded closer than this leave no room between them for a clip. */
const FOLDED = (30 * Math.PI) / 180;

/** An edge longer than this gets a clip in the middle between its connectors. */
const LONG_EDGE = 100;

/** Ties go about this far apart along an edge, mm. */
const TIE_EVERY = 45;

/** How finely an edge is searched for room for a tie, mm. */
const TIE_STEP = 0.5;

/**
 * Where each edge's clips or ties go, and the connectors. Sets `at` on every
 * plan that gets some, and turns the others to `joined` (connectors hold the
 * edge) or `glue` (nothing fits).
 *
 * With `joined`, connectors come first, one at every vertex they fit. An
 * edge is held when a connector at either end has a tab in both its panels;
 * one that isn't gets a loose clip in the middle. Otherwise clips are spread
 * along each edge.
 *
 * A clip or tab is placed only where it lies inside its panels and stays
 * clear of every other. Long edges choose first.
 *
 * A tie's two holes need as much sheet all round as lies between them and
 * their own edge. Each tie goes as near its even place as that allows.
 *
 * @returns {{ crowded: number, loose: number, short: number, weak: number, connectors: object[] }}
 *   crowded: edges with no room for a clip or tie; loose: edges no connector holds
 *   that got one; short: vertices without a whole connector; weak: panels
 *   held in one place or none
 */
function placeClips(plans, panels, { joined, corner, raise, longOf, lip, per, t, c, w, endPlay, web, reach, D, tw, tieD, cornerAngles, onFewer, crossesOpening, cutEdge }) {
  const along = tw + c;
  // Panel sides of a joint: pos(at) counts from the side's own start.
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

  /** What lies on each panel already, and every body. */
  const taken = panels.map(() => []), bodies = bodyIndex();
  const inside = (panel, poly) => poly.every((q) => pointInPoly(q, panel.outline));
  // What's left of each panel once its valleys are cut back.
  const trimOf = new Map(plans.flatMap((p) => [[`${p.joint.a}:${p.joint.ea}`, p.trim], [`${p.joint.b}:${p.joint.eb}`, p.trim]]));
  const wood = panels.map((panel) => {
    const trims = panel.outline.map((_, k) => trimOf.get(`${panel.id}:${k}`) ?? 0);
    const left = trims.some(Boolean) ? insetEdges(panel.outline, trims) : panel.outline;
    return left.length > 2 && area(left) > 0 ? left : [];
  });
  const onWood = (panel, poly) => poly.every((q) => pointInPoly(q, wood[panel.id]));
  const free = (panel, poly) => !taken[panel.id].some((o) => convexOverlap(poly, o, -ARM_GAP));

  /** How many tabs and clips hold each panel. */
  const holdsOn = panels.map(() => 0);
  const { connectors, short } = joined ? connectorsOn() : { connectors: [], short: 0 };
  for (const con of connectors) {
    for (const x of con.arms) {
      taken[x.panel.id].push(x.pad);
      holdsOn[x.panel.id]++;
    }
    for (const body of [...connectorBodies(con), ...collarBodies(con)]) bodies.add(body);
  }

  /** The connectors with the tabs that hold the most edges, then the most panels; on a tie, the ones that leave the openings most room. */
  function connectorsOn() {
    // The panels themselves, which a connector must not reach through: behind
    // a sharp or shallow vertex there may be others close by.
    const walls = bodyIndex();
    for (const panel of panels) for (const body of panelBodies(panel, t)) walls.add(body);
    const cornersAt = new Map(), seamsOf = raise ? collarRoom() : () => null;
    for (const panel of panels) {
      panel.ring.forEach((v, k) => {
        const n = panel.ring.length, trims = [(k - 1 + n) % n, k].map((i) => trimOf.get(`${panel.id}:${i}`) ?? 0), seams = seamsOf(panel, k);
        cornersAt.set(v, [...(cornersAt.get(v) ?? []), { panel, k, trims, ...(seams && { most: raise, seams }) }]);
      });
    }
    const vertices = [...cornersAt].sort(([a], [b]) => a - b);
    let best = null;
    for (const wide of tabWidths(tw)) {
      const res = connectorsWith(wide, vertices, walls);
      if (!best || res.edges > best.edges || (res.edges === best.edges && res.tabs > best.tabs)) best = res;
      if (!res.short) break;
    }
    return best;
  }

  /**
   * What a collar at a panel's corner has to clear: its seams. Null on a panel
   * beside a valley narrower than a right angle: that is cut back by how far
   * its neighbour has to rise, and a longer tab would open the seam further.
   */
  function collarRoom() {
    const narrow = new Set(plans.filter((p) => p.joint.reflex && 2 * Math.PI - p.th < Math.PI / 2).flatMap((p) => [p.joint.a, p.joint.b]));
    const slopeOf = new Map(plans.flatMap((p) => [`${p.joint.a}:${p.joint.ea}`, `${p.joint.b}:${p.joint.eb}`].map((side) => [side, Math.tan(p.bevel)])));
    const sides = panels.map(({ id, outline: P }) => P.map((from, k) => ({
      from, m: leftNormal(unit(sub(P[(k + 1) % P.length], from))), trim: trimOf.get(`${id}:${k}`) ?? 0, slope: slopeOf.get(`${id}:${k}`) ?? 0,
    })));
    // A dented panel lies on both sides of the lines its far sides are on.
    return ({ id, outline: P }, k) => (narrow.has(id) ? null : isConvex(P) ? sides[id] : [sides[id].at(k - 1), sides[id][k]]);
  }

  function connectorsWith(wide, vertices, walls) {
    const connectors = [], own = bodyIndex(), pads = panels.map(() => []);
    let short = 0, tabs = 0;
    const fitsIn = (x) => x.far <= FAR * (web + w) && inside(x.panel, x.pad) && onWood(x.panel, x.pad) && !pads[x.panel.id].some((o) => convexOverlap(x.pad, o, -ARM_GAP));
    /** The connector for these corners, without the tabs that don't fit, and what it takes up; null when it can't stand there. */
    const standingAt = (v, all) => {
      let con = null, corners = all;
      for (;;) {
        con = connectorAt(v, corners, { w, tw, c, web, lip, wide, corner, longOf }, all);
        if (!con) return null;
        const good = con.arms.filter(fitsIn);
        if (good.length === corners.length) break;
        corners = corners.filter((q) => good.some((x) => x.panel === q.panel && x.k === q.k));
      }
      if (!sturdy(con)) return null;
      const made = connectorBodies(con), collars = collarBodies(con), parts = [...made, ...collars];
      if (parts.some((body) => own.hits(body) || walls.hits(body))) return null;
      // One panel's collar may be in the way of another's foot.
      const mine = bodyIndex();
      if (collars.length) for (const body of made) mine.add(body);
      return collars.some((body) => mine.hits(body)) ? null : { con, parts };
    };
    for (const [v, all] of vertices) {
      // Where raised holes leave it no room, it gets flat ones.
      const found = standingAt(v, all) ?? (raise ? standingAt(v, all.map((q) => ({ ...q, most: 0 }))) : null);
      if (!found) {
        short++;
        continue;
      }
      const { con, parts } = found;
      if (con.arms.length < all.length) short++;
      connectors.push(con);
      tabs += con.arms.length;
      for (const x of con.arms) pads[x.panel.id].push(x.pad);
      for (const body of parts) own.add(body);
    }
    const holds = holdsBy(connectors);
    return { connectors, short, tabs, edges: plans.filter(({ joint: j }) => holds(j.v0, j) || holds(j.v1, j)).length };
  }

  const holds = holdsBy(connectors);

  const bodiesOf = (p, at) => sidesOf(p.joint).map((s) =>
    armBody(s, s.pos(at) - along / 2, s.pos(at) + along / 2, { b: p.trim + web + w + reach, D, th: p.th }));
  const armOf = (p, s, at) => rect(s, at, 0.1, p.trim + web + w + reach);
  const fits = (p, at) => sidesOf(p.joint).every((s) => {
    const hc = p.trim + web, arm = armOf(p, s, at);
    return inside(s.panel, arm) && onWood(s.panel, rect(s, at, hc, hc + w + endPlay)) && free(s.panel, arm);
  }) && p.th > FOLDED && !bodiesOf(p, at).some((body) => bodies.hits(body));
  const take = (p, at) => {
    for (const s of sidesOf(p.joint)) {
      taken[s.panel.id].push(armOf(p, s, at));
      holdsOn[s.panel.id]++;
    }
    for (const body of bodiesOf(p, at)) bodies.add(body);
  };

  /** The centres of the tie holes on each panel already. */
  const tieHoles = panels.map(() => []);
  // The outlines they stay inside: cut to be sanded, some corners lose a little more.
  const tied = plans.some((p) => p.kind === "ties");
  const tieWood = panels.map((panel) => [wood[panel.id], tied && cutEdge(panel)].filter(Boolean));
  const tieHole = (p, { panel: { outline: P }, k, pos }, at) => {
    const u = unit(sub(P[(k + 1) % P.length], P[k]));
    return add(add(P[k], mul(u, pos(at))), mul(leftNormal(u), p.trim + web + tieD / 2));
  };
  const tieFits = (p, at) => sidesOf(p.joint).every((s) => {
    const q = tieHole(p, s, at), apart = (o, d) => len(sub(q, o)) > d - 1e-6;
    return tieWood[s.panel.id].every((edge) => pointInPoly(q, edge) && apart(nearestOn(edge, q), tieD / 2 + web))
      && tieHoles[s.panel.id].every((o) => apart(o, tieD + web));
  });
  /** The place nearest to `at` with room for a tie, toward the middle if there are two; null when the edge has none. */
  const tieNear = (p, at) => {
    const L = p.joint.lengthMm, inward = at > L / 2 ? -TIE_STEP : TIE_STEP;
    for (let i = 0; i * TIE_STEP < L; i++) {
      for (const x of [at + i * inward, at - i * inward]) if (x > 0 && x < L && tieFits(p, x)) return x;
    }
    return null;
  };
  const tieSpots = (p) => {
    const L = p.joint.lengthMm;
    for (let n = Math.max(1, Math.round(L / TIE_EVERY)); n > 0; n--) {
      const at = Array.from({ length: n }, (_, i) => tieNear(p, ((i + 0.5) / n) * L));
      if (at.includes(null)) break;
      // Pushed closer together than this, one fewer does as well.
      if (at.every((x, i) => !i || x - at[i - 1] >= L / n / 2)) return at;
    }
    return [];
  };

  let crowded = 0, loose = 0;
  const byLength = plans.slice().sort((p, q) => compareMm(q.joint.lengthMm, p.joint.lengthMm) || p.joint.id - q.joint.id);
  for (const p of byLength) {
    const j = p.joint, L = j.lengthMm;
    const isHeld = joined && (holds(j.v0, j) || holds(j.v1, j));
    // A held edge can do without a clip, so one never costs it an opening,
    // unless one of its panels hangs by a single tab.
    const hangs = joined && (holdsOn[j.a] < 2 || holdsOn[j.b] < 2);
    const spare = () => fits(p, L / 2) && (hangs || sidesOf(j).every((s) => !crossesOpening(s.panel, armOf(p, s, L / 2))));
    if (isHeld && (p.kind === "glue" || (L <= LONG_EDGE && !hangs) || !spare())) {
      p.kind = "joined";
      continue;
    }
    if (p.kind === "ties") {
      p.at = tieSpots(p);
      for (const x of p.at) for (const s of sidesOf(j)) tieHoles[s.panel.id].push(tieHole(p, s, x));
      if (!p.at.length) {
        crowded++;
        p.kind = "glue";
      }
      continue;
    }
    if (p.kind !== "clips") continue;
    const a = cornerAngles.get(`${j.a}:${j.ea}`), b = cornerAngles.get(`${j.b}:${j.eb}`);
    // Panel B's side runs from v1 to v0.
    const [g0, g1] = [[a[0], b[1]], [a[1], b[0]]].map((phi) => clear(phi, p.trim + web + w + reach));
    let at = [];
    for (let n = per === "auto" ? (L >= 70 ? 2 : 1) : per; n > 0 && !at.length; n--) {
      const even = Array.from({ length: n }, (_, i) => ((i + 0.5) / n) * L);
      // Moved in from the ends where the neighbours' clips need it.
      const lo = Math.max(even[0], g0), hi = Math.min(even[n - 1], L - g1);
      const moved = n === 1 ? [lo <= hi ? Math.min(Math.max(L / 2, g0), L - g1) : L / 2] : even.map((_, i) => lo + (i * (hi - lo)) / (n - 1));
      if (n > 1 && (hi - lo) / (n - 1) < along + t) continue;
      for (const spots of [even, moved]) {
        if (spots.every((x) => fits(p, x))) { at = spots; break; }
      }
    }
    if (!at.length) {
      crowded++;
      p.kind = "glue";
      continue;
    }
    if (joined && !isHeld) loose++;
    if (per !== "auto" && at.length < per) onFewer();
    p.at = at;
    for (const x of at) take(p, x);
  }
  return { crowded, loose, short, weak: joined ? holdsOn.filter((n) => n < 2).length : 0, connectors };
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
function sideFeatures(s, { t, c, w, web, reach, tw, tieD, slotCorner, endPlay, made }) {
  const out = { offset: 0, holes: [], tabs: [], depth: 0, reach: 0, footprints: [], busy: [], labelAt: 1 };
  if (!s.plan) return out;
  const p = s.plan, { p0, p1 } = s;
  out.offset = p.trim;
  // An opening keeps its bridge of sheet from the edge as cut.
  if (p.trim > 0) out.footprints.push([0, s.L, p.trim]);
  // Labels sit beside the joint features, just inside the cut edge.
  out.labelAt = Math.max(0, p.trim) + 1;
  // `at` runs from v0 to v1. Seen from inside, panel A's side runs back.
  const at = s.role === "a" ? p.at.map((x) => s.L - x) : p.at;
  if (p.kind === "clips") {
    const hc = p.trim + web, arm = hc + w + reach, near = made ? endPlay / 2 : 0;
    for (const a of at) {
      out.holes.push({ pts: edgeRect(p0, p1, a - (tw + c) / 2, a + (tw + c) / 2, hc - near, hc - near + w + endPlay), radii: Array(4).fill(slotCorner) });
      // The clip's arm lies on the panel's inside face out to `arm`.
      out.footprints.push([a - (tw + c) / 2, a + (tw + c) / 2, arm]);
      out.busy.push([a - web - 3, a + web + 3]);
    }
    out.depth = hc + w + endPlay;
    out.reach = arm;
  } else if (p.kind === "ties") {
    const h = p.trim + web + tieD / 2;
    for (const a of at) {
      out.holes.push({ pts: circle(add(add(p0, mul(s.u, a)), mul(s.m, h)), tieD / 2, 24) });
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

/** Insert outward tabs into the offset outline, in order along each side; a side that has vanished has none. */
function spliceTabs(outline, sides, d, tabs) {
  if (!tabs.length) return outline;
  const res = [];
  outline.forEach((pt, i) => {
    res.push(pt);
    const next = outline[(i + 1) % outline.length];
    const k = sides.findIndex((s, n) => [pt, next].every((q) => Math.abs(depthOf(s, q) - d[n]) < 1e-6) && dot(sub(next, pt), s.u) > 0);
    if (k < 0) return;
    const s = sides[k];
    for (const tab of tabs.filter((x) => x.k === k).sort((x, y) => x.a0 - y.a0)) {
      const base = (a) => add(add(s.p0, mul(s.u, a)), mul(s.m, d[k]));
      const q0 = base(tab.a0), q1 = base(tab.a1), o = mul(s.m, -tab.out);
      res.push(q0, add(q0, o), add(q1, o), q1);
    }
  });
  return res;
}

/** Room between a number and its box, and between the box and an angle or a letter, mm. */
const BOX_PAD = 0.8, BOX_GAP = 2;
/** Between a hole's collar and the middle of a stroke, mm. */
const COLLAR_CLEAR = 0.4;

/**
 * Everything engraved along a panel's sides: each joint's number, the
 * connector letters by the slots, and with `angles` what to sand each edge
 * to. `boxed` puts the numbers in boxes and the rest well clear of them.
 * `missing` is what found no room: numbers by side, angles by the joint's
 * plan, letters by tab.
 */
function labelSides({ sides, tabs, view, outline, openings, pads, angles, boxed, kinds }) {
  const marks = [], taken = [], letters = [], late = [], missing = { numbers: [], angles: [], letters: [] }, clear = [...openings, ...pads];
  // A stroke under a connector's shoulder does no harm, but it would hollow out a collar.
  const collars = tabs.filter((x) => x.raise).map((x) => offsetPolygon(view.flipPoly(x.pad), COLLAR_CLEAR));
  for (const s of sides) {
    if (!s.plan) continue;
    const number = String(s.plan.joint.id);
    // After the number, or wherever there's room once everything else is on.
    const angle = angles && s.plan.grow ? `${inHalves(s.plan.bevel)}°` : "";
    const both = angle && placeLabel(s, { number, angle, boxed }, clear, collars);
    const placed = both || placeLabel(s, { number, boxed }, clear, collars) || (boxed && placeLabel(s, { number }, clear, collars));
    if (angle && !both) late.push([s, angle]);
    if (placed) {
      marks.push(...placed);
      taken.push(convexHull(placed.flat()));
    } else missing.numbers.push(s);
  }
  for (const x of tabs) {
    const others = [...openings, ...tabs.filter((y) => y !== x).map((y) => view.flipPoly(y.pad))];
    const among = (gap) => connectorMark(x, view, outline, [...others, ...taken.map((q) => (gap ? offsetPolygon(q, gap) : q))]);
    // Close to an angle, "16° A" reads as one: only where the letter is needed,
    // to tell connectors apart or for its dot.
    const needed = kinds > 1 || x.text.endsWith(".");
    let mark = null;
    for (const gap of !boxed ? [0] : needed ? [BOX_GAP, 1.2, 0.6, 0] : [BOX_GAP]) mark ??= among(gap);
    if (mark) {
      marks.push(...mark);
      letters.push(convexHull(mark.flat()));
    } else if (!boxed || needed) missing.letters.push(x);
  }
  // One of an edge's two panels is enough: the other has the same number.
  const near = [...[...taken, ...letters].map((q) => offsetPolygon(q, 0.6)), ...collars];
  for (const [s, angle] of late) {
    // In line with the numbers, or in a row of its own behind them.
    let placed = null;
    for (const behind of boxed ? [BOX_PAD, 0, 5 + 2 * BOX_PAD] : [0, 5]) placed ??= placeLabel(s, { angle }, clear, near, behind);
    if (placed) marks.push(...placed);
    else missing.angles.push(s.plan);
  }
  return { marks, missing };
}

/**
 * A side's label at cap height h: its joint's number, its sanding angle or
 * both; boxed, the number stands in a box and the angle outside it. The size
 * it takes, and its strokes about a point.
 */
function edgeLabel({ number = "", angle = "", boxed = false }, h) {
  if (!boxed) {
    const text = [number, angle].filter(Boolean).join(" ");
    return { wd: textWidth(text, h), ht: h, strokes: (at, u, up) => strokeText(text, h, at, u, up) };
  }
  const wn = textWidth(number, h) + 2 * BOX_PAD, wa = textWidth(angle, h), wd = wn + (angle ? BOX_GAP + wa : 0), ht = h + 2 * BOX_PAD;
  return {
    wd, ht,
    strokes: (at, u, up) => {
      const on = (x, y) => add(at, add(mul(u, x - wd / 2), mul(up, y)));
      return [
        ...strokeText(number, h, on(wn / 2, 0), u, up),
        [[0, -1], [wn, -1], [wn, 1], [0, 1], [0, -1]].map(([x, y]) => on(x, (y * ht) / 2)),
        ...strokeText(angle, h, on(wd - wa / 2, 0), u, up),
      ];
    },
  };
}

/**
 * Engrave a label beside a side, away from its slots and clear of openings;
 * tries a few heights and positions, null when nothing fits.
 * `marks`: others to stay clear of; `behind`: that much further from the edge.
 */
function placeLabel(s, label, openings, marks = [], behind = 0) {
  for (const cap of [4, 3, 2.5]) {
    const { wd, ht: h, strokes } = edgeLabel(label, cap), depth = s.labelAt + behind + h / 2;
    for (const f of [0.5, 0.35, 0.65, 0.2, 0.8]) {
      const a = f * s.L;
      if (a - wd / 2 < depth || a + wd / 2 > s.L - depth) continue;
      if (s.busy.some(([b0, b1]) => a + wd / 2 > b0 && a - wd / 2 < b1)) continue;
      const box = [[a - wd / 2, depth - h / 2], [a + wd / 2, depth - h / 2], [a + wd / 2, depth + h / 2], [a - wd / 2, depth + h / 2]]
        .map(([x, y]) => add(add(s.p0, mul(s.u, x)), mul(s.m, y)));
      if (openings.some((o) => box.some((q) => pointInPoly(q, o)) || o.some((q) => pointInPoly(q, box)))) continue;
      if (marks.some((o) => polysOverlap(o, box))) continue;
      return strokes(add(add(s.p0, mul(s.u, a)), mul(s.m, depth)), s.u, s.m);
    }
  }
  return null;
}

/**
 * The letter of the connector that goes on a tab's slot, beside its shoulder
 * where it still shows once the connector is in; null when nothing fits.
 */
function connectorMark({ pad, mid, center, corner, sides, text }, view, outline, taken) {
  const flip = ([x, y]) => [-x, y], p = view.flipPoly(pad), c = flip(center);
  const out = flip(mid), side = [out[1], -out[0]];
  for (const h of [3.5, 2.5]) {
    const wd = textWidth(text, h);
    const past = (from, dir) => Math.max(...p.map((q) => dot(sub(q, from), dir)));
    // Into the panel first, then beside the shoulder, then toward the vertex.
    const spots = [out, side, mul(side, -1), mul(out, -1)].map((dir) => ({
      at: add(c, mul(dir, past(c, dir) + 0.8 + (Math.abs(dot(dir, side)) > 0.5 ? wd : h) / 2)), u: side, up: out,
    }));
    // Where the opening comes close, past the shoulder along either side, in
    // line with the edge numbers.
    for (const { along, m, trim } of sides) {
      const v = flip(corner), dir = flip(along), up = flip(m);
      spots.push({ at: add(add(v, mul(dir, past(v, dir) + 0.8 + wd / 2)), mul(up, Math.max(0, trim) + 1 + h / 2)), u: [up[1], -up[0]], up });
    }
    for (const { at, u, up } of spots) {
      const box = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => add(at, add(mul(u, (x * wd) / 2), mul(up, (y * h) / 2))));
      if (!box.every((q) => pointInPoly(q, outline)) || taken.some((o) => polysOverlap(o, offsetPolygon(box, 0.4)))) continue;
      return strokeText(text, h, at, u, up);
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
function clipPart(plan, letter, { t, long, w, web, reach, D, tw, kerf, labels, grip, printed, corner, sprues, play }) {
  const a = plan.th;
  const dA = [-1, 0], nA = [0, 1], dB = [-Math.cos(a), -Math.sin(a)], nB = [Math.sin(a), -Math.cos(a)];
  const bisIn = [Math.cos(Math.PI + a / 2), Math.sin(Math.PI + a / 2)];
  const hc = plan.trim + web, b = hc + w + reach, near = hc + play, far = hc + w - play;
  const A = (s) => mul(dA, s), B = (s) => mul(dB, s);
  const Q = mul(bisIn, D / Math.sin(a / 2));
  let poly = [
    A(b), A(far), add(A(far), mul(nA, long)), add(A(near), mul(nA, long)), A(near), [0, 0],
    B(near), add(B(near), mul(nB, long)), add(B(far), mul(nB, long)), B(far), B(b),
    add(B(b), mul(nB, -D)), Q, add(A(b), mul(nA, -D)),
  ];
  // Between two panels this close the arms' backs would cross past their
  // ends: the clip is one solid wedge there.
  if (D / Math.tan(a / 2) > b - 0.6) poly = poly.slice(0, 11);
  // Round what shows through an opening: the arm ends' back corners and
  // the heel. Corners against the panels and the slot tabs stay square.
  poly = filletCorners(poly, poly.map((_, i) => (i === 11 || i === 13 ? D : i === 12 ? D / 3 : 0)));
  if (area(poly) < 0) poly = poly.reverse();
  const teeth = [[A, dA, nA], [B, dB, nB]].flatMap(([on, d, n]) => tabTeeth(on(near), on(far), d, n, long, grip));
  let cut = poly;
  if (!printed) {
    // Its tabs' tips are eased; everything that bears on a panel stays square.
    const tips = [near, far].flatMap((x) => [add(A(x), mul(nA, long)), add(B(x), mul(nB, long))]);
    poly = withTeeth(poly, teeth);
    cut = offsetPolygon(poly, kerf / 2);
    if (corner) cut = roundCorners(cut, poly.map((p) => (tips.some((q) => len(sub(p, q)) < 1e-9) ? corner + kerf / 2 : 0)));
  }
  const paths = [{ layer: "cut", closed: true, pts: cut }];
  if (labels) {
    const at = mul(bisIn, (0.5 * D) / Math.sin(a / 2));
    for (const pts of strokeText(letter, Math.min(3, 0.4 * D), at, [1, 0], [0, 1])) paths.push({ layer: "mark", closed: false, pts });
  }
  const chamfer = tabChamfer(tw, t);
  return { name: `clip ${letter}`, kind: "clip", paths, ...(printed && { teeth, chamfer }),
    // Sprues touch its back, where nothing bears on a panel.
    ...(sprues && { feet: [chamferedOutline(poly, chamfer)], grab: edgesOf(poly).filter(([p, q]) => [nA, nB].every((n) => dot(mul(add(p, q), 0.5), n) < -0.5)) }) };
}

/** A printed clip's chamfer, small enough to leave a thin sheet's tab whole. */
const tabChamfer = (tw, t) => Math.min(chamferOf(tw), 0.4 * t);

/** How far up a tab its first tooth may start, clear of the slot's rim, mm. */
const rimOf = (t) => Math.min(0.3, 0.25 * t);
/**
 * Teeth on a tab t long: at most four, no closer than a printer or a laser can
 * draw them. A raised hole's longer tab gets no more than a flat one's, or Grip
 * would grow with it.
 */
const toothCount = (t) => Math.min(4, Math.max(1, Math.floor((t - rimOf(t)) / 0.8)));

/**
 * Teeth down a tab t long, so it slides into its slot and resists coming
 * out: from the tip each one ramps outward, then drops back almost square,
 * facing the clip. As root, point, root, point, … from the foot up, each
 * [height, how far out].
 */
export function toothProfile(t, grip, count = toothCount(t)) {
  if (!(grip > 0)) return [];
  // By the tip, the first back clear of the slot's rim.
  const rim = rimOf(t);
  const pitch = Math.min(1.2, (t - rim) / count), start = t - count * pitch;
  return Array.from({ length: count }, (_, i) => start + i * pitch).flatMap((y) => [[y, 0.03], [y + 0.1, grip]]);
}

/** Teeth on a tab's two flanks: `inner` and `outer` are their feet, d points from one to the other and n along the tab. */
function tabTeeth(inner, outer, d, n, t, grip) {
  const profile = toothProfile(t, grip);
  if (!profile.length) return [];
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

/**
 * Tooth heights on offer, mm, by what they suit; Grip in job.js lists them.
 * Ply is from a test in 2 mm plywood: 0.35 held through several goes, where
 * 0.2 wore loose and 0.1 fell out. The others are guesses either side.
 */
export const GRIPS = Object.freeze([["MDF", 0.2], ["Ply", 0.35], ["Card", 0.45]]);

/**
 * Handles with one clip tab each, a tooth height apiece, to push into the fit
 * strip: one notch in the back for the lowest teeth, two for the next, three
 * for the highest.
 */
export function gripGauges({ t, long, w, tw, sprues }, { printed, kerfMm = 0 }) {
  const W = Math.max(18, w + 6), H = 10, step = 4;
  return GRIPS.map(([name, grip], i) => {
    const x0 = -w / 2, n = i + 1;
    const notches = Array.from({ length: n }, (_, k) => (k - (n - 1) / 2) * step)
      .flatMap((x) => [[x - 1, -H], [x - 1, 1.5 - H], [x + 1, 1.5 - H], [x + 1, -H]]);
    const poly = [[-W / 2, -H], ...notches, [W / 2, -H], [W / 2, 0], [w / 2, 0], [w / 2, long], [x0, long], [x0, 0], [-W / 2, 0]];
    const teeth = tabTeeth([x0, 0], [w / 2, 0], [1, 0], [0, 1], long, grip);
    const pts = printed ? poly : offsetPolygon(withTeeth(poly, teeth), kerfMm / 2);
    return {
      name: `grip ${name}`, kind: "gauge", thick: tw,
      paths: [{ layer: "cut", closed: true, pts }],
      ...(printed && { teeth, chamfer: tabChamfer(tw, t) }),
      ...(printed && sprues && { feet: [poly], grab: handleEdges(poly) }),
    };
  });
}

/** Where sprues may touch a handle: its sides and back, not beside its tab. */
const handleEdges = (poly) => edgesOf(poly).filter(([p, q]) => (p[1] + q[1]) / 2 < -1 && len(sub(q, p)) > 1.6);

/** The same for connectors: their commonest tab, on handles that print standing as a connector does. */
export function connectorGauges({ tab, long, tw, sprues }) {
  return GRIPS.map(([name, grip], i) => {
    const { outline, solids, cuts } = tabHandle(tab, { long, tw, teeth: toothProfile(long, grip), notches: i + 1 });
    return { name: `grip ${name}`, kind: "gauge", paths: [{ layer: "cut", closed: true, pts: outline }], solids, cuts, ...(sprues && { feet: [outline], grab: edgesOf(outline).filter(([p, q]) => len(sub(q, p)) > 1.6) }) };
  });
}

/**
 * A fit-test strip: slots at slotMm − 0.2 … + 0.2 mm (labelled in tenths;
 * slotMm is the sheet thickness, or a printed clip's width, and slotLongMm
 * its tab's span; a printed tab is the gauge then, so no key), a tie hole,
 * and a key cut from the same sheet to push into them. One part, so the key
 * can't be packed away from its strip. With `gauges` (grip on) the slots are
 * exactly as long as the panels', for the teeth to bite, and there is a row
 * for each gauge, marked with as many strokes as it has notches, since a slot
 * wears with every try. Gauges cut from the sheet lie beside the key.
 * With `tab`, a connector's, the slots are its outline let out all round.
 */
export function fitCoupon({ sheetMm: t, kerfMm = 0, tieHoleMm = 4, slotMm = t, slotLongMm = 0, key = true, gauges = null, tab = null, cornerMm = 0, slotCornerMm = 0 }) {
  // Lying across the strip, its high side down.
  const outlineAt = (dlt) => tab.ring(-dlt / 2).map(([x, y]) => [-y, x]);
  const w = tab ? tab.deep : gauges ? slotLongMm : Math.max(2 * t, 5, slotLongMm), pitch = Math.max(12, w + 7, (tab ? tab.wide : slotMm) + 7);
  const deltas = [-0.2, -0.1, 0, 0.1, 0.2];
  const rows = gauges ? GRIPS.length : 1, step = w + 4;
  const W = pitch * (deltas.length + 1) + 6, H = 4 + rows * step + 10;
  const paths = [{ layer: "cut", closed: true, pts: roundCorners(offsetPolygon([[0, 0], [W, 0], [W, H], [0, H]], kerfMm / 2), cornerMm) }];
  deltas.forEach((dlt, i) => {
    const x = 6 + pitch * (i + 0.5), sw = slotMm + dlt;
    for (let r = 0; r < rows; r++) {
      const y = 4 + r * step;
      const slot = tab
        ? outlineAt(dlt).map((q) => add(q, [x, y - bbox(outlineAt(0)).minY]))
        : [[x - sw / 2, y], [x + sw / 2, y], [x + sw / 2, y + w], [x - sw / 2, y + w]];
      paths.push({ layer: "cut", closed: true, pts: easedHole(slot, tab ? slotRadii(tab, dlt / 2) : slot.map(() => slotCornerMm), kerfMm) });
    }
    const lab = dlt === 0 ? "0" : `${dlt > 0 ? "+" : "-"}${Math.round(Math.abs(dlt) * 10)}`;
    for (const pts of strokeText(lab, 3.5, [x, (rows - 1) * step + 4 + w + 6], [1, 0], [0, 1])) paths.push({ layer: "mark", closed: false, pts });
  });
  // The rows count up from the top, under the numbers.
  for (let r = 0; rows > 1 && r < rows; r++) {
    const y = 4 + (rows - 1 - r) * step + w / 2;
    for (let k = 0; k <= r; k++) paths.push({ layer: "mark", closed: false, pts: [[2.5 + 1.6 * k, y - 1.5], [2.5 + 1.6 * k, y + 1.5]] });
  }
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
