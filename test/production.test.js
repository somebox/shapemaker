import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { compile, compileShape, compileShapeView } from "../src/compile.js";
import { followFace } from "../src/orient.js";
import { DEFAULT_STATE, PRINT_KEYS } from "../src/schema.js";
import { parseProject, serializeProjectV1 } from "../src/project-format.js";
import { boardSvg } from "../src/sheet/index.js";
import { area, pointInPoly } from "../src/sheet/geom2.js";
import {
  JOB_DEFS, PROCESSES, normalizeJob, serializeJob, settingApplies, produce, finishProduction, runJob,
  listArtifacts, pinnedArtifacts, sheetViews, summarize, headline, exportNotes, designStem, sheetOptions, assemblyOf, validSetting, settingNote, mergeJob,
} from "../src/production/index.js";
import { restoreSessionFromPopstate, sessionHistoryPayload } from "../src/session.js";
import { boundingSphere } from "../scripts/lib/render3d.mjs";
import { sheetPictures } from "../scripts/lib/sheet-pictures.mjs";
import { clipPlates, bedWarning } from "../src/sheet/printclips.js";
import { loadCsg } from "../src/solid/csg.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const closed = { openings: false };
const dodeca = { base: "dodecahedron", circumdiameterMm: 160, ...closed };

describe("compileShape", () => {
  const states = [
    {},
    { base: "cube", circumdiameterMm: 80 },
    { base: "icosahedron", subdiv: 1, soften: 1 },
    { base: "octahedron", spike: 1.2 },
    { base: "globe", jitter: 3 },
    { base: "random", seed: 7, dual: true },
  ];

  it("builds the skeleton compile() builds", () => {
    for (const s of states) {
      const a = compile(s), b = compileShape(s);
      assert.deepEqual(b.skeleton.positions, a.skeleton.positions);
      assert.deepEqual(b.skeleton.faces, a.skeleton.faces);
      assert.equal(b.state.faceIndex, a.state.faceIndex);
    }
  });

  it("ignores what only the printed shell reads", () => {
    const shell = { wallMm: 0, roundingMm: 500, depth: "nonsense", edgeDiv: 0, openingAxis: "through" };
    assert.deepEqual(Object.keys(shell).filter((k) => !PRINT_KEYS.includes(k)), []);
    assert.equal(compile({ ...dodeca, ...shell }).validation.ok, false);
    const r = compileShape({ ...dodeca, ...shell });
    assert.equal(r.validation.ok, true);
    assert.equal(r.skeleton.faces.length, 12);
  });

  it("reports bad shapes as validation, not a throw", () => {
    const r = compileShape({ base: "nothing" });
    assert.equal(r.validation.ok, false);
    assert.equal(r.skeleton, null);
    assert.ok(compileShape({ base: "cube", circumdiameterMm: -1 }).validation.errors.length);
  });
});

describe("compileShapeView", () => {
  it("shows the shape alone: one triangle fan per face, each tagged with its face", () => {
    const r = compileShapeView(dodeca);
    assert.equal(r.validation.ok, true);
    assert.equal(r.metrics, null);
    assert.equal(r.mesh.faceId.length, 12 * 3);
    assert.equal(r.mesh.indices.length, r.mesh.faceId.length * 3);
    assert.deepEqual([...new Set(r.mesh.faceId)].sort((a, b) => a - b), [...Array(12).keys()]);
    assert.deepEqual(r.orientation, compile(dodeca).orientation);
    assert.ok(r.limits);
  });

  it("measures what the shell would, within the wall", () => {
    const a = compile(dodeca).metrics.extentsMm, b = compileShapeView(dodeca).extentsMm;
    for (let i = 0; i < 3; i++) assert.ok(Math.abs(a[i] - b[i]) < 10, `${a} vs ${b}`);
  });

  it("measures its edges as compile() does", () => {
    assert.deepEqual(compileShapeView(dodeca).edgeMm, compile(dodeca).metrics.edgeMm);
  });

  it("is no printed shell: Print won't make files from it", () => {
    const r = produce(compileShapeView(dodeca), { process: "print" });
    assert.equal(r.ok, false);
  });

    it("builds where only the printed shell fails, and fails where the shape does", () => {
    assert.equal(compileShapeView({ ...dodeca, wallMm: 0 }).validation.ok, true);
    const bad = compileShapeView({ base: "nothing" });
    assert.equal(bad.validation.ok, false);
    assert.equal(bad.mesh, null);
  });
});

describe("followFace", () => {
  it("keeps the index when the shape is rebuilt unchanged", () => {
    const a = compileShape(dodeca).skeleton, b = compileShape({ ...dodeca, openings: true }).skeleton;
    for (let i = 0; i < a.faces.length; i++) assert.equal(followFace(a, i, b), i);
  });

  it("keeps faces through a resize, coplanar pieces included", () => {
    const shape = { base: "cube", subdiv: 2, subdivStyle: "grid", ...closed };
    const a = compileShape({ ...shape, circumdiameterMm: 80 }).skeleton, b = compileShape({ ...shape, circumdiameterMm: 160 }).skeleton;
    assert.ok(a.faces.length > 6);
    for (let i = 0; i < a.faces.length; i++) assert.equal(followFace(a, i, b), i);
  });

    it("finds the face pointing the same way after a renumbering", () => {
    const a = compileShape(dodeca).skeleton;
    const order = [...a.faces.keys()].reverse();
    const b = { ...a, faces: order.map((k) => a.faces[k]) };
    for (let i = 0; i < a.faces.length; i++) assert.equal(order[followFace(a, i, b)], i);
  });
});

