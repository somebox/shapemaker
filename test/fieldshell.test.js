// The shell laid out on the radius field's own samples (src/solid/fieldshell.js),
// the default layout under `smoothEngine: "field"`. See
// docs/research/surface-controls-review.md section 12.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_STATE } from "../src/schema.js";
import { runPipeline, hullSkeletonForBase, scaleSkeleton } from "../src/pipeline.js";
import { firstStellationT } from "../src/solid/spike.js";
import { fieldSkins, fieldWall, refineRounds } from "../src/solid/fieldshaper.js";
import { meshTopology, placeForStl } from "../src/mesh.js";
import { selfIntersections } from "../src/geom/crossings.js";
import { rimFromAxis } from "../src/geom/nearest.js";
import { faceFrames } from "../src/faceframe.js";
import { closeUnderFloor, holdWall } from "../src/solid/fieldshell.js";
import { faultsOf, measureDesign, wallUnder } from "../scripts/lib/sweep.mjs";
import { wallOf } from "../scripts/lib/shell-bench.mjs";
import { normalizeState } from "../src/schema.js";

const build = (state) => runPipeline({ ...DEFAULT_STATE, edgeDiv: 4, smoothEngine: "field", ...state }).solid;

/**
 * Each opening's width as the finished mesh has it, by face: twice the least
 * distance of its outer rim (the rim quads' outer edges, a → b in the
 * triangles a, b, P + b) from the line through the centre and the face's
 * middle, along the rim's straight sides.
 */
function meshOpenings(run) {
  const { mesh } = run.solid;
  const frames = faceFrames(run.skeleton);
  const Q = mesh.positions64, I = mesh.indices, F = mesh.faceId, P = Q.length / 6;
  const next = new Map();
  for (let t = 0; t < I.length / 3; t++) {
    const [a, b, c] = [I[t * 3], I[t * 3 + 1], I[t * 3 + 2]];
    if (a < P && b < P && c === P + b) next.set(a, [b, F[t]]);
  }
  const widths = new Map(), seen = new Set();
  for (const [start, [, fi]] of next) {
    if (seen.has(start)) continue;
    const pts = [];
    for (let a = start; !seen.has(a); a = next.get(a)[0]) {
      seen.add(a);
      pts.push([Q[a * 3], Q[a * 3 + 1], Q[a * 3 + 2]]);
    }
    const o = frames[fi].origin, l = Math.hypot(...o);
    widths.set(fi, 2 * rimFromAxis(pts, o.map((x) => x / l)));
  }
  return widths;
}

