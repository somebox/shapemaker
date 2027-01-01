import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { adaptStateForBase } from "../src/adapt-base.js";
import {
  hullSkeletonForBase, shellSkeletonForBase, scaleSkeleton, clearPipelineCache,
} from "../src/pipeline.js";
import { computeLimits } from "../src/limits.js";
import { compile } from "../src/compile.js";
import { loadCsg } from "../src/solid/csg.js";
import { encodeHash, decodeHash } from "../src/hashcodec.js";
import { BASES, BASE_IDS } from "../src/bases.js";
import { serializeProjectV1, parseProject } from "../src/project-format.js";
import { defaultRestingFace } from "../src/orient.js";
import { fixPatch } from "../src/controls.js";
import { CONTROL_DEFS, DEFAULT_STATE } from "../src/schema.js";

describe("adaptStateForBase", () => {
  it("resets faceIndex and preserves size when the base changes", () => {
    const { patch, warnings } = adaptStateForBase({
      currentState: {
        base: "icosidodeca",
        circumdiameterMm: 120,
        wallMm: 1.4,
        borderMm: 3.2,
        openings: true,
        faceIndex: 7,
      },
      nextBase: "cube",
      nextLimits: { wallMmMax: 20, borderMmMax: 25, filletMmMax: 10 },
    });
    assert.equal(patch.base, "cube");
    assert.equal(patch.faceIndex, -1);
    assert.equal(patch.circumdiameterMm, undefined);
    assert.deepEqual(warnings, []);
  });

  it("does not clear faceIndex when the base is unchanged (jitter reshape)", () => {
    const { patch } = adaptStateForBase({
      currentState: {
        base: "icosidodeca",
        wallMm: 1.4,
        borderMm: 3.2,
        openings: true,
        faceIndex: 20,
        jitter: 2,
      },
      nextBase: "icosidodeca",
      nextLimits: { wallMmMax: 30, borderMmMax: 8, filletMmMax: null },
    });
    assert.equal(patch.base, "icosidodeca");
    assert.equal(patch.faceIndex, undefined);
  });

  it("clamping to a sub-0.1mm ceiling never produces zero (stuck-state trap)", () => {
    // Deep subdivision + high jitter can push borderMmMax below 0.1; the old
    // one-decimal floor rounded the adapted border to an invalid 0.
    const { patch } = adaptStateForBase({
      currentState: { base: "cube", wallMm: 1.4, borderMm: 3.2, openings: true, subdiv: 2 },
      nextBase: "cube",
      nextLimits: { wallMmMax: 30, borderMmMax: 0.04, filletMmMax: null },
    });
    assert.ok(patch.borderMm > 0, `border ${patch.borderMm} must stay positive`);
    assert.ok(patch.borderMm <= 0.04, "and within the ceiling");
  });

  it("leaves the wall as it is where less than 0.1 mm fits, and never sets 0", () => {
    // The one-decimal floor wrote 0 here: "Wall thickness must be greater
    // than 0 mm", with no fix on offer. The wall is not clamped finer either
    // (see adapt-base.js): it keeps its value, and the build refuses that.
    for (const wallMmMax of [0.0999, 0.048, 0.0067, 2.1e-7, 0]) {
      const { patch, warnings, reduced } = adaptStateForBase({
        currentState: { base: "cube", wallMm: 1.4, borderFraction: 0.36, openings: true },
        nextBase: "cube",
        nextLimits: { wallMmMax, borderMmMax: 8, filletMmMax: null },
      });
      assert.equal("wallMm" in patch, false, `ceiling ${wallMmMax}: wall set to ${patch.wallMm}`);
      assert.deepEqual(reduced, []);
      assert.deepEqual(warnings, []);
    }
  });

  it("reduces the wall to one decimal from a ceiling of 0.1 mm up", () => {
    for (const [wallMmMax, wallMm] of [[0.1, 0.1], [0.19, 0.1], [0.25, 0.2], [1.39, 1.3]]) {
      const { patch, reduced } = adaptStateForBase({
        currentState: { base: "cube", wallMm: 1.4, borderFraction: 0.36, openings: true },
        nextBase: "cube",
        nextLimits: { wallMmMax, borderMmMax: 8, filletMmMax: null },
      });
      assert.equal(patch.wallMm, wallMm, `ceiling ${wallMmMax}`);
      assert.deepEqual(reduced, ["wallMm"]);
    }
  });

  it("heals a non-positive border back into the valid range", () => {
    const { patch, warnings } = adaptStateForBase({
      currentState: { base: "cube", wallMm: 1.4, borderMm: 0, openings: true },
      nextBase: "cube",
      nextLimits: { wallMmMax: 30, borderMmMax: 8, filletMmMax: null },
    });
    assert.equal(patch.borderMm, null);
    assert.equal(patch.borderFraction, 0.36);
    assert.ok(warnings.length >= 1);
  });

  it("names the settings it reduced", () => {
    const { reduced } = adaptStateForBase({
      currentState: { base: "cube", wallMm: 30, borderMm: 20, openings: true },
      nextBase: "cube",
      nextLimits: { wallMmMax: 3, borderMmMax: 8 },
    });
    assert.deepEqual(reduced, ["wallMm", "borderMm"]);
    assert.deepEqual(adaptStateForBase({ currentState: { base: "cube", wallMm: 1 }, nextBase: "cube", nextLimits: { wallMmMax: 3, borderMmMax: 8 } }).reduced, []);
  });

  it("clamps wall and border but never fillet", () => {
    const { patch, warnings } = adaptStateForBase({
      currentState: {
        base: "icosidodeca",
        wallMm: 30,
        borderMm: 20,
        filletMm: 50,
        openings: true,
        faceIndex: 0,
      },
      nextBase: "tetrahedron",
      nextLimits: { wallMmMax: 10, borderMmMax: 8, filletMmMax: 5 },
    });
    assert.equal(patch.wallMm, 10);
    assert.equal(patch.borderMm, 8);
    assert.equal(patch.filletMm, undefined);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /reduced to fit/i);
    assert.doesNotMatch(warnings[0], /scale up/i);
  });

  it("emits only the generic clamp note — printability guidance lives in limits", () => {
    const { patch, warnings } = adaptStateForBase({
      currentState: { base: "cube", wallMm: 1.4, borderMm: 3.2, openings: true },
      nextBase: "cube",
      nextLimits: { wallMmMax: 30, borderMmMax: 1.2, filletMmMax: null },
    });
    assert.ok(patch.borderMm > 0 && patch.borderMm <= 1.2);
    assert.match(warnings[0], /reduced to fit/i);
    assert.doesNotMatch(warnings[0], /scale up/i);
  });

  it("live limits from tetrahedron clamp an oversized icosidodeca border", () => {
    clearPipelineCache();
    const unit = hullSkeletonForBase("tetrahedron");
    const sk = scaleSkeleton(unit, 50);
    const current = {
      base: "icosidodeca",
      circumdiameterMm: 100,
      wallMm: 1.4,
      borderMm: 8,
      openings: true,
      depth: "hollow",
      filletMm: 4.5,
      faceIndex: 3,
    };
    // Force a tiny border ceiling by pretending — use real limits; 8 mm may
    // still fit tetra. Use a huge border instead.
    current.borderMm = 40;
    const limits = computeLimits(sk, current);
    const { patch } = adaptStateForBase({
      currentState: current,
      nextBase: "tetrahedron",
      nextLimits: limits,
    });
    assert.ok(patch.borderMm <= limits.borderMmMax + 1e-9);
    assert.equal(patch.faceIndex, -1);
  });
});

