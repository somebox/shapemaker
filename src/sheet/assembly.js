/**
 * The cut parts put back together in 3D, for pictures of how a joint works.
 *
 * Cut mode extrudes each panel's real cut outline (slots, fingers, openings
 * included) outward from its face plane by the sheet thickness, stands each
 * clip in the plane square to its edge, and loops a tie through each pair
 * of tie holes. Fold mode shows the faces as thin paper with the open edges'
 * flaps folded under the neighbour, tape across the inside, or (felt) seams:
 * the two allowances stand inward together as a fin along the bisector, with
 * the stitch line at its root; whip stitches where a seam had no room.
 *
 * Output is plain triangles and feature lines, tagged by material; any
 * renderer can draw it.
 */

import { triangulate as earcut } from "../../vendor/earcut/earcut.js";
import { fromFaceFrame } from "../faceframe.js";
import { panelOpenings } from "./panels.js";
import { clipPrism } from "./prism.js";
import { standing } from "./connectors.js";

const v = {
  add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  mul: (a, s) => [a[0] * s, a[1] * s, a[2] * s],
  dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
  unit: (a) => { const l = Math.hypot(...a); return [a[0] / l, a[1] / l, a[2] / l]; },
};

/** Paper is drawn this thick, mm; felt (sewn) thicker. */
const PAPER_MM = 0.35;
const FELT_MM = 1.5;

/**
 * @param {{ positions: Float64Array }} skeleton
 * @param {ReturnType<import('./index.js').buildSheet>} sheet
 * @param {{ sheetMm?: number, openings?: object|null }} [opts]
 * @returns {{ solids: { tag: string, tris: number[][][], lines: number[][][], panel?: number, joint?: number, vertex?: number, group?: number, anchor: number[] }[] }}
 */
