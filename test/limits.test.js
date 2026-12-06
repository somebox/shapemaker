import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, compileShape, limitsForState } from "../src/compile.js";
import { faceFrames, projectToFrame } from "../src/faceframe.js";
import { collapseMicroEdges, filletRMax, filletPolygon, insetScale } from "../src/geom/poly2.js";
import { borderPrintabilityWarning, computeLimits, PRINTABLE_BORDER_MM } from "../src/limits.js";
import { clearPipelineCache } from "../src/pipeline.js";
import { SPIKE_T_MAX } from "../src/schema.js";
import { buildShell, OPENING_GENERATORS } from "../src/solid/shell.js";

describe("filletRMax", () => {
  it("matches the clamp used by filletPolygon", () => {
    const square = [[1, 1], [-1, 1], [-1, -1], [1, -1]];
    const rmax = filletRMax(square);
    const { radius } = filletPolygon(square, 1e9, 8);
    assert.ok(Math.abs(radius - rmax * 0.999) < 1e-9);
  });
});

describe("metrics.limits", () => {
  it("returns proactive ceilings on a successful default compile", () => {
    const { metrics, validation } = compile({});
    assert.equal(validation.ok, true);
    const {
      wallMmMax,
      borderMmMax,
      borderFractionMax,
      filletMmMax,
      roundingMmMax,
    } = metrics.limits;
    assert.ok(wallMmMax > 1.4 && wallMmMax < 50);
    assert.ok(borderMmMax > 3 && borderMmMax < 50);
    assert.equal(borderFractionMax, 0.9);
    assert.ok(filletMmMax > 1 && filletMmMax < 50);
    assert.ok(roundingMmMax > 1);
    assert.equal(metrics.limits.spikeMin, 0);
    assert.equal(metrics.limits.spikeMax, SPIKE_T_MAX);
    assert.ok(1.4 <= wallMmMax);
    // Relative border: applied mm spreads across face sizes.
    assert.ok(metrics.borderMm.min > 0);
    assert.ok(metrics.borderMm.max >= metrics.borderMm.min);
  });

  it("nulls wall/border/fillet limits for solid closed shells; rounding stays live", () => {
    const { metrics, validation } = compile({
      depth: "solid",
      openings: false,
      wallMm: 1.4,
    });
    assert.equal(validation.ok, true);
    assert.equal(metrics.limits.wallMmMax, null);
    assert.equal(metrics.limits.borderMmMax, null);
    assert.equal(metrics.limits.filletMmMax, null);
    // Dihedral rounding applies to solid/closed models too.
    assert.ok(metrics.limits.roundingMmMax > 1);
  });

  it("filletRMax on inset is the geometric source", () => {
    const square = [[10, 10], [-10, 10], [-10, -10], [10, -10]];
    const inset = insetScale(square, 0.3);
    assert.ok(filletRMax(inset) < filletRMax(square));
  });

  it("filletMmMax shrinks when border widens", () => {
    const thin = compile({ borderMm: 2 });
    const wide = compile({ borderMm: 8 });
    assert.equal(thin.validation.ok, true);
    assert.equal(wide.validation.ok, true);
    assert.ok(wide.metrics.limits.filletMmMax < thin.metrics.limits.filletMmMax);
  });

  it("requested fillet above the limit still compiles with applied clamp", () => {
    const { metrics, validation } = compile({ filletMm: 100 });
    assert.equal(validation.ok, true);
    assert.ok(metrics.limits.filletMmMax < 100);
    // Proactive ceiling is the tightest face; larger faces may apply more.
    assert.ok(
      Math.abs(metrics.filletMm.min - metrics.limits.filletMmMax) < 1e-6,
    );
    assert.ok(metrics.filletMm.max > metrics.limits.filletMmMax);
    assert.ok(metrics.filletMm.max < 100);
  });

  it("filletMmMax stays usable after subdivision (uses pre-subdiv ceiling)", () => {
    const plain = compile({ base: "sphere", points: 24, subdiv: 0 });
    const once = compile({ base: "sphere", points: 24, subdiv: 1 });
    assert.equal(plain.validation.ok, true);
    assert.equal(once.validation.ok, true);
    assert.ok(once.metrics.limits.filletMmMax > 1,
      `subdiv fillet ceiling too tight: ${once.metrics.limits.filletMmMax}`);
    // Ceiling should track the unsubdivided authoring solid, not collapse.
    assert.ok(
      once.metrics.limits.filletMmMax >= plain.metrics.limits.filletMmMax * 0.9,
    );
  });

  it("leaves faces too thin for an opening out of the Fillet ceiling", () => {
    // The face with the least room binds the Fillet slider. On this shape
    // that was a truncation face 0.1 mm across, which stays closed.
    const state = {
      base: "rhombictriaconta", seed: 3932, jitter: 8, jitterMode: "both", truncate: 15,
      points: 12, wallMm: 2.4, wallMode: "scaled", borderFraction: 0.6,
    };
    const { skeleton } = compileShape(state);
    const frames = faceFrames(skeleton);
    const P = skeleton.positions;
    let every = Infinity, opened = Infinity;
    skeleton.faces.forEach((ring, fi) => {
      const corners = ring.map((v) => projectToFrame(frames[fi], P[v * 3], P[v * 3 + 1], P[v * 3 + 2]));
      const room = filletRMax(collapseMicroEdges(insetScale(corners, state.borderFraction))) * 0.999;
      every = Math.min(every, room);
      if (2 * (1 - state.borderFraction) * frames[fi].edgeDistMin >= 0.2) opened = Math.min(opened, room);
    });
    assert.ok(every < 0.5 * opened, `${every} against ${opened}`);
    assert.equal(limitsForState(state).filletMmMax, opened);
  });

  it("leaves faces closed at their inner end out of the Fillet ceiling, once the shell is built", () => {
    // A box 3.8 × 3.5 × 2 mm with an 80% border. Its four sides have
    // openings 0.4 mm across on the outer face, over the floor, with room
    // for a 0.2 mm fillet; top and bottom have room for 0.35 mm.
    const box = (w, d, h) => {
      const positions = [];
      for (const z of [-h / 2, h / 2]) {
        for (const y of [-d / 2, d / 2]) for (const x of [-w / 2, w / 2]) positions.push(x, y, z);
      }
      return {
        positions: Float64Array.from(positions),
        faces: [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]],
      };
    };
    const state = {
      wallMm: 0.6, wallMode: "even", borderFraction: 0.8, filletMm: 0.3, roundingMm: 0, edgeDiv: 4,
      openings: true, depth: "hollow",
    };
    const built = (skeleton, wallMode) => buildShell(skeleton, {
      ...state, wallMode, openingGenerator: OPENING_GENERATORS.polygon, openingAxis: "center",
    }).info;
    const near = (got, want) => assert.ok(Math.abs(got - want) < 1e-9, `${got} for ${want}`);
    const skeleton = box(3.8, 3.5, 2);
    // Before a shell is built every face wide enough on the outer face
    // counts, and the sides bind.
    near(computeLimits(skeleton, state).filletMmMax, 0.2 * 0.999);
    // Under a 0.6 mm Even wall the sides' openings would be 0.16 mm across
    // at the inner end, and they stay closed: top and bottom bind, and
    // take the fillet asked for in full.
    const even = built(skeleton, "even");
    assert.deepEqual(even.closedAtInnerEnd, [2, 3, 4, 5]);
    near(computeLimits(skeleton, state, even.closedAtInnerEnd).filletMmMax, 0.35 * 0.999);
    assert.deepEqual(even.filletMm, { min: 0.3, max: 0.3 });
    // Scaled walls keep the sides open, and they bind as before.
    const scaled = built(skeleton, "scaled");
    assert.deepEqual(scaled.closedAtInnerEnd, []);
    near(computeLimits(skeleton, { ...state, wallMode: "scaled" }, scaled.closedAtInnerEnd).filletMmMax, 0.2 * 0.999);
    near(scaled.filletMm.min, 0.2 * 0.999);
    // A cube whose every face closes at its inner end has no ceiling, as
    // one whose every face is too thin on the outer face has none.
    const cube = box(2, 2, 2);
    assert.deepEqual(built(cube, "even").closedAtInnerEnd, [0, 1, 2, 3, 4, 5]);
    assert.equal(computeLimits(cube, state, [0, 1, 2, 3, 4, 5]).filletMmMax, null);
  });

  it("reports the Fillet ceiling of the faces the built shell opens", () => {
    // Face 82 of this shape is too thin for an opening on the outer face.
    // Faces 1 and 34 pass the floor there and close at their inner end
    // under a 1.4 mm Even wall; one of them bound the slider at 0.104 mm.
    const state = {
      base: "random", seed: 3926, wallMm: 1.4, roundingMm: 0.5, jitter: 8, jitterMode: "surface",
      truncate: 15, borderFraction: 0.6, filletMm: 4.5,
    };
    const closed = (r) =>
      r.metrics.faceMetrics.filter((f) => f.openingMinDiameterMm === 0).map((f) => f.faceIndex);
    const near = (got, want) => assert.ok(Math.abs(got - want) < 1e-9, `${got} for ${want}`);
    const r = compile(state);
    assert.equal(r.validation.ok, true);
    assert.deepEqual(closed(r), [1, 34, 82]);
    // The ceiling is the room of the tightest face that opens: the least
    // fillet applied when more is asked for than any face takes.
    const ceiling = r.metrics.limits.filletMmMax;
    near(r.metrics.filletMm.min, ceiling);
    // With no shell built, faces 1 and 34 still count.
    const unbuilt = limitsForState(state).filletMmMax;
    assert.ok(unbuilt < 0.9 * ceiling, `${unbuilt} against ${ceiling}`);
    // A fillet between the two is one that every opening takes in full.
    assert.ok(unbuilt < 0.12 && 0.12 < ceiling);
    assert.deepEqual(compile({ ...state, filletMm: 0.12 }).metrics.filletMm, { min: 0.12, max: 0.12 });
    // Under half the wall, and under Scaled walls, the two faces open and
    // bind the slider again.
    for (const other of [{ wallMm: 0.7 }, { wallMode: "scaled" }]) {
      const open = compile({ ...state, ...other });
      assert.deepEqual(closed(open), [82]);
      assert.equal(open.metrics.limits.filletMmMax, unbuilt);
      near(open.metrics.filletMm.min, unbuilt);
    }
  });

  it("roundingMmMax matches applied macro-edge budget (zero dead slider zone)", () => {
    for (const state of [
      { base: "icosidodeca" },
      { base: "icosidodeca", depth: "solid", openings: false },
      { base: "cube" },
      { base: "cube", depth: "solid", openings: false },
      { base: "cube", subdiv: 1 },
      { base: "octahedron", spike: Math.sqrt(3), depth: "solid", openings: false },
    ]) {
      const probe = compile(state);
      assert.equal(probe.validation.ok, true);
      const maxR = probe.metrics.limits.roundingMmMax;
      assert.ok(maxR > 1, `${JSON.stringify(state)}: ceiling ${maxR}`);
      const atMax = compile({ ...state, roundingMm: maxR });
      assert.equal(atMax.validation.ok, true);
      assert.ok(
        Math.abs(atMax.metrics.roundingMm.max - maxR) < 1e-6,
        `${JSON.stringify(state)}: applied ${atMax.metrics.roundingMm.max} !== ceiling ${maxR}`,
      );
    }
    // Obtuse polyhedra convert face-band budget via cot(ω/2), yielding >5 mm
    // ball radius on the default Ø100 mm open icosidodecahedron (was 1.93 mm).
    const def = compile({ base: "icosidodeca" });
    assert.ok(def.metrics.limits.roundingMmMax > 5.5);
  });

  it("grid subdiv shrinks borderMmMax vs radial (style is a reshape)", () => {
    // Pattern switch changes face size → border ceiling. Without treating
    // subdivStyle as a skeleton reshape, a wide border can go invalid.
    const radial = compile({ base: "cube", subdiv: 1, subdivStyle: "radial", borderMm: 0.6 });
    const grid = compile({ base: "cube", subdiv: 1, subdivStyle: "grid", borderMm: 0.6 });
    assert.equal(radial.validation.ok, true);
    assert.equal(grid.validation.ok, true);
    assert.ok(
      grid.metrics.limits.borderMmMax > radial.metrics.limits.borderMmMax,
      `grid (${grid.metrics.limits.borderMmMax}) should allow wider borders than radial (${radial.metrics.limits.borderMmMax})`,
    );
  });
});

