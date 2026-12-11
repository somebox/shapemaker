#!/usr/bin/env node
/**
 * Pictures for walls and openings on the radius field (section 11 of
 * docs/research/surface-controls-review.md). Every picture is a printed
 * shell as compile's pipeline builds it, hollow with its openings (Border
 * 36 %, Wall 1.4 mm, Tapered sides), at Size 100:
 *
 * - shell-vs-today.png: per shape, today's Smooth and the field at 25, 50
 *   and 100 %;
 * - shell-closeups.png: one feature per row (a spike's tip, a dimple's pit,
 *   a cube's corner, a hollow of the mixed shape, a ridge of the truncated
 *   spikes), close: today at 25 %, the field at 25 % at Normal and at Fine,
 *   the field at 50 %;
 * - shell-sections.png: cuts through the centre, the plain shell, today's
 *   and the field's at 50 %, the outer skin, inner skin and rims drawn;
 * - shell-cutaways.png: the field's shell cut open beside an opening, to
 *   show the wall and the rim;
 * - shell-borders.png: the two border rules at 25 and 50 %: today, the
 *   field measuring its borders only, the field widening the ones it makes
 *   too thin;
 * - shell-layout.png: the field's two layouts close up (rings round each
 *   face, and the field's own samples, section 12), shaded and with every
 *   edge drawn;
 * - shell-slice.png: the 20 designs of the slice (scripts/lib/sweep.mjs,
 *   section 15) whole at Smooth 40, each as its own state has it: today's
 *   and the field's side by side, four designs a row, each drawn to the
 *   same width. A design an engine refuses is left blank.
 *
 * The field's shells are laid out the default way (on its samples, section
 * 12); the pictures of section 11 were made with the rings layout, before
 * that was the default.
 *
 * The outer skin is drawn in the engine's colour, the inner skin darker and
 * the rims lighter.
 *
 * Usage: node scripts/shell-pictures.mjs [--out=docs/research/images] [--only=vs,closeups,sections,cutaways,borders,layout,slice]
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "./lib/flags.mjs";
import { fitCamera, renderPng, sheet } from "./lib/render3d.mjs";
import { faceFrames } from "../src/faceframe.js";
import { SHAPES, SIZE_MM, skeletonOf, todayForm } from "./lib/field-bench.mjs";
import { buildFor, classify, classifyForm, classifyPlain, skinsFor } from "./lib/shell-bench.mjs";
import { SLICE } from "./lib/sweep.mjs";
import { runPipeline, clearPipelineCache } from "../src/pipeline.js";
import { DEFAULT_STATE, normalizeState } from "../src/schema.js";
import { clearFieldCache } from "../src/solid/fieldshaper.js";
import { loadCsg } from "../src/solid/csg.js";

const { flags } = parseArgs(process.argv.slice(2));
const out = flags.out ?? "docs/research/images";
const only = String(flags.only ?? "vs,closeups,sections,cutaways,borders,layout,slice").split(",");
const shapeById = (id) => SHAPES.find((s) => s.id === id);

const VIEW = [1.0, -1.7, 0.85];
const TODAY = [196, 178, 150];
const FIELD = [150, 176, 200];
const PLAIN = [200, 200, 196];
const shadeOf = (base, kind) => (kind === 0 ? base : kind === 1 ? base.map((x) => x * 0.62) : base.map((x) => Math.min(255, x * 0.6 + 100)));

/** A shell's mesh, its triangles' kinds (0 outer, 1 inner, 2 rim), and its colour. */
function shellOf(shape, soften, engine, { edgeDiv = 10, openings = true, borders = "measure", layout = "samples" } = {}) {
  const b = buildFor(shape, { soften, engine, edgeDiv, openings, borders, layout });
  if (b.error) throw new Error(`${shape.id} ${engine} ${soften}: ${b.error}`);
  const mesh = b.solid.mesh;
  let tk;
  if (soften === 0) tk = classifyPlain(mesh, faceFrames(b.layout ?? b.skeleton)).tk;
  else if (engine === "field") {
    const { outer, inner } = skinsFor(shape, soften, { edgeDiv });
    tk = classify(mesh, outer, inner, b.solid.info.field?.rescale ?? 1).tk;
  } else {
    const exit = todayForm(shape, soften / 100);
    tk = exit && !b.solid.info.formFallback ? classifyForm(mesh, exit).tk : new Uint8Array(mesh.indices.length / 3);
  }
  const color = soften === 0 ? PLAIN : engine === "field" ? FIELD : TODAY;
  // Drawn at Size: today's part shrinks under Smooth; the field's is scaled back (decision 3).
  const P = mesh.positions64;
  let reach = 0;
  for (let i = 0; i < P.length; i += 3) reach = Math.max(reach, Math.hypot(P[i], P[i + 1], P[i + 2]));
  return { mesh, tk, color, info: b.solid.info, k: SIZE_MM / 2 / reach };
}