describe("history keeps the job", () => {
  it("carries the job in hand and its saved baseline through Undo", () => {
    const job = { process: "fold", fold: { join: "flaps" } }, cleanJob = { process: "cut" };
    const payload = sessionHistoryPayload({ projectName: "a", cleanName: "a", cleanState: {}, depth: 1, production: null, job, cleanJob });
    const r = restoreSessionFromPopstate({ decoded: { ok: true, state: {} }, historyState: payload });
    assert.deepEqual(r.job, job);
    assert.deepEqual(r.cleanJob, cleanJob);
  });

  it("falls back to the opened production for entries from before", () => {
    const production = { process: "cut" };
    const r = restoreSessionFromPopstate({ decoded: { ok: true, state: {} }, historyState: { shapemaker: true, projectName: "a", cleanName: "a", cleanState: {}, depth: 0, production } });
    assert.deepEqual(r.job, production);
    assert.equal(r.cleanJob, undefined);
    assert.equal(r.openId, undefined);
  });

  it("keeps a null job and baseline: Print with defaults, not a missing one", () => {
    const payload = sessionHistoryPayload({ projectName: "a", cleanName: "a", cleanState: {}, depth: 1, production: { process: "cut" }, job: null, cleanJob: null, openId: 7 });
    const r = restoreSessionFromPopstate({ decoded: { ok: true, state: {} }, historyState: payload });
    assert.equal(r.job, null);
    assert.equal(r.cleanJob, null);
    assert.equal(r.openId, 7);
  });
});

describe("Fold's net centre", () => {
  it("defaults to the resting face, and a pick of its own wins", () => {
    const state = compileShape(dodeca).state;
    const at = (rootFace) => sheetOptions(normalizeJob({ process: "fold", fold: { rootFace } }), state).rootFace;
    assert.equal(at(undefined), state.faceIndex);
    assert.equal(at(-1), state.faceIndex);
    assert.equal(at(5), 5);
    assert.equal(normalizeJob({ fold: { rootFace: 2.5 } }).fold.rootFace, -1);
  });

  it("refuses a centre the shape doesn't have", () => {
    const shape = compileShape(dodeca);
    const r = produce(shape, { process: "fold", fold: { rootFace: 12 } });
    assert.equal(r.ok, false);
    assert.match(r.error, /face 12.*0–11/);
    assert.equal(produce(shape, { process: "fold", fold: { rootFace: 11 } }).ok, true);
  });

    it("is kept in a saved job only when picked", () => {
    assert.equal(serializeJob({ process: "cut" }).fold, undefined);
    assert.deepEqual(serializeJob({ process: "cut", fold: { rootFace: 3 } }).fold, { rootFace: 3 });
  });
});

describe("jobs", () => {
  it("every default is a value its own definition accepts", () => {
    for (const p of PROCESSES) for (const def of JOB_DEFS[p]) assert.ok(validSetting(def, def.default), `${p}.${def.key}`);
  });

  it("fills in anything missing or invalid", () => {
    const job = normalizeJob({
      process: "cut",
      cut: { sheetMm: 99, join: "staples", clipsPerEdge: 2, board: "nope", boardSize: { w: 1, h: 2 } },
      fold: "garbage",
    });
    assert.equal(job.process, "cut");
    assert.equal(job.cut.sheetMm, 3);
    assert.equal(job.cut.join, "clips");
    assert.equal(job.cut.clipsPerEdge, 2);
    assert.equal(job.cut.board, "falcon-a1");
    assert.deepEqual(job.cut.boardSize, { w: 300, h: 200 });
    assert.equal(job.fold.join, "tape");
    assert.equal(normalizeJob(undefined).process, "print");
    assert.equal(normalizeJob({ process: "laser" }).process, "print");
    assert.equal(normalizeJob({ cut: { board: "constructor" } }).cut.board, "falcon-a1");
  });

  it("writes its own process in full and the others' differences, and reads back the same", () => {
    assert.deepEqual(serializeJob(normalizeJob({ process: "print" })), { process: "print" });
    const job = normalizeJob({ process: "fold", cut: { sheetMm: 4 }, fold: { join: "sew", seamMm: 8, board: "custom", boardSize: { w: 500, h: 300 } } });
    const saved = serializeJob(job);
    assert.deepEqual(saved.cut, { sheetMm: 4 });
    assert.deepEqual(Object.keys(saved.fold).sort(), JOB_DEFS.fold.map((d) => d.key).sort());
    assert.equal(saved.fold.seamMm, 8);
    assert.deepEqual(normalizeJob(saved), job);
  });

  it("keeps a saved design's settings when a default later changes", () => {
    const saved = serializeJob(normalizeJob({ process: "cut", cut: { sheetMm: 3 } }));
    assert.equal(saved.cut.clipPlace, "middle");
  });

  it("reads the corner clips of 0.17: printed ones join, laser ones stay laser", () => {
    const old = (cut) => normalizeJob({ process: "cut", cut: { clipPlace: "corners", weld: false, clipsPerEdge: 1, ...cut } }).cut;
    const printed = old({ clipsBy: "print" }), laser = old({ clipsBy: "cut" });
    assert.equal(printed.clipPlace, "intersections");
    assert.equal("weld" in printed, false);
    assert.deepEqual([laser.clipPlace, laser.clipsBy, laser.clipsPerEdge], ["middle", "cut", 2]);
  });

  it("lays a project's job over the settings in use, reading old ones on their own terms", () => {
    const own = normalizeJob({ process: "print", cut: { clipsBy: "print", kerfMm: 0.2 }, fold: { rootFace: 4, foldStyle: "mark" } });
    // Fold's file leaves out Cut's defaults: with no Made by, its corner clips were laser-cut.
    const { process, cut, fold } = mergeJob({ process: "fold", fold: { join: "tape" }, cut: { clipPlace: "corners" } }, own);
    assert.deepEqual([process, cut.clipPlace, cut.clipsPerEdge, cut.kerfMm], ["fold", "middle", 2, 0.2]);
    assert.deepEqual([fold.rootFace, fold.foldStyle], [-1, "score"], "its own process comes from the file alone");
    assert.equal(mergeJob({ process: "fold", cut: { clipPlace: "corners", clipsBy: "print" } }, normalizeJob({})).cut.clipPlace, "intersections");
    const none = mergeJob(null, own);
    assert.deepEqual([none.process, none.cut, none.fold.rootFace], ["print", own.cut, -1]);
  });

  it("gives every setting with a panel row a group, and hides rows that don't apply", () => {
    const of = (p, key) => JOB_DEFS[p].find((d) => d.key === key);
    assert.equal(settingApplies(of("fold", "seamMm"), { join: "tape" }), false);
    assert.equal(settingApplies(of("fold", "seamMm"), { join: "sew" }), true);
    assert.equal(settingApplies(of("fold", "foldStyle"), { join: "sew" }), false);
    assert.equal(settingApplies(of("cut", "clipSize"), { join: "ties" }), false);
    // Connectors are always printed, one tab for each panel.
    const at = (clipPlace) => ({ join: "clips", clipsBy: "cut", clipPlace });
    for (const [key, middle, intersections] of [["clipsPerEdge", true, false], ["clipsBy", true, false], ["clipWidthMm", false, true], ["printBed", false, true]]) {
      assert.equal(settingApplies(of("cut", key), at("middle")), middle, key);
      assert.equal(settingApplies(of("cut", key), at("intersections")), intersections, key);
    }
  });

  it("offers Fit in the fit strip's own numbers", () => {
    const fit = JOB_DEFS.cut.find((d) => d.key === "clearanceMm");
    assert.deepEqual(fit.options.map(([v]) => v), [-0.2, -0.1, 0, 0.1, 0.2]);
  });

  it("passes every setting of a process through to the engine", () => {
    const shape = compileShape(dodeca);
    for (const process of ["cut", "fold"]) {
      const opts = sheetOptions(normalizeJob({ process }), shape.state);
      for (const def of JOB_DEFS[process]) assert.ok(def.key in opts, def.key);
    }
  });

  it("travels in a project file without touching the shape", () => {
    const production = serializeJob(normalizeJob({ process: "cut", cut: { join: "ties" } }));
    const parsed = parseProject(serializeProjectV1({ name: "x", state: { ...DEFAULT_STATE }, production }));
    assert.equal(parsed.ok, true);
    assert.deepEqual(parsed.project.production, production);
    const plain = parseProject(serializeProjectV1({ name: "x", state: { ...DEFAULT_STATE } }));
    assert.equal(plain.project.production, undefined);
    assert.deepEqual(parsed.state, plain.state);
  });

  it("survives Undo: each history entry remembers its project's job", () => {
    const production = { process: "cut" };
    const historyState = sessionHistoryPayload({ projectName: "A", cleanName: "A", cleanState: {}, depth: 1, production });
    const restored = restoreSessionFromPopstate({ decoded: { ok: true, state: {} }, historyState });
    assert.deepEqual(restored.production, production);
    const older = sessionHistoryPayload({ projectName: "B", cleanName: "B", cleanState: {}, depth: 0 });
    assert.equal(restoreSessionFromPopstate({ decoded: { ok: true, state: {} }, historyState: older }).production, null);
  });
});

