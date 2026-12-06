// Recovering from a failed build: limits survive the failure, and every
// error that names a value that fits can be applied in one click.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, limitsForState, checkedWallOffer } from "../src/compile.js";
import { adaptStateForBase } from "../src/adapt-base.js";
import { fixPatch } from "../src/controls.js";
import { CONTROL_DEFS } from "../src/schema.js";
import { runPipeline, clearPipelineCache } from "../src/pipeline.js";

describe("failed compiles keep the shape's limits", () => {
  it("a wall error still reports the wall ceiling", () => {
    const r = compile({ base: "cube", wallMm: 40 });
    assert.equal(r.validation.ok, false);
    assert.ok(r.limits.wallMmMax > 1 && r.limits.wallMmMax < 40);
  });

  it("a state whose skeleton cannot build has no limits, and does not throw", () => {
    assert.equal(limitsForState({ base: "nope" }), null);
    assert.equal(compile({ base: "nope" }).limits, null);
  });
});

describe("fixPatch", () => {
  it("rounds a range fix down to the control step", () => {
    const fix = fixPatch({ key: "wallMm", clampTo: 1.2345 }, CONTROL_DEFS);
    assert.deepEqual(fix.patch, { wallMm: 1.2 });
    assert.equal(fix.label, "1.2 mm");
  });

  it("converts through the control's UI units", () => {
    const fix = fixPatch({ key: "borderFraction", clampTo: 0.9 }, CONTROL_DEFS);
    assert.equal(fix.patch.borderFraction, 0.9);
    assert.match(fix.label, /^90/);
  });

  it("maps segment values to their option, booleans included", () => {
    assert.deepEqual(fixPatch({ key: "openings", clampTo: false }, CONTROL_DEFS),
      { patch: { openings: false }, label: "Closed" });
    assert.equal(fixPatch({ key: "wallMode", clampTo: "even" }, CONTROL_DEFS).label, "Even");
  });

  it("keeps a deliberate zero and covers the legacy mm border", () => {
    assert.deepEqual(fixPatch({ key: "spike", clampTo: 0 }, CONTROL_DEFS).patch, { spike: 0 });
    assert.deepEqual(fixPatch({ key: "borderMm", clampTo: 2.37 }, CONTROL_DEFS).patch, { borderMm: 2.3 });
  });

  it("offers nothing without a control or a value", () => {
    assert.equal(fixPatch({ key: "compile", clampTo: 1 }, CONTROL_DEFS), null);
    assert.equal(fixPatch({ key: "wallMm" }, CONTROL_DEFS), null);
  });

  for (const state of [
    { base: "cube", wallMm: 40 },
    { base: "cube", wallMm: 40, wallMode: "scaled" },
    { base: "globe", spike: 0.6 },
    { base: "cube", borderMm: 40 },
  ]) {
    it(`applying the fix builds: ${JSON.stringify(state)}`, () => {
      const r = compile(state);
      assert.equal(r.validation.ok, false);
      const fix = fixPatch(r.validation.errors[0], CONTROL_DEFS);
      assert.ok(fix, r.validation.errors[0].message);
      const fixed = compile({ ...state, ...fix.patch });
      assert.equal(fixed.validation.ok, true, fixed.validation.errors[0]?.message);
    });
  }
});

describe("Size edits adapt the wall", () => {
  it("shrinking the shape reduces a wall that no longer fits", () => {
    const state = { base: "cube", wallMm: 12 };
    assert.equal(compile(state).validation.ok, true);
    const small = { ...state, circumdiameterMm: 30 };
    assert.equal(compile(small).validation.ok, false);
    const { patch, warnings } = adaptStateForBase({
      currentState: small, nextBase: "cube", nextLimits: limitsForState(small),
    });
    assert.ok(patch.wallMm < 12 && warnings.length === 1);
    assert.equal(compile({ ...small, ...patch }).validation.ok, true);
  });
});