/**
 * Scene of a shell at Size. With `cut` (a unit normal), only what lies on
 * the side of the plane through the centre that the normal points away
 * from, each triangle clipped at the plane, and the cut drawn.
 */
function sceneOf(shell, cut = null) {
  const P = shell.mesh.positions64, I = shell.mesh.indices, k = shell.k ?? 1;
  const tris = [];
  const p = (v) => [P[v * 3] * k, P[v * 3 + 1] * k, P[v * 3 + 2] * k];
  const side = (q) => (cut ? cut[0] * q[0] + cut[1] * q[1] + cut[2] * q[2] : -1);
  const at = (a, b, sa, sb) => a.map((x, i) => x + (sa / (sa - sb)) * (b[i] - x));
  for (let t = 0; t < I.length / 3; t++) {
    const q = [p(I[t * 3]), p(I[t * 3 + 1]), p(I[t * 3 + 2])];
    const color = shadeOf(shell.color, shell.tk[t]);
    const s = q.map(side);
    const kept = s.filter((x) => x <= 0).length;
    if (kept === 0) continue;
    if (kept === 3) {
      tris.push({ pts: q, color });
      continue;
    }
    // Clip: the polygon of the triangle on the kept side.
    const poly = [];
    for (let j = 0; j < 3; j++) {
      const a = q[j], b = q[(j + 1) % 3], sa = s[j], sb = s[(j + 1) % 3];
      if (sa <= 0) poly.push(a);
      if ((sa <= 0) !== (sb <= 0)) poly.push(at(a, b, sa, sb));
    }
    for (let j = 1; j + 1 < poly.length; j++) tris.push({ pts: [poly[0], poly[j], poly[j + 1]], color });
  }
  const lines = cut ? sectionLines(shell, cut).map((l) => ({ ...l, color: [30, 34, 40] })) : [];
  return { tris, lines };
}

const tile = (sc, cam, size) => renderPng(sc, cam, { width: size, height: size, lineWidth: 1.2 });
const wholeCam = () => fitCamera([0, 0, 0], SIZE_MM / 2, VIEW, { pad: 1.04 });

/** The skeleton corner furthest from the centre (`far`) or nearest. */
function cornerOf(shape, far = true) {
  const sk = skeletonOf({ ...shape, state: { ...shape.state, subdiv: 0 } });
  let best = far ? -1 : Infinity, at = 0;
  for (let i = 0; i < sk.positions.length / 3; i++) {
    const l = Math.hypot(sk.positions[i * 3], sk.positions[i * 3 + 1], sk.positions[i * 3 + 2]);
    if (far ? l > best + 1e-9 : l < best - 1e-9) { best = l; at = i; }
  }
  const P = [sk.positions[at * 3], sk.positions[at * 3 + 1], sk.positions[at * 3 + 2]];
  const l = Math.hypot(...P);
  return P.map((x) => x / l);
}

/** How far out a shell's outer skin is along direction d (its outer vertex nearest that ray). */
function surfaceAlong(shell, d) {
  const P = shell.mesh.positions64, I = shell.mesh.indices;
  let best = -2, r = 0;
  for (let t = 0; t < I.length / 3; t++) {
    if (shell.tk[t] !== 0) continue;
    for (let q = 0; q < 3; q++) {
      const v = I[t * 3 + q];
      const x = P[v * 3], y = P[v * 3 + 1], z = P[v * 3 + 2], l = Math.hypot(x, y, z);
      const c = (x * d[0] + y * d[1] + z * d[2]) / l;
      if (c > best) { best = c; r = l; }
    }
  }
  return r;
}