describe("a reshape into a shape where less than a 0.1 mm wall fits", () => {
  /**
   * An edit of a shape setting, as applyEdit in main.js runs it: the new
   * shape's limits (on the skeleton its print is laid out on), the
   * adaptation, then the build.
   */
  function reshape(draft, edit) {
    clearPipelineCache();
    const next = { ...DEFAULT_STATE, ...draft, ...edit };
    const probe = { ...next, faceIndex: -1 };
    const sk = scaleSkeleton(shellSkeletonForBase(next.base, probe), probe.circumdiameterMm / 2);
    const limits = computeLimits(sk, probe);
    const { patch } = adaptStateForBase({ currentState: next, nextBase: next.base, nextLimits: limits });
    const state = { ...next, ...patch };
    return { limits, state, result: compile(state) };
  }

  it("Distort on a truncated icosahedron: the Wall is refused by name, the wall on offer builds, and so does the way back", () => {
    const draft = { base: "icosahedron", truncate: 15, seed: 8 };
    assert.equal(compile(draft).validation.ok, true);

    const { limits, state, result } = reshape(draft, { jitter: 8 });
    assert.ok(
      limits.wallMmMax > 0.01 && limits.wallMmMax < 0.1,
      `this test needs a wall ceiling between 0.01 and 0.1 mm; this shape's is now ${limits.wallMmMax}`,
    );
    assert.equal(state.wallMm, 1.4);
    assert.equal(result.validation.ok, false);
    assert.deepEqual(result.validation.errors.map((e) => e.key), ["wallMm"]);
    assert.match(result.validation.errors[0].message, /^Wall 1\.4 mm is too thick/);

    const fix = fixPatch(result.validation.errors[0], CONTROL_DEFS);
    assert.ok(fix.patch.wallMm > 0 && fix.patch.wallMm <= limits.wallMmMax, `offered ${fix?.patch.wallMm}`);
    assert.equal(compile({ ...state, ...fix.patch }).validation.ok, true);

    const back = reshape(state, { jitter: 0 });
    assert.equal(back.state.wallMm, 1.4);
    assert.equal(back.result.validation.ok, true);
  });

  it("Smooth on a truncated, subdivided tetrahedron: no wall fits, and the build refuses the Wall instead of throwing", async () => {
    // Through sides: they are cut from the smoothed skeleton's flat facets.
    // With other sides the print is laid out on the faces before Smooth
    // moved them and lies on the form, and a 1.4 mm wall fits.
    await loadCsg();
    const draft = { base: "tetrahedron", truncate: 40, subdiv: 1, soften: 50, openingAxis: "through" };
    assert.equal(compile(draft).validation.ok, true);

    // A ceiling of about 2e-7 mm. A wall clamped to fit under it throws
    // "degenerate triangle" from the mesh check.
    const { limits, state, result } = reshape(draft, { soften: 80 });
    assert.ok(limits.wallMmMax < 0.01, `this test needs a wall ceiling under 0.01 mm; this shape's is now ${limits.wallMmMax}`);
    assert.equal(state.wallMm, 1.4);
    assert.equal(result.validation.ok, false);
    assert.deepEqual(result.validation.errors.map((e) => e.key), ["wallMm"]);
    assert.match(result.validation.errors[0].message, /^Wall 1\.4 mm is too thick/);
  });
});