describe("saved settings", () => {
  it("fall back from a board or bed that isn't a name, rather than throw", () => {
    const job = normalizeJob({ cut: { board: { toString: null }, printBed: { toString: null } } });
    assert.equal(job.cut.board, normalizeJob({}).cut.board);
    assert.equal(job.cut.printBed, normalizeJob({}).cut.printBed);
  });
});

describe("produce", () => {
  it("plans cut and fold from the shape alone", () => {
    const shape = compileShape(dodeca);
    const cut = produce(shape, { process: "cut" }), fold = produce(shape, { process: "fold", fold: { join: "sew" } });
    assert.equal(cut.ok && fold.ok, true);
    assert.equal(cut.sheet.stats.panels, 12);
    assert.equal(fold.sheet.stats.seams + fold.sheet.stats.darts + fold.sheet.stats.folds, 30);
    const faired = produce(
      compileShape({ base: "octahedron", spike: Math.sqrt(3), subdiv: 1, soften: 50, circumdiameterMm: 180, openings: false }),
      { process: "fold" },
    );
    assert.equal(faired.ok, true);
    assert.equal(faired.sheet.stats.panels, 96);
  });

  it("never throws: no skeleton, or print without a shell, come back as errors", () => {
    assert.equal(produce({ skeleton: null, state: {} }, { process: "cut" }).ok, false);
    assert.equal(produce({}, { process: "cut" }).ok, false);
    assert.match(produce(compileShape(dodeca), { process: "print" }).error, /shell/);
  });

  it("says so when a border in mm can't apply to sheet openings", () => {
    const prod = produce(compileShape({ base: "dodecahedron", circumdiameterMm: 200, borderMm: 12 }), { process: "fold" });
    assert.match(prod.warnings[0], /millimetres/);
    assert.equal(prod.problems[0].key, "borderMm");
  });

  it("keys each warning to what it's about", () => {
    const prod = produce(compileShape(dodeca), { process: "cut", cut: { board: "custom", boardSize: { w: 50, h: 50 } } });
    const oversize = prod.problems.find((p) => /larger than the board/.test(p.message));
    assert.equal(oversize.key, "sheet");
    assert.deepEqual(prod.warnings, prod.problems.map((p) => p.message));
  });

  it("passes on the shape's own warnings, but not the shell's", () => {
    const prod = produce(compileShape({ ...dodeca, faceIndex: 99 }), { process: "fold" });
    assert.match(prod.warnings[0], /Resting face 99/);
    const thin = compile({ base: "icosahedron", subdiv: 2, circumdiameterMm: 40 });
    assert.ok(thin.validation.warnings.length);
    assert.equal(produce(thin, { process: "fold" }).warnings.some((w) => /print|Border/i.test(w) && thin.validation.warnings.some((x) => x.message === w)), false);
  });

  it("marks sewn stock instead of scoring it", () => {
    const prod = produce(compileShape(dodeca), { process: "fold", fold: { join: "sew", foldStyle: "score" } });
    const layers = new Set(prod.sheet.parts.flatMap((p) => p.paths.map((x) => x.layer)));
    assert.equal(layers.has("valley") || layers.has("mountain"), false);
  });

  it("offers the Border that opens closed faces, and runJob can take it", async () => {
    const state = { base: "icosidodeca", circumdiameterMm: 200 };
    const plain = produce(compileShape(state), { process: "cut" });
    assert.equal(plain.fixes.length, 1);
    assert.ok(plain.sheet.stats.filledPanels > 0);
    const fixed = await runJob(state, { process: "cut" }, { applyFixes: true });
    assert.equal(fixed.sheet.stats.filledPanels, 0);
    assert.equal(fixed.fixes.length, 0);
  });

  it("closes faces whose whip-stitch holes would fall in their openings", async () => {
    const state = { base: "cube", circumdiameterMm: 100, borderFraction: 0.05, filletMm: 0 };
    const job = { process: "fold", fold: { join: "sew", board: "custom", boardSize: { w: 68, h: 68 }, marginMm: 5 } };
    const prod = produce(compileShape(state), job);
    assert.equal(prod.sheet.stats.whipStitched, 12);
    assert.equal(prod.sheet.filledFaces.length, 6);
    assert.match(prod.warnings[0], /6 faces stay closed/);
    assert.equal(prod.fixes.length, 1);
    const openings = (p) => p.sheet.parts.flatMap((part) => part.paths).filter((x) => x.layer === "cut" && x.closed && x.pts.length !== 16);
    assert.equal(openings(prod).length, 0);
    const fixed = await runJob(state, job, { applyFixes: true });
    assert.deepEqual(fixed.sheet.filledFaces, []);
    assert.equal(openings(fixed).length, 6);
    assert.deepEqual(fixed.fixes, []);
  });

  it("offers no fix when no Border can open the faces", () => {
    const prod = produce(compileShape({}), { process: "cut" });
    assert.ok(prod.sheet.stats.filledPanels > 0);
    assert.deepEqual(prod.fixes, []);
  });

  it("says so when connectors can't be made, and offers no file for them", async (t) => {
    t.mock.method(console, "error", () => {});
    const shape = compileShape({ base: "octahedron", spike: 1, circumdiameterMm: 200, ...closed });
    const good = produce(shape, { process: "cut", cut: { clipPlace: "intersections" } });
    const prod = { ...good, sheet: { ...good.sheet, connectorKinds: good.sheet.connectorKinds.map((k) => ({ ...k, solids: [k.solids[0], k.solids[0].map((tri) => tri.map(([x, y, z]) => [x + 500, y, z]))] })) } };
    const done = await finishProduction(prod);
    assert.ok(done.connectors.error);
    assert.match(done.warnings.at(-1), /^The connectors couldn't be made/);
    assert.match(summarize(done)[1], /connectors not made$/);
    assert.equal(listArtifacts(done).some((f) => f.name.endsWith("_connectors.stl")), false);
  });

  it("says when a printed part is too big for the bed", async () => {
    const clip = { name: "clip A", paths: [{ layer: "cut", closed: true, pts: [[0, 0], [300, 0], [300, 10], [0, 10]] }] };
    const plates = clipPlates([clip], { w: 100, h: 100 });
    assert.equal(plates[0].oversize, true);
    assert.match(bedWarning(plates), /1 printed part is larger than the print bed/);
    assert.equal(bedWarning(clipPlates([clip], { w: 400, h: 100 })), null);
  });

  it("makes connectors solid as a later step, on a new production", async () => {
    const shape = compileShape({ base: "octahedron", spike: 1, circumdiameterMm: 200, ...closed });
    assert.equal(produce(shape, { process: "cut", cut: { clipsBy: "print" } }).connectors, null);
    const prod = produce(shape, { process: "cut", cut: { clipPlace: "intersections" } });
    assert.equal(prod.connectors.pending, true);
    assert.match(summarize(prod)[1], /making connectors/);
    assert.match(headline(prod), /14 connectors/);
    assert.equal(listArtifacts(prod).some((f) => f.name.endsWith("_connectors.stl")), false);
    const done = await finishProduction(prod);
    assert.notEqual(done, prod);
    assert.equal(prod.connectors.pending, true);
    assert.equal(done.connectors.error, undefined);
    assert.ok(sheetViews(done).some((v) => v.id === "connectors"));
    const file = listArtifacts(done).find((f) => f.name.endsWith("_connectors.stl"));
    assert.match(file.detail, /^14 connectors \(A, B\), base down, no supports/);
    assert.equal(assemblyOf(done).solids.filter((s) => s.vertex != null).length, 14);
    assert.equal(await finishProduction(done), done);
  });

  it("joins a plate's parts with sprues, once they've been made", async () => {
    const shape = compileShape(dodeca), cut = { clipsBy: "print", gripMm: 0.35 };
    const plate = (prod) => listArtifacts(prod).find((f) => f.id === "clipsA");
    const plain = produce(shape, { process: "cut", cut });
    assert.equal(plain.connectors, null);
    assert.equal(settingNote(plain, "sprues"), "", "off unless asked for");
    const prod = produce(shape, { process: "cut", cut: { ...cut, sprues: true } });
    assert.equal(prod.connectors.pending, true);
    assert.equal(plate(prod), undefined, "its file waits");
    assert.match(settingNote(prod, "sprues"), /^\d+ runners\.$/);
    assert.match(summarize(prod)[1], /making sprues…$/, "there are no connectors here");
    const done = await finishProduction(prod);
    assert.equal(done.connectors.error, undefined);
    assert.match(plate(done).detail, /^30 clips A, flat, .* on a sprue/);
    assert.ok(plate(done).bytes().byteLength > plate(plain).bytes().byteLength);
    const view = sheetViews(done).find((v) => v.id === "clipsA");
    assert.equal(view.items.length, 31);
    assert.equal(view.items.at(-1).part.kind, "sprue");
    assert.match(headline(done), /30 printed clips/, "a sprue is no part to count");
    assert.ok(exportNotes(done).some((n) => /sprues/.test(n)));
    assert.equal(exportNotes(plain).some((n) => /sprues/.test(n)), false);
  });

  it("says so when sprues can't be made, and offers no file for their plates", async (t) => {
    t.mock.method(console, "error", () => {});
    const prod = produce(compileShape(dodeca), { process: "cut", cut: { clipsBy: "print", sprues: true } });
    // One triangle is no solid.
    prod.sheet.plates[0].sprue.solids.push([[[0, 0, 0], [1, 0, 0], [0, 1, 0]]]);
    const done = await finishProduction(prod);
    assert.match(done.warnings.at(-1), /^The sprues couldn't be made/);
    assert.match(summarize(done)[1], /sprues not made$/);
    assert.equal(listArtifacts(done).some((f) => f.name.endsWith(".stl")), false);
  });

  it("says what sanding the edges comes to, before and after it's chosen", () => {
    const shape = compileShape({ base: "rhombictriaconta", circumdiameterMm: 135, ...closed });
    const at = (cut) => produce(shape, { process: "cut", cut: { sheetMm: 2, ...cut } });
    assert.equal(settingNote(at({}), "edges"), "Seams open 1.2 mm on the outside. Sanded 18° from square, they close.");
    const sanded = at({ edges: "sanded" });
    assert.match(settingNote(sanded, "edges"), /^Sand 18° from square\. Panels are 0\.6 mm larger on each side/);
    assert.ok(summarize(sanded).some((line) => /^sand +18° from square/.test(line)));
    assert.equal(summarize(at({})).some((line) => /^sand/.test(line)), false);
    assert.ok(exportNotes(sanded).some((n) => /^Sand the panels' edges 18°/.test(n)));
    assert.ok(!exportNotes(sanded).some((n) => /in a box/.test(n)), "one angle, so none are engraved");
    assert.equal(settingNote(at({}), "sheetMm"), "");
    assert.equal(settingNote(produce(shape, { process: "fold" }), "edges"), "");
    const many = produce(compileShape({ base: "icosidodeca", dual: true, truncate: 25, circumdiameterMm: 260, ...closed }), { process: "cut", cut: { edges: "sanded" } });
    assert.match(settingNote(many, "edges"), /^Sand [\d.]+–[\d.]+° from square, as marked by each edge\./);
    // A panel too narrow for an angle still needs sanding: the note must not say to leave it.
    assert.ok(exportNotes(many).some((n) => /only a number.*takes the angle beside the same number on the other panel/.test(n)));
  });

  it("keeps clips for the edges fingers can't take", () => {
    const prod = produce(compileShape({ base: "icosahedron", circumdiameterMm: 200, ...closed }), { process: "cut", cut: { join: "fingers", clipPlace: "intersections" } });
    assert.equal(prod.sheet.stats.connectors, 0);
    assert.ok(prod.sheet.parts.some((p) => p.kind === "clip" && !p.print));
  });
});

describe("artifacts", () => {
  it("names every file uniquely and gives each one bytes", async () => {
    for (const job of [{ process: "cut" }, { process: "fold", fold: { join: "flaps" } }, { process: "print" }, { process: "cut", cut: { clipsBy: "print" } }]) {
      const prod = await runJob({ base: "icosidodeca", circumdiameterMm: 200 }, job);
      const files = listArtifacts(prod);
      assert.ok(files.length >= 2);
      assert.equal(new Set(files.map((f) => f.name)).size, files.length);
      for (const f of files) {
        const data = f.bytes();
        assert.ok((data.length ?? data.byteLength) > 100, f.name);
        assert.match(f.name, new RegExp(`^${designStem(prod.state)}`));
      }
    }
  });

  it("pins files to one cut, and takes the view only at download", async () => {
    const prod = await runJob(dodeca, { process: "print" });
    const { mesh } = prod.compiled;
    let views = 0;
    const view = () => {
      views++;
      return { position: { x: 300, y: 0, z: 0 }, target: { x: 0, y: 0, z: 0 }, up: { x: 0, y: 0, z: 1 }, near: 1 };
    };
    const files = pinnedArtifacts(prod, { split: { a: mesh, b: mesh, planeZ: 10 }, view });
    assert.deepEqual(files.map((f) => f.id), ["half-a", "half-b", "drawing", "project"]);
    assert.equal(views, 0);
    const half = files[1].atDownload();
    assert.equal(half.id, "half-b");
    assert.equal(views, 1);
    assert.equal(half.bytes().byteLength, files[1].bytes().byteLength);
    assert.match(files[2].atDownload().bytes(), /<svg/);
  });

  it("numbers plates apart from clip classes that end in a digit", () => {
    const plate = (letter) => ({ letter, items: [] });
    const prod = { process: "cut", job: { cut: { printBed: "prusa-core-one" } }, board: { w: 300, h: 200 }, sheet: { boards: [], plates: [plate("A"), plate("A"), plate("A2"), plate("connectors"), plate("connectors")] } };
    const views = sheetViews(prod);
    assert.deepEqual(views.map((v) => v.id), ["clipsA", "clipsA-2", "clipsA2", "connectors", "connectors-2"]);
    assert.equal(new Set(views.map((v) => v.label)).size, views.length);
  });

  it("gives the score strip a scrap when the board can't hold it", () => {
    const prod = produce(compileShape({ base: "cube", circumdiameterMm: 40, ...closed }), { process: "fold", fold: { board: "custom", boardSize: { w: 50, h: 50 }, foldStyle: "score" } });
    const strip = listArtifacts(prod).find((f) => f.id === "fold-strip");
    const [, w, h] = strip.thumb().match(/viewBox="0 0 (\S+) (\S+)"/).map(Number);
    assert.deepEqual([w, h], [100, 50]);
    const top = strip.thumb().match(/ d="([^"]*)"/)[1].match(/-?[\d.]+/g).map(Number);
    assert.ok(top.every((n) => n >= 0 && n <= 100));
  });

  it("sizes the fit strip for a printed clip's tab, and has it stand in for the key", async () => {
    const { state, project } = parseProject(readFileSync(join(root, "docs/examples/cut-spiked-octahedron-printed-corners.shapemaker.json"), "utf8"));
    const prod = await runJob(state, project.production, { applyFixes: true });
    const { w, c, tw } = prod.sheet.dims;
    const strip = prod.sheet.parts.find((p) => p.kind === "coupon");
    const { ring } = prod.sheet.dims.tab, n = ring().length;
    // Between the strip's outline and its round hole; the key would come after.
    const slots = strip.paths.filter((p) => p.closed && p.layer === "cut").slice(1, -1).map((p) => p.pts);
    assert.equal(slots.length, 5, "five slots, no key");
    assert.ok(Math.abs(area(ring()) - w * tw) < 1e-6);
    // Eased corners take a little off the outline's area, never as much as 1 %.
    const off = slots.map((s) => 1 - area(s) / area(ring(-c / 2)));
    assert.ok(off.some((x) => x > 0 && x < 0.01), `one is the slot the panels have: ${off}`);
    assert.ok(slots.every((s) => s.length > n), "its corners are eased");
    for (const [i, s] of slots.slice(1).entries()) assert.ok(area(s) > area(slots[i]), "each wider than the last");
    assert.match(exportNotes(prod)[0], /connector's tab/);
    assert.match(listArtifacts(prod)[0].detail, /printed tab/);
  });

  it("lists the grip test first among the prints, once its tabs are made solid", async () => {
    const prod = produce(compileShape(dodeca), { process: "cut", cut: { clipPlace: "intersections", gripMm: 0.2 } });
    const stls = (p) => listArtifacts(p).filter((f) => f.name.endsWith(".stl")).map((f) => f.id);
    assert.deepEqual(stls(prod), []);
    const clips = produce(compileShape(dodeca), { process: "cut", cut: { clipPlace: "middle", clipsBy: "print", gripMm: 0.2 } });
    assert.equal(stls(clips)[0], "grip-test", "loose clips need no solids");
    const done = await finishProduction(prod);
    assert.equal(done.connectors.error, undefined);
    assert.deepEqual(stls(done).slice(0, 2), ["grip-test", "connectors"]);
    assert.match(exportNotes(done)[1], /notched handles/);
  });

  it("keeps the key for sheet clips", () => {
    const prod = produce(compileShape(dodeca), { process: "cut" });
    const strip = prod.sheet.parts.find((p) => p.kind === "coupon");
    // Slots for tabs cut square stay square; the strip's own corners are eased.
    assert.equal(strip.paths.filter((p) => p.closed && p.layer === "cut" && p.pts.length === 4).length, 6);
    assert.match(exportNotes(prod)[0], /push the key/);
  });

  it("draws a fold net's open outline in its thumbnail", () => {
    const prod = produce(compileShape(dodeca), { process: "fold" });
    const drawn = listArtifacts(prod).filter((f) => f.id.startsWith("board")).map((f) => f.thumb().match(/ d="([^"]*)"/)[1]).join("");
    const opens = prod.sheet.parts.flatMap((p) => p.paths).filter((p) => p.layer === "cut" && !p.closed).length;
    assert.ok(opens > 0);
    assert.equal(drawn.split("M").length - 1, opens);
  });

  it("makes the fit strip its own first file, and leaves its spot empty on the board", async () => {
    const prod = await runJob(dodeca, { process: "cut" });
    const [strip, ...boards] = listArtifacts(prod);
    assert.equal(strip.id, "fit-strip");
    assert.match(strip.detail, /first/);
    assert.ok(boards.length);
    const items = prod.sheet.boards.flatMap((b) => b.items);
    const coupons = items.filter((it) => it.part.kind === "coupon");
    assert.equal(coupons.length, 1);
    const all = items.flatMap((it) => it.part.paths).length;
    const paths = (svg) => (svg.match(/<path /g) ?? []).length;
    assert.equal(boards.reduce((n, f) => n + paths(f.bytes()), 0) + paths(strip.bytes()), all);
    // The strip sits exactly where it sits on the combined board.
    assert.ok(boardSvg({ items: coupons }, prod.board, { title: `${designStem(prod.state)}_cut_clips_3mm_fit-strip` }) === strip.bytes());
  });

  it("keeps the fit strip's slots and key together, on any layout", async () => {
    for (const [state, board] of [[{ base: "globe", circumdiameterMm: 100 }, "a4"], [{ base: "rhombicenneaconta", circumdiameterMm: 100, ...closed }, "falcon-a1"]]) {
      const prod = await runJob(state, { process: "cut", cut: { board } });
      const strip = prod.sheet.boards.flatMap((b) => b.items).filter((it) => it.part.kind === "coupon");
      assert.equal(strip.length, 1);
      const [slots, ...rest] = strip[0].part.paths.filter((p) => p.layer === "cut" && p.closed);
      const key = rest.at(-1).pts;
      const inside = (q, poly) => pointInPoly(q, poly);
      assert.equal(key.some((q) => inside(q, slots.pts)), false, "the key sits clear of the strip");
    }
  });

  it("adds a score test strip where scoring is used, and only there", async () => {
    const has = async (fold) => listArtifacts(await runJob(dodeca, { process: "fold", fold })).some((f) => f.id === "fold-strip");
    assert.equal(await has({ join: "flaps" }), true);
    assert.equal(await has({ join: "flaps", foldStyle: "mark" }), false);
    assert.equal(await has({ join: "sew" }), false);
  });

  it("says what to do with the files", async () => {
    assert.match(exportNotes(await runJob(dodeca, { process: "cut" }))[0], /fit strip/);
    assert.match(exportNotes(await runJob(dodeca, { process: "fold", fold: { join: "sew" } }))[0], /ladder stitch/);
    assert.deepEqual(exportNotes(await runJob(dodeca, { process: "print" })), []);
  });

  it("lists print's shell and drawing, or the two halves of a split", async () => {
    const prod = await runJob({}, { process: "print" });
    assert.deepEqual(listArtifacts(prod).map((f) => f.id), ["shell", "drawing", "project"]);
    const fake = { a: prod.compiled.mesh, b: prod.compiled.mesh, planeZ: 40 };
    assert.deepEqual(listArtifacts(prod, { split: fake }).map((f) => f.id), ["half-a", "half-b", "drawing", "project"]);
  });

  it("keeps what to try first apart from the model's files", async () => {
    const groups = async (state, job) => {
      const seen = {};
      for (const f of listArtifacts(await runJob(state, job))) (seen[f.group] ??= []).push(f.id);
      return seen;
    };
    assert.deepEqual(await groups({ base: "cube" }, { process: "cut", cut: { clipPlace: "intersections", gripMm: 0.2 } }), {
      "Fit test": ["fit-strip", "grip-test"],
      "Model files": ["board1", "connectors", "project", "instructions"],
    });
    assert.deepEqual(await groups({ base: "cube" }, { process: "fold", fold: { join: "flaps" } }), {
      "Score test": ["fold-strip"],
      "Model files": ["board1", "project", "instructions"],
    });
    assert.deepEqual(await groups({}, { process: "print" }), { "Model files": ["shell", "drawing", "project"] });
  });

  it("lists a project file that makes the same files again", async () => {
    const prod = await runJob({ ...dodeca, spike: 0.4 }, { process: "cut", cut: { sheetMm: 2, clipPlace: "intersections", sprues: true } });
    const files = listArtifacts(prod, { name: "Lamp" });
    const { ok, state, project } = parseProject(files.find((f) => f.id === "project").bytes());
    assert.equal(ok, true);
    assert.equal(project.name, "Lamp");
    const again = listArtifacts(await runJob(state, project.production), { name: "Lamp" });
    assert.deepEqual(again.map((f) => f.name), files.map((f) => f.name));
    for (const [i, f] of files.entries()) assert.deepEqual(again[i].bytes(), f.bytes(), f.name);
  });

  it("writes the instructions as Markdown, with every step, warning and file", async () => {
    const prod = await runJob(dodeca, { process: "cut", cut: { clipPlace: "intersections", gripMm: 0.2, sprues: true } });
    const files = listArtifacts({ ...prod, warnings: ["Mind the gap"] });
    const text = files.find((f) => f.id === "instructions").bytes();
    const notes = exportNotes(prod);
    assert.ok(notes.length > 3);
    for (const [i, n] of notes.entries()) assert.ok(text.includes(`\n${i + 1}. ${n}\n`), n);
    assert.match(text, /^# Dodecahedron, /);
    assert.match(text, /## Warnings\n\n- Mind the gap\n/);
    for (const f of files.filter((x) => x.id !== "instructions")) assert.ok(text.includes(`- \`${f.name}\`: ${f.detail}`), f.name);
    assert.doesNotMatch(text, /undefined|NaN|\[object/);
  });

  it("holds the instructions back while print files are still being made", async () => {
    const prod = produce(compileShape(dodeca), { process: "cut", cut: { clipPlace: "intersections" } });
    const has = (p) => listArtifacts(p).some((f) => f.id === "instructions");
    assert.equal(has(prod), false);
    assert.equal(has(await finishProduction(prod)), true);
    assert.equal(has({ ...prod, connectors: { error: "no library" } }), true, "failed ones never come");
  });

  it("has no instructions where there's nothing to say", async () => {
    const prod = await runJob(dodeca, { process: "fold", fold: { join: "tape", foldStyle: "mark" } });
    assert.equal(listArtifacts(prod).some((f) => f.id === "instructions"), false);
  });

  it("is empty when nothing was made", () => {
    assert.deepEqual(listArtifacts({ ok: false }), []);
    assert.deepEqual(sheetViews({ ok: false }), []);
  });
});

describe("layers", () => {
  const sources = (dir) => readdirSync(join(root, dir), { recursive: true }).filter((f) => f.endsWith(".js")).map((f) => [`${dir}/${f}`, readFileSync(join(root, dir, f), "utf8")]);

  it("keeps the engine and production free of the DOM and the viewer", () => {
    for (const [file, text] of [...sources("src/sheet"), ...sources("src/production")]) {
      assert.doesNotMatch(text.replace(/^\s*(\*|\/\/).*$/gm, ""), /\b(document|window|localStorage|location)\./, file);
      assert.doesNotMatch(text, /from ".*(viewer|main|ui|controls|sheet-mode|flat-view)\.js"/, file);
      assert.doesNotMatch(text, /from "three"/, file);
    }
  });

  it("keeps adapters on the production API", () => {
    for (const file of ["src/sheet-mode.js", "src/flat-view.js", "src/main.js", "scripts/shapemaker.mjs", "scripts/lib/flags.mjs", "scripts/build-examples.mjs"]) {
      assert.doesNotMatch(readFileSync(join(root, file), "utf8"), /from "[^"]*\/sheet\//, file);
    }
  });

  it("keeps the sheet engine below production", () => {
    for (const [file, text] of sources("src/sheet")) assert.doesNotMatch(text, /from ".*production\//, file);
  });

  it("keeps the shape pipeline free of production", () => {
    for (const [file, text] of [["src/compile.js", readFileSync(join(root, "src/compile.js"), "utf8")], ["src/pipeline.js", readFileSync(join(root, "src/pipeline.js"), "utf8")], ...sources("src/solid")]) {
      assert.doesNotMatch(text, /from ".*(production|sheet)\//, file);
    }
  });
});

describe("examples", () => {
  const dir = join(root, "docs/examples");
  const designs = readdirSync(dir, { recursive: true }).filter((f) => f.endsWith(".shapemaker.json"));
  const open = (f) => parseProject(readFileSync(join(dir, f), "utf8"));

  it("all build, with no warning they don't expect", async () => {
    assert.ok(designs.length >= 11);
    for (const f of designs) {
      const { ok, state, project } = open(f);
      assert.equal(ok, true, f);
      const prod = await runJob(state, project.production, { applyFixes: true });
      assert.equal(prod.ok, true, f);
      assert.deepEqual(prod.warnings.filter((w) => !/glue them|ties will hinge/.test(w)), [], f);
    }
  });

  it("test cuts fit their stock", async () => {
    for (const [f, nets] of [["test-cuts/paper-dodecahedron-a4", 1], ["test-cuts/ply-dodecahedron-clips", 0], ["test-cuts/ply-octahedron-fingers", 0]]) {
      const { state, project } = open(`${f}.shapemaker.json`);
      const prod = await runJob(state, project.production);
      assert.equal(prod.sheet.stats.boards, 1, f);
      if (nets) assert.equal(prod.sheet.stats.nets, nets, f);
    }
  });

  // CI runs this on other Node versions and another CPU. A symmetric shape ties
  // everywhere, so a sort left to rounding noise shows up here as a new hash.
  // After an intended change to the output, update the hash. The project and the
  // instructions name the app's version, so they aren't in it.
  it("make the same bytes on every machine", async () => {
    const sha = createHash("sha256");
    for (const f of [...designs].sort()) {
      const { state, project } = open(f);
      const prod = await runJob(state, project.production, { applyFixes: true });
      for (const a of listArtifacts(prod).filter(({ id }) => id !== "project" && id !== "instructions")) {
        const data = a.bytes();
        sha.update(a.name).update(typeof data === "string" ? data : Buffer.from(data));
      }
    }
    assert.equal(sha.digest("hex").slice(0, 16), "c1f03078c4e25636");
  });

  it("felt examples have no whip stitches", async () => {
    for (const f of designs.filter((x) => x.includes("felt"))) {
      const { state, project } = open(f);
      const prod = await runJob(state, project.production);
      assert.equal(prod.sheet.stats.whipStitched, 0, f);
    }
  });
});

describe("pictures", () => {
  it("name each joint by what holds it", () => {
    const titles = (state, cut) => {
      const prod = produce(compileShape({ ...closed, circumdiameterMm: 200, ...state }), { process: "cut", cut });
      return [...new Set(sheetPictures(prod.skeleton, prod.sheet).slice(2).map((p) => p.label.split(",")[0]))];
    };
    assert.deepEqual(titles({ base: "dodecahedron" }, { clipPlace: "intersections" }), ["Connector"]);
    assert.deepEqual(titles({ base: "cube" }, { join: "ties" }), ["Zip tie"]);
    assert.deepEqual(titles({ base: "cube" }, { join: "fingers" }), ["Finger joint"]);
    assert.deepEqual(titles({ base: "cube", circumdiameterMm: 25 }, {}), ["Glued edge"]);
  });

  it("bound more points than a call can take as arguments", () => {
    const points = Array.from({ length: 300_000 }, (_, i) => [i % 2 ? 1 : -1, 0, 0]);
    assert.equal(boundingSphere(points).radius, 1);
  });
});

describe("command line", () => {
  const cli = (...args) => spawnSync(process.execPath, [join(root, "scripts/shapemaker.mjs"), ...args], { cwd: root, encoding: "utf8" });

  it("plans without writing, in words or JSON", () => {
    const r = cli("plan", "--base=cube", "--diameter=140", "--openings=false", "--process=cut", "--join=fingers", "--json");
    assert.equal(r.status, 0, r.stderr);
    const report = JSON.parse(r.stdout);
    assert.equal(report.process, "cut");
    assert.equal(report.production.cut.join, "fingers");
    assert.equal(report.state.circumdiameterMm, 140);
    assert.deepEqual(report.files.map((f) => f.file), ["_fit-strip.svg", ".svg", ".shapemaker.json", "_instructions.md"].map((end) => `cube_140mm_cut_fingers_3mm${end}`));
  });

  it("plans the pictures a build writes", () => {
    const args = ["--base=cube", "--diameter=140", "--openings=false", "--process=cut", "--join=fingers", "--pictures", "--json"];
    const planned = JSON.parse(cli("plan", ...args).stdout).files;
    assert.ok(planned.some((f) => f.group === "Picture"));
    const out = mkdtempSync(join(tmpdir(), "shapemaker-"));
    const built = JSON.parse(cli("build", ...args, `--out=${out}`).stdout).files;
    assert.deepEqual(built, planned);
    for (const f of built) assert.ok(readdirSync(out).includes(f.file), f.file);
  });

  it("builds the same bytes as the library, with a manifest", async () => {
    const out = mkdtempSync(join(tmpdir(), "shapemaker-"));
    const design = "docs/examples/fold-dodecahedron-felt-seams.shapemaker.json";
    execFileSync(process.execPath, ["scripts/shapemaker.mjs", "build", design, `--out=${out}`], { cwd: root, encoding: "utf8" });
    const { state, project } = parseProject(readFileSync(join(root, design), "utf8"));
    const files = listArtifacts(await runJob(state, project.production), { name: project.name });
    assert.ok(files.length);
    for (const f of files) assert.equal(readFileSync(join(out, f.name), "utf8"), f.bytes());
    assert.deepEqual(JSON.parse(readFileSync(join(out, "manifest.json"), "utf8")).files.map((f) => f.file), files.map((f) => f.name));
  });

  it("lets flags override a design file", () => {
    const r = cli("plan", "docs/examples/cut-cube-fingers.shapemaker.json", "--process=fold", "--join=sew", "--diameter=100", "--json");
    const report = JSON.parse(r.stdout);
    assert.equal(report.process, "fold");
    assert.equal(report.state.circumdiameterMm, 100);
    assert.equal(report.state.base, "cube");
  });

  it("takes either border spelling, over a design or a fix", () => {
    const over = cli("plan", "docs/examples/cut-icosidodecahedron-ties.shapemaker.json", "--border-mm=3", "--json");
    assert.equal(over.status, 0, over.stderr);
    assert.equal(JSON.parse(over.stdout).state.borderMm, 3);
    const fixed = cli("plan", "--process=cut", "--base=cube", "--border=2", "--fix", "--json");
    assert.equal(fixed.status, 0, fixed.stderr);
    assert.equal(JSON.parse(fixed.stdout).state.borderFraction, 0.37);
  });

  it("reads the usual words for off", () => {
    for (const off of ["false", "no", "off", "0"]) assert.equal(JSON.parse(cli("plan", "--process=cut", `--openings=${off}`, "--json").stdout).state.openings, false);
  });

  it("exits 2 on usage errors and 1 when the design doesn't build", () => {
    assert.equal(cli().status, 2);
    assert.equal(cli("frobnicate").status, 2);
    assert.equal(cli("plan", "--process=laser").status, 2);
    assert.equal(cli("plan", "--process=cut", "--nonsense=1").status, 2);
    assert.equal(cli("plan", "--process=cut", "--join=staples").status, 2);
    assert.equal(cli("plan", "--process=cut", "--sheet-mm=99").status, 2);
    assert.equal(cli("plan", "--process=cut", "--board=2500x1250").status, 2);
    assert.equal(cli("plan", "--process=cut", "--constructor=1").status, 2);
    assert.equal(cli("plan", "no-such-file.json").status, 2);
    assert.equal(cli("plan", "--base=nothing").status, 1);
  });

  it("lists each process's settings", () => {
    const r = cli("settings", "--process=fold");
    assert.equal(r.status, 0);
    assert.match(r.stdout, /--seam-mm=/);
    assert.doesNotMatch(r.stdout, /--sheet-mm=/);
  });
});

describe("status headline", () => {
  const made = (job) => produce(compileShape({ ...DEFAULT_STATE, circumdiameterMm: 200 }), job);

  it("says a job in a few words", () => {
    assert.match(headline(made({ process: "cut" })), /^32 panels · \d+ clips · \d boards?$/);
    assert.match(headline(made({ process: "fold" })), /^\d+ nets? · \d+ folds · \d boards?$/);
  });

  it("names the join in use", () => {
    assert.match(headline(made({ process: "cut", cut: { join: "ties" } })), /\d+ ties/);
    const cube = compileShape({ ...DEFAULT_STATE, base: "cube", circumdiameterMm: 140, openings: false });
    assert.match(headline(produce(cube, { process: "cut", cut: { join: "fingers" } })), /finger joints?/);
    assert.match(headline(made({ process: "cut", cut: { clipsBy: "print" } })), /printed clips/);
  });

  it("carries a failure's own words", () => {
    assert.equal(headline(produce({ state: DEFAULT_STATE }, { process: "cut" })), "No model to lay out");
  });
});