/** A camera on the surface round direction d, `reach` mm across, from a little off the ray. */
function closeCam(d, depth, reach) {
  const centre = d.map((x) => x * depth);
  const side = Math.abs(d[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const off = [d[1] * side[2] - d[2] * side[1], d[2] * side[0] - d[0] * side[2], d[0] * side[1] - d[1] * side[0]];
  const ol = Math.hypot(...off);
  const dir = d.map((x, i) => x + (0.55 * off[i]) / ol + 0.2 * side[i]);
  return fitCamera(centre, reach, dir, { pad: 1.0, up: side });
}

/**
 * Cut of a shell by the plane through the centre with normal n, as line
 * segments in the shell's colours (outer, inner, rim), seen square on.
 */
function sectionLines(shell, n, colorOver = null) {
  const P0 = shell.mesh.positions64, I = shell.mesh.indices, k = shell.k ?? 1;
  const P = k === 1 ? P0 : Float64Array.from(P0, (x) => x * k);
  const lines = [];
  const side = (v) => n[0] * P[v * 3] + n[1] * P[v * 3 + 1] + n[2] * P[v * 3 + 2];
  for (let t = 0; t < I.length / 3; t++) {
    const vs = [I[t * 3], I[t * 3 + 1], I[t * 3 + 2]];
    const s = vs.map(side);
    const pts = [];
    for (let q = 0; q < 3; q++) {
      const a = vs[q], b = vs[(q + 1) % 3], sa = s[q], sb = s[(q + 1) % 3];
      if ((sa > 0) === (sb > 0)) continue;
      const u = sa / (sa - sb);
      pts.push([0, 1, 2].map((c) => P[a * 3 + c] + u * (P[b * 3 + c] - P[a * 3 + c])));
    }
    if (pts.length === 2) {
      const k = shell.tk[t];
      const base = colorOver ?? shell.color;
      const color = k === 0 ? base.map((x) => x * 0.55) : k === 1 ? base.map((x) => x * 0.35) : base.map((x) => x * 0.8);
      lines.push({ a: pts[0], b: pts[1], color });
    }
  }
  return lines;
}

mkdirSync(out, { recursive: true });

if (only.includes("vs")) {
  const ids = ["cube", "icosidodeca", "cubocta-jitter", "stella", "icosa-spike2", "trunc-icosa-spike", "icosidodeca-dimple", "cubocta-mixed", "cube-spike-subdiv"];
  const size = 200;
  const rows = [];
  for (const id of ids) {
    const shape = shapeById(id);
    const row = [];
    for (const s of [25, 50, 100]) for (const engine of ["form", "field"]) row.push(tile(sceneOf(shellOf(shape, s, engine)), wholeCam(), size));
    rows.push(row);
    process.stderr.write(`vs: ${id}\n`);
  }
  writeFileSync(join(out, "shell-vs-today.png"), sheet(rows, size));
}

if (only.includes("closeups")) {
  // [shape, feature direction, across (mm)]: each tile looks at its own shell's surface there.
  const rowsAt = [
    ["icosa-spike2", cornerOf(shapeById("icosa-spike2"), true), 11],
    ["icosidodeca-dimple", cornerOf(shapeById("icosidodeca-dimple"), false), 12],
    ["cube", cornerOf(shapeById("cube"), true), 12],
    ["cubocta-mixed", cornerOf(shapeById("cubocta-mixed"), false), 12],
    ["trunc-icosa-spike", cornerOf(shapeById("trunc-icosa-spike"), true), 11],
  ];
  const size = 300;
  const rows = [];
  for (const [id, d, reach] of rowsAt) {
    const shape = shapeById(id);
    const shells = [shellOf(shape, 25, "form"), shellOf(shape, 25, "field"), shellOf(shape, 25, "field", { edgeDiv: 20 }), shellOf(shape, 50, "field")];
    rows.push(shells.map((sh) => tile(sceneOf(sh), closeCam(d, surfaceAlong(sh, d) - 0.3 * reach, reach), size)));
    process.stderr.write(`closeups: ${id}\n`);
  }
  writeFileSync(join(out, "shell-closeups.png"), sheet(rows, size));
}

if (only.includes("sections")) {
  // A cut through the centre holding the feature's direction: the whole cut
  // (plain grey, today, the field), then close round the feature: today,
  // the field, the field with its openings. Closed shells but the last.
  const ids = ["cube", "icosa-spike2", "icosidodeca-dimple", "cubocta-mixed"];
  const size = 300;
  const rows = [];
  for (const id of ids) {
    const shape = shapeById(id);
    const d = cornerOf(shape, !id.includes("dimple") && !id.includes("mixed"));
    const ref = Math.abs(d[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    const nx = d[1] * ref[2] - d[2] * ref[1], ny = d[2] * ref[0] - d[0] * ref[2], nz = d[0] * ref[1] - d[1] * ref[0];
    const nl = Math.hypot(nx, ny, nz);
    const n = [nx / nl, ny / nl, nz / nl];
    const plain = shellOf(shape, 0, "field", { openings: false });
    const today = shellOf(shape, 50, "form", { openings: false });
    const field = shellOf(shape, 50, "field", { openings: false });
    const open = shellOf(shape, 50, "field");
    const grey = (sh) => sectionLines(sh, n, PLAIN).map((l) => ({ ...l, color: PLAIN.map((x) => x * 0.75) }));
    const cam = fitCamera([0, 0, 0], SIZE_MM / 2, n, { pad: 1.04, fovDeg: 8, up: d });
    const close = fitCamera(d.map((x) => x * (SIZE_MM / 2 - 8)), 11, n, { pad: 1.0, fovDeg: 8, up: d });
    const draw = (lines, c, w = 1.6) => renderPng({ tris: [], lines }, c, { width: size, height: size, lineWidth: w });
    rows.push([
      draw([...grey(plain), ...sectionLines(today, n), ...sectionLines(field, n)], cam, 1.2),
      draw([...grey(plain), ...sectionLines(today, n)], close),
      draw([...grey(plain), ...sectionLines(field, n)], close),
      draw([...grey(plain), ...sectionLines(open, n)], close),
    ]);
    process.stderr.write(`sections: ${id}\n`);
  }
  writeFileSync(join(out, "shell-sections.png"), sheet(rows, size));
}

if (only.includes("cutaways")) {
  const rowsAt = [
    ["icosa-spike2", cornerOf(shapeById("icosa-spike2"), true), 0.8],
    ["icosidodeca-dimple", cornerOf(shapeById("icosidodeca-dimple"), false), 0.8],
    ["cube", [0.58, -0.58, 0.58].map((x) => x / Math.hypot(0.58, 0.58, 0.58)), 0.8],
  ];
  const size = 320;
  const rows = [];
  for (const [id, d, depth] of rowsAt) {
    const shape = shapeById(id);
    const ref = Math.abs(d[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    const n = [d[1] * ref[2] - d[2] * ref[1], d[2] * ref[0] - d[0] * ref[2], d[0] * ref[1] - d[1] * ref[0]];
    const nl = Math.hypot(...n);
    const cut = n.map((x) => x / nl);
    const view = cut.map((x, i) => x * 1.0 + d[i] * 0.5 + ref[i] * 0.25);
    const cam = fitCamera(d.map((x) => x * depth * SIZE_MM / 2), 16, view, { pad: 1.0, up: d });
    rows.push([25, 50, 100].map((s) => tile(sceneOf(shellOf(shape, s, "field"), cut), cam, size)));
    process.stderr.write(`cutaways: ${id}\n`);
  }
  writeFileSync(join(out, "shell-cutaways.png"), sheet(rows, size));
}

if (only.includes("borders")) {
  const ids = ["icosidodeca-dimple", "dodeca-dimple", "icosa-spike2"];
  const size = 220;
  const rows = [];
  for (const id of ids) {
    const shape = shapeById(id);
    const row = [];
    for (const s of [25, 50]) {
      row.push(tile(sceneOf(shellOf(shape, s, "form")), wholeCam(), size));
      row.push(tile(sceneOf(shellOf(shape, s, "field")), wholeCam(), size));
      row.push(tile(sceneOf(shellOf(shape, s, "field", { borders: "widen" })), wholeCam(), size));
    }
    rows.push(row);
    process.stderr.write(`borders: ${id}\n`);
  }
  writeFileSync(join(out, "shell-borders.png"), sheet(rows, size));
}

if (only.includes("layout")) {
  // The two layouts on the field, close: the rings round each face, and
  // the field's own samples. Shaded, then the same with every edge drawn.
  const rowsAt = [
    ["icosidodeca-dimple", cornerOf(shapeById("icosidodeca-dimple"), true), 9, true],
    ["icosidodeca-dimple", cornerOf(shapeById("icosidodeca-dimple"), false), 9, true],
    ["icosa-spike2", cornerOf(shapeById("icosa-spike2"), true), 9, true],
    ["cube-dimple", cornerOf(shapeById("cube-dimple"), true), 12, false],
    ["random-mixed", [0.3, -0.5, 0.8], 12, true],
  ];
  const size = 280;
  const rows = [];
  const wire = (sc, centre, reach) => {
    const lines = [];
    for (const t of sc.tris) {
      if (Math.hypot(...t.pts[0].map((x, i) => x - centre[i])) > 2 * reach) continue;
      for (let q = 0; q < 3; q++) lines.push({ a: t.pts[q], b: t.pts[(q + 1) % 3], color: [40, 44, 52] });
    }
    return { tris: sc.tris, lines };
  };
  for (const [id, d0, reach, openings] of rowsAt) {
    const shape = shapeById(id);
    const dl = Math.hypot(...d0), d = d0.map((x) => x / dl);
    const row = [];
    for (const layout of ["rings", "samples"]) {
      const sh = shellOf(shape, 25, "field", { layout, openings });
      const depth = surfaceAlong(sh, d) - 0.3 * reach;
      const cam = closeCam(d, depth, reach);
      const sc = sceneOf(sh);
      row.push(tile(sc, cam, size));
      row.push(renderPng(wire(sc, d.map((x) => x * (depth + 0.3 * reach)), reach), cam, { width: size, height: size, lineWidth: 0.7 }));
    }
    rows.push(row);
    process.stderr.write(`layout: ${id}\n`);
  }
  writeFileSync(join(out, "shell-layout.png"), sheet(rows, size));
}

if (only.includes("slice")) {
  // (Today's Through sides with Break out cut with mesh booleans.)
  await loadCsg();
  // A design as its own state has it, whole, at Size; null if refused. Its
  // triangles shaded by which way they face: out (outer skin), in (inner
  // skin), across (rims), the same for both engines.
  const designShell = (state, engine) => {
    clearPipelineCache();
    clearFieldCache();
    let solid;
    try {
      solid = runPipeline(engine === "field" ? { ...state, smoothEngine: "field" } : state).solid;
    } catch (err) {
      if (err?.validation) return null;
      throw err;
    }
    const mesh = solid.mesh, P = mesh.positions64, I = mesh.indices;
    const tk = new Uint8Array(I.length / 3);
    for (let t = 0; t < tk.length; t++) {
      const a = I[t * 3] * 3, b = I[t * 3 + 1] * 3, c = I[t * 3 + 2] * 3;
      const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
      const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const mx = P[a] + P[b] + P[c], my = P[a + 1] + P[b + 1] + P[c + 1], mz = P[a + 2] + P[b + 2] + P[c + 2];
      const cos = (nx * mx + ny * my + nz * mz) / (Math.hypot(nx, ny, nz) * Math.hypot(mx, my, mz) || 1);
      tk[t] = cos > 0.5 ? 0 : cos < -0.5 ? 1 : 2;
    }
    let reach = 0;
    for (let i = 0; i < P.length; i += 3) reach = Math.max(reach, Math.hypot(P[i], P[i + 1], P[i + 2]));
    return { mesh, tk, color: engine === "field" ? FIELD : TODAY, k: SIZE_MM / 2 / reach };
  };
  const size = 200;
  const rows = [];
  let row = [];
  for (const d of SLICE) {
    const state = normalizeState({ ...DEFAULT_STATE, ...d.state, soften: 40 });
    for (const engine of ["form", "field"]) {
      const sh = designShell(state, engine);
      row.push(sh ? tile(sceneOf(sh), wholeCam(), size) : null);
    }
    if (row.length === 8) {
      rows.push(row);
      row = [];
    }
    process.stderr.write(`slice: ${d.id}\n`);
  }
  if (row.length) rows.push(row);
  writeFileSync(join(out, "shell-slice.png"), sheet(rows, size));
}
