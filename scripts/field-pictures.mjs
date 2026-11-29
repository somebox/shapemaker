#!/usr/bin/env node
/**
 * Pictures for the radius-field Smooth prototype (section 10 of
 * docs/research/surface-controls-review.md):
 *
 * - field-vs-today.png: per shape, the plain solid, then today's Smooth
 *   (compile(), closed, no openings) and the field at 25, 50 and 100 %;
 * - field-creases.png: the two Laplacians close up at 25 and 50 %;
 * - field-wrap-blur.png: the plain solid, today's form, the field, a wrap
 *   (morphological opening, then closing) and a blurred 3D signed distance
 *   field, all at the length scale of Smooth 50 %;
 * - field-steps.png: the field in one implicit step and in four, at 25 and
 *   50 %.
 *
 * Every part is shown at Size 100 (its largest radius 50 mm), today's too.
 * The field is the one section 10 recommends: the sphere Laplacian, in four
 * implicit steps (one step in field-creases.png).
 *
 * Usage: node scripts/field-pictures.mjs [--out=docs/research/images] [--only=vs,creases,wrap,steps]
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inflateSync, deflateSync } from "node:zlib";
import { parseArgs } from "./lib/flags.mjs";
import { fitCamera, renderPng } from "./lib/render3d.mjs";
import { compile } from "../src/compile.js";
import { fieldPositions, radiusField, softenRadius, smoothTime } from "../src/solid/field.js";
import { SHAPES, SIZE_MM, skeletonOf } from "./lib/field-bench.mjs";

const { flags } = parseArgs(process.argv.slice(2));
const out = flags.out ?? "docs/research/images";
const only = String(flags.only ?? "vs,creases,wrap,steps").split(",");
const shapeById = (id) => SHAPES.find((s) => s.id === id);

const VIEW = [1.0, -1.7, 0.85];
const TODAY = [196, 178, 150];
const FIELD = [150, 176, 200];
const OTHER = [176, 190, 160];
const PLAIN = [200, 200, 196];
/** Implicit steps for the field's pictures. */
const STEPS = 4;

/** Scene of a surface, scaled so its largest radius is SIZE_MM / 2. */
function scene(positions, indices, color) {
  let m = 0;
  for (let i = 0; i < positions.length; i += 3) m = Math.max(m, Math.hypot(positions[i], positions[i + 1], positions[i + 2]));
  const k = SIZE_MM / 2 / m;
  const p = (v) => [positions[v * 3] * k, positions[v * 3 + 1] * k, positions[v * 3 + 2] * k];
  const tris = [];
  for (let t = 0; t < indices.length; t += 3) tris.push({ pts: [p(indices[t]), p(indices[t + 1]), p(indices[t + 2])], color });
  return { tris, lines: [] };
}

/** Today's printed solid: closed, no openings. */
function todayScene(shape, smooth) {
  const res = compile({
    base: shape.base, ...shape.state, circumdiameterMm: SIZE_MM, soften: smooth, openings: false, depth: "solid",
  });
  if (!res.mesh) return null;
  return scene(res.mesh.positions, res.mesh.indices, TODAY);
}

function fieldScene(field, smooth, color = FIELD, steps = STEPS) {
  const { r } = softenRadius(field, smooth / 100, { steps });
  return scene(fieldPositions(field, r, SIZE_MM).positions, field.tris, color);
}

