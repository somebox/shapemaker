/**
 * Pictures of a sheet design put together: the whole model, a cutaway that
 * shows the joints inside, and close-ups of one joint of each kind from the
 * inside and the outside.
 */
import { buildAssembly } from "../../src/sheet/assembly.js";
import { panelTint } from "../../src/production/index.js";
import { renderPng, fitCamera, boundingSphere } from "./render3d.mjs";

const COLORS = {
  panel: [224, 194, 146],
  panelB: [190, 152, 104],
  clip: [86, 176, 148],
  pclip: [232, 128, 64],
  tie: [60, 60, 66],
  paper: [247, 244, 236],
  flap: [238, 214, 150],
  tape: [236, 196, 70],
  thread: [196, 62, 52],
  felt: [104, 140, 158],
  feltB: [78, 112, 130],
  seam: [150, 184, 198],
  seamB: [128, 164, 180],
};
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const LINE = { ppanel: [70, 70, 74], felt: [44, 70, 84], feltB: [40, 62, 76], seam: [52, 84, 100], seamB: [52, 84, 100], panel: [92, 72, 50], panelB: [80, 60, 40], clip: [22, 92, 72], pclip: [120, 60, 24], paper: [120, 116, 108], flap: [140, 110, 50], tape: [150, 120, 30], mark: [30, 30, 30] };

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a) => mul(a, 1 / Math.hypot(...a));
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

const VIEW = unit([1, -1.7, 0.95]);

function scene(solids) {
  const tris = [], lines = [];
  for (const s of solids) {
    for (const pts of s.tris) tris.push({ pts, color: s.tag === "ppanel" ? rgb(panelTint(s.group)) : COLORS[s.tag] ?? [200, 200, 200] });
    for (const [a, b, kind] of s.lines) lines.push({ a, b, color: LINE[kind ?? s.tag] ?? [60, 60, 60] });
  }
  return { tris, lines };
}

/**
 * @returns {{ label: string, render: () => Buffer }[]} named here, drawn on demand
 */
export function sheetPictures(skeleton, sheet, opts = {}) {
  const { solids } = buildAssembly(skeleton, sheet, opts);
  const plates = solids.filter((s) => s.panel != null);
  const fasteners = solids.filter((s) => s.panel == null);
  const all = boundingSphere(plates.flatMap((s) => s.tris.flat()));
  const pics = [];

  pics.push({ label: "Assembled", render: () => renderPng(scene(solids), fitCamera(all.center, all.radius, VIEW), { width: 760, height: 570 }) });

  // Cutaway: drop the near half of the plates, keep what holds the far half.
  const ahead = (p) => dot(sub(p, all.center), VIEW) / all.radius;
  const kept = plates.filter((s) => ahead(s.anchor) < 0.08);
  const keptIds = new Set(kept.map((s) => s.panel));
  const jointsById = new Map(sheet.extracted.joints.map((j) => [j.id, j]));
  // A connector holds every joint at its vertex.
  const jointsOf = (s) => (s.vertex != null ? sheet.extracted.joints.filter((j) => j.v0 === s.vertex || j.v1 === s.vertex) : [jointsById.get(s.joint)].filter(Boolean));
  const keptFast = fasteners.filter((s) => jointsOf(s).some((j) => keptIds.has(j.a) || keptIds.has(j.b)) && ahead(s.anchor) < 0.3);
  pics.push({
    label: "Cutaway: the joints inside",
    render: () => renderPng(scene([...kept, ...keptFast]), fitCamera(all.center, all.radius, VIEW), { width: 760, height: 570 }),
  });

  // One close-up per kind of joint (clip class, ties, fingers, flap, tape, seam, dart).
  for (const jn of pickJoints(sheet)) {
    const j = jn.joint;
    const pa = plates.find((s) => s.panel === j.a), pb = plates.find((s) => s.panel === j.b);
    // Of the connectors at its ends, one is enough; some edges have only the second.
    const at = [j.v0, j.v1].find((v) => fasteners.some((s) => s.vertex === v));
    const mine = fasteners.filter((s) => s.joint === j.id || (s.vertex != null && s.vertex === at));
    const target = mine[0]?.anchor ?? midpoint(skeleton, j, jn.at?.[0]);
    const nA = sheet.extracted.panels[j.a].frame.normal, nB = sheet.extracted.panels[j.b].frame.normal;
    const inward = unit(mul(add(nA, nB), -1));
    const along = unit(sub(vert(skeleton, j.v1), vert(skeleton, j.v0)));
    const r = Math.max(14, Math.min(45, 0.35 * j.lengthMm));
    const b2 = { ...pb, tag: pb.tag === "panel" ? "panelB" : pb.tag === "felt" ? "feltB" : pb.tag, ...(pb.tag === "ppanel" && pa.group === pb.group && { group: pb.group + 1 }) };
    const sc = scene([pa, b2, ...mine]);
    const title = jn.title, size = { width: 520, height: 390 }, up = inwardUp(inward, along);
    let inside = add(mul(inward, 0.55), along);
    const outside = add(mul(inward, -1), mul(along, 0.7));
    // A seam's fin stands inward: look at its face, not along its edge.
    if (jn.seam) inside = add(add(mul(inward, 0.7), mul(cross(along, inward), 0.9)), mul(along, 0.35));
    pics.push({ label: `${title}, inside`, render: () => renderPng(sc, fitCamera(target, r, inside, { up }), size) });
    pics.push({ label: `${title}, outside`, render: () => renderPng(sc, fitCamera(target, r, outside, { up }), size) });
    // Exploded: clips pulled inward out of their slots; for fingers, one
    // panel drawn back along its own plane so the fingers show.
    const t = sheet.dims?.t ?? 1;
    if (jn.kind === "clips") {
      const moved = mine.map((m) => shift(m, mul(inward, 2.5 * t)));
      pics.push({ label: `${title}, pulled apart`, render: () => renderPng(scene([pa, b2, ...moved]), fitCamera(add(target, mul(inward, 1.2 * t)), r, inside, { up }), size) });
    } else if (jn.kind === "fingers") {
      const intoB = intoPanel(sheet, j.b, along, vert(skeleton, j.v0));
      pics.push({ label: `${title}, pulled apart`, render: () => renderPng(scene([pa, shift(b2, mul(intoB, 3 * t))]), fitCamera(target, r * 1.2, add(outside, mul(inward, 0.6)), { up }), size) });
    }
  }
  return pics;
}