export function buildAssembly(skeleton, sheet, opts = {}) {
  const { panels, joints } = sheet.extracted;
  const solids = [];
  const edgeFrame = (j) => edgeFrameOf(skeleton, panels, j);
  // Interior bisector across the edge: A's in-plane direction turned θ/2
  // toward the inside.
  const bisectorIn = (fr, th) => v.unit(v.add(v.mul(fr.A.into, Math.cos(th / 2)), v.mul(fr.A.n, -Math.sin(th / 2))));

  if (sheet.mode === "cut") {
    const t = sheet.dims.t;
    // Which set of plates each printed panel is in, for its colour.
    const groupOf = new Map(sheet.plates.filter((p) => p.panels).flatMap((p) => p.items.map(({ part }) => [part.panel, p.group])));
    for (const kind of sheet.connectorKinds ?? []) {
      // The finished piece, or the solids it will be made of.
      const local = kind.mesh ? meshTris(kind.mesh) : kind.solids.flat();
      for (const use of kind.uses) {
        const to3 = standing(kind, use);
        solids.push({ tag: "pclip", tris: local.map((tri) => tri.map(to3)), lines: [], vertex: use.con.vertex, anchor: use.con.world(use.con.arms[0].c3) });
      }
    }
    for (const part of sheet.parts) {
      if (part.kind === "panel") {
        const f = panels[part.panel].frame;
        const to3 = ([x, y]) => fromFaceFrame(f, -x, y);
        const cut = part.paths.filter((p) => p.layer === "cut").map((p) => p.pts);
        const solid = extrude(cut[0], cut.slice(1), to3, f.normal, t, "panel", part.sanded);
        // Engraved numbers on the inside face.
        const lift = v.mul(f.normal, -0.05);
        for (const p of part.paths.filter((x) => x.layer === "mark")) {
          for (let i = 0; i + 1 < p.pts.length; i++) solid.lines.push([v.add(to3(p.pts[i]), lift), v.add(to3(p.pts[i + 1]), lift), "mark"]);
        }
        // Printed ones once they're made: outside down, seen from inside.
        const tris = part.mesh && meshTris(part.mesh).map((tri) => tri.map(([x, y, z]) => v.add(to3([x, y]), v.mul(f.normal, t - z))));
        solids.push({ ...solid, ...(tris && { tris }), ...(part.print && { tag: "ppanel", group: groupOf.get(part.panel) ?? 0 }), panel: part.panel, anchor: f.origin });
      } else if (part.kind === "clip") {
        const j = joints[part.joint - 1];
        const { to3, e, E, tw } = clipFrame(skeleton, panels, j, part, t);
        const cut = part.paths.filter((p) => p.layer === "cut").map((p) => p.pts);
        if (part.print) {
          solids.push({ tag: "pclip", tris: printedClipSolid(skeleton, sheet.extracted, part, t), lines: [], joint: j.id, anchor: E });
        } else {
          solids.push({ ...extrude(cut[0], [], to3, e, tw, "clip"), joint: j.id, anchor: E });
        }
      }
    }
    for (const jn of sheet.joins.filter((x) => x.kind === "ties")) {
      const fr = edgeFrame(jn.joint), { web, tieD } = sheet.dims;
      const h = jn.trim + web + tieD / 2, bis = bisectorIn(fr, jn.th);
      for (const at of jn.at) {
        const E = v.add(fr.p0, v.mul(fr.e, at));
        const hA = v.add(E, v.mul(fr.A.into, h)), hB = v.add(E, v.mul(fr.B.into, h));
        const out = (q, n) => v.add(q, v.mul(n, t + 1.2)), inn = (q, n) => v.add(q, v.mul(n, -1.2));
        const loop = [
          inn(hA, fr.A.n), out(hA, fr.A.n),
          ...bezier(out(hA, fr.A.n), v.add(E, v.mul(bis, -(h * 0.6 + t))), out(hB, fr.B.n)),
          inn(hB, fr.B.n),
          ...bezier(inn(hB, fr.B.n), v.add(E, v.mul(bis, h * 0.9)), inn(hA, fr.A.n)),
        ];
        solids.push({ ...ribbon(loop, fr.e, Math.min(2.5, 0.7 * tieD), 1, "tie"), joint: jn.joint.id, anchor: E });
      }
    }
    return { solids };
  }

  // Fold mode: thin faces, then whatever holds each open edge.
  const d = sheet.dims;
  const skin = d.join === "sew" ? FELT_MM : PAPER_MM;
  for (const panel of panels) {
    const f = panel.frame;
    const to3 = ([x, y]) => fromFaceFrame(f, x, y);
    const holes = opts.openings && !sheet.filledFaces.includes(panel.id)
      ? panelOpenings(panel, opts.openings.generator, opts.openings.borderFraction, opts.openings.filletMm)
      : [];
    solids.push({ ...extrude(panel.outline, holes, to3, f.normal, skin, d.join === "sew" ? "felt" : "paper"), panel: panel.id, anchor: f.origin });
  }
  for (const jn of sheet.joins.filter((x) => !x.folded)) {
    const j = jn.joint, fr = edgeFrame(j), L = j.lengthMm, mid = v.add(fr.p0, v.mul(fr.e, L / 2));
    if (d.join === "flaps" && jn.flapPanel != null) {
      // The flap hangs off one panel and lies under the other, inside.
      const under = jn.flapPanel === j.a ? fr.B : fr.A;
      const h = Math.min(d.flapMm, 0.35 * L), e = Math.min(h, 0.4 * L);
      const at = (s, depth) => v.add(v.add(v.add(fr.p0, v.mul(fr.e, s)), v.mul(under.into, depth)), v.mul(under.n, -PAPER_MM));
      const quad = [at(0, 0), at(L, 0), at(L - e, h), at(e, h)];
      solids.push({ ...flat(quad, under.n, PAPER_MM, "flap"), joint: j.id, anchor: mid });
    } else if (d.join === "tape") {
      const w = Math.min(12, 0.4 * L), e0 = 0.08 * L;
      for (const s of [fr.A, fr.B]) {
        const at = (x, depth) => v.add(v.add(v.add(fr.p0, v.mul(fr.e, x)), v.mul(s.into, depth)), v.mul(s.n, -0.1));
        solids.push({ ...flat([at(e0, 0), at(L - e0, 0), at(L - e0, w / 2), at(e0, w / 2)], s.n, 0.1, "tape"), joint: j.id, anchor: mid });
      }
    } else if (d.join === "sew" && jn.seam) {
      // Allowances (or a dart's two halves) face to face, standing inward
      // along the bisector; each lies on its own panel's side of it.
      const bis = bisectorIn(fr, (j.dihedralDeg * Math.PI) / 180);
      let c = v.unit(v.cross(fr.e, bis));
      if (v.dot(c, fr.A.into) < 0) c = v.mul(c, -1);
      const at = ([s, dd]) => v.add(v.add(fr.p0, v.mul(fr.e, s)), v.mul(bis, dd));
      const poly = jn.seam.profile.map(at);
      solids.push({ ...flat(poly, v.mul(c, -1), skin, "seam"), joint: j.id, anchor: mid });
      solids.push({ ...flat(poly, c, skin, "seamB"), joint: j.id, anchor: mid });
      // Running stitch along the root, through both layers.
      const stitch = [];
      for (let s = 2; s + 2 <= L; s += 4) stitch.push([v.add(at([s, 0.8]), v.mul(c, skin + 0.3)), v.add(at([s + 2, 0.8]), v.mul(c, skin + 0.3))], [v.add(at([s, 0.8]), v.mul(c, -skin - 0.3)), v.add(at([s + 2, 0.8]), v.mul(c, -skin - 0.3))]);
      for (const [a, b] of stitch) solids.push({ ...ribbon([a, b], c, 0.5, 0.5, "thread"), joint: j.id, anchor: mid });
    } else if (d.join === "sew") {
      const n = Math.max(1, Math.floor((L - 2 * d.sewDepth) / d.pitch) + 1);
      const start = (L - (n - 1) * d.pitch) / 2;
      const hole = (s, side, depth) => v.add(v.add(fr.p0, v.mul(fr.e, s)), v.mul(side.into, depth));
      const pts = [];
      for (let i = 0; i < n; i++) {
        const s = start + i * d.pitch;
        // Whip stitch: over the outside, back through the inside.
        pts.push(v.add(hole(s, fr.A, d.sewDepth), v.mul(fr.A.n, -0.6)), v.add(hole(s, fr.A, d.sewDepth), v.mul(fr.A.n, 0.8)));
        pts.push(v.add(hole(s + d.pitch / 2, fr.B, d.sewDepth), v.mul(fr.B.n, 0.8)), v.add(hole(s + d.pitch / 2, fr.B, d.sewDepth), v.mul(fr.B.n, -0.6)));
      }
      solids.push({ ...ribbon(pts, fr.e, 0.8, 0.8, "thread"), joint: j.id, anchor: mid });
    }
  }
  return { solids };
}