// PNG tiles to one sheet (renderPng writes one unfiltered IDAT).
function decode(png) {
  let at = 8, w = 0, h = 0;
  const parts = [];
  while (at < png.length) {
    const len = png.readUInt32BE(at), type = png.toString("ascii", at + 4, at + 8);
    if (type === "IHDR") { w = png.readUInt32BE(at + 8); h = png.readUInt32BE(at + 12); }
    if (type === "IDAT") parts.push(png.subarray(at + 8, at + 8 + len));
    at += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(parts));
  const rgb = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) raw.copy(rgb, y * w * 3, y * (w * 3 + 1) + 1, (y + 1) * (w * 3 + 1));
  return { w, h, rgb };
}
function encode(w, h, rgb) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) rgb.copy(raw, y * (w * 3 + 1) + 1, y * w * 3, (y + 1) * w * 3);
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}
/** rows of tiles (null: left blank) → one PNG. */
function sheet(rows, tile, gap = 6) {
  const cols = Math.max(...rows.map((r) => r.length));
  const W = cols * tile + (cols + 1) * gap, H = rows.length * tile + (rows.length + 1) * gap;
  const rgb = Buffer.alloc(W * H * 3, 255);
  rows.forEach((row, y) => row.forEach((png, x) => {
    if (!png) return;
    const t = decode(png);
    const ox = gap + x * (tile + gap), oy = gap + y * (tile + gap);
    for (let j = 0; j < t.h; j++) t.rgb.copy(rgb, ((oy + j) * W + ox) * 3, j * t.w * 3, (j + 1) * t.w * 3);
  }));
  return encode(W, H, rgb);
}

const tileOf = (sc, cam, tile) => (sc ? renderPng(sc, cam, { width: tile, height: tile, lineWidth: 0 }) : null);
const wholeCam = () => fitCamera([0, 0, 0], SIZE_MM / 2, VIEW, { pad: 1.04 });

mkdirSync(out, { recursive: true });

if (only.includes("vs")) {
  // Plain | today 25 | field 25 | today 50 | field 50 | today 100 | field 100
  const ids = ["cube", "icosidodeca", "cubocta-jitter", "stella", "icosa-spike2", "trunc-icosa-spike", "icosidodeca-dimple", "cubocta-mixed"];
  const tile = 200;
  const rows = [];
  for (const id of ids) {
    const shape = shapeById(id);
    const sk = skeletonOf(shape);
    const field = radiusField(sk, { edgeMm: 1.5, metric: "sphere" });
    const cam = wholeCam();
    const row = [tileOf(fieldScene(field, 0, PLAIN), cam, tile)];
    for (const s of [25, 50, 100]) {
      row.push(tileOf(todayScene(shape, s), cam, tile));
      row.push(tileOf(fieldScene(field, s), cam, tile));
    }
    rows.push(row);
    process.stderr.write(`vs: ${id}\n`);
  }
  writeFileSync(join(out, "field-vs-today.png"), sheet(rows, tile));
}

if (only.includes("creases")) {
  // Close up on a corner or a tip: surface 25 | sphere 25 | surface 50 | sphere 50, at 0.75 mm samples.
  const cases = [["cube", 0], ["icosa-spike2", null], ["cube-dimple", 0]];
  const tile = 300;
  const rows = [];
  for (const [id, corner] of cases) {
    const shape = shapeById(id);
    const sk = skeletonOf(shape);
    // The corner to look at: a given one, or the first tip (largest radius).
    let c = corner;
    if (c == null) {
      let best = -1;
      for (let i = 0; i < sk.positions.length / 3; i++) {
        const l = Math.hypot(sk.positions[i * 3], sk.positions[i * 3 + 1], sk.positions[i * 3 + 2]);
        if (l > best + 1e-9) { best = l; c = i; }
      }
    }
    const P = [sk.positions[c * 3], sk.positions[c * 3 + 1], sk.positions[c * 3 + 2]];
    const l = Math.hypot(...P);
    const centre = P.map((x) => (x / l) * (l - 10));
    // Look at it from outside, a little off its own ray.
    const dir = [P[0] / l + 0.35, P[1] / l - 0.45, P[2] / l + 0.3];
    const cam = fitCamera(centre, 24, dir, { pad: 1.0 });
    const fields = { surface: radiusField(sk, { edgeMm: 0.75, metric: "surface" }), sphere: radiusField(sk, { edgeMm: 0.75, metric: "sphere" }) };
    const row = [];
    for (const s of [25, 50]) for (const m of ["surface", "sphere"]) row.push(tileOf(fieldScene(fields[m], s, m === "surface" ? OTHER : FIELD, 1), cam, tile));
    rows.push(row);
    process.stderr.write(`creases: ${id}\n`);
  }
  writeFileSync(join(out, "field-creases.png"), sheet(rows, tile));
}