/** A copy of a solid moved by d. */
function shift(solid, d) {
  return {
    ...solid,
    tris: solid.tris.map((t) => t.map((p) => add(p, d))),
    lines: solid.lines.map(([a, b, k]) => [add(a, d), add(b, d), k]),
  };
}
/** Unit direction in panel pid's plane, square to the edge, pointing into it. */
function intoPanel(sheet, pid, along, p0) {
  const f = sheet.extracted.panels[pid].frame, n = f.normal;
  let d = unit([n[1] * along[2] - n[2] * along[1], n[2] * along[0] - n[0] * along[2], n[0] * along[1] - n[1] * along[0]]);
  if (dot(d, sub(f.origin, p0)) < 0) d = mul(d, -1);
  return d;
}
const vert = (sk, i) => [sk.positions[3 * i], sk.positions[3 * i + 1], sk.positions[3 * i + 2]];
function midpoint(sk, j, at) {
  const p0 = vert(sk, j.v0), e = unit(sub(vert(sk, j.v1), p0));
  return add(p0, mul(e, at ?? j.lengthMm / 2));
}
/** An up vector that keeps the edge roughly horizontal in close-ups. */
function inwardUp(inward, along) {
  const c = [inward[1] * along[2] - inward[2] * along[1], inward[2] * along[0] - inward[0] * along[2], inward[0] * along[1] - inward[1] * along[0]];
  return Math.hypot(...c) > 1e-6 ? c : [0, 0, 1];
}

const JOINT_TITLES = { ties: "Zip tie", fingers: "Finger joint", joined: "Connector", glue: "Glued edge" };

/** One representative joint per joint kind, preferring mid-sized edges. */
function pickJoints(sheet) {
  const groups = new Map();
  for (const jn of sheet.joins) {
    let key, title;
    if (sheet.mode === "cut") {
      key = jn.kind === "clips" ? `clip ${Math.round(jn.joint.dihedralDeg * 2) / 2}` : jn.kind;
      title = jn.kind === "clips" ? `Clip at ${jn.joint.dihedralDeg.toFixed(1)}°` : JOINT_TITLES[jn.kind];
    } else {
      if (jn.folded) continue;
      const join = sheet.dims.join;
      if (join === "flaps" && jn.flapPanel == null) continue;
      const sewn = join === "sew" ? (jn.seam ? (jn.seam.dart ? "dart" : "seam") : "whip") : null;
      key = sewn ?? join;
      title = join === "flaps" ? "Glue flap" : join === "tape" ? "Tape" : { seam: "Seam", dart: "Dart", whip: "Whip stitch" }[sewn];
    }
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ ...jn, title });
  }
  return [...groups.values()].slice(0, 2).map((list) => {
    const mean = list.reduce((s, x) => s + x.joint.lengthMm, 0) / list.length;
    return list.reduce((best, x) => (Math.abs(x.joint.lengthMm - mean) < Math.abs(best.joint.lengthMm - mean) ? x : best));
  });
}