describe("field shell on the samples", () => {
  for (const [label, state] of [
    ["cube", { base: "cube" }],
    ["spiked icosahedron", { base: "icosahedron", spike: 2 }],
    ["dimpled cube", { base: "cube", spike: 0.35 }],
    ["subdivided spiked cube", { base: "cube", spike: 1.2, subdiv: 1 }],
    ["jittered cuboctahedron", { base: "cuboctahedron", jitter: 0.35 }],
  ]) {
    it(`is one closed body with a hole per opening, crossing nothing (${label})`, () => {
      for (const soften of [25, 100]) {
        const solid = build({ ...state, soften });
        assert.equal(solid.info.field.layout, "samples");
        assert.ok(solid.info.watertight);
        const open = solid.info.faceMetrics.filter((f) => !f.closed).length;
        const { bodies, genus } = meshTopology(solid.mesh.indices, solid.mesh.positions64.length / 3);
        assert.equal(bodies, 1);
        assert.equal(genus, open - 1, `${label} ${soften}: genus ${genus} with ${open} openings`);
        assert.equal(selfIntersections({ positions: solid.mesh.positions64, indices: solid.mesh.indices }, 1).length, 0);
        assert.equal(selfIntersections({ positions: solid.mesh.positions, indices: solid.mesh.indices }, 1).length, 0);
      }
    });
  }

  // Openings smaller than the field's samples, from the random sweep
  // (section 15): thinned to two points, their outlines came back out
  // and back on themselves.
  for (const [label, state] of [
    ["r1-23", { base: "icosahedron", spike: 2.94, jitter: 11, jitterMode: "radial", subdivStyle: "grid", borderFraction: 0.2, wallMode: "scaled", soften: 15 }],
    ["r1-106", { base: "globe", circumdiameterMm: 60, points: 36, seed: 73409, separation: 0.44, truncate: 42, jitterMode: "both", subdivStyle: "grid", borderFraction: 0.35, filletMm: 1.7, soften: 56 }],
  ]) {
    it(`keeps an opening smaller than the samples a polygon (${label})`, () => {
      const solid = build({ edgeDiv: 10, ...state });
      assert.ok(solid.info.watertight);
      const open = solid.info.faceMetrics.filter((f) => !f.closed).length;
      const { bodies, genus } = meshTopology(solid.mesh.indices, solid.mesh.positions64.length / 3);
      assert.equal(bodies, 1);
      assert.equal(genus, open - 1);
    });
  }

  it("builds a jittered shape whose hull leaves corners on no face (r1-416)", () => {
    // Jitter moves some of the twisted globe's points inside the hull: the
    // skeleton keeps them, on no face; the field has them on no triangle.
    for (const soften of [15, 100]) {
      const solid = build({ base: "twistedglobe", seed: 76646, jitter: 19, jitterMode: "both", openings: false, soften });
      assert.ok(solid.info.watertight);
      assert.ok(solid.info.wall.min > 0.95 * DEFAULT_STATE.wallMm, JSON.stringify(solid.info.wall));
      // At Size, over the points of its triangles (the corners on no face keep
      // their own radius, and at 100 % stand over the softened surface).
      const R = DEFAULT_STATE.circumdiameterMm / 2, Q = solid.mesh.positions64;
      let reach = 0;
      for (const v of solid.mesh.indices) reach = Math.max(reach, Math.hypot(Q[v * 3], Q[v * 3 + 1], Q[v * 3 + 2]));
      assert.ok(Math.abs(reach - R) < 0.001, `${soften}: reach ${reach}`);
    }
  });

  it("keeps the inner skin under the outer on a tall spike at low Smooth (r1-803)", () => {
    // Read between samples on a steep inner flank, the inner skin swung out
    // to 56 mm on a ray where the outer skin is at 27 (section 15).
    const solid = build({ edgeDiv: 10, base: "rhombicosidodeca", spike: 2.64, jitter: 0.5, borderFraction: 0.19, filletMm: 1.7, openingAxis: "normal", soften: 4 });
    const Q = solid.mesh.positions64, P = Q.length / 6;
    let over = 0;
    for (let i = 0; i < P; i++) {
      const ro = Math.hypot(Q[i * 3], Q[i * 3 + 1], Q[i * 3 + 2]), ri = Math.hypot(Q[(P + i) * 3], Q[(P + i) * 3 + 1], Q[(P + i) * 3 + 2]);
      if (ri > ro - 0.25 * DEFAULT_STATE.wallMm) over++;
    }
    assert.equal(over, 0);
  });

  it("turns Through sides Tapered on a subdivided shape too, laid out on the samples", () => {
    const solid = build({ base: "icosahedron", subdiv: 1, soften: 40, openingAxis: "through" });
    assert.ok(!solid.info.formFallback);
    assert.equal(solid.info.field.layout, "samples");
  });

  it("keeps every opening the unsmoothed shell has, on a shape whose borders the field narrows", () => {
    const state = { base: "icosidodeca", spike: 0.6 };
    const plain = runPipeline({ ...DEFAULT_STATE, edgeDiv: 4, ...state, soften: 0 }).solid;
    const field = build({ ...state, soften: 50 });
    assert.equal(field.info.closedFaces, plain.info.closedFaces ?? 0);
    assert.ok(field.info.borderMm.min < plain.info.borderMm.min);
  });

  it("measures its wall between the skins' triangles and mends it, by no more than three quarters of a wall", () => {
    const stella = firstStellationT(hullSkeletonForBase("octahedron", {}));
    for (const [base, extra] of [["octahedron", { spike: stella }], ["cube", { spike: 0.35 }]]) {
      for (const soften of [10, 25]) {
        const solid = build({ base, ...extra, soften, openings: false });
        const held = solid.info.field.wallHeld;
        assert.ok(held.measured > 0 && held.moved > 0);
        // Under a sharp valley at low Smooth the wall can stay a little
        // short, never by much (0.958 of it on the dimpled cube at Smooth
        // 25). The stellated octahedron's is least between an edge of each
        // skin, an inner ridge over an outer valley: 0.968 at Smooth 25,
        // 0.925 while only points were mended.
        assert.ok(held.min > 0.95 * DEFAULT_STATE.wallMm, `${base} ${soften}: ${held.min}`);
        // No inner point is more than three quarters of a wall under the field's inner skin on its ray.
        const sk = scaleSkeleton(hullSkeletonForBase(base, extra), 50);
        const inner = fieldWall(fieldSkins(sk, soften / 100, refineRounds(4)), DEFAULT_STATE.wallMm).skin;
        const Q = solid.mesh.positions64, P = Q.length / 6;
        let deepest = 0;
        for (let i = P; i < 2 * P; i++) {
          const l = Math.hypot(Q[i * 3], Q[i * 3 + 1], Q[i * 3 + 2]);
          deepest = Math.max(deepest, inner.exit(Q[i * 3] / l, Q[i * 3 + 1] / l, Q[i * 3 + 2] / l) - l);
        }
        assert.ok(deepest <= 0.75 * DEFAULT_STATE.wallMm + 1e-9, `${base} ${soften}: ${deepest}`);
      }
    }
  });

  it("reports each opening as the finished mesh has it: along its rim's sides, scaled back", () => {
    // A tall spike's tip rises over its samples: the shell is scaled back
    // (by 0.3 %). The rim's points are few, and its straight sides pass up
    // to 29 % nearer the middle than they do.
    const state = { ...DEFAULT_STATE, edgeDiv: 4, smoothEngine: "field", base: "icosahedron", spike: 3, soften: 25, circumdiameterMm: 50 };
    const run = runPipeline(state);
    assert.ok(run.solid.info.field.rescale < 0.999, `rescale ${run.solid.info.field.rescale}`);
    const widths = meshOpenings(run);
    for (const f of run.solid.info.faceMetrics) {
      if (f.closed) continue;
      const w = widths.get(f.faceIndex);
      assert.ok(Math.abs(f.openingMinDiameterMm - w) <= 1e-9 * w, `face ${f.faceIndex}: ${f.openingMinDiameterMm} reported, ${w} built`);
    }
  });

  it("measures each opening after the refinement has put points into its rim", () => {
    // A rim point the refinement adds is read on the skin, off the straight
    // side it splits: here nearer the middle. Measured before it, the
    // narrowest opening read 2.365 mm, and is 2.355 as built.
    const run = runPipeline({ ...DEFAULT_STATE, edgeDiv: 4, smoothEngine: "field", base: "tetrahedron", spike: 2, soften: 25, circumdiameterMm: 20, borderFraction: 0.3, borderMm: null });
    const widths = meshOpenings(run);
    const open = run.solid.info.faceMetrics.filter((f) => !f.closed);
    assert.ok(open.length > 0);
    for (const f of open) {
      const w = widths.get(f.faceIndex);
      assert.ok(Math.abs(f.openingMinDiameterMm - w) <= 1e-9 * w, `face ${f.faceIndex}: ${f.openingMinDiameterMm} reported, ${w} built`);
    }
    assert.ok(Math.abs(run.solid.info.openingMinDiameterMm - 2.355) < 1e-3, `${run.solid.info.openingMinDiameterMm}`);
  });

  it("closes an opening that the scale back brings under the floor", () => {
    // Borders where the narrowest openings come out within the scale back
    // (0.3 %) of the 0.2 mm floor: laid out they are over it, built under.
    const state = { ...DEFAULT_STATE, edgeDiv: 4, smoothEngine: "field", base: "icosahedron", spike: 3, soften: 25, circumdiameterMm: 50 };
    let closedSome = false;
    for (const borderFraction of [0.9362, 0.93623, 0.93626, 0.93629, 0.93632, 0.93635, 0.93638]) {
      const run = runPipeline({ ...state, borderFraction });
      const widths = meshOpenings(run);
      for (const f of run.solid.info.faceMetrics) {
        if (f.closed) continue;
        assert.ok(f.openingMinDiameterMm >= 0.2, `${borderFraction} face ${f.faceIndex}: ${f.openingMinDiameterMm}`);
        assert.ok(widths.get(f.faceIndex) >= 0.2, `${borderFraction} face ${f.faceIndex}: built ${widths.get(f.faceIndex)}`);
      }
      if (run.solid.info.closedFaces > 0) closedSome = true;
    }
    assert.ok(closedSome);
    // Every opening asked for closed: 0 across, as the ring layout reports it.
    const none = runPipeline({ ...state, borderFraction: 0.95 }).solid.info;
    assert.equal(none.closedFaces, 60);
    assert.equal(none.openingMinDiameterMm, 0);
    assert.deepEqual(none.closedAtInnerEnd.length, 60);
    assert.equal(runPipeline({ ...state, openings: false }).solid.info.openingMinDiameterMm, null);
  });

  it("reports the wall the finished skins have", () => {
    // Under the wall in a valley (0.358 of 0.4 mm), and over what the
    // samples had before they were mended (1.135, not 1.035, of 1.2 mm).
    const stella = firstStellationT(hullSkeletonForBase("octahedron", {}));
    for (const state of [
      { base: "icosahedron", spike: 2, soften: 10, wallMm: 0.4 },
      { base: "octahedron", spike: stella, soften: 10, wallMm: 1.2 },
    ]) {
      const solid = build({ ...state, openings: false });
      const V = solid.mesh.positions64.length / 3, P = V / 2;
      const vk = new Uint8Array(V).fill(1, P);
      const tk = Uint8Array.from({ length: solid.mesh.indices.length / 3 }, (_, t) => vk[solid.mesh.indices[t * 3]]);
      const built = wallUnder(solid.mesh, tk, vk, state.wallMm).min;
      assert.ok(built < state.wallMm);
      assert.ok(Math.abs(solid.info.wall.min - built) < 1e-9, `${state.base}: ${solid.info.wall.min} reported, ${built} built`);
    }
  });

  it("reports the wall the finished skins have on the ring layout too", () => {
    // Under the wall the samples have (1.4 mm): 1.235 on the dimpled cube,
    // 1.370 with Rounding, whose rims have points on neither skin.
    for (const state of [
      { base: "cube", spike: 0.35, soften: 25, fieldLayout: "rings" },
      { base: "dodecahedron", soften: 60, roundingMm: 1 },
    ]) {
      const solid = build(state);
      assert.notEqual(solid.info.field.layout, "samples");
      const { mesh } = solid;
      const vk = Uint8Array.from(solid.info.field.skinOf);
      const tk = Uint8Array.from({ length: mesh.indices.length / 3 }, (_, t) => {
        const [a, b, c] = [0, 1, 2].map((k) => vk[mesh.indices[t * 3 + k]]);
        return a === b && b === c && a < 2 ? a : 2;
      });
      const built = wallUnder(mesh, tk, vk, 2 * DEFAULT_STATE.wallMm).min;
      assert.ok(built < 0.99 * DEFAULT_STATE.wallMm, `${state.base}: ${built}`);
      assert.ok(Math.abs(solid.info.wall.min - built) < 1e-9, `${state.base}: ${solid.info.wall.min} reported, ${built} built`);
      assert.ok(solid.info.field.sampleWall.min >= DEFAULT_STATE.wallMm - 1e-9);
    }
  });

  it("says which skin each point is on, so placing it for its STL keeps the skins apart", () => {
    const { mesh } = build({ base: "cube", soften: 40 });
    const V = mesh.positions64.length / 3, P = V / 2;
    assert.deepEqual(Array.from(mesh.surface), Array.from({ length: V }, (_, i) => (i < P ? 0 : 1)));
    // An inner point a third of a float32 step inside an outer one: apart
    // as built, one point in the STL. With the labels that is refused.
    const i = mesh.indices[0];
    const moved = Float64Array.from(mesh.positions64);
    for (let k = 0; k < 3; k++) {
      const x = Math.fround(moved[i * 3 + k]);
      const step = x === 0 ? 0 : 2 ** (Math.floor(Math.log2(Math.abs(x))) - 23);
      moved[i * 3 + k] = x;
      moved[(P + i) * 3 + k] = x - Math.sign(x) * step / 3;
    }
    const placed = { ...mesh, positions64: moved, positions: Float32Array.from(moved) };
    assert.throws(() => placeForStl({ ...placed, positions: moved }), /closes the wall/);
    assert.doesNotThrow(() => placeForStl({ ...placed, positions: moved, surface: undefined }));
  });

  it("counts a point moved on one pass and held on the next in the wall it reports", () => {
    // An octahedron inside one, its +x corner 0.087 mm under the outer
    // faces: moved once to 0.1206, the least wall. The other corners are
    // 0.577 away; the outer +x corner is 0.209 from the moved inner skin.
    const tris = [0, 2, 4, 2, 1, 4, 1, 3, 4, 3, 0, 4, 2, 0, 5, 1, 2, 5, 3, 1, 5, 0, 3, 5];
    const dirs = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
    const inner = [9.85, 9, 9, 9, 9, 9];
    const positions = new Float64Array(36);
    dirs.forEach((d, i) => {
      for (let k = 0; k < 3; k++) {
        positions[i * 3 + k] = 10 * d[k];
        positions[(6 + i) * 3 + k] = inner[i] * d[k];
      }
    });
    const held = holdWall(positions, 6, tris, 0.12);
    assert.equal(held.moved, 1);
    assert.ok(Math.abs(held.min - 1.005 * 0.12) < 1e-9, `${held.min}`);
  });

  it("builds a closed shell without openings, and a solid one", () => {
    const closed = build({ base: "dodecahedron", spike: 1.4, soften: 40, openings: false });
    assert.equal(meshTopology(closed.mesh.indices, closed.mesh.positions64.length / 3).genus, 0);
    const solid = build({ base: "dodecahedron", spike: 1.4, soften: 40, openings: false, depth: "solid" });
    assert.ok(solid.info.watertight);
    assert.ok(solid.mesh.indices.length < closed.mesh.indices.length / 1.9);
  });

  it("lays the openings out again until the scale back leaves none under the floor", () => {
    // A stand-in layout whose scale back shrinks with each face it closes:
    // faces 0, 1 and 2 fall under 0.2 mm in turn. After two rounds face 2
    // was left open at 0.195 mm.
    const widths = [0.205, 0.21, 0.22, 0.3];
    const layOutWith = (shut) => ({
      rescale: 0.96 ** (shut.size + 1),
      faceMetrics: widths.map((w, faceIndex) => shut.has(faceIndex)
        ? { faceIndex, closed: true, borderMinMm: 0, borderMaxMm: 0, openingMinDiameterMm: 0 }
        : { faceIndex, closed: false, borderMinMm: 1, borderMaxMm: 1, openingMinDiameterMm: w }),
    });
    const built = closeUnderFloor(layOutWith, 0.2);
    assert.deepEqual(built.faceMetrics.map((f) => f.closed), [true, true, true, false]);
    for (const f of built.faceMetrics) if (!f.closed) assert.ok(f.openingMinDiameterMm >= 0.2, `${f.faceIndex}: ${f.openingMinDiameterMm}`);
    assert.ok(Math.abs(built.faceMetrics[3].openingMinDiameterMm - 0.3 * 0.96 ** 4) < 1e-12);
    // A layout that does not keep a face closed when asked is refused, not looped on.
    assert.throws(() => closeUnderFloor(() => ({ rescale: 1, faceMetrics: [{ faceIndex: 0, closed: false, openingMinDiameterMm: 0.1 }] }), 0.2), /laid out open/);
  });

  it("refuses a border too wide for a face, as every other layout does", () => {
    // A 100 mm cube's faces allow 28.87 mm: at 30 the sample layout closed all six.
    const refusal = (state) => {
      try {
        runPipeline({ ...DEFAULT_STATE, edgeDiv: 4, base: "cube", soften: 40, borderMm: 30, borderFraction: null, ...state });
      } catch (err) {
        return err.validation;
      }
      return null;
    };
    const samples = refusal({ smoothEngine: "field" });
    assert.match(samples?.message ?? "", /^Border 30\.00 mm is too wide: this 4-sided face allows at most 28\.87 mm/);
    assert.equal(samples.key, "borderMm");
    assert.deepEqual(samples, refusal({ smoothEngine: "field", fieldLayout: "rings" }));
    assert.deepEqual(samples, refusal({}));
  });

  it("leaves the ring layout to Rounding, widened borders and fieldLayout: rings", () => {
    assert.notEqual(build({ base: "cube", soften: 40, roundingMm: 1 }).info.field.layout, "samples");
    assert.notEqual(build({ base: "cube", soften: 40, fieldBorderRule: "widen" }).info.field.layout, "samples");
    assert.notEqual(build({ base: "cube", soften: 40, fieldLayout: "rings" }).info.field.layout, "samples");
  });
});