if (only.includes("wrap")) {
  // Plain | today 50 | field 50 | wrap | SDF blur, at the length scale of Smooth 50.
  const ids = ["cube", "icosa-spike2", "icosidodeca-dimple"];
  const tile = 300;
  const rows = [];
  for (const id of ids) {
    const shape = shapeById(id);
    const sk = skeletonOf(shape);
    const field = radiusField(sk, { edgeMm: 1.5, metric: "sphere" });
    const sigma = Math.sqrt(smoothTime(field, 0.5));
    const cam = wholeCam();
    const grid = voxelSdf(sk, field, 2 * sigma + 6);
    const wrapR = morphWrap(grid, sigma);
    const blurR = sdfBlur(grid, sigma);
    rows.push([
      tileOf(fieldScene(field, 0, PLAIN), cam, tile),
      tileOf(todayScene(shape, 50), cam, tile),
      tileOf(fieldScene(field, 50), cam, tile),
      tileOf(scene(fieldPositions(field, wrapR, SIZE_MM).positions, field.tris, OTHER), cam, tile),
      tileOf(scene(fieldPositions(field, blurR, SIZE_MM).positions, field.tris, OTHER), cam, tile),
    ]);
    process.stderr.write(`wrap: ${id} (sigma ${sigma.toFixed(1)} mm, voxel ${grid.vs.toFixed(2)} mm)\n`);
  }
  writeFileSync(join(out, "field-wrap-blur.png"), sheet(rows, tile));
}

if (only.includes("steps")) {
  // One step | four steps, at 25 and at 50.
  const ids = ["stella", "icosa-spike2", "cube"];
  const tile = 260;
  const rows = [];
  for (const id of ids) {
    const field = radiusField(skeletonOf(shapeById(id)), { edgeMm: 1.5, metric: "sphere" });
    const cam = wholeCam();
    rows.push([25, 50].flatMap((s) => [1, 4].map((k) => tileOf(fieldScene(field, s, k === 1 ? FIELD : OTHER, k), cam, tile))));
    process.stderr.write(`steps: ${id}\n`);
  }
  writeFileSync(join(out, "field-steps.png"), sheet(rows, tile));
}

// ---------------------------------------------------------------------------
// Voxel comparisons (pictures only). The solid is star-shaped, so a voxel is
// inside when it is nearer the centre than the solid's surface along its
// ray. Results are read back along the field's own rays (the outermost
// crossing), so they render on the same triangles.

