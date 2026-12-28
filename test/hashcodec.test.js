import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { encodeHash, decodeHash, withJob } from "../src/hashcodec.js";
import { normalizeState, statesEqual } from "../src/schema.js";
import { compile } from "../src/compile.js";
import { mergeJob, normalizeJob, serializeJob } from "../src/production/index.js";

describe("hashcodec", () => {
  it("round-trips canonical state", () => {
    const state = normalizeState({ wallMm: 2, faceIndex: 5 });
    const hash = encodeHash(state);
    assert.match(hash, /^v1\./);
    const decoded = decodeHash(hash);
    assert.equal(decoded.ok, true);
    assert.equal(statesEqual(decoded.state, state), true);
  });

  it("equal state → equal hash", () => {
    const a = normalizeState({ circumdiameterMm: 100 });
    const b = normalizeState({ circumdiameterMm: 100 });
    assert.equal(encodeHash(a), encodeHash(b));
  });

  it("accepts leading #", () => {
    const state = normalizeState({});
    const h = encodeHash(state);
    assert.equal(decodeHash("#" + h).ok, true);
  });

  it("stale faceIndex still compiles after hash round-trip", () => {
    const state = normalizeState({ faceIndex: 999 });
    const decoded = decodeHash(encodeHash(state));
    assert.equal(decoded.ok, true);
    const result = compile(decoded.state);
    assert.equal(result.validation.ok, true);
    assert.ok(result.validation.warnings.length >= 1);
  });

  describe("with a job", () => {
    const state = normalizeState({ base: "cube" });
    const cut = normalizeJob({ process: "cut", cut: { sheetMm: 2, clipPlace: "intersections", sprues: true }, fold: { join: "sew" } });

    it("comes back in the same process with the same settings", () => {
      for (const job of [cut, normalizeJob({ process: "fold", fold: { join: "flaps", rootFace: 3 } })]) {
        const decoded = decodeHash("#" + encodeHash(state, serializeJob(job)));
        assert.equal(statesEqual(decoded.state, state), true);
        const back = mergeJob(decoded.job, normalizeJob());
        assert.equal(back.process, job.process);
        assert.deepEqual(back[job.process], job[job.process]);
      }
    });

    it("leaves the reader's settings for other processes alone", () => {
      const { job } = decodeHash(encodeHash(state, serializeJob(cut)));
      assert.deepEqual(Object.keys(job), ["process", "cut"]);
      const own = normalizeJob({ fold: { join: "flaps" } });
      assert.equal(mergeJob(job, own).fold.join, "flaps");
    });

    it("is today's link in Print, and today's links have none", () => {
      const plain = encodeHash(state);
      assert.equal(encodeHash(state, serializeJob(normalizeJob())), plain);
      assert.equal(encodeHash(state, serializeJob({ ...cut, process: "print" })), plain, "whatever Cut was set to");
      assert.equal(plain.split(".").length, 2);
      assert.equal(decodeHash(plain).job, null);
    });

    it("changes on its own, and the shape's part stays", () => {
      const plain = encodeHash(state), hash = encodeHash(state, serializeJob(cut));
      assert.equal(withJob("#" + plain, serializeJob(cut)), hash);
      assert.equal(withJob(hash, null), plain);
      const thicker = normalizeJob({ ...cut, cut: { ...cut.cut, sheetMm: 5 } });
      assert.equal(withJob(hash, serializeJob(thicker)), encodeHash(state, serializeJob(thicker)));
    });

    it("still opens the shape when its job can't be read", () => {
      const hash = encodeHash(state, serializeJob(cut)), shape = encodeHash(state);
      for (const bad of [hash.slice(0, -40), `${shape}.!!!`, `${shape}.`, withJob(shape, { process: "x", x: 1 }).replace(/[^.]*$/, Buffer.from("[1]").toString("base64url"))]) {
        const decoded = decodeHash(bad);
        assert.equal(decoded.ok, true, bad);
        assert.equal(statesEqual(decoded.state, state), true);
        assert.equal(decoded.job, null);
      }
      // One that can be read and isn't valid falls back to defaults, as in a project.
      assert.equal(mergeJob(decodeHash(withJob(shape, { process: "laser", laser: {} })).job, normalizeJob()).process, "print");
    });
  });

  it("rejects garbage", () => {
    assert.equal(decodeHash("v1.!!!").ok, false);
    assert.equal(decodeHash("v9.abc").ok, false);
  });
});