describe("borderPrintabilityWarning", () => {
  it("warns when the shape's border ceiling is below the printable floor", () => {
    const w = borderPrintabilityWarning(
      { openings: true },
      { borderMmMax: 1.2 },
    );
    assert.ok(w);
    assert.equal(w.key, "borderMm");
    assert.match(w.message, /printable floor/i);
    assert.match(w.message, /scale up or reduce density/i);
  });

  it("stays silent with closed faces, roomy ceilings, or no ceiling", () => {
    assert.equal(
      borderPrintabilityWarning({ openings: false }, { borderMmMax: 1.2 }),
      null,
    );
    assert.equal(
      borderPrintabilityWarning({ openings: true }, { borderMmMax: PRINTABLE_BORDER_MM }),
      null,
    );
    assert.equal(
      borderPrintabilityWarning({ openings: true }, { borderMmMax: null }),
      null,
    );
  });

  it("fires on a plain compile of a dense shape — load paths see it too", () => {
    clearPipelineCache();
    const result = compile({
      base: "sphere",
      points: 60,
      circumdiameterMm: 30,
      borderMm: 0.8,
      filletMm: 1,
    });
    assert.equal(result.validation.ok, true);
    assert.ok(result.metrics.limits.borderMmMax < PRINTABLE_BORDER_MM,
      "test premise: dense sphere's ceiling is below the floor");
    assert.ok(
      result.validation.warnings.some(
        (w) => w.key === "borderMm" && /printable floor/i.test(w.message),
      ),
      "compile carries the guidance warning",
    );
  });
});
