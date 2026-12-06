/**
 * Interactive-performance policy — threshold and compile-time prediction.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { HEAVY_COMPILE_MS, createBadgeQueue, measuredCompileMs, predictedCompileMs, runsBehindBadge } from "../src/perf.js";

describe("predictedCompileMs", () => {
  it("passes the last measurement through when subdiv is unchanged", () => {
    assert.equal(predictedCompileMs(80, { subdiv: 0 }, { subdiv: 0 }), 80);
    assert.equal(predictedCompileMs(80, { subdiv: 2 }, { subdiv: 2 }), 80);
  });

  it("quadruples per added subdivision level", () => {
    assert.equal(predictedCompileMs(50, { subdiv: 0 }, { subdiv: 1 }), 200);
    assert.equal(predictedCompileMs(50, { subdiv: 0 }, { subdiv: 2 }), 800);
  });

  it("shrinks when subdivision decreases, so heavy mode releases promptly", () => {
    assert.equal(predictedCompileMs(400, { subdiv: 2 }, { subdiv: 0 }), 25);
  });

  it("predicts heavy for the first subdiv-2 click from a fast state", () => {
    // A typical light compile (~15 ms) must predict past the threshold when
    // two levels land at once — the case with no prior heavy measurement.
    assert.ok(predictedCompileMs(15, { subdiv: 0 }, { subdiv: 2 }) > HEAVY_COMPILE_MS);
  });

  it("per-face floor catches overhead-dominated fast measurements", () => {
    // Clean dodecahedron: ~5 ms measured, 12 faces. 5×16 = 80 would slip
    // under the threshold; the projected 192-face floor must not.
    const est = predictedCompileMs(5, { subdiv: 0 }, { subdiv: 2 }, 12);
    assert.ok(est > HEAVY_COMPILE_MS, `est ${est}`);
    // A tiny solid stays light: tetrahedron 4 faces → 64 projected.
    const tetra = predictedCompileMs(5, { subdiv: 0 }, { subdiv: 2 }, 4);
    assert.ok(tetra < HEAVY_COMPILE_MS, `est ${tetra}`);
  });

  it("handles missing states and zero history", () => {
    assert.equal(predictedCompileMs(0, null, { subdiv: 2 }), 0);
    assert.equal(predictedCompileMs(60, undefined, undefined), 60);
  });

  it("quadruples when spike turns on (n-gons become n triangles)", () => {
    assert.equal(predictedCompileMs(50, { spike: 0 }, { spike: 1.7 }), 200);
    assert.equal(predictedCompileMs(400, { spike: 1.7 }, { spike: 0 }), 100);
  });

  it("changing spike height is topology-neutral", () => {
    assert.equal(predictedCompileMs(80, { spike: 1.2 }, { spike: 2.4 }), 80);
  });

  it("composes spike and subdiv scales", () => {
    assert.equal(
      predictedCompileMs(50, { subdiv: 0, spike: 0 }, { subdiv: 1, spike: 1.7 }),
      800,
    );
  });
});

describe("measuredCompileMs", () => {
  it("a build sets the measurement, up or down", () => {
    assert.equal(measuredCompileMs(240, true, 20), 240);
    assert.equal(measuredCompileMs(20, true, 240), 20);
    assert.equal(measuredCompileMs(35, true, 0), 35);
  });

  it("a quick refusal does not lower it, so it cannot clear heavy mode", () => {
    assert.equal(measuredCompileMs(8, false, 240), 240);
    assert.equal(measuredCompileMs(8, false, 0), 8);
  });

  it("a slow refusal raises it, so the next edits wait as after a slow build", () => {
    // A refused Wall with an offer under 0.1 mm runs a trial build.
    const after = measuredCompileMs(296, false, 12);
    assert.equal(after, 296);
    assert.ok(after > HEAVY_COMPILE_MS);
    // First compile of a session, nothing measured yet.
    assert.ok(measuredCompileMs(180, false, 0) > HEAVY_COMPILE_MS);
  });
});

describe("runsBehindBadge", () => {
  it("a predicted heavy edit waits, whatever the draft", () => {
    assert.equal(runsBehindBadge(HEAVY_COMPILE_MS + 1, 20, true), true);
    assert.equal(runsBehindBadge(HEAVY_COMPILE_MS + 1, 20, false), true);
  });

  it("a light edit of a draft that builds runs at once, so backing off Subdivide releases promptly", () => {
    const est = predictedCompileMs(400, { subdiv: 2 }, { subdiv: 0 });
    assert.equal(runsBehindBadge(est, 400, true), false);
    assert.equal(runsBehindBadge(HEAVY_COMPILE_MS, 20, true), false);
  });

  it("a refused draft with a heavy measurement waits, even where the prediction scales it down", () => {
    // The model on screen is at Subdivide Twice; the draft, at None, took
    // 296 ms to refuse. Scaled between the two that reads as 18.5 ms.
    const est = predictedCompileMs(296, { subdiv: 2 }, { subdiv: 0 });
    assert.ok(est < HEAVY_COMPILE_MS, `est ${est}`);
    assert.equal(runsBehindBadge(est, 296, false), true);
  });

  it("a refused draft with a light measurement runs at once", () => {
    assert.equal(runsBehindBadge(12, 12, false), false);
    assert.equal(runsBehindBadge(0, 0, false), false);
  });
});

describe("createBadgeQueue", () => {
  /** A queue on hand-driven frames and timers. */
  function harness() {
    const busy = [];
    const frames = [];
    const timers = [];
    const queue = createBadgeQueue({
      setBusy: (on) => busy.push(on),
      requestFrame: (fn) => frames.push(fn),
      setTimer: (fn, ms) => timers.push({ fn, ms }),
    });
    const runTimers = () => {
      while (timers.length) timers.shift().fn();
    };
    /** The frame comes, then every timer, as in a visible tab. */
    const paint = () => {
      for (const fn of frames.splice(0)) fn();
      runTimers();
    };
    return { queue, busy, paint, runTimers };
  }

  it("shows the badge before the work, runs the edits in order, then clears it", () => {
    const { queue, busy, paint } = harness();
    const ran = [];
    queue.defer(() => ran.push(`a, busy ${busy.at(-1)}`));
    queue.defer(() => ran.push("b"));
    assert.deepEqual(busy, [true]);
    assert.deepEqual(ran, []);
    paint();
    assert.deepEqual(ran, ["a, busy true", "b"]);
    assert.deepEqual(busy, [true, false]);
  });

  it("runs without a frame, on the backstop timer of a hidden tab", () => {
    const { queue, busy, runTimers } = harness();
    const ran = [];
    queue.defer(() => ran.push("a"));
    runTimers();
    assert.deepEqual(ran, ["a"]);
    assert.deepEqual(busy, [true, false]);
  });

  it("drop leaves nothing to land on a replaced design, and the badge still clears", () => {
    const { queue, busy, paint } = harness();
    const ran = [];
    queue.defer(() => ran.push("edit of the old design"));
    queue.drop();
    paint();
    assert.deepEqual(ran, []);
    assert.deepEqual(busy, [true, false]);
  });

  it("an edit made after a drop runs, with the batch that was waiting", () => {
    const { queue, busy, paint } = harness();
    const ran = [];
    queue.defer(() => ran.push("old"));
    queue.drop();
    queue.defer(() => ran.push("new"));
    paint();
    assert.deepEqual(ran, ["new"]);
    assert.deepEqual(busy, [true, false]);
    // And the queue starts over afterwards.
    queue.defer(() => ran.push("later"));
    paint();
    assert.deepEqual(ran, ["new", "later"]);
    assert.deepEqual(busy, [true, false, true, false]);
  });

  it("drop with nothing waiting does nothing", () => {
    const { queue, busy } = harness();
    queue.drop();
    assert.deepEqual(busy, []);
  });

  it("clears the badge when an edit throws", () => {
    const { queue, busy, paint } = harness();
    queue.defer(() => { throw new Error("mesh"); });
    assert.throws(paint, /mesh/);
    assert.deepEqual(busy, [true, false]);
  });
});