/**
 * Edge frame for a joint: unit edge direction, and for each panel the
 * in-plane direction into it and its outward normal.
 */
function edgeFrameOf(skeleton, panels, j) {
  const P = (i) => [skeleton.positions[3 * i], skeleton.positions[3 * i + 1], skeleton.positions[3 * i + 2]];
  const p0 = P(j.v0), e = v.unit(v.sub(P(j.v1), p0));
  const side = (pid) => {
    const f = panels[pid].frame;
    let into = v.unit(v.cross(f.normal, e));
    if (v.dot(into, v.sub(f.origin, p0)) < 0) into = v.mul(into, -1);
    return { into, n: f.normal };
  };
  return { p0, e, A: side(j.a), B: side(j.b) };
}

/** Where a clip part sits: its 2D outline's frame in the plane square to the edge. */
function clipFrame(skeleton, panels, j, part, t) {
  const fr = edgeFrameOf(skeleton, panels, j), E = v.add(fr.p0, v.mul(fr.e, part.at));
  const tw = part.thick ?? t;
  const base = v.add(E, v.mul(fr.e, -tw / 2));
  const to3 = ([x, y]) => v.add(v.add(base, v.mul(fr.A.into, -x)), v.mul(fr.A.n, y));
  return { to3, e: fr.e, E, tw };
}

/**
 * A printed clip in place: the chamfered solid that goes to the STL, its
 * thickness along the edge. Triangles in model coordinates.
 */
export function printedClipSolid(skeleton, extracted, part, t) {
  const { to3, e, tw } = clipFrame(skeleton, extracted.panels, extracted.joints[part.joint - 1], part, t);
  const at3 = ([x, y, z]) => v.add(to3([x, y]), v.mul(e, z));
  // The frame mirrors x (the clip is drawn seen from the other side), so
  // keep the triangles facing outward by flipping them when it does.
  const o = to3([0, 0]), X = v.sub(to3([1, 0]), o), Y = v.sub(to3([0, 1]), o);
  const mirrored = v.dot(v.cross(X, Y), e) < 0;
  return clipPrism(part, tw).map((tri) => (mirrored ? [tri[0], tri[2], tri[1]] : tri).map(at3));
}