describe("the sweep's measure (scripts/lib/sweep.mjs)", () => {
  it("counts a face the form closed as closed", () => {
    // The ring layout reports such a face with no opening (0 across) and
    // no closed flag. All 48 of this cube's close on the form.
    const state = normalizeState({
      ...DEFAULT_STATE, base: "cube", circumdiameterMm: 4, subdiv: 1, subdivStyle: "grid", soften: 100,
      borderFraction: 0.6, filletMm: 0, wallMm: 0.1, wallMode: "scaled",
    });
    const r = measureDesign({ id: "cube-4mm", state }, "form");
    assert.equal(r.open, 0);
    assert.equal(r.genus, 0);
    assert.deepEqual(faultsOf(r), []);
  });

  it("measures the bench's wall only from points on a triangle of their skin", () => {
    // Two parallel triangles 1 mm apart (outer z = 1, inner z = 0), and a
    // point on no triangle, as an outer one 0.1 mm over the inner skin.
    const mesh = {
      positions64: Float64Array.from([0, 0, 1, 4, 0, 1, 0, 4, 1, 0, 0, 0, 0, 4, 0, 4, 0, 0, 1, 1, 0.1]),
      indices: Uint32Array.from([0, 1, 2, 3, 4, 5]),
    };
    const wall = wallOf(mesh, Uint8Array.from([0, 1]), Uint8Array.from([0, 0, 0, 1, 1, 1, 0]), 4);
    assert.equal(wall.min, 1);
    assert.equal(wall.max, 1);
  });

  it("measures the wall on either layout of the field, and says where it does not", () => {
    // Today's Smooth does not say which point is on which skin.
    const state = normalizeState({ ...DEFAULT_STATE, base: "cube", spike: 0.35, soften: 25, edgeDiv: 4 });
    const form = measureDesign({ id: "dimpled", state }, "form");
    assert.equal(form.wall, undefined);
    assert.equal(form.wallUnmeasured, true);
    const rings = measureDesign({ id: "dimpled", state: { ...state, fieldLayout: "rings" } }, "field");
    assert.equal(rings.layout, "rings");
    assert.ok(Math.abs(rings.wall.min - 1.2345) < 1e-4, `${rings.wall.min}`);
    // Under 0.9 of the wall: a fault, which a comparison with a build whose
    // wall was not measured leaves out.
    assert.deepEqual(faultsOf(rings), [`wall 1.23 of ${DEFAULT_STATE.wallMm}`]);
    assert.deepEqual(faultsOf(rings, { wall: false }), []);
    // And crossings as the STL holds the mesh: placed on its face, in float32.
    assert.deepEqual(rings.crossings, { f64: 0, f32: 0 });
    assert.ok(!rings.placeRefused && !rings.placeError);
  });
});