describe("defaultRestingFace max-area", () => {
  // Expected side count of the max-area face per base. On the two mixed
  // solids the larger family must win; uniform solids may rest on any face.
  const EXPECTED_SIDES = {
    tetrahedron: 3,
    cube: 4,
    octahedron: 3,
    dodecahedron: 5,
    icosahedron: 3,
    icosidodeca: 5,
    cuboctahedron: 4,
    truncatedicosa: 6,
    rhombicosidodeca: 5,
    rhombicdodeca: 4,
    rhombictriaconta: 4,
    rhombicenneaconta: 4,
    globe: 4,
    twistedglobe: 3, // merge-skip skeleton: antiprism bands + pole fans
    sphere: 3, // merge-skip skeleton: every face is a triangle
    random: 3, // merge-skip skeleton: every face is a triangle
  };

  for (const base of BASE_IDS) {
    it(`${base}: rests on a ${EXPECTED_SIDES[base]}-sided face`, () => {
      clearPipelineCache();
      const fit = BASES[base].parametric ? { borderMm: 1, filletMm: 1.5 } : {};
      const { skeleton, validation } = compile({ base, ...fit });
      assert.equal(validation.ok, true);
      const i = defaultRestingFace(skeleton);
      assert.ok(i >= 0 && i < skeleton.faces.length);
      assert.equal(skeleton.faces[i].length, EXPECTED_SIDES[base]);
    });
  }

  it("is deterministic across repeated compiles", () => {
    clearPipelineCache();
    const a = defaultRestingFace(compile({ base: "icosidodeca" }).skeleton);
    clearPipelineCache();
    const b = defaultRestingFace(compile({ base: "icosidodeca" }).skeleton);
    assert.equal(a, b);
  });
});

describe("project/hash round-trips across bases", () => {
  for (const base of BASE_IDS) {
    it(`${base} survives hash and project codec`, () => {
      clearPipelineCache();
      const fit = BASES[base].parametric ? { borderMm: 1, filletMm: 1.5 } : {};
      const { state, validation } = compile({ base, ...fit, faceIndex: 0 });
      assert.equal(validation.ok, true);
      const hash = encodeHash(state);
      const decoded = decodeHash(hash);
      assert.equal(decoded.ok, true);
      assert.equal(decoded.state.base, base);

      const text = serializeProjectV1({ name: base, state });
      const parsed = parseProject(text);
      assert.equal(parsed.ok, true);
      assert.equal(parsed.state.base, base);
      const again = compile(parsed.state);
      assert.equal(again.validation.ok, true);
    });
  }
});