describe("a Wall offered under 0.1 mm is built before it is offered", () => {
  const refused = { stage: "solid", key: "wallMm", message: "Wall 1.4 mm is too thick", clampTo: 0.0483 };
  const state = { base: "cube", wallMm: 1.4 };

  it("builds the wall the fix would set, and withdraws the offer if the mesh fails", () => {
    const tried = [];
    const entry = checkedWallOffer(state, refused, (s) => { tried.push(s.wallMm); return true; });
    assert.deepEqual(tried, [fixPatch(refused, CONTROL_DEFS).patch.wallMm]);
    assert.equal(entry.clampTo, undefined);
    assert.equal(entry.message, refused.message);
    assert.equal(fixPatch(entry, CONTROL_DEFS), null);
  });

  it("keeps the offer if the mesh does not fail at that wall", () => {
    assert.equal(checkedWallOffer(state, refused, () => false), refused);
  });

  it("leaves other offers unchecked: 0.1 mm and more, under 0.01 mm, other settings", () => {
    const never = () => assert.fail("built an offer that is not checked");
    for (const entry of [
      { key: "wallMm", clampTo: 0.1 },
      { key: "wallMm", clampTo: 1.26 },
      { key: "wallMm", clampTo: 0.004 },
      { key: "wallMm" },
      { key: "borderMm", clampTo: 0.04 },
      { key: "wallMode", clampTo: "even" },
    ]) {
      assert.equal(checkedWallOffer(state, entry, never), entry);
    }
  });

  // Small faces can leave a border set in millimetres too wide as well as
  // the wall too thick, and the shell reports the wall first. The wall on
  // offer is then refused for the Border, by name and with its own fix,
  // which is no reason to withdraw it: each click is a step to a model.
  for (const walls of [{ wallMode: "scaled" }, { wallMode: "even" }]) {
    it(`keeps an offer that leads to another refusal by name: ${JSON.stringify(walls)}`, () => {
      const design = { base: "cube", circumdiameterMm: 0.1, wallMm: 1.4, borderMm: 1, ...walls };
      const first = compile(design);
      assert.deepEqual(first.validation.errors.map((e) => e.key), ["wallMm"]);
      const wallFix = fixPatch(first.validation.errors[0], CONTROL_DEFS);
      assert.ok(wallFix?.patch.wallMm > 0 && wallFix.patch.wallMm < 0.1, first.validation.errors[0].message);

      const second = compile({ ...design, ...wallFix.patch });
      assert.deepEqual(second.validation.errors.map((e) => e.key), ["borderMm"]);
      const borderFix = fixPatch(second.validation.errors[0], CONTROL_DEFS);
      assert.ok(borderFix, second.validation.errors[0].message);

      const third = compile({ ...design, ...wallFix.patch, ...borderFix.patch });
      assert.equal(third.validation.ok, true, third.validation.errors[0]?.message);
    });
  }

  // The trial is of a wall nobody asked for yet, so its shell is not kept.
  // Kept, it would push the last two models out of the cache, and applying
  // the offer would be a cache hit: a few milliseconds measured for a shape
  // that takes a build's time, and the next edit run as if it were light.
  it("the trial leaves the two cached models as they are", () => {
    clearPipelineCache();
    const tiny = { base: "cube", circumdiameterMm: 0.1, wallMm: 1.4 };
    const cube = compile({ base: "cube" });
    const tetra = compile({ base: "tetrahedron" });
    for (const wallMode of ["even", "scaled"]) {
      const r = compile({ ...tiny, wallMode });
      assert.ok(fixPatch(r.validation.errors[0], CONTROL_DEFS), "this test needs a trial that builds");
    }
    assert.equal(compile({ base: "cube" }).mesh, cube.mesh);
    assert.equal(compile({ base: "tetrahedron" }).mesh, tetra.mesh);
  });

  it("a pipeline run that is not stored leaves nothing behind, and uses what is stored", () => {
    const { state } = compile({ base: "cube" });
    clearPipelineCache();
    const trial = runPipeline(state, { store: false });
    const built = runPipeline(state);
    assert.notEqual(built.solid, trial.solid);
    assert.equal(runPipeline(state).solid, built.solid);
    assert.equal(runPipeline(state, { store: false }).solid, built.solid);
  });

  // An icosahedron with Truncate 15 and Jitter 8 leaves room for a wall of
  // hundredths of a millimetre on about a quarter of its seeds. At such a
  // wall the first of these builds, and the other two fail in the mesh as
  // this is written, which later fixes to rounding may change. Whichever
  // it is, a wall on offer has to build.
  for (const shape of [
    { seed: 8 },
    { seed: 35, roundingMm: 3 },
    { seed: 3333, roundingMm: 5, soften: 80, borderFraction: 0.2, edgeDiv: 4 },
  ]) {
    it(`a wall offered for a real shape builds: ${JSON.stringify(shape)}`, () => {
      const design = { base: "icosahedron", truncate: 15, jitter: 8, ...shape };
      const ceiling = limitsForState(design).wallMmMax;
      assert.ok(ceiling > 0.01 && ceiling < 0.1, `this test needs a wall ceiling between 0.01 and 0.1 mm; this shape's is now ${ceiling}`);
      const r = compile(design);
      assert.equal(r.validation.ok, false);
      assert.deepEqual(r.validation.errors.map((e) => e.key), ["wallMm"]);
      const fix = fixPatch(r.validation.errors[0], CONTROL_DEFS);
      if (!fix) return;
      const fixed = compile({ ...design, ...fix.patch });
      assert.equal(fixed.validation.ok, true, fixed.validation.errors[0]?.message);
    });
  }
});