/** Signed distance (mm, negative inside) on an N³ grid with `margin` mm round the part. */
function voxelSdf(sk, field, margin, N = 176) {
  let R = 0;
  for (let i = 0; i < sk.positions.length; i += 3) R = Math.max(R, Math.hypot(sk.positions[i], sk.positions[i + 1], sk.positions[i + 2]));
  const B = R + margin;
  const vs = (2 * B) / N;
  // Triangles of the solid, for the ray test.
  const tris = [];
  for (const ring of sk.faces) for (let k = 1; k < ring.length - 1; k++) tris.push([ring[0], ring[k], ring[k + 1]]);
  const P = sk.positions;
  const pt = (v) => [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]];
  const T = tris.map(([a, b, c]) => {
    const A = pt(a), Bp = pt(b), C = pt(c);
    const n = [(Bp[1] - A[1]) * (C[2] - A[2]) - (Bp[2] - A[2]) * (C[1] - A[1]), (Bp[2] - A[2]) * (C[0] - A[0]) - (Bp[0] - A[0]) * (C[2] - A[2]), (Bp[0] - A[0]) * (C[1] - A[1]) - (Bp[1] - A[1]) * (C[0] - A[0])];
    return { A, B: Bp, C, n, h: n[0] * A[0] + n[1] * A[1] + n[2] * A[2] };
  });
  const det = (u, v, w) => u[0] * (v[1] * w[2] - v[2] * w[1]) - u[1] * (v[0] * w[2] - v[2] * w[0]) + u[2] * (v[0] * w[1] - v[1] * w[0]);
  const hits = (t, d) => det(t.A, t.B, d) >= 0 && det(t.B, t.C, d) >= 0 && det(t.C, t.A, d) >= 0;
  let last = 0;
  const radiusAt = (d) => {
    if (!hits(T[last], d)) {
      for (let i = 0; i < T.length; i++) if (hits(T[i], d)) { last = i; break; }
    }
    const t = T[last];
    return t.h / (t.n[0] * d[0] + t.n[1] * d[1] + t.n[2] * d[2]);
  };
  const inside = new Uint8Array(N * N * N);
  for (let z = 0; z < N; z++) for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const p = [-B + (x + 0.5) * vs, -B + (y + 0.5) * vs, -B + (z + 0.5) * vs];
    const l = Math.hypot(...p);
    if (l < 1e-9) { inside[(z * N + y) * N + x] = 1; continue; }
    inside[(z * N + y) * N + x] = l < radiusAt([p[0] / l, p[1] / l, p[2] / l]) ? 1 : 0;
  }
  const toOut = edt(inside.map((v) => 1 - v), N);
  const toIn = edt(inside, N);
  const sdf = new Float32Array(N * N * N);
  for (let i = 0; i < sdf.length; i++) sdf[i] = inside[i] ? -(toOut[i] - 0.5) * vs : (toIn[i] - 0.5) * vs;
  return { N, B, vs, sdf, field };
}