/** An indexed mesh as triangles. */
function meshTris({ positions: P, indices: I }) {
  const at = (k) => [P[3 * k], P[3 * k + 1], P[3 * k + 2]];
  return Array.from({ length: I.length / 3 }, (_, i) => [at(I[3 * i]), at(I[3 * i + 1]), at(I[3 * i + 2])]);
}

/**
 * Prism over a 2D outline with holes, placed by to3 and pushed along n by t.
 * `foot`: the outline at the bottom, point for point, where its sides slope.
 */
function extrude(outline, holes, to3, n, t, tag, foot = outline) {
  const loops = [outline, ...holes];
  const starts = holes.map((_, i) => loops.slice(0, i + 1).reduce((k, loop) => k + loop.length, 0));
  const cap = (first) => earcut([first, ...holes].flat(2), starts.length ? starts : undefined);
  const bot = [foot, ...holes].flat().map(to3), top = loops.flat().map((p) => v.add(to3(p), v.mul(n, t)));
  const tris = [], lines = [];
  const up = cap(outline), down = foot === outline ? up : cap(foot);
  for (let i = 0; i < down.length; i += 3) tris.push([bot[down[i]], bot[down[i + 1]], bot[down[i + 2]]]);
  for (let i = 0; i < up.length; i += 3) tris.push([top[up[i]], top[up[i + 2]], top[up[i + 1]]]);
  let o = 0;
  for (const loop of loops) {
    const m = loop.length;
    for (let k = 0; k < m; k++) {
      const a = o + k, b = o + ((k + 1) % m);
      tris.push([bot[a], bot[b], top[b]], [bot[a], top[b], top[a]]);
      lines.push([bot[a], bot[b]], [top[a], top[b]]);
      // Vertical edge only at real corners, not along arcs.
      const pr = loop[(k - 1 + m) % m], p = loop[k], nx = loop[(k + 1) % m];
      const d0 = [p[0] - pr[0], p[1] - pr[1]], d1 = [nx[0] - p[0], nx[1] - p[1]];
      const turn = Math.abs(Math.atan2(d0[0] * d1[1] - d0[1] * d1[0], d0[0] * d1[0] + d0[1] * d1[1]));
      if (turn > 0.4) lines.push([bot[a], top[a]]);
    }
    o += m;
  }
  return { tag, tris, lines };
}

/** Thin plate over a convex 3D polygon, pushed along -n by t. */
function flat(poly, n, t, tag) {
  const top = poly.map((p) => v.add(p, v.mul(n, -t)));
  const tris = [];
  for (let i = 1; i + 1 < poly.length; i++) tris.push([poly[0], poly[i], poly[i + 1]], [top[0], top[i + 1], top[i]]);
  for (let i = 0; i < poly.length; i++) {
    const k = (i + 1) % poly.length;
    tris.push([poly[i], top[i], top[k]], [poly[i], top[k], poly[k]]);
  }
  const lines = poly.flatMap((p, i) => [[p, poly[(i + 1) % poly.length]], [top[i], top[(i + 1) % poly.length]]]);
  return { tag, tris, lines };
}

/** A flat band along a 3D polyline, `w` wide along `across`, `th` thick. */
function ribbon(pts, across, w, th, tag) {
  const tris = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i], b = pts[i + 1], d = v.sub(b, a);
    if (Math.hypot(...d) < 1e-6) continue;
    const k = v.unit(v.cross(d, across)), s = v.mul(across, w / 2), q = v.mul(k, th / 2);
    const c = (p, sx, qx) => v.add(v.add(p, v.mul(s, sx)), v.mul(q, qx));
    const box = [c(a, -1, -1), c(a, 1, -1), c(a, 1, 1), c(a, -1, 1), c(b, -1, -1), c(b, 1, -1), c(b, 1, 1), c(b, -1, 1)];
    for (const [p, q2, r, u] of [[0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]]) {
      tris.push([box[p], box[q2], box[r]], [box[p], box[r], box[u]]);
    }
  }
  return { tag, tris, lines: [] };
}

function bezier(a, c, b, n = 8) {
  const out = [];
  for (let i = 1; i < n; i++) {
    const s = i / n, u = 1 - s;
    out.push([0, 1, 2].map((k) => u * u * a[k] + 2 * u * s * c[k] + s * s * b[k]));
  }
  return out;
}
