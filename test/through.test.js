// Through openings: closed shell minus one straight cutter per face.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile } from "../src/compile.js";
import { runPipeline } from "../src/pipeline.js";
import { DEFAULT_STATE } from "../src/schema.js";
import { fixPatch } from "../src/controls.js";
import { CONTROL_DEFS } from "../src/schema.js";
import { assertMeshInvariants, meshTopology } from "../src/mesh.js";
import { rimDrop, rimRadius, throughCutter } from "../src/solid/through.js";
import { smoothShaper } from "../src/solid/form.js";
import { faceFrames } from "../src/faceframe.js";
import { clearPipelineCache } from "../src/pipeline.js";
import { loadCsg, subtractAll } from "../src/solid/csg.js";
import { selfIntersections } from "./self-intersect.js";
import { filletCeiling } from "../src/limits.js";

await loadCsg();

const build = (state) => compile({ ...DEFAULT_STATE, openingAxis: "through", ...state });

/** Genus and connected body count of a closed mesh. */
function topology(mesh) {
  const I = mesh.indices;
  const V = mesh.positions.length / 3;
  const F = I.length / 3;
  const edges = new Set();
  const parent = Array.from({ length: V }, (_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let t = 0; t < F; t++) {
    const tri = [I[t * 3], I[t * 3 + 1], I[t * 3 + 2]];
    for (let e = 0; e < 3; e++) {
      const a = tri[e], b = tri[(e + 1) % 3];
      edges.add(a < b ? a * V + b : b * V + a);
      parent[find(a)] = find(b);
    }
  }
  const bodies = new Set(Array.from({ length: V }, (_, i) => find(i))).size;
  return { genus: (2 * bodies - (V - edges.size + F)) / 2, bodies };
}

describe("Through openings", () => {
  for (const state of [
    { base: "cube" },
    { base: "icosidodeca", wallMm: 6 },
    { base: "random", wallMm: 8 },
    { base: "cube", roundingMm: 1.5, wallMm: 10 },
    { base: "icosidodeca", openingStyle: "ellipse" },
    { base: "cube", wallMode: "scaled", wallMm: 10 },
    // Rim exactly over the inner face's edge: rim rays graze the cavity.
    { base: "tetrahedron", wallMm: 6 },
    // Great dodecahedron preset: a 0.05 mm sliver of cavity under the rim.
    { base: "icosahedron", spike: 0.5627774222552397, filletMm: 1.5 },
  ]) {
    it(`one body with a hole per face: ${JSON.stringify(state)}`, () => {
      const r = build(state);
      assert.equal(r.validation.ok, true, r.validation.errors[0]?.message);
      const { genus, bodies } = topology(r.mesh);
      assert.equal(bodies, 1);
      assert.equal(genus, r.skeleton.faces.length - 1);
    });
  }

  it("matches Normal on a thin wall, where nothing spills", () => {
    const through = build({ base: "icosidodeca" });
    const normal = build({ base: "icosidodeca", openingAxis: "normal" });
    const rel = Math.abs(through.metrics.volumeMm3 - normal.metrics.volumeMm3) / normal.metrics.volumeMm3;
    assert.ok(rel < 0.02, `volumes differ by ${(rel * 100).toFixed(2)}%`);
  });

  it("measures the smallest opening on the cutter's own edges", () => {
    // The cutter is sampled between the corner spokes, so no sample sits at
    // the middle of a side, where a square opening comes nearest its
    // centre: the nearest sample read 0.3% over the opening's width. The
    // cutter's edge there lies along the inset's own, so the figure is the
    // inset's width, twice the edge distance less the border, less what
    // the nudge on the cutter's points can take off it (√2 nudges a side).
    const r = build({ base: "cube" });
    assert.equal(r.validation.ok, true, r.validation.errors[0]?.message);
    const frac = r.state.borderFraction;
    // A 100 mm cube's face centre is 50/√3 mm from each edge, its inradius.
    const nudged = 2 * Math.SQRT2 * 1e-4 * (50 / Math.sqrt(3));
    for (const f of r.metrics.faceMetrics) {
      const designed = 2 * f.borderMinMm * (1 / frac - 1);
      assert.ok(
        Math.abs(f.openingMinDiameterMm - (designed - nudged)) < 1e-9 * designed,
        `face ${f.faceIndex}: ${f.openingMinDiameterMm} mm, designed ${designed}`,
      );
    }
    // The border takes 36%.
    assert.ok(Math.abs(r.metrics.openingMinDiameterMm - (2 * (50 / Math.sqrt(3)) * 0.64 - nudged)) < 1e-9);
  });

  it("holds the floor to the cutter as nudged", () => {
    // Each cutter point is nudged by up to 1e-4 of the largest inradius
    // along each axis, which can bring an edge √2 nudges nearer the face
    // centre: 1.2 µm a side on a 30 mm cube. An opening designed 1.5 µm
    // over the 0.2 mm floor read 0.2015 mm and was cut, where its cutter
    // can be narrower than the floor.
    const D = 30;
    const edgeDist = D / (2 * Math.sqrt(3));
    const nudged = 2 * Math.SQRT2 * 1e-4 * edgeDist;
    const at = (w) => build({
      base: "cube", circumdiameterMm: D, borderFraction: 1 - w / (2 * edgeDist), filletMm: 0, wallMm: 0.4,
    });
    const open = at(0.2035);
    assert.equal(open.validation.ok, true, open.validation.errors[0]?.message);
    const got = open.metrics.openingMinDiameterMm;
    assert.ok(Math.abs(got - (0.2035 - nudged)) < 1e-9, `reports ${got}`);
    const closed = at(0.2015);
    assert.equal(closed.metrics.openingMinDiameterMm, 0);
    assert.ok(closed.validation.warnings.some((w) => /^6 of 6 faces .* stay closed/.test(w.message)));
  });

  it("leaves a face the nudge keeps closed out of the Fillet slider's maximum", () => {
    // The narrowest face of this shape is designed 0.205 mm across, and
    // Through keeps it closed. The Fillet ceiling went by it all the same
    // and stopped at 0.08 mm; the faces that open take 1.2 mm.
    const state = {
      base: "random", seed: 1700, points: 12, circumdiameterMm: 60, wallMm: 0.8, filletMm: 0,
    };
    const frames = faceFrames(build({ ...state, openings: false }).skeleton);
    let narrowest = 0;
    frames.forEach((f, i) => {
      if (f.edgeDistMin < frames[narrowest].edgeDistMin) narrowest = i;
    });
    const r = build({ ...state, borderMm: frames[narrowest].edgeDistMin - 0.1025, borderFraction: null });
    assert.equal(r.validation.ok, true, r.validation.errors[0]?.message);
    assert.equal(r.metrics.faceMetrics.find((f) => f.faceIndex === narrowest).openingMinDiameterMm, 0);
    const counted = filletCeiling(r.skeleton, { ...r.state, openingAxis: "center" }, frames);
    assert.ok(counted < 0.1, `with the closed face: ${counted}`);
    assert.ok(r.metrics.limits.filletMmMax > 1, `ceiling ${r.metrics.limits.filletMmMax}`);
  });

  it("goes straight through where Normal leans back", () => {
    const state = { ...DEFAULT_STATE, base: "random", wallMm: 8 };
    const normal = runPipeline({ ...state, openingAxis: "normal" }).solid.info;
    const through = runPipeline({ ...state, openingAxis: "through" }).solid.info;
    assert.ok(normal.axisLeanFaces > 0);
    assert.ok(through.throughSpillFaces > 0, "some holes should reach a neighbour's inner face");
    assert.equal(through.axisLeanFaces, null);
  });

  it("overlapping holes merge and leave one connected frame", () => {
    const r = build({ base: "cube", wallMm: 10, borderMm: 3, borderFraction: null, filletMm: 2 });
    assert.equal(r.validation.ok, true, r.validation.errors[0]?.message);
    assert.equal(topology(r.mesh).bodies, 1);
    // Six 52 mm holes through a 10 mm wall: far less than the closed shell.
    const closed = build({ base: "cube", wallMm: 10, openings: false });
    assert.ok(r.metrics.volumeMm3 < 0.1 * closed.metrics.volumeMm3);
  });

  it("collapses micro-edges without fusing neighbouring edges (twisted globe, rounding)", () => {
    const r = build({ base: "twistedglobe", roundingMm: 2 });
    assert.equal(r.validation.ok, true, r.validation.errors[0]?.message);
    assert.equal(topology(r.mesh).bodies, 1);
  });

  it("a ray that only grazes the cavity doesn't block the hole", () => {
    for (const state of [
      { base: "tetrahedron", wallMm: 6 },
      { base: "icosahedron", spike: 0.5627774222552397, filletMm: 1.5 },
    ]) {
      const r = build(state);
      assert.equal(r.validation.ok, true, r.validation.errors[0]?.message);
      assert.deepEqual(selfIntersections(r.mesh, 1), [], JSON.stringify(state));
    }
  });

  it("leaves no rods or loose bits inside rounded spikes", () => {
    // A copied cavity rounded its spike ridges and tips with the full
    // radius; the cutters trimmed that material into thin rods and, at
    // smaller radii, loose pieces.
    const spiky = {
      base: "icosahedron", spike: 2.383963416875298, borderFraction: 0.47,
      wallMm: 3, wallMode: "scaled", filletMm: 2.3,
    };
    for (const roundingMm of [0.6, 1.8]) {
      const r = build({ ...spiky, roundingMm });
      assert.equal(r.validation.ok, true, r.validation.errors[0]?.message);
      const { genus, bodies } = topology(r.mesh);
      assert.equal(bodies, 1, `rounding ${roundingMm}`);
      assert.equal(genus, r.skeleton.faces.length - 1, `rounding ${roundingMm}`);
      const exact = { positions: r.mesh.positions64, indices: r.mesh.indices };
      assert.deepEqual(selfIntersections(exact, 1), [], `rounding ${roundingMm}`);
    }
  });

  it("has no crossings once positions are rounded to float32 for the STL", () => {
    // Each of these had 1-2: a corner a fraction of a micrometre from the
    // opposite edge of a flat triangle crossed it in float32.
    for (const state of [
      { base: "tetrahedron", roundingMm: 1 },
      {
        base: "icosahedron", spike: 2.383963416875298, borderFraction: 0.47,
        wallMm: 3, wallMode: "scaled", filletMm: 2.3, roundingMm: 1.8,
      },
      { base: "icosidodeca", truncate: 30, roundingMm: 1, edgeDiv: 6 },
      { base: "cuboctahedron", spike: 0.5, wallMm: 4, roundingMm: 2, breakOut: true },
    ]) {
      const r = build(state);
      assert.equal(r.validation.ok, true, r.validation.errors[0]?.message);
      assert.deepEqual(selfIntersections(r.mesh, 1), [], JSON.stringify(state));
    }
  });

  it("rejects a hole that would cut out through a neighbouring face, with a fix", () => {
    const r = build({ base: "icosahedron", spike: 0.5, borderMm: 0.8, borderFraction: null, filletMm: 2 });
    assert.equal(r.validation.ok, false);
    const err = r.validation.errors[0];
    assert.equal(err.key, "openingAxis");
    assert.equal(err.faceIds.length, 2);
    assert.deepEqual(fixPatch(err, CONTROL_DEFS).patch, { openingAxis: "normal" });
  });
});

describe("Through openings on a Smooth form", () => {
  const exact = (r) => ({ positions: r.mesh.positions64, indices: r.mesh.indices });

  for (const state of [
    { base: "cube", soften: 40 },
    { base: "cube", soften: 80 },
    { base: "dodecahedron", soften: 100 },
    { base: "dodecahedron", soften: 40, roundingMm: 1, wallMm: 2.4 },
    { base: "icosahedron", soften: 60, wallMode: "scaled" },
    { base: "cuboctahedron", soften: 30, wallMm: 4 },
    { base: "random", soften: 30 },
    // Dimpled.
    { base: "cube", spike: 0.6, soften: 20 },
  ]) {
    it(`one body with a hole per face, on the form: ${JSON.stringify(state)}`, () => {
      const r = build(state);
      assert.equal(r.validation.ok, true, r.validation.errors[0]?.message);
      assert.notEqual(r.metrics.formRadiusMm, null);
      const { genus, bodies } = topology(r.mesh);
      assert.equal(bodies, 1);
      assert.equal(genus, r.skeleton.faces.length - 1);
      assert.deepEqual(selfIntersections(exact(r), 1), []);
      assert.deepEqual(selfIntersections(r.mesh, 1), []);
    });
  }

  it("cuts each hole the size it has on the plain shape, straight down its face's normal", () => {
    // The walls of a hole are the cutter's: in the face's frame they stand
    // where they do with Smooth off, however far the skins have moved in.
    const footprint = (soften) => {
      const r = build({ base: "cube", soften });
      assert.equal(r.validation.ok, true);
      const f = faceFrames(r.skeleton)[0];
      const { positions64: P, indices: I, faceId } = r.mesh;
      let rMin = Infinity, rMax = 0, deepest = 0, walls = 0;
      for (let t = 0; t < I.length; t += 3) {
        if (faceId[t / 3] !== 0) continue;
        const v = [0, 1, 2].map((e) => [P[I[t + e] * 3], P[I[t + e] * 3 + 1], P[I[t + e] * 3 + 2]]);
        const a = v[1].map((c, k) => c - v[0][k]), b = v[2].map((c, k) => c - v[0][k]);
        const n = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
        const nl = Math.hypot(n[0], n[1], n[2]);
        // A triangle of the hole's wall stands on edge in the face's frame.
        if (!(nl > 1e-9) || Math.abs(n[0] * f.normal[0] + n[1] * f.normal[1] + n[2] * f.normal[2]) / nl > 1e-3) continue;
        walls++;
        for (const q of v) {
          const d = q.map((c, k) => c - f.origin[k]);
          const x = d[0] * f.u[0] + d[1] * f.u[1] + d[2] * f.u[2], y = d[0] * f.w[0] + d[1] * f.w[1] + d[2] * f.w[2];
          rMin = Math.min(rMin, Math.hypot(x, y));
          rMax = Math.max(rMax, Math.hypot(x, y));
          deepest = Math.max(deepest, -(d[0] * f.normal[0] + d[1] * f.normal[1] + d[2] * f.normal[2]));
        }
      }
      return { r, rMin, rMax, deepest, walls };
    };
    const plain = footprint(0), formed = footprint(60);
    assert.notEqual(formed.r.metrics.formRadiusMm, null);
    assert.ok(plain.walls > 20 && formed.walls > 20);
    assert.ok(Math.abs(plain.rMin - formed.rMin) < 0.02, `nearest wall ${plain.rMin} / ${formed.rMin}`);
    assert.ok(Math.abs(plain.rMax - formed.rMax) < 0.02, `farthest wall ${plain.rMax} / ${formed.rMax}`);
    // The skins have moved in under the hole's corners: the wall is cut deeper there.
    assert.ok(formed.deepest > plain.deepest + 1.5, `${plain.deepest} / ${formed.deepest}`);
  });

  it("finds where a straight line crosses the form's two skins, in order", () => {
    clearPipelineCache();
    const { skeleton } = runPipeline({ ...DEFAULT_STATE, base: "dodecahedron" });
    const frames = faceFrames(skeleton);
    for (const opts of [
      { hollow: true, even: true, wallMm: 2, scale: null },
      { hollow: true, even: false, wallMm: 2, scale: 0.95 },
    ]) {
      const shaper = smoothShaper(skeleton, frames, { smoothFrac: 0.6, roundingMm: 0, edgeDiv: 10, ...opts });
      const p = [4, -3, 80], d = [0, 0, -1];
      const hits = shaper.crossings(p, d, 160, 0.5);
      // Into the wall, into the cavity, out of the cavity, out of the part.
      assert.deepEqual(hits.map((c) => [c.inner, c.down]), [[false, true], [true, true], [true, false], [false, false]]);
      for (let i = 0; i < hits.length; i++) {
        if (i) assert.ok(hits[i].t > hits[i - 1].t);
        const c = hits[i];
        const q = [p[0] + c.t * d[0], p[1] + c.t * d[1], p[2] + c.t * d[2]];
        const l = Math.hypot(q[0], q[1], q[2]);
        const ro = shaper.outer.exit(q[0] / l, q[1] / l, q[2] / l);
        const want = !c.inner ? ro : opts.even ? shaper.inner.exit(q[0] / l, q[1] / l, q[2] / l) : opts.scale * ro;
        assert.ok(Math.abs(l - want) < 1e-6, `crossing ${i}: ${l} / ${want}`);
        // The normal points out of the solid: against the line going in, with it coming out.
        const along = c.n[0] * d[0] + c.n[1] * d[1] + c.n[2] * d[2];
        assert.ok(c.down ? along < 0 : along > 0);
      }
      // Asked for one, it stops at the first.
      assert.equal(shaper.crossings(p, d, 160, 0.5, 1).length, 1);
      // A line that misses the form crosses nothing.
      assert.deepEqual(shaper.crossings([200, 0, 80], d, 160, 0.5), []);
    }
  });

  it("rounds a rim on a sloping skin with the arc between the hole's wall and the slope", () => {
    assert.equal(rimRadius(1, 0), 1);
    assert.equal(rimRadius(1, 2), 1);
    // A skin that falls away steeply leaves a thin edge: a smaller radius.
    assert.ok(rimRadius(1, -4) < 0.5);
    const frame = { origin: [0, 0, 0], u: [1, 0, 0], w: [0, 1, 0], normal: [0, 0, 1] };
    const M = 24, R = 10, lipMm = 1, segments = 4;
    const Px = Float64Array.from({ length: M }, (_, k) => R * Math.cos((2 * Math.PI * k) / M));
    const Py = Float64Array.from({ length: M }, (_, k) => R * Math.sin((2 * Math.PI * k) / M));
    const base = { lipMm, segments, topMm: 2, depthMm: 5, faceId: 0 };
    // On a level skin at the face's plane it is the plain cutter's quarter circle, a hair higher.
    const flat = throughCutter(frame, Px, Py, base);
    const level = throughCutter(frame, Px, Py, { ...base, rim: { h: new Float64Array(M), slope: new Float64Array(M) } });
    assert.equal(level.positions.length, flat.positions.length);
    let off = 0;
    for (let i = 0; i < flat.positions.length; i++) off = Math.max(off, Math.abs(flat.positions[i] - level.positions[i]));
    assert.ok(off > 0 && off <= 0.021 * lipMm, `differs by ${off}`);
    // On a skin 3 mm down that rises outward at 45°: every arc ends on the
    // hole's wall and starts on the slope, square to neither.
    const h = new Float64Array(M).fill(-3), slope = new Float64Array(M).fill(1);
    const sloped = throughCutter(frame, Px, Py, { ...base, rim: { h, slope } });
    const at = (level, k) => sloped.positions.slice((level * M + k) * 3, (level * M + k) * 3 + 3);
    for (let k = 0; k < M; k += 5) {
      const first = at(1, k), last = at(1 + segments, k);
      assert.ok(Math.abs(Math.hypot(last[0], last[1]) - R / Math.cos(Math.PI / M) * Math.cos(Math.PI / M)) < 1e-9);
      const out = Math.hypot(first[0], first[1]) - R;
      // On the slope (and the hair over it): height = −3 + rise × offset.
      assert.ok(out > 0.05 && Math.abs(first[2] - (-3 + out * Math.cos(Math.PI / M))) < 0.03 * lipMm, `${out} ${first[2]}`);
      assert.ok(last[2] < first[2]);
    }
    assertMeshInvariants({ ...sloped, positions: Float64Array.from(sloped.positions), indices: Uint32Array.from(sloped.indices) });
  });

  it("holds Smooth where the holes would run together on the form asked for, and says so", () => {
    // A cube's form at Smooth 100 is a ball: the square holes of three
    // faces meet on it at every corner. The form stops short of that.
    const info = (soften, base = "cube") =>
      runPipeline({ ...DEFAULT_STATE, openingAxis: "through", base, soften }).solid.info;
    const r = build({ base: "cube", soften: 100 });
    assert.equal(r.validation.ok, true);
    assert.notEqual(r.metrics.formRadiusMm, null);
    const held = info(100).formHoldSmooth;
    assert.ok(Number.isInteger(held) && held >= 80 && held < 95, `held at ${held}`);
    assert.equal(info(100).formFallback, null);
    assert.match(
      r.validation.warnings.find((w) => w.key === "soften").message,
      new RegExp(`^Smooth is held at ${held}% on this shape .* Through holes would run into each other`),
    );
    const { genus, bodies } = topology(r.mesh);
    assert.equal(bodies, 1);
    assert.equal(genus, 5);
    assert.deepEqual(selfIntersections(exact(r), 1), []);
    assert.deepEqual(selfIntersections(r.mesh, 1), []);
    // It is the shape that setting gives when asked for, where there is no remark.
    const at = build({ base: "cube", soften: held });
    assert.equal(at.validation.warnings.some((w) => w.key === "soften"), false);
    assert.equal(info(held).formHoldSmooth, null);
    assert.deepEqual(r.mesh.positions64, at.mesh.positions64);
    assert.deepEqual(r.mesh.indices, at.mesh.indices);
    // One setting more does not fit.
    assert.equal(info(held + 1).formHoldSmooth, held);
  });

  it("ends on the same shape at every Smooth past the limit", () => {
    // The holes of a tetrahedron fit again a little past where they first
    // do not (a cutter's depth goes in steps): the search follows the same
    // path whatever was asked, so the shape does not flicker.
    for (const [base, settings] of [["cube", [90, 95, 100]], ["tetrahedron", [70, 77, 85, 93, 100]]]) {
      const helds = settings.map((soften) =>
        runPipeline({ ...DEFAULT_STATE, openingAxis: "through", base, soften }).solid.info.formHoldSmooth);
      assert.ok(helds[0] > 0 && helds[0] < settings[0], `${base}: ${helds}`);
      assert.deepEqual(helds, helds.map(() => helds[0]), `${base}: ${helds}`);
    }
  });

  it("keeps nothing a trial build finds out about the holes", () => {
    // A trial (`store: false`) starts from what the kept builds of the shape
    // found, and learns for itself: the build that is kept after it builds
    // its own shell, at its own cost.
    const state = (soften) => ({ ...DEFAULT_STATE, openingAxis: "through", base: "cube", soften });
    clearPipelineCache();
    assert.equal(runPipeline(state(50)).solid.info.formHoldSmooth, null);
    const trial = runPipeline(state(100), { store: false }).solid;
    const held = trial.info.formHoldSmooth;
    assert.ok(held > 0);
    const kept = runPipeline(state(100)).solid;
    assert.notEqual(kept, trial);
    assert.equal(kept.info.formHoldSmooth, held);
    // A trial after it has the shell that build found.
    assert.equal(runPipeline(state(99), { store: false }).solid, kept);
  });

  it("answers a Smooth past the limit from what earlier builds of the shape found", () => {
    // Holding a cube at Smooth 100 tries a handful of forms. The pipeline
    // keeps what they came to under everything but Smooth.
    const state = (soften, more = {}) => ({ ...DEFAULT_STATE, openingAxis: "through", base: "cube", soften, ...more });
    const bytes = (a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength);
    const sameBytes = (a, b) => bytes(a).equals(bytes(b));
    clearPipelineCache();
    const first = runPipeline(state(100)).solid;
    const held = first.info.formHoldSmooth;
    assert.ok(held > 0);
    // Every Smooth held at that setting has the very shell built for the first:
    // one never asked for, and one the solids' own two slots have let go of.
    for (const soften of [95, held + 1, 99, 100]) {
      assert.equal(runPipeline(state(soften)).solid, first, `Smooth ${soften}`);
    }
    // A Smooth that fits is built as ever, and another wall is another shape.
    assert.equal(runPipeline(state(held - 1)).solid.info.formHoldSmooth, null);
    assert.notEqual(runPipeline(state(100, { wallMm: DEFAULT_STATE.wallMm + 0.2 })).solid, first);

    // Nothing kept changes a build: each is the one a fresh start gives. So
    // too where the held form is given up for the fillet (see the count
    // below), and where the holes fit again past the limit (a tetrahedron).
    const dimpled = {
      base: "tetrahedron", spike: 0.6, wallMode: "scaled", wallMm: 0.8, roundingMm: 1.5,
      borderFraction: 0.2, filletMm: 0, edgeDiv: 4,
    };
    for (const [more, settings] of [
      [{}, [100, 93, held, 50]],
      [{ base: "tetrahedron" }, [100, 66, 68, 67]],
      [dimpled, [80, 46, 70]],
    ]) {
      clearPipelineCache();
      const warm = settings.map((soften) => runPipeline(state(soften, more)).solid);
      settings.forEach((soften, k) => {
        clearPipelineCache();
        const cold = runPipeline(state(soften, more)).solid;
        const what = `${more.base ?? "cube"} at Smooth ${soften}`;
        assert.ok(sameBytes(warm[k].mesh.positions, cold.mesh.positions), what);
        assert.ok(sameBytes(warm[k].mesh.indices, cold.mesh.indices), what);
        assert.equal(warm[k].info.formHoldSmooth, cold.info.formHoldSmooth, what);
        assert.equal(warm[k].info.formFallback, cold.info.formFallback, what);
      });
    }
    clearPipelineCache();
  });

  it("keeps the fillet where no form takes the holes, and says so", () => {
    // Holes 0.3 mm from a cube's edges are closer to each other than the
    // gap they keep on a form, at any Smooth.
    const state = { base: "cube", soften: 50, borderMm: 0.3, borderFraction: null };
    const r = build(state);
    assert.equal(r.validation.ok, true, r.validation.errors[0]?.message);
    assert.equal(r.metrics.formRadiusMm, null);
    const { info } = runPipeline({ ...DEFAULT_STATE, openingAxis: "through", ...state }).solid;
    assert.equal(info.formFallback, "through");
    assert.equal(info.formHoldSmooth, null);
    assert.match(r.validation.warnings.find((w) => w.key === "soften").message, /^Smooth rounds only the edges/);
    assert.equal(topology(r.mesh).bodies, 1);
  });

  it("passes over a setting whose form cannot be built when it looks for one that takes the holes", () => {
    // The search for a setting to hold Smooth at builds a form for each
    // one it tries. On this distorted star some of those cannot be built,
    // and the build stopped there ("Cannot read properties of null").
    const state = {
      base: "icosahedron", seed: 484, spike: Math.sqrt(3), jitter: 8, jitterMode: "surface", soften: 100,
      wallMode: "scaled", wallMm: 0.8, roundingMm: 0, borderFraction: 0.2, filletMm: 1.5,
    };
    const r = build(state);
    assert.equal(r.validation.ok, true, r.validation.errors[0]?.message);
    assert.equal(r.metrics.formRadiusMm, null);
    assert.match(r.validation.warnings.find((w) => w.key === "soften").message, /^Smooth rounds only the edges/);
    assert.equal(topology(r.mesh).bodies, 1);
  });

  it("keeps the fillet where a form's holes do not come out one to an opening, and says so", () => {
    // The count is the one the tests here make.
    const cube = build({ base: "cube", soften: 40 });
    assert.deepEqual(meshTopology(cube.mesh.indices, cube.mesh.positions.length / 3), { bodies: 1, genus: 5 });
    assert.deepEqual(meshTopology([0, 1, 2, 0, 2, 3, 0, 3, 1, 1, 3, 2, 4, 5, 6, 4, 6, 7, 4, 7, 5, 5, 7, 6], 8), { bodies: 2, genus: 0 });
    // On this dimpled shape at Draft detail the plan fits at Smooth 46,
    // but there the cutters of two faces cut the strut between them loose
    // at both its ends (it built as two bodies). The plan looks at rims
    // and rays, so the cut shell is counted as well.
    const state = {
      base: "tetrahedron", spike: 0.6, soften: 80, wallMode: "scaled", wallMm: 0.8, roundingMm: 1.5,
      borderFraction: 0.2, filletMm: 0, edgeDiv: 4,
    };
    const r = build(state);
    assert.equal(r.validation.ok, true, r.validation.errors[0]?.message);
    assert.equal(r.metrics.formRadiusMm, null);
    assert.match(r.validation.warnings.find((w) => w.key === "soften").message, /^Smooth rounds only the edges/);
    assert.deepEqual(topology(r.mesh), { genus: 11, bodies: 1 });
  });

  it("refuses a form whose holes run into each other where the fillet cannot build the shape either", () => {
    // On this dimpled shape's form the cut shell had 24 holes more than its
    // 48 openings (genus 71 for 47): holes come out through their
    // neighbours. The fillet path refuses that at any Smooth without Break
    // out, and the form's shell used to stand, with nothing said.
    const state = {
      base: "cuboctahedron", seed: 4608, spike: 0.35, soften: 10, borderFraction: 0.6, filletMm: 4.5, wallMm: 2.4, edgeDiv: 4,
    };
    const r = build(state);
    assert.equal(r.validation.ok, false);
    const [e] = r.validation.errors;
    assert.equal(e.key, "openingAxis");
    assert.equal(e.clampTo, "normal");
    assert.match(e.message, /^Through holes would run into each other inside the wall — turn on Break out/);
    // As at Smooth 0; and either way out builds.
    assert.equal(build({ ...state, soften: 0 }).validation.errors[0].key, "openingAxis");
    assert.equal(build({ ...state, breakOut: true }).validation.ok, true);
    assert.equal(build({ ...state, openingAxis: "normal" }).validation.ok, true);
  });

  it("does not end a hole over its own rounded rim, where that lies low on the form", () => {
    // A rim's arc ends on the hole's wall, up to twice its radius under
    // the rim point where the skin falls away steeply.
    assert.equal(rimDrop(1, 0), 1);
    assert.ok(rimDrop(1, -8) > 1.9 && rimDrop(1, -8) <= 2);
    assert.ok(rimDrop(1, 3) < 0.2);
    // Beside this spike's valleys the skin lies 4 mm under one side of each
    // rim at Smooth 36, further down than its hole may be cut. A cutter
    // that ended over the arc folded through itself (48 crossings and two
    // tunnels too many); one cut deep enough to clear it meets its
    // neighbours inside the spike and frees crumbs. The form is held a
    // setting lower instead.
    const state = { base: "tetrahedron", spike: 1.3, soften: 36, roundingMm: 0.5, borderFraction: 0.36, filletMm: 0 };
    const r = build(state);
    assert.equal(r.validation.ok, true, r.validation.errors[0]?.message);
    assert.notEqual(r.metrics.formRadiusMm, null);
    const held = runPipeline({ ...DEFAULT_STATE, openingAxis: "through", ...state }).solid.info.formHoldSmooth;
    assert.ok(held >= 30 && held < 36, `held at ${held}`);
    const { genus, bodies } = topology(r.mesh);
    assert.equal(bodies, 1);
    assert.equal(genus, r.skeleton.faces.length - 1);
    assert.deepEqual(selfIntersections(exact(r), 1), []);
    assert.deepEqual(selfIntersections(r.mesh, 1), []);
  });

  it("builds shapes whose Through sides the fillet could not", () => {
    // Each of these failed in the fillet pass (a volume turned inside out).
    for (const state of [
      { base: "tetrahedron", soften: 100, wallMm: 0.8, roundingMm: 0.5, borderFraction: 0.6, filletMm: 4.5 },
      { base: "rhombicdodeca", soften: 100, wallMm: 0.8, roundingMm: 0.5, borderFraction: 0.6, filletMm: 0, openingStyle: "ellipse" },
    ]) {
      const r = build(state);
      assert.equal(r.validation.ok, true, `${JSON.stringify(state)}: ${r.validation.errors[0]?.message}`);
      assert.notEqual(r.metrics.formRadiusMm, null);
      assert.equal(topology(r.mesh).bodies, 1);
      assert.deepEqual(selfIntersections(exact(r), 1), []);
    }
  });

  it("cuts a subdivided shape's holes from its flat facets still, and says so", () => {
    for (const patch of [{ base: "cube", subdiv: 1 }, { base: "icosahedron", subdiv: 1, subdivStyle: "grid", roundingMm: 0.5 }]) {
      clearPipelineCache();
      const state = { ...patch, soften: 60, openingAxis: "through" };
      const r = compile(state);
      const label = JSON.stringify(state);
      assert.equal(r.validation.ok, true, `${label}: ${r.validation.errors[0]?.message}`);
      // No form, and no setting held: the skeleton has its Smooth, and the shell is built on it.
      assert.equal(r.metrics.formRadiusMm, null, label);
      assert.equal(r.restSkeleton, r.skeleton, label);
      assert.match(r.validation.warnings.find((w) => w.key === "soften").message, /flat facets/, label);
      assert.equal(selfIntersections({ positions: r.mesh.positions64, indices: r.mesh.indices }, 1).length, 0, label);
      // Other sides curve the same shape onto a form, and say nothing.
      clearPipelineCache();
      const tapered = compile({ ...state, openingAxis: "center" });
      assert.notEqual(tapered.metrics.formRadiusMm, null, label);
      assert.equal(tapered.validation.warnings.some((w) => w.key === "soften"), false, label);
    }
  });

  it("breaks out on a spiked form as on plain spikes", () => {
    const r = build({ base: "octahedron", spike: Math.sqrt(3), soften: 30, breakOut: true });
    assert.equal(r.validation.ok, true, r.validation.errors[0]?.message);
    assert.notEqual(r.metrics.formRadiusMm, null);
    assert.equal(topology(r.mesh).bodies, 1);
    assert.deepEqual(selfIntersections(exact(r), 1), []);
  });
});

describe("Break out", () => {
  const pierce = { base: "icosahedron", spike: 0.5, borderMm: 0.8, borderFraction: null, filletMm: 2 };

  it("cuts through the neighbouring face instead of failing", () => {
    const r = build({ ...pierce, breakOut: true });
    assert.equal(r.validation.ok, true, r.validation.errors[0]?.message);
    assert.equal(topology(r.mesh).bodies, 1);
    const info = runPipeline({ ...DEFAULT_STATE, openingAxis: "through", ...pierce, breakOut: true }).solid.info;
    assert.ok(info.throughBreakOutFaces > 0);
  });

  it("opens through each face's own wall rather than tunnelling out through a neighbour", () => {
    // Part of each opening reaches the cavity only through the next spike's
    // wall, 20+ mm down. Cutting that deep came out at the valleys: one
    // extra hole per valley. Those parts now keep a floor.
    const spiky = {
      base: "rhombictriaconta", spike: 1.33, borderFraction: 0.5, wallMm: 4.2,
      wallMode: "scaled", filletMm: 1.5, roundingMm: 3.1,
    };
    for (const breakOut of [true, false]) {
      const r = build({ ...spiky, breakOut });
      assert.equal(r.validation.ok, true, r.validation.errors[0]?.message);
      const { genus, bodies } = topology(r.mesh);
      assert.equal(bodies, 1);
      assert.equal(genus, r.skeleton.faces.length - 1, `breakOut ${breakOut}`);
      const info = runPipeline({ ...DEFAULT_STATE, openingAxis: "through", ...spiky, breakOut }).solid.info;
      assert.equal(info.throughBreakOutFaces, 0);
    }
  });

  it("drops loose pieces, keeping the largest", () => {
    // The hole depth no longer frees pieces on any shape we sweep, so the
    // safety net is tested on the boolean: a slab splits a 10 mm box 2:8.
    const box = (x0, y0, z0, x1, y1, z1) => ({
      positions: [
        x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0,
        x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1,
      ],
      indices: [
        0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4,
        1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7,
      ],
      faceIds: new Array(12).fill(0),
    });
    const out = subtractAll(box(0, 0, 0, 10, 10, 10), [box(2, -1, -1, 2.5, 11, 11)], { keepLargest: true });
    assert.equal(out.dropped, 1);
    assert.ok(Math.abs(out.droppedVolume - 200) < 1e-6, String(out.droppedVolume));
    assert.equal(topology({ positions: out.positions, indices: out.indices }).bodies, 1);
  });

  it("is off by default and does not change builds that never break out", () => {
    assert.equal(DEFAULT_STATE.breakOut, false);
    const off = build({ base: "cube", wallMm: 10 });
    const on = build({ base: "cube", wallMm: 10, breakOut: true });
    assert.equal(on.metrics.volumeMm3, off.metrics.volumeMm3);
  });

  it("sits in Advanced and only acts under Through", () => {
    const def = CONTROL_DEFS.find((d) => d.key === "breakOut");
    assert.equal(def.advanced, true);
    assert.equal(def.inertWhen({ ...DEFAULT_STATE, openingAxis: "normal" }), true);
    assert.equal(def.inertWhen({ ...DEFAULT_STATE, openingAxis: "through" }), false);
    assert.equal(def.inertWhen({ ...DEFAULT_STATE, openingAxis: "through", openings: false }), true);
  });
});

describe("throughCutter", () => {
  const frame = { origin: [0, 0, 10], u: [1, 0, 0], w: [0, 1, 0], normal: [0, 0, 1] };
  const n = 24;
  const Px = Float64Array.from({ length: n }, (_, k) => 5 * Math.cos((2 * Math.PI * k) / n));
  const Py = Float64Array.from({ length: n }, (_, k) => 5 * Math.sin((2 * Math.PI * k) / n));

  for (const lipMm of [0, 1]) {
    it(`is a closed, outward mesh (lip ${lipMm} mm)`, () => {
      const c = throughCutter(frame, Px, Py, { lipMm, segments: 3, topMm: 0.5, depthMm: 4, faceId: 7 });
      const inv = assertMeshInvariants({
        positions: Float64Array.from(c.positions),
        indices: Uint32Array.from(c.indices),
        faceId: Uint32Array.from(c.faceIds),
      });
      // Prism of the 24-gon over 4.5 mm, plus the flare's extra ring.
      const prism = 0.5 * n * 25 * Math.sin((2 * Math.PI) / n) * 4.5;
      if (lipMm) assert.ok(inv.volume > prism);
      else assert.ok(Math.abs(inv.volume - prism) < 1e-6 * prism);
      assert.ok(c.faceIds.every((f) => f === 7));
    });
  }
});