/** Euclidean distance (voxels) from every voxel to the nearest voxel where `mask` is 1 (Felzenszwalb–Huttenlocher). */
function edt(mask, N) {
  const INF = 1e20;
  const f = new Float64Array(N * N * N);
  for (let i = 0; i < f.length; i++) f[i] = mask[i] ? 0 : INF;
  const line = new Float64Array(N), outL = new Float64Array(N), v = new Int32Array(N), zz = new Float64Array(N + 1);
  const pass = (stride, starts) => {
    for (const s0 of starts) {
      for (let i = 0; i < N; i++) line[i] = f[s0 + i * stride];
      let k = 0;
      v[0] = 0; zz[0] = -INF; zz[1] = INF;
      for (let q = 1; q < N; q++) {
        let s = ((line[q] + q * q) - (line[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
        while (s <= zz[k]) {
          k--;
          s = ((line[q] + q * q) - (line[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
        }
        k++;
        v[k] = q; zz[k] = s; zz[k + 1] = INF;
      }
      k = 0;
      for (let q = 0; q < N; q++) {
        while (zz[k + 1] < q) k++;
        outL[q] = (q - v[k]) * (q - v[k]) + line[v[k]];
      }
      for (let i = 0; i < N; i++) f[s0 + i * stride] = outL[i];
    }
  };
  const xs = [], ys = [], zs = [];
  for (let a = 0; a < N; a++) for (let b = 0; b < N; b++) {
    xs.push((a * N + b) * N);       // lines along x
    ys.push(a * N * N + b);         // along y
    zs.push(a * N + b);             // along z
  }
  pass(1, xs);
  pass(N, ys);
  pass(N * N, zs);
  const d = new Float32Array(f.length);
  for (let i = 0; i < f.length; i++) d[i] = Math.sqrt(f[i]);
  return d;
}

/** Separable Gaussian blur of a grid (σ in voxels). */
function blur(g, N, sigma) {
  const rad = Math.ceil(3 * sigma);
  const w = [];
  let ws = 0;
  for (let i = -rad; i <= rad; i++) { const x = Math.exp(-(i * i) / (2 * sigma * sigma)); w.push(x); ws += x; }
  for (let i = 0; i < w.length; i++) w[i] /= ws;
  let a = Float32Array.from(g), b = new Float32Array(g.length);
  for (const stride of [1, N, N * N]) {
    for (let i = 0; i < a.length; i++) {
      const c = Math.floor(i / stride) % N;
      let s = 0;
      for (let k = -rad; k <= rad; k++) {
        const cc = Math.min(N - 1, Math.max(0, c + k));
        s += w[k + rad] * a[i + (cc - c) * stride];
      }
      b[i] = s;
    }
    [a, b] = [b, a];
  }
  return a;
}

/** Outermost zero of a grid function (negative inside) along every ray of the field, as radii (mm). */
function alongRays(grid, g) {
  const { N, B, vs, field } = grid;
  const at = (x, y, z) => {
    const fx = Math.min(N - 1.001, Math.max(0, (x + B) / vs - 0.5));
    const fy = Math.min(N - 1.001, Math.max(0, (y + B) / vs - 0.5));
    const fz = Math.min(N - 1.001, Math.max(0, (z + B) / vs - 0.5));
    const ix = Math.floor(fx), iy = Math.floor(fy), iz = Math.floor(fz);
    const tx = fx - ix, ty = fy - iy, tz = fz - iz;
    const v = (i, j, k) => g[((iz + k) * N + (iy + j)) * N + (ix + i)];
    const l00 = v(0, 0, 0) * (1 - tx) + v(1, 0, 0) * tx, l10 = v(0, 1, 0) * (1 - tx) + v(1, 1, 0) * tx;
    const l01 = v(0, 0, 1) * (1 - tx) + v(1, 0, 1) * tx, l11 = v(0, 1, 1) * (1 - tx) + v(1, 1, 1) * tx;
    return (l00 * (1 - ty) + l10 * ty) * (1 - tz) + (l01 * (1 - ty) + l11 * ty) * tz;
  };
  const r = new Float64Array(field.count);
  for (let i = 0; i < field.count; i++) {
    const d = [field.dirs[i * 3], field.dirs[i * 3 + 1], field.dirs[i * 3 + 2]];
    const f = (t) => at(d[0] * t, d[1] * t, d[2] * t);
    let t = B - vs, step = vs / 2;
    while (t > 0 && f(t) > 0) t -= step;
    let lo = Math.max(0, t), hi = t + step;
    for (let k = 0; k < 30; k++) {
      const m = (lo + hi) / 2;
      if (f(m) > 0) hi = m; else lo = m;
    }
    r[i] = (lo + hi) / 2;
  }
  return r;
}

/** Opening by a ball of radius ρ, then closing by the same ball. */
function morphWrap(grid, rho) {
  const { N, vs, sdf } = grid;
  const eroded = new Uint8Array(sdf.length);
  for (let i = 0; i < sdf.length; i++) eroded[i] = sdf[i] <= -rho ? 1 : 0;
  const dE = edt(eroded, N); // to the eroded set (voxels)
  // Opened set: dE ≤ ρ. Its dilation by ρ: dE ≤ 2ρ. Closing: points at least ρ from outside that.
  const outsideDil = new Uint8Array(sdf.length);
  for (let i = 0; i < sdf.length; i++) outsideDil[i] = dE[i] * vs > 2 * rho ? 1 : 0;
  const dC = edt(outsideDil, N);
  const g = new Float32Array(sdf.length);
  for (let i = 0; i < g.length; i++) g[i] = rho - dC[i] * vs;
  // (One voxel of blur takes the voxel steps out of the picture.)
  return alongRays(grid, blur(g, N, 1));
}

/** A Gaussian blur of the signed distance field, σ in mm. */
function sdfBlur(grid, sigma) {
  return alongRays(grid, blur(grid.sdf, grid.N, sigma / grid.vs));
}
