import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile } from "../src/compile.js";
import { DEFAULT_STATE } from "../src/schema.js";
import { OPENING_GENERATORS } from "../src/solid/shell.js";
import { extractPanels, dividedOpenings, panelOpenings } from "../src/sheet/panels.js";
import { buildSheet, boardSvg, BOARD_PROFILES } from "../src/sheet/index.js";
import { area, apply, bbox, insetEdges, isConvex, offsetPolygon, centroid, convexHull, convexOverlap, nearestOn, pointInPoly, polysOverlap, roundCorners } from "../src/sheet/geom2.js";
import { plateMesh, buildConnectors, looseParts, looseWarning, PRINT_BEDS } from "../src/sheet/printclips.js";
import { spruesFor } from "../src/sheet/sprues.js";
import { fromFaceFrame } from "../src/faceframe.js";
import { standing, sturdy } from "../src/sheet/connectors.js";
import { panelClashes } from "../src/sheet/bodies.js";
import { GRIPS } from "../src/sheet/cut.js";
import { printedClipSolid } from "../src/sheet/assembly.js";
import { chamferedPrism, clipPrism } from "../src/sheet/prism.js";
import { writeBinaryStl } from "../src/export/stl.js";
import { loadCsg, buildSolid, joinSolids } from "../src/solid/csg.js";

const skeletonOf = (state) =>
  compile({ ...DEFAULT_STATE, roundingMm: 0, openings: false, ...state }).skeleton;
const falcon = BOARD_PROFILES["falcon-a1"];

describe("sheet panels", () => {
  it("makes one panel per face and one joint per edge", () => {
    const { panels, joints } = extractPanels(skeletonOf({ base: "icosidodeca", circumdiameterMm: 150 }));
    assert.equal(panels.length, 32);
    assert.equal(joints.length, 60);
    for (const p of panels) assert.ok(area(p.outline) > 0, "outlines are CCW");
  });

  it("merges coplanar sub-faces back into one panel", () => {
    const { panels, joints } = extractPanels(skeletonOf({ base: "cube", subdiv: 1, subdivStyle: "grid" }));
    assert.equal(panels.length, 6);
    assert.equal(joints.length, 12);
    assert.ok(joints.every((j) => Math.abs(j.dihedralDeg - 90) < 1e-6));
  });

  it("marks valley edges between spikes as reflex", () => {
    const { joints } = extractPanels(skeletonOf({ base: "icosahedron", spike: 1.5, circumdiameterMm: 200 }));
    const reflex = joints.filter((j) => j.reflex);
    assert.equal(reflex.length, 30);
    assert.ok(reflex.every((j) => j.dihedralDeg > 180));
  });
});

describe("sheet cut mode", () => {
  const cut = (state, opts) =>
    buildSheet(skeletonOf(state), { mode: "cut", sheetMm: 3, board: falcon, ...opts });

  it("puts every clip slot inside its panel and clear of the openings", () => {
    const state = { base: "icosidodeca", circumdiameterMm: 200, openings: true, borderFraction: 0.6 };
    const res = cut(state, {
      join: "clips",
      openings: { generator: OPENING_GENERATORS.polygon, borderFraction: 0.6, filletMm: 4.5 },
    });
    assert.deepEqual(res.warnings, []);
    assert.equal(res.stats.clips.A, 60);
    for (const part of res.parts.filter((p) => p.kind === "panel")) {
      const [outline, ...holes] = part.paths.filter((p) => p.layer === "cut").map((p) => p.pts);
      const slots = holes.filter((h) => h.length === 4);
      const openings = holes.filter((h) => h.length > 4);
      assert.ok(slots.length >= 3, `${part.name} has a slot per side`);
      for (const s of slots) {
        for (const q of s) assert.ok(pointInPoly(q, outline), `${part.name} slot inside the panel`);
        for (const o of openings) assert.ok(!convexOverlap(s, convexHull(o), 0), `${part.name} slot clear of opening`);
      }
    }
  });

  it("recommends the border the joints need", () => {
    const res = cut(
      { base: "icosidodeca", circumdiameterMm: 200 },
      { join: "clips", openings: { generator: OPENING_GENERATORS.polygon, borderFraction: 0.36, filletMm: 4.5 } },
    );
    assert.ok(res.stats.minBorderFraction > 0.36);
    assert.match(res.warnings.join(" "), /raise Border/);
  });

  it("uses finger joints near 90° and falls back to clips elsewhere", () => {
    const cube = cut({ base: "cube", circumdiameterMm: 140 }, { join: "fingers" });
    assert.equal(cube.stats.fingers, 12);
    assert.deepEqual(cube.stats.clips, {});
    const ico = cut({ base: "icosahedron", circumdiameterMm: 160 }, { join: "fingers" });
    assert.equal(ico.stats.fingers, 0);
    assert.match(ico.warnings.join(" "), /too far from 90° for fingers/);
  });

  it("keeps finger-joint faces their own size: no lips, no slots", () => {
    for (const base of ["cube", "octahedron", "dodecahedron"]) {
      const res = cut({ base, circumdiameterMm: 160 }, { join: "fingers" });
      for (const part of res.parts.filter((p) => p.kind === "panel")) {
        const face = Math.abs(area(res.extracted.panels[part.panel].outline));
        const ratio = Math.abs(area(part.paths[0].pts)) / face;
        // Fingers only add thin strips along the edges.
        assert.ok(ratio > 0.99 && ratio < 1.12, `${base} ${part.name} area ×${ratio.toFixed(2)}`);
        assert.equal(part.paths.filter((p) => p.layer === "cut").length, 1, `${base} ${part.name} has no slots`);
      }
    }
  });

  it("gives valley edges their own clip class", () => {
    const res = cut({ base: "icosahedron", spike: 1.5, circumdiameterMm: 220 }, { join: "clips" });
    assert.deepEqual(Object.keys(res.stats.clips).sort(), ["A", "B"]);
  });

  it("rounds the clip corners that show through an opening", () => {
    const res = cut({ base: "icosidodeca", circumdiameterMm: 200 }, { join: "clips" });
    const outline = res.parts.find((p) => p.kind === "clip").paths[0].pts;
    // 14 corners before rounding; the arm ends and heel become arcs.
    assert.ok(outline.length > 20, `${outline.length} points`);
    for (let i = 0; i < outline.length; i++) {
      const [a, b] = [outline[i], outline[(i + 1) % outline.length]];
      assert.ok(Math.hypot(b[0] - a[0], b[1] - a[1]) > 1e-6, "no repeated points");
    }
  });

  it("prints clips on their own plates as closed, chamfered solids", () => {
    const res = cut({ base: "icosahedron", spike: 1.5, circumdiameterMm: 220 }, { join: "clips", clipsBy: "print" });
    const onBoards = res.boards.flatMap((b) => b.items).filter((it) => it.part.kind === "clip");
    assert.equal(onBoards.length, 0);
    assert.deepEqual([...new Set(res.plates.map((p) => p.letter))], ["A", "B"]);
    assert.equal(res.plates.reduce((n, p) => n + p.items.length, 0), 120);
    for (const plate of res.plates) {
      const { positions: P, indices } = plateMesh(plate, 3);
      const key = (k) => `${P[3 * k]},${P[3 * k + 1]},${P[3 * k + 2]}`;
      const edges = new Set();
      for (let t = 0; t < indices.length; t += 3) {
        for (let j = 0; j < 3; j++) edges.add(`${key(indices[t + j])}|${key(indices[t + ((j + 1) % 3)])}`);
      }
      for (const e of edges) {
        const [a, b] = e.split("|");
        assert.ok(edges.has(`${b}|${a}`), `plate ${plate.letter}: open edge`);
      }
      let minZ = Infinity, maxZ = -Infinity;
      for (let k = 2; k < P.length; k += 3) [minZ, maxZ] = [Math.min(minZ, P[k]), Math.max(maxZ, P[k])];
      assert.ok(Math.abs(minZ) < 1e-6 && Math.abs(maxZ - 3) < 1e-5);
    }
  });

  it("sizes Auto clips to clear the openings, and closes whole faces otherwise", () => {
    const openings = (b) => ({ generator: OPENING_GENERATORS.polygon, borderFraction: b, filletMm: 4.5 });
    const state = { base: "icosidodeca", circumdiameterMm: 220 };
    const auto = cut(state, { join: "clips", openings: openings(0.54) });
    assert.equal(auto.stats.clipSize, "small");
    assert.equal(auto.stats.filledPanels, 0);
    const large = cut(state, { join: "clips", clipSize: "large", openings: openings(0.54) });
    assert.equal(large.stats.filledPanels, 20);
    // A closed face loses every opening, never part of one.
    for (const part of large.parts.filter((p) => p.kind === "panel")) {
      const holes = part.paths.filter((p) => p.layer === "cut").length - 1;
      const slots = part.paths.filter((p) => p.layer === "cut" && p.pts.length === 4).length;
      assert.equal(part.filled, holes === slots, part.name);
    }
  });

  it("cuts slots as wide as a printed clip", () => {
    const res = cut({ base: "cube", circumdiameterMm: 160 }, { join: "clips", clipsBy: "print", clipWidthMm: 6, clearanceMm: 0.1 });
    // The first cut path is the panel's outline; the slots follow.
    const slot = res.parts.find((p) => p.kind === "panel").paths.filter((p) => p.layer === "cut").slice(1).find((p) => p.pts.length === 4).pts;
    const sides = slot.map((q, i) => Math.hypot(...[0, 1].map((k) => slot[(i + 1) % 4][k] - q[k])));
    assert.ok(Math.abs(Math.min(...sides) - 6.1) < 1e-6, sides.join(", "));
    assert.ok(res.parts.filter((p) => p.kind === "clip").every((c) => c.thick === 6));
  });

  describe("connectors", () => {
    const D3 = { dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], sub: (a, b) => a.map((x, i) => x - b[i]) };
    const joined = (state, opts) => {
      const res = cut(state, { join: "clips", clipPlace: "intersections", ...opts });
      return buildConnectors(res, buildSolid);
    };
    const SHAPES = [
      ["tetrahedron", { base: "tetrahedron", circumdiameterMm: 150 }, {}],
      ["cube", { base: "cube", circumdiameterMm: 150 }, { gripMm: 0.35 }],
      // Clips here used to fall back to the middle.
      ["rhombic triacontahedron", { base: "rhombictriaconta", circumdiameterMm: 135 }, { sheetMm: 2, clipWidthMm: 4, clipsPerEdge: 1, gripMm: 0.2 }],
      ["cuboctahedron", { base: "cuboctahedron", circumdiameterMm: 150 }, {}],
      ["stella octangula", { base: "octahedron", spike: 1.732, circumdiameterMm: 220 }, { gripMm: 0.1 }],
      ["great dodecahedron", { base: "icosahedron", spike: 0.5628, circumdiameterMm: 220 }, { sheetMm: 2 }],
    ];
    for (const [name, state, opts] of SHAPES) {
      it(`one at every vertex, a tab for every panel, printable as it stands: ${name}`, async () => {
        await loadCsg();
        const res = joined(state, opts), { panels } = res.extracted;
        const vertices = new Set(panels.flatMap((p) => p.ring));
        assert.equal(res.stats.connectors, vertices.size);
        assert.equal(res.stats.shortConnectors, 0);
        assert.equal(res.stats.glued, 0);
        // A tooth's back is a ledge no deeper than the tooth, which prints as
        // it is, so overhang is measured on smooth tabs.
        const smooth = joined(state, { ...opts, gripMm: 0 }).connectorKinds;
        for (const [k, kind] of res.connectorKinds.entries()) {
          for (const { con } of kind.uses) assert.equal(con.arms.length, panels.filter((p) => p.ring.includes(con.vertex)).length);
          const { indices: I } = kind.mesh;
          const edges = new Set();
          for (let i = 0; i < I.length; i += 3) for (let j = 0; j < 3; j++) edges.add(`${I[i + j]}|${I[i + ((j + 1) % 3)]}`);
          let onBed = 0, steep = 0;
          const { positions: P, indices: J } = smooth[k].mesh, at = (q) => [P[3 * q], P[3 * q + 1], P[3 * q + 2]];
          for (let i = 0; i < J.length; i += 3) {
            const t = [at(J[i]), at(J[i + 1]), at(J[i + 2])];
            const [u, v] = [D3.sub(t[1], t[0]), D3.sub(t[2], t[0])];
            const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], l = Math.hypot(...n);
            const top = Math.max(...t.map((p) => p[2]));
            if (top < 1e-6) onBed += l / 2;
            // Above the letter, nothing hangs out past 52° from upright.
            else if (top > 0.45 && -n[2] / (l || 1) > Math.sin((52 * Math.PI) / 180)) steep += l / 2;
          }
          for (const e of edges) assert.ok(edges.has(e.split("|").reverse().join("|")), "closed");
          assert.ok(onBed > 30, `${onBed} mm² on the bed`);
          assert.ok(steep < 1, `${steep} mm² needs supports`);
        }
        for (const plate of res.plates.filter((p) => p.letter === "connectors")) assert.doesNotThrow(() => writeBinaryStl(plateMesh(plate, res.dims.t)));
      });
    }

    it("puts every tab through its slot, whichever way its kind is turned", () => {
      // A random hull: no two connectors alike, and none symmetric.
      for (const state of [{ base: "random", circumdiameterMm: 260 }, { base: "rhombictriaconta", circumdiameterMm: 220 }]) {
        const res = cut(state, { join: "clips", clipPlace: "intersections", sheetMm: 2 });
        let tabs = 0;
        for (const kind of res.connectorKinds) {
          for (const use of kind.uses) {
            const to3 = standing(kind, use);
            kind.con.arms.forEach((arm, i) => {
              const own = use.con.arms[(i + use.first) % use.con.arms.length];
              const f = own.panel.frame, foot = to3(arm.c3);
              // The kind's tab, stood here, meets this panel at its slot.
              const mid = fromFaceFrame(f, ...own.center);
              assert.ok(Math.hypot(...D3.sub(foot, mid)) < 0.05, `${kind.letter}, vertex ${use.con.vertex}`);
              const holes = res.parts.find((p) => p.panel === own.panel.id).paths.slice(1).filter((p) => p.layer === "cut");
              const slot = holes.find(({ pts }) => { const [x, y] = centroid(pts); return Math.hypot(x + own.center[0], y - own.center[1]) < 0.2; });
              assert.ok(slot, "slot cut there");
              // Its whole outline goes through, not just its middle.
              for (const [x, y] of arm.shape.ring(0.05)) {
                const p = D3.sub(to3(arm.c3.map((c, k) => c + arm.g3[k] * x + arm.h3[k] * y)), fromFaceFrame(f, 0, 0));
                const [u, v] = [[1, 0], [0, 1]].map((e) => D3.dot(p, D3.sub(fromFaceFrame(f, ...e), fromFaceFrame(f, 0, 0))));
                assert.ok(pointInPoly([-u, v], slot.pts), `${kind.letter}, vertex ${use.con.vertex}: the tab catches`);
              }
              tabs++;
            });
          }
        }
        assert.equal(tabs, res.connectorKinds.flatMap((k) => k.uses).reduce((n, u) => n + u.con.arms.length, 0));
      }
    });

    const RHOMBIC = [{ base: "rhombictriaconta", circumdiameterMm: 135 }, { sheetMm: 2, clipWidthMm: 4, clipSize: "medium" }];
    const armsOf = (res) => res.connectorKinds.flatMap((k) => k.uses.flatMap((u) => u.con.arms));
    /** How far a ring in a panel stays from each side of its corner. */
    const beside = (arm, ring) => arm.sides.map(({ m, trim }) => Math.min(...ring.map((q) => (q[0] - arm.corner[0]) * m[0] + (q[1] - arm.corner[1]) * m[1])) - trim);

    it("shapes a tab to its corner, with a plain tab's strength and wood on both sides", () => {
      for (const clearanceMm of [-0.2, 0, 0.2]) {
        const res = cut(RHOMBIC[0], { join: "clips", clipPlace: "intersections", ...RHOMBIC[1], clearanceMm });
        const { w, tw, web } = res.dims;
        for (const arm of armsOf(res)) {
          assert.equal(arm.shape.ring().length, 6);
          assert.ok(Math.abs(area(arm.shape.ring()) - w * tw) < 1e-6, "as much of it as of a plain tab");
          for (const d of beside(arm, arm.slot)) assert.ok(d > web - 0.051 && d < web + 0.2, `${d} mm of wood, both sides alike`);
        }
      }
    });

    it("moves no tab when Fit changes, so connectors already printed still go in", () => {
      const at = (clearanceMm) => armsOf(cut(RHOMBIC[0], { join: "clips", clipPlace: "intersections", ...RHOMBIC[1], clearanceMm })).map((a) => [a.center, a.shape.ring()]);
      assert.deepEqual(at(0.2), at(-0.2));
    });

    it("leaves the openings more room than plain tabs did", () => {
      const openings = { generator: OPENING_GENERATORS.polygon, borderFraction: 0.05, filletMm: 4.5 };
      // Plain tabs needed 41, 47 and 53% here.
      for (const [clipSize, most] of [["small", 0.34], ["medium", 0.37], ["large", 0.44]]) {
        const res = cut(RHOMBIC[0], { join: "clips", clipPlace: "intersections", ...RHOMBIC[1], clipSize, openings });
        assert.ok(res.stats.minBorderFraction < most, `${clipSize}: ${res.stats.minBorderFraction}`);
      }
    });

    it("goes back to narrower tabs where wide ones would cost a connector", () => {
      // Wide tabs alone leave 24 of the 60.
      const res = cut({ base: "icosahedron", truncate: 25, circumdiameterMm: 135 }, { join: "clips", clipPlace: "intersections", sheetMm: 2, clipWidthMm: 4, clipSize: "medium" });
      assert.equal(res.stats.connectors, 60);
      assert.equal(res.stats.shortConnectors, 0);
    });

    it("sets every letter of a border as narrow as it goes, clear of everything cut", () => {
      const openings = { generator: OPENING_GENERATORS.polygon, borderFraction: 0.36, filletMm: 4.5 };
      const res = cut(RHOMBIC[0], { join: "clips", clipPlace: "intersections", ...RHOMBIC[1], openings });
      assert.equal(res.stats.filledPanels, 0);
      assert.deepEqual(res.warnings, []);
      for (const part of res.parts.filter((p) => p.kind === "panel")) {
        const [outline, ...holes] = part.paths.filter((p) => p.layer === "cut").map((p) => p.pts);
        for (const q of part.paths.filter((p) => p.layer === "mark").flatMap((p) => p.pts)) {
          assert.ok(pointInPoly(q, outline) && !holes.some((h) => pointInPoly(q, h)), part.name);
        }
      }
    });

    it("has the strip and the grip test try the tab the connectors have", async () => {
      await loadCsg();
      for (const clearanceMm of [-0.1, 0.2]) {
        const res = joined(RHOMBIC[0], { ...RHOMBIC[1], gripMm: 0.35, coupon: true, clearanceMm });
        const sidesOf = (pts) => pts.map((p, i) => Math.hypot(...[0, 1].map((k) => pts[(i + 1) % pts.length][k] - p[k])));
        const same = (a, b) => a.length === b.length && a.every((x, i) => Math.abs(x - b[i]) < 1e-6);
        const strip = res.parts.find((p) => p.kind === "coupon").paths.filter((p) => p.layer === "cut" && p.pts.length === 6);
        assert.equal(strip.length, 15, "a fresh row for each handle");
        const slots = armsOf(res).map((a) => sidesOf(a.slot)), tried = strip.map((p) => sidesOf(p.pts));
        const n = slots.filter((s) => tried.some((x) => same(s, x))).length;
        assert.ok(n >= slots.length / 2, `${n} of ${slots.length} slots are on the strip`);
        // Each handle stands on the bed with the tab up, a tooth higher on each.
        const handles = res.gripTest.items.map((it) => it.part.mesh.positions);
        for (const P of handles) {
          const z = P.filter((_, i) => i % 3 === 2);
          assert.ok(Math.abs(Math.min(...z)) < 1e-6 && Math.abs(Math.max(...z) - 8 - res.dims.long) < 1e-6);
        }
        assert.doesNotThrow(() => writeBinaryStl(plateMesh(res.gripTest, res.dims.t)));
      }
    });

    it("puts Grip's teeth on every tab, of connectors and handles alike", async () => {
      await loadCsg();
      const D3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
      /** How far a mesh stands out past a tab's flanks, at most; `on` takes a point to the tab's axes. */
      const proud = ({ positions: P }, shape, long, on) => {
        const ring = shape.ring(), pts = Array.from({ length: P.length / 3 }, (_, k) => on([P[3 * k], P[3 * k + 1], P[3 * k + 2]])).filter((q) => q[2] > 0.2 && q[2] < long + 1e-6);
        return shape.flanks.map((i) => {
          const p = ring[i], q = ring[(i + 1) % ring.length], l = Math.hypot(q[0] - p[0], q[1] - p[1]), u = [(q[0] - p[0]) / l, (q[1] - p[1]) / l];
          const beside = pts.map(([x, y]) => [(x - p[0]) * u[0] + (y - p[1]) * u[1], (x - p[0]) * u[1] - (y - p[1]) * u[0]]).filter(([along, out]) => along > -1e-6 && along < l + 1e-6 && Math.abs(out) < 1);
          return Math.max(...beside.map(([, out]) => out));
        });
      };
      for (const grip of [0, ...GRIPS.map(([, mm]) => mm)]) {
        const res = joined(RHOMBIC[0], { ...RHOMBIC[1], gripMm: grip, coupon: true }), { long, tab } = res.dims;
        for (const { con, mesh } of res.connectorKinds) {
          for (const a of con.arms) {
            const on = (p) => { const q = p.map((v, k) => v - a.c3[k]); return [D3(q, a.g3), D3(q, a.h3), D3(q, a.n3)]; };
            for (const out of proud(mesh, a.shape, long, on)) assert.ok(Math.abs(out - grip) < 1e-6, `a tab's teeth stand out ${out} mm, not ${grip}`);
          }
        }
        assert.equal(res.gripTest?.items.length ?? 0, grip ? GRIPS.length : 0);
        for (const [i, { part }] of (res.gripTest?.items ?? []).entries()) {
          for (const out of proud(part.mesh, tab, long, ([x, y, z]) => [-y, x, z - 8])) assert.ok(Math.abs(out - GRIPS[i][1]) < 1e-6, `${part.name}: ${out} mm`);
        }
      }
    });

    it("engraves each connector's letter, and a dot where its first tab goes", () => {
      const res = cut({ base: "cuboctahedron", circumdiameterMm: 150 }, { join: "clips", clipPlace: "intersections" });
      const [kind] = res.connectorKinds;
      assert.equal(kind.even, false);
      assert.equal(kind.letter, "A");
      // Cut into the base: two strokes of an A, in five pieces, and the dot by the first tab.
      assert.ok(kind.cuts.length > 1);
      const near = (p, tris) => Math.min(...tris.flat().map((q) => Math.hypot(q[0] - p[0], q[1] - p[1])));
      const dot = kind.cuts.at(-1), dists = kind.con.arms.map((a) => near(a.c3, dot));
      assert.ok(dists[0] < 1 && dists.slice(1).every((d) => d > 3), `the dot is ${dists} mm from the tabs`);
      const isDot = (pts) => pts.length === 2 && Math.hypot(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]) < 0.5;
      let dots = 0;
      for (const use of kind.uses) {
        const to3 = standing(kind, use), at = kind.con.arms.map((a) => to3(a.c3));
        for (const arm of use.con.arms) {
          const f = arm.panel.frame, foot = fromFaceFrame(f, ...arm.center);
          // Which of the kind's tabs comes through here when it stands in place.
          const which = at.findIndex((p) => Math.hypot(...D3.sub(p, foot)) < 0.05);
          assert.ok(which >= 0);
          const marks = res.parts.find((p) => p.panel === arm.panel.id).paths.filter((p) => p.layer === "mark");
          const here = marks.filter(({ pts }) => isDot(pts) && Math.hypot(pts[0][0] + arm.center[0], pts[0][1] - arm.center[1]) < 9);
          assert.equal(here.length, which === 0 ? 1 : 0, `vertex ${use.con.vertex}, tab ${which}`);
          dots += here.length;
        }
      }
      assert.equal(dots, kind.uses.length);
    });

    it("fills a pocket sealed between a connector's parts", async () => {
      await loadCsg();
      const res = joined({ base: "icosidodeca", spike: 2, circumdiameterMm: 135 }, { sheetMm: 2, clipWidthMm: 4, clipSize: "medium", gripMm: 0.35 });
      assert.ok(res.connectorKinds.every((k) => k.mesh));
    });

    it("sorts connectors into kinds by shape, mirror images apart", () => {
      assert.deepEqual(cut({ base: "rhombictriaconta", circumdiameterMm: 200 }, { join: "clips", clipPlace: "intersections" })
        .connectorKinds.map((k) => [k.letter, k.con.arms.length, k.uses.length, k.even]).sort((a, b) => a[2] - b[2])
        .map((k) => k.slice(1)), [[5, 12, true], [3, 20, true]]);
      const cubo = cut({ base: "cuboctahedron", circumdiameterMm: 150 }, { join: "clips", clipPlace: "intersections" });
      assert.deepEqual(cubo.connectorKinds.map((k) => [k.uses.length, k.even]), [[12, false]]);
    });

    // Found by building a few thousand designs and taking them apart again.
    const GREAT = { base: "icosahedron", spike: 2.384, circumdiameterMm: 240 };
    const STELLA = { base: "octahedron", spike: 1.732, circumdiameterMm: 220 };
    const small = { generator: OPENING_GENERATORS.polygon, borderFraction: 0.4, filletMm: 1.5 };

    it("cuts sharp valleys back so each panel can still go onto its tabs", () => {
      const res = cut(GREAT, { join: "clips", clipPlace: "intersections" });
      assert.ok(res.extracted.joints.some((j) => j.dihedralDeg > 270), "a valley narrower than a right angle");
      const { panels } = res.extracted;
      const outlines = (parts) => parts.filter((p) => p.kind === "panel").map((p) => ({ panel: panels[p.panel], outline: p.paths[0].pts.map(([x, y]) => [-x, y]).reverse() }));
      assert.deepEqual(panelClashes(outlines(res.parts), 3), { overlap: 0, locked: 0 });
      // As ties leave them, faces only just meeting, they lock.
      assert.ok(panelClashes(outlines(cut(GREAT, { join: "ties" }).parts), 3).locked > 0);
    });

    it("counts panels that run into each other", () => {
      const res = cut({ base: "cube", circumdiameterMm: 150 }, { join: "ties" }), own = res.extracted.panels.map((panel) => ({ panel, outline: panel.outline }));
      assert.equal(panelClashes(own, 3).overlap, 0);
      // Two neighbours a millimetre too large all round meet at their edge.
      const { a, b } = res.extracted.joints[0], large = own.map((x, i) => (i === a || i === b ? { ...x, outline: offsetPolygon(x.outline, 1) } : x));
      assert.equal(panelClashes(large, 3).overlap, 2);
      assert.equal(panelClashes(own.map((x) => ({ ...x, top: offsetPolygon(x.outline, 4) })), 3).overlap, 6, "sanded edges too");
    });

    // Each of these is a design as small as was found to get the warning.
    it("warns about tabs, letters and panels that won't come out", () => {
      const at = { join: "clips", clipPlace: "intersections" }, RHOMB = { base: "rhombictriaconta", circumdiameterMm: 135 };
      for (const [state, opts, words] of [
        [{ ...RHOMB, spike: 0.4 }, { sheetMm: 3, clipWidthMm: 2, clipSize: "small" }, /^20 connectors have thin tabs that lean too far to print without supports/],
        [{ base: "dodecahedron", spike: 1.5, truncate: 20, circumdiameterMm: 240 }, { sheetMm: 2, clipWidthMm: 2 }, /^20 connectors are too small to carry their letter/],
        [{ base: "tetrahedron", truncate: 20, circumdiameterMm: 80 }, { edges: "sanded", openings: { ...small, filletMm: 4.5 } }, /^12 edges have no room to mark their sanding angle/],
        [{ base: "tetrahedron", spike: 0.4, truncate: 20, circumdiameterMm: 80 }, { sheetMm: 6 }, /^12 panels vanish after the valley insets/],
        [RHOMB, { sheetMm: 0.5 }, /^Tabs through a sheet this thin are too short to hold by themselves/],
      ]) {
        const said = (o) => cut(state, { ...at, ...o }).warnings.filter((w) => words.test(w)).length;
        assert.equal(said(opts), 1, `${words}`);
      }
      const roomy = cut({ ...RHOMB, circumdiameterMm: 200 }, { ...at, edges: "sanded" });
      assert.deepEqual(roomy.warnings, []);
      const { stats, parts } = cut({ base: "tetrahedron", spike: 0.4, truncate: 20, circumdiameterMm: 80 }, { ...at, sheetMm: 6 });
      assert.equal(parts.filter((p) => p.kind === "panel").length, stats.panels - 12, "what vanished isn't cut");
    });

    it("says when the sheet is too thick for the shape", () => {
      const res = cut({ base: "rhombictriaconta", spike: 0.43, circumdiameterMm: 208 }, { join: "clips", clipPlace: "intersections" });
      assert.match(res.warnings.join(" "), /too thick for this shape|lock each other out/);
      assert.doesNotMatch(cut(STELLA, { join: "clips", clipPlace: "intersections" }).warnings.join(" "), /too thick|lock each other/);
    });

    it("gives steep feet a ledge and tall ones a brace, and thin tabs a floor", () => {
      const tetra = cut({ base: "tetrahedron", circumdiameterMm: 160 }, { join: "clips", clipPlace: "intersections", clipWidthMm: 1 });
      assert.equal(tetra.dims.tw, 2);
      assert.ok(tetra.connectorKinds[0].con.arms.every((a) => a.ledge.length === 2));
      for (const seed of [1, 2]) {
        const res = cut({ base: "random", seed, points: 14, circumdiameterMm: 240 }, { join: "clips", clipPlace: "intersections" });
        assert.ok(res.connectorKinds.every((k) => sturdy(k.con)));
        assert.ok(res.connectorKinds.some((k) => k.solids.some((x) => Math.max(...x.flat().map((p) => p[2])) > 4)));
      }
    });

    it("keeps connectors for thick sheet a sensible size", () => {
      const res = cut({ base: "cube", circumdiameterMm: 200 }, { join: "clips", clipPlace: "intersections", clipSize: "large", sheetMm: 8 });
      assert.equal(res.stats.shortConnectors, 0);
      assert.ok(res.dims.w <= 12 && res.dims.web <= 4);
    });

    it("makes every kind solid where faces meet exactly", async () => {
      await loadCsg();
      const res = cut({ base: "cube", dual: true, circumdiameterMm: 240 }, { join: "clips", clipPlace: "intersections", clipSize: "large", sheetMm: 6, gripMm: 0.2, clearanceMm: 0 });
      assert.doesNotThrow(() => buildConnectors(res, buildSolid));
    });

    it("says which panels are badly held", () => {
      const res = cut({ base: "globe", points: 24, circumdiameterMm: 140 }, { join: "clips", clipPlace: "intersections" });
      assert.ok(res.stats.weakPanels > 0);
      assert.match(res.warnings.join(" "), /panels are held in one place or not at all: glue/);
      assert.equal(cut({ base: "icosidodeca", circumdiameterMm: 200 }, { join: "clips", clipPlace: "intersections" }).stats.weakPanels, 0);
    });

    it("keeps openings off an edge that a valley cuts back", () => {
      // Without the rule, 24 of these panels have an opening through their edge.
      const res = cut({ base: "cuboctahedron", spike: 0.2, circumdiameterMm: 260 }, { join: "clips", clipPlace: "intersections", sheetMm: 8, openings: { ...small, borderFraction: 0.3 } });
      assert.ok(res.joins.some((j) => j.trim > 0));
      assert.ok(res.parts.filter((p) => p.kind === "panel" && !p.filled).length > 0, "some panels are open");
      for (const part of res.parts.filter((p) => p.kind === "panel")) {
        const [outline, ...holes] = part.paths.filter((p) => p.layer === "cut").map((p) => p.pts);
        for (const h of holes) for (const q of h) assert.ok(pointInPoly(q, outline), `${part.name}: a hole crosses the outline`);
      }
    });

    it("leaves nothing overlapping, and says when a vertex has no room", async () => {
      await loadCsg();
      const res = cut({ base: "globe", circumdiameterMm: 200 }, { join: "clips", clipPlace: "intersections", sheetMm: 2 });
      assert.ok(res.stats.shortConnectors > 0);
      assert.match(res.warnings.join(" "), /intersections have no room for a whole connector/);
      const seen = new Map();
      for (const kind of res.connectorKinds) for (const { con } of kind.uses) for (const a of con.arms) seen.set(a.panel.id, [...(seen.get(a.panel.id) ?? []), a.pad]);
      for (const pads of seen.values()) pads.forEach((p, i) => pads.slice(i + 1).forEach((q) => assert.ok(!convexOverlap(p, q, 0))));
    });
  });

  it("keeps clips in the middle clear of each other, and glues where it can't", async () => {
    await loadCsg();
    for (const [state, opts] of [
      [{ base: "icosahedron", circumdiameterMm: 150 }, {}],
      [{ base: "cuboctahedron", circumdiameterMm: 150 }, { clipSize: "large" }],
      // The dimples: clips on different panels meet behind the vertex.
      [{ base: "icosahedron", spike: 0.5628, circumdiameterMm: 220 }, { sheetMm: 2 }],
    ]) {
      const res = cut(state, { join: "clips", clipsBy: "print", ...opts });
      const sk = skeletonOf(state);
      const solids = res.parts.filter((p) => p.print).map((p) => printedClipSolid(sk, res.extracted, p, res.dims.t));
      // Joined, they'd be one piece only if some of them touched.
      assert.throws(() => buildSolid(solids), new RegExp(`as ${solids.length} pieces`), `${state.base}: clips overlap`);
    }
    const tight = cut({ base: "rhombicenneaconta", circumdiameterMm: 150 }, { join: "clips", clipSize: "small" });
    assert.ok(tight.stats.glued > 0);
    assert.match(tight.warnings.join(" "), /no room for a clip clear of its neighbours: glue them/);
  });

  it("keeps tie holes in the wood, clear of each other and in line across each edge", () => {
    const dist = (p, q) => Math.hypot(...p.map((x, i) => x - q[i]));
    for (const [state, opts, ties, glued] of [
      // Sharp corners, where ties at even places put holes past the outline.
      [{ base: "random", seed: 1, points: 10, circumdiameterMm: 260 }, {}, 74, 0],
      [{ base: "random", seed: 2, points: 30, circumdiameterMm: 135 }, {}, 72, 24],
      // Cut to be sanded, a corner here is cut back into the panel.
      [{ base: "random", seed: 3, points: 30, circumdiameterMm: 260 }, { edges: "sanded" }],
      // Inside the outline, but holes of neighbouring edges ran together.
      [{ base: "icosahedron", spike: 0.5628, circumdiameterMm: 220 }, {}, 210, 0],
      // Room everywhere: ties stay evenly spread.
      [{ base: "octahedron", circumdiameterMm: 150 }, {}, 24, 0],
      [{ base: "tetrahedron", circumdiameterMm: 150 }, {}, 18, 0],
    ]) {
      const res = cut(state, { join: "ties", ...opts }), { panels, joints } = res.extracted, { web, tieD } = res.dims;
      const what = JSON.stringify(state), centers = [];
      const cuts = res.parts.map((part) => [part, ...part.paths.filter((p) => p.layer === "cut").map((p) => p.pts)]);
      const past = cuts.filter(([, outline, ...holes]) => holes.flat().some((q) => !pointInPoly(q, outline)));
      assert.deepEqual(past.map(([part]) => part.name), [], `${what}: holes past the outline`);
      for (const [part, outline, ...holes] of cuts) {
        const mids = centers[part.panel] = holes.map(centroid);
        for (const { pts } of part.paths.filter((p) => p.layer === "mark")) {
          assert.ok(!holes.some((h) => polysOverlap(pts, h)), `${what}: ${part.name} has a number across a hole`);
        }
        mids.forEach((m, i) => {
          assert.ok(dist(m, nearestOn(outline, m)) > tieD / 2 + web - 1e-3, `${what}: ${part.name} has too little wood by a hole`);
          for (const o of mids.slice(i + 1)) assert.ok(dist(m, o) > tieD + web - 1e-3, `${what}: ${part.name} has holes too close together`);
        });
      }
      // Both panels of an edge have a hole where each of its ties goes.
      const { positions } = skeletonOf(state), at3 = (v) => [...positions.slice(3 * v, 3 * v + 3)];
      for (const { joint, kind, at, trim } of res.joins) {
        assert.equal(kind, at.length ? "ties" : "glue");
        const p0 = at3(joint.v0), e = at3(joint.v1).map((x, i) => (x - p0[i]) / joint.lengthMm);
        for (const x of at) for (const id of [joint.a, joint.b]) {
          const on = p0.map((c, i) => c + e[i] * x);
          const near = centers[id].map(([mx, my]) => dist(fromFaceFrame(panels[id].frame, -mx, my), on));
          assert.ok(near.some((d) => Math.abs(d - (trim + web + tieD / 2)) < 1e-3), `${what}: P${id + 1} has no hole at ${x} on edge ${joint.id}`);
        }
      }
      if (ties !== undefined) assert.deepEqual([res.stats.ties, res.stats.glued], [ties, glued], what);
      const crowded = res.stats.glued - joints.filter((j) => j.lengthMm < 18).length;
      if (crowded) assert.ok(res.warnings.some((w) => w.startsWith(`${crowded} edges have no room for a tie`)), what);
    }
  });

  it("lets a short side vanish rather than turn a panel inside out", () => {
    // The top side is 2 long, and gone once its neighbours move in by 3.
    const P = [[0, 0], [20, 0], [11, 18], [9, 18]];
    const left = insetEdges(P, [0, 3, 0, 3]);
    assert.ok(area(left) > 0 && area(left) < area(P));
    for (const q of left) assert.ok(q[0] >= -1e-9 && q[0] <= 20 && q[1] >= -1e-9 && q[1] <= 18, String(q));
    assert.deepEqual(insetEdges(P, [1, 0, 0, 0]).length, 4);
    assert.equal(insetEdges(P, [9, 9, 9, 9]).length < 3, true);
    // A dented one too, except by the sides that run up to its dent: then
    // nothing, rather than crossed lines.
    const dented = [[0, 0], [10, 4], [20, 0], [11, 18], [9, 18]];
    assert.equal(insetEdges(dented, [1, 1, 0, 0, 0]).length, 5);
    const cut = insetEdges(dented, [0, 0, 3, 0, 3]);
    assert.equal(cut.length, 4);
    assert.ok(cut.some((p) => Math.hypot(p[0] - 10, p[1] - 4) < 1e-9), "the dent stays");
    assert.ok(cut.every((p) => pointInPoly(p, offsetPolygon(dented, 1e-6))));
    assert.deepEqual(insetEdges(dented, [3, 0, 3, 0, 3]), []);
  });

  // Its three dented panels used to reach for kilometres, and clips never finished.
  it("trims a dented panel at a valley to the part that's left", () => {
    const state = { base: "octahedron", circumdiameterMm: 145, spike: 2.143, truncate: 32, jitter: 0.07 };
    const res = cut(state, { sheetMm: 5 }), dented = res.extracted.panels.filter((p) => !isConvex(p.outline));
    assert.equal(dented.length, 3);
    for (const { id, outline } of dented) {
      const [{ pts }] = res.parts.find((p) => p.panel === id).paths, reach = (P) => Math.max(...P.flat().map(Math.abs));
      assert.ok(area(pts) > 0 && area(pts) < area(outline));
      assert.ok(reach(pts) < reach(outline) + 1, `${reach(pts)} mm`);
    }
  });

  it("gives edges clips where a valley takes the wood for their fingers", () => {
    const res = cut({ base: "globe", points: 31, spike: 1.742, circumdiameterMm: 292 }, { join: "fingers", sheetMm: 6 });
    assert.match(res.warnings.join(" "), /edges are cut short by a valley, with no room for fingers, and use clips/);
    const turns = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    for (const { name, paths: [{ pts }] } of res.parts.filter((p) => p.kind === "panel")) {
      assert.ok(area(pts) > 0, name);
      pts.forEach((a, i) => pts.slice(i + 2, i ? undefined : -1).forEach((c, k) => {
        const b = pts[i + 1], d = pts[(i + k + 3) % pts.length];
        assert.ok(!(turns(a, b, c) * turns(a, b, d) < -1e-9 && turns(c, d, a) * turns(c, d, b) < -1e-9), `${name} crosses itself`);
      }));
    }
  });

  it("glues an edge folded too flat for a clip", () => {
    const res = cut({ base: "globe", points: 22, spike: 0.57, circumdiameterMm: 220 }, { join: "clips", clipsBy: "print" });
    const folded = res.joins.filter((x) => x.joint.dihedralDeg < 30);
    assert.ok(folded.length > 0);
    for (const jn of folded) assert.notEqual(jn.kind, "clips");
    for (const plate of res.plates) assert.doesNotThrow(() => writeBinaryStl(plateMesh(plate, 3)));
  });

  it("says when an edge takes fewer clips than asked", () => {
    const res = cut({ base: "cube", circumdiameterMm: 60 }, { join: "clips", clipsPerEdge: 3 });
    assert.match(res.warnings.join(" "), /12 edges have room for fewer clips than asked/);
  });

  it("keeps the square shoulder beside a small printed clip's tab", () => {
    // 1.5 mm, the same as the limit for folding short edges away.
    const res = cut({ base: "rhombicosidodeca", circumdiameterMm: 220 }, { join: "clips", clipsBy: "print", clipSize: "small" });
    for (const clip of res.parts.filter((p) => p.print)) {
      const pts = clip.paths[0].pts, z = 0.6;
      const kept = chamferedPrism(pts, 3, z).flat().filter((p) => Math.abs(p[2] - z) < 1e-9);
      // The arm's end by the panel: 1.5 mm out from the tab's foot.
      assert.ok(kept.some((p) => Math.hypot(p[0] + 9, p[1]) < 1e-6), "arm end kept");
      assert.ok(kept.some((p) => Math.hypot(p[0] + 7.5, p[1]) < 1e-6), "tab foot kept");
    }
  });

  it("keeps the tabs of wide printed clips on thin sheet", () => {
    const res = cut({ base: "cube", circumdiameterMm: 150 }, { join: "clips", clipsBy: "print", clipWidthMm: 4, sheetMm: 1 });
    const clip = res.parts.find((p) => p.print);
    const top = Math.max(...clipPrism(clip, 1).flat().map((p) => p[1]));
    assert.ok(Math.abs(top - 1.1) < 1e-9, `the tab stands ${top} mm through a 1 mm sheet`);
  });

  describe("grip", () => {
    const onRhombic = (opts) => cut({ base: "rhombictriaconta", circumdiameterMm: 220 }, { join: "clips", clipsBy: "print", coupon: true, ...opts });

    it("closes every toothed solid, and its plate writes", () => {
      for (const sheetMm of [1, 2, 3, 5]) {
        for (const [, gripMm] of GRIPS) {
          const res = onRhombic({ sheetMm, clipWidthMm: 4, gripMm });
          for (const plate of [res.gripTest, ...res.plates]) {
            const edges = new Map();
            for (const { part } of plate.items.slice(0, 3)) {
              edges.clear();
              for (const tri of clipPrism(part, sheetMm)) tri.forEach((p, i) => {
                const e = `${p}|${tri[(i + 1) % 3]}`;
                edges.set(e, (edges.get(e) ?? 0) + 1);
              });
              for (const [e, n] of edges) assert.ok(n === 1 && edges.has(e.split("|").reverse().join("|")), `${sheetMm} mm, ${part.name}: ${e}`);
            }
            assert.doesNotThrow(() => writeBinaryStl(plateMesh(plate, sheetMm)));
          }
        }
      }
    });

    it("makes printed tabs a little longer than the sheet is thick, laser ones not", () => {
      const reach = (part) => Math.max(...part.paths[0].pts.map((p) => p[1]));
      assert.ok(Math.abs(reach(onRhombic({ sheetMm: 2 }).parts.find((p) => p.print)) - 2.2) < 1e-9);
      assert.ok(Math.abs(reach(onRhombic({ sheetMm: 2, clipsBy: "cut" }).parts.find((p) => p.kind === "clip")) - 2) < 1e-9);
      const con = onRhombic({ sheetMm: 2, clipPlace: "intersections", gripMm: 0.35 });
      assert.equal(con.dims.long, 2.2);
    });

    it("ramps in from the tip and drops back facing the clip", () => {
      const clip = onRhombic({ sheetMm: 2, gripMm: 0.2 }).parts.find((p) => p.print);
      assert.equal(clip.teeth.length, 4, "two flanks on each of two tabs");
      for (const { a, b, pts } of clip.teeth) {
        const L = Math.hypot(b[0] - a[0], b[1] - a[1]), n = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
        const up = (p) => (p[0] - a[0]) * n[0] + (p[1] - a[1]) * n[1];
        const out = (p) => Math.abs((p[0] - a[0]) * n[1] - (p[1] - a[1]) * n[0]);
        for (let i = 0; i < pts.length; i += 2) {
          assert.ok(Math.abs(out(pts[i + 1]) - 0.2) < 1e-9);
          const back = up(pts[i + 1]) - up(pts[i]), ramp = up(pts[i + 2] ?? b) - up(pts[i + 1]);
          assert.ok(back > 0 && ramp > 4 * back, `back ${back}, ramp ${ramp}`);
        }
      }
    });

    it("leaves clips and strip alone when off, and brings gauges when on", () => {
      const off = onRhombic({ gripMm: 0 }), on = onRhombic({ gripMm: 0.2 });
      assert.equal(off.gripTest, null);
      assert.deepEqual(off.parts, onRhombic({}).parts);
      assert.equal(on.gripTest.items.length, 3);
      const slots = (res) => res.parts.find((p) => p.kind === "coupon").paths.filter((p) => p.layer === "cut" && p.pts.length === 4).slice(1).map((p) => p.pts);
      const size = (s) => [s[1][0] - s[0][0], s[2][1] - s[0][1]];
      // A fresh row for each gauge, since a slot wears with every try.
      assert.equal(slots(on).length, 15);
      assert.equal(slots(off).length, 5);
      // Whatever slot of the strip a tab was tried in, the panels get that one
      // when Fit is set to its number: width by Fit, length always the same.
      const strip = slots(on).slice(0, 15).map(size);
      for (const clearanceMm of [-0.2, 0, 0.2]) {
        const res = onRhombic({ gripMm: 0.35, clearanceMm });
        const cutSlot = res.parts.find((p) => p.kind === "panel").paths.filter((p) => p.layer === "cut" && p.pts.length === 4)[1].pts;
        const sides = cutSlot.map((q, i) => Math.hypot(...[0, 1].map((k) => cutSlot[(i + 1) % 4][k] - q[k]))).slice(0, 2).sort((a, b) => a - b);
        assert.ok(strip.some((s) => Math.abs(s[0] - sides[0]) < 1e-6 && Math.abs(s[1] - sides[1]) < 1e-6), `${sides} is not on the strip`);
      }
      // Laser clips: teeth in the outline, gauges on the board.
      const laser = onRhombic({ clipsBy: "cut", gripMm: 0.2 }), plain = onRhombic({ clipsBy: "cut" });
      const points = (res) => res.parts.find((p) => p.kind === "clip").paths[0].pts.length;
      assert.ok(points(laser) > points(plain));
      assert.equal(laser.gripTest, null);
      const loops = (res) => res.parts.find((p) => p.kind === "coupon").paths.filter((p) => p.layer === "cut").length;
      assert.equal(loops(laser), loops(plain) + 3 + 10);
    });
  });

  describe("subdivided openings", () => {
    const { polygon, ellipse } = OPENING_GENERATORS;
    const RHOMBIC = { base: "rhombictriaconta", circumdiameterMm: 135 };
    const clips = { join: "clips", clipPlace: "intersections", sheetMm: 2, clipWidthMm: 4, clipSize: "medium" };
    const panelsOf = (state) => extractPanels(skeletonOf(state)).panels;

    it("lie inside the opening the whole face would have, with a bar between them", () => {
      for (const base of ["cube", "dodecahedron", "rhombictriaconta"]) for (const subdivStyle of ["grid", "radial"]) for (const generator of [polygon, ellipse]) {
        const [panel] = panelsOf({ base, circumdiameterMm: 200, subdiv: 1, subdivStyle });
        // A wide Border, whose bars are wider than they have to be, and a thin one that needs the least.
        for (const [border, least] of [[0.4, 2], [0.03, 6]]) {
          const cells = dividedOpenings(panel, generator, border, 4.5, least), gaps = [];
          assert.equal(cells.length, panel.faces.length);
          const m = centroid(panel.outline), whole = panel.outline.map((p) => p.map((x, k) => m[k] + (x - m[k]) * (1.0001 - border)));
          for (const [i, cell] of cells.entries()) {
            assert.ok(cell.every((q) => pointInPoly(q, whole)), `${base} ${subdivStyle}: inside the border`);
            for (const other of cells.slice(i + 1)) {
              assert.ok(!polysOverlap(cell, other), `${base} ${subdivStyle}: openings run together`);
              // From each corner to the nearest point of the other's sides.
              gaps.push(Math.min(...[[cell, other], [other, cell]].flatMap(([P, Q]) => P.map((p) => { const q = nearestOn(Q, p); return Math.hypot(p[0] - q[0], p[1] - q[1]); }))));
            }
          }
          const gap = Math.min(...gaps);
          assert.ok(gap > least - 1e-6, `${base} ${subdivStyle}: a ${gap} mm bar`);
          if (generator === polygon && least === 6) assert.ok(gap < 6.01, `${base} ${subdivStyle}: ${gap} mm, so the least doesn't apply`);
        }
      }
    });

    it("need no wider a border than the whole face, whichever way it's divided", () => {
      const need = (state) => cut({ ...RHOMBIC, ...state }, { ...clips, openings: { generator: polygon, borderFraction: 0.05, filletMm: 4.5 } }).stats.minBorderFraction;
      const whole = need({});
      for (const state of [{ subdiv: 1, subdivStyle: "grid" }, { subdiv: 1, subdivStyle: "radial" }, { subdiv: 2, subdivStyle: "grid" }]) {
        assert.ok(need(state) < whole + 0.005, `${JSON.stringify(state)}: ${need(state)}, not ${whole}`);
      }
    });

    it("leaves faces that aren't divided, and dented ones, as they were", () => {
      const [panel] = panelsOf(RHOMBIC);
      assert.deepEqual(dividedOpenings(panel, polygon, 0.4, 4.5, 2), panelOpenings(panel, polygon, 0.4, 4.5));
      const dented = { outline: [[0, 0], [20, 0], [20, 20], [10, 5]], faceRings2d: [[[0, 0], [20, 0], [10, 5]], [[20, 0], [20, 20], [10, 5]]] };
      assert.deepEqual(dividedOpenings(dented, polygon, 0.4, 1, 2), panelOpenings(dented, polygon, 0.4, 1));
    });

    it("offers no Border that would leave a face without any opening", () => {
      const at = (state, sheetMm, borderFraction, clipPlace) => cut(state, { join: "clips", clipPlace, sheetMm, openings: { generator: polygon, borderFraction, filletMm: 4.5 } });
      const cube = { base: "cube", circumdiameterMm: 100, subdiv: 1, subdivStyle: "radial" };
      // From 65% on, its cells are too small to open: that's not a way to open them.
      const shut = at(cube, 6, 0.36, "middle");
      assert.equal(shut.stats.filledPanels, 6);
      assert.equal(shut.stats.minBorderFraction, Infinity);
      assert.doesNotMatch(shut.warnings.join(" "), /raise Border/);
      for (const [sheetMm, clipPlace] of [[2, "middle"], [3, "middle"], [3, "intersections"]]) {
        const res = at(cube, sheetMm, 0.1, clipPlace), need = res.stats.minBorderFraction, open = (b) => at(cube, sheetMm, b, clipPlace).parts.filter((p) => p.kind === "panel" && !p.filled).length;
        assert.equal(Math.round(need * 100) / 100, need, "in whole percent, as it's offered");
        assert.equal(open(need), 6, `${need} opens them`);
        assert.equal(open(need - 0.01), 0, "and nothing less does");
      }
    });

    it("says when sub-faces come out too small to open", () => {
      const openings = { generator: polygon, borderFraction: 0.6, filletMm: 4.5 };
      const res = cut({ ...RHOMBIC, subdiv: 2, subdivStyle: "radial" }, { ...clips, openings });
      assert.match(res.warnings.join(" "), /960 sub-faces are too small to open/);
      assert.equal(res.stats.filledPanels, 0);
    });
  });

  describe("sanded edges", () => {
    const D3 = { dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], sub: (a, b) => a.map((x, i) => x - b[i]) };
    const sanded = (state, opts) => cut(state, { join: "clips", clipPlace: "intersections", edges: "sanded", ...opts });
    const panelsIn = (res) => res.parts.filter((p) => p.kind === "panel");
    /** Panels as they are once sanded: outline of the inside face, and of the outside one, in the panel's frame. */
    const bodiesOf = (res) => panelsIn(res).map((p) => {
      const own = (pts) => pts.map(([x, y]) => [-x, y]).reverse();
      return { panel: res.extracted.panels[p.panel], outline: own(p.sanded ?? p.paths[0].pts), top: p.sanded && own(p.paths[0].pts) };
    });

    it("cuts panels larger by what closes the seam, and says how far to tilt", () => {
      const state = { base: "rhombictriaconta", circumdiameterMm: 135 }, res = sanded(state, { sheetMm: 2 });
      const { angles, addMm, marked } = res.stats.sanding;
      assert.deepEqual(angles, [18], "half of what is left of 180° after 144°");
      assert.equal(marked, false, "one angle needs no marks");
      assert.ok(Math.abs(addMm[0] - 2 * Math.tan(Math.PI / 10)) < 1e-6);
      const plain = cut(state, { join: "clips", clipPlace: "intersections", sheetMm: 2 });
      for (const [i, p] of panelsIn(res).entries()) {
        const was = panelsIn(plain)[i];
        assert.deepEqual(p.paths.slice(1), was.paths.slice(1), "slots and marks stay where they were");
        const [a, b] = [p, was].map((x) => area(x.paths[0].pts)), rim = 4 * res.extracted.joints[0].lengthMm * addMm[0];
        assert.ok(a - b > 0.95 * rim && a - b < 1.1 * rim);
        for (const q of p.sanded) assert.ok(insetEdges(was.paths[0].pts, was.paths[0].pts.map(() => -1e-6)).length && Math.abs(Math.min(...was.paths[0].pts.map((v, k, P) => {
          const w = P[(k + 1) % P.length], l = Math.hypot(w[0] - v[0], w[1] - v[1]);
          return ((w[0] - v[0]) * (q[1] - v[1]) - (w[1] - v[1]) * (q[0] - v[0])) / l;
        }))) < 1e-6, "sanded back to the face itself");
      }
    });

    it("closes every seam on the outside", () => {
      for (const state of [{ base: "dodecahedron" }, { base: "cube" }, { base: "icosahedron" }, { base: "rhombictriaconta" }]) {
        const res = sanded({ circumdiameterMm: 200, ...state }, { sheetMm: 3 });
        const at = new Map(bodiesOf(res).map((b) => [b.panel.id, b.top.map((q) => fromFaceFrame(b.panel.frame, ...q).map((v, k) => v + 3 * b.panel.frame.normal[k]))]));
        for (const j of res.extracted.joints) {
          // The middle of the seam lies on the outer edge of both panels.
          const near = (id, p) => Math.min(...at.get(id).map((a, k, ring) => {
            const d = D3.sub(ring[(k + 1) % ring.length], a), f = Math.max(0, Math.min(1, D3.dot(D3.sub(p, a), d) / D3.dot(d, d)));
            return Math.hypot(...D3.sub(p, a.map((x, i) => x + d[i] * f)));
          }));
          const { outline: P, frame } = res.extracted.panels[j.a], mid = [0, 1].map((k) => (P[j.ea][k] + P[(j.ea + 1) % P.length][k]) / 2);
          const n = res.extracted.panels[j.b].frame.normal, sum = frame.normal.map((x, i) => x + n[i]);
          const seam = fromFaceFrame(frame, ...mid).map((x, i) => x + (3 * sum[i]) / (1 + D3.dot(frame.normal, n)));
          for (const id of [j.a, j.b]) assert.ok(near(id, seam) < 1e-6, `${state.base}: ${near(id, seam)} mm open`);
        }
      }
    });

    it("never runs one panel into another", () => {
      // Four and more round a vertex, vertices all but split in two, valleys, and seams that run on past a vertex.
      for (const state of [{ base: "cuboctahedron" }, { base: "cuboctahedron", jitter: 0.3 }, { base: "icosidodeca", spike: 0.8 }, { base: "octahedron", subdiv: 1, soften: 0.5 }, { base: "random", seed: 3, points: 18 }]) {
        for (const sheetMm of [2, 5]) {
          const res = sanded({ circumdiameterMm: 260, ...state }, { sheetMm, join: "ties" });
          assert.ok(panelsIn(res).some((p) => p.sanded));
          assert.equal(panelClashes(bodiesOf(res), sheetMm).overlap, 0, `${JSON.stringify(state)}, ${sheetMm} mm`);
        }
      }
    });

    it("leaves valleys, fingers and edges too sharp for a sander square", () => {
      const spiky = sanded({ base: "icosidodeca", spike: 0.8, circumdiameterMm: 260 }, { sheetMm: 2 });
      const { joints } = spiky.extracted;
      assert.ok(joints.some((j) => j.reflex) && spiky.stats.sanding.marked, "so the others are marked");
      const steep = sanded({ base: "tetrahedron", circumdiameterMm: 160 }, {});
      assert.ok(panelsIn(steep).every((p) => !p.sanded));
      assert.match(steep.warnings.join(" "), /past 45°/);
      assert.deepEqual(sanded({ base: "cube", circumdiameterMm: 140 }, { join: "fingers" }).parts, cut({ base: "cube", circumdiameterMm: 140 }, { join: "fingers" }).parts);
      assert.equal(sanded({ base: "cube", circumdiameterMm: 140 }, {}).stats.sanding.angles[0], 45);
    });

    it("marks each edge with its angle when they differ", () => {
      const state = { base: "icosahedron", truncate: 25, circumdiameterMm: 270 };
      const marks = (opts) => panelsIn(sanded(state, opts)).reduce((n, p) => n + p.paths.filter((x) => x.layer === "mark").length, 0);
      const res = sanded(state, {});
      assert.equal(res.stats.sanding.angles.length, 2);
      assert.doesNotMatch(res.warnings.join(" "), /sanding angle/);
      const square = panelsIn(cut(state, { join: "clips", clipPlace: "intersections" })).reduce((n, p) => n + p.paths.filter((x) => x.layer === "mark").length, 0);
      assert.ok(marks({}) > square);
      assert.equal(marks({ labels: false }), 0);
    });

    it("boxes the edge numbers when angles stand beside them, with the angles outside", () => {
      const strokes = (p) => p.paths.filter((x) => x.layer === "mark").map((x) => x.pts);
      const closed = (q) => q.length === 5 && Math.hypot(q[0][0] - q[4][0], q[0][1] - q[4][1]) < 1e-9;
      /** Closed strokes with others well inside them, which no glyph has. */
      const boxes = (p) => strokes(p).filter((b) => closed(b) && strokes(p).some((q) => q !== b && q.every((v) => pointInPoly(v, b)) && !q.some((v) => Math.min(...b.slice(1).map((e, i) => {
        const o = b[i], l = Math.hypot(e[0] - o[0], e[1] - o[1]);
        return Math.abs((e[0] - o[0]) * (v[1] - o[1]) - (e[1] - o[1]) * (v[0] - o[0])) / l;
      })) < 0.5)));
      const res = sanded({ base: "icosahedron", truncate: 25, circumdiameterMm: 270 }, {});
      let degrees = 0;
      for (const p of panelsIn(res)) {
        const own = boxes(p);
        assert.equal(own.length, res.extracted.panels[p.panel].outline.length, `${p.name}: a box for each edge`);
        // The ° is the one glyph this small.
        const rings = strokes(p).filter((q) => closed(q) && Math.hypot(q[0][0] - q[1][0], q[0][1] - q[1][1]) < 1);
        degrees += rings.length;
        for (const r of rings) assert.ok(!own.some((b) => pointInPoly(r[0], b)), `${p.name}: an angle in a box`);
      }
      assert.ok(degrees > 0);
      const one = sanded({ base: "rhombictriaconta", circumdiameterMm: 200 }, {});
      assert.equal(one.stats.sanding.marked, false);
      assert.ok(panelsIn(one).every((p) => !boxes(p).length), "one angle for all: nothing to tell apart");
    });

    it("keeps the letters whose dot says which way round a connector goes", () => {
      const openings = { generator: OPENING_GENERATORS.polygon, borderFraction: 0.34, filletMm: 5 };
      const res = sanded({ base: "rhombicosidodeca", circumdiameterMm: 178.6 }, { sheetMm: 2, clipsBy: "print", clipSize: "small", clipWidthMm: 5, openings });
      const five = panelsIn(res).filter((p) => res.extracted.panels[p.panel].outline.length === 5);
      assert.equal(five.length, 12);
      // An A's outer stroke is the only open one of five points.
      for (const p of five) assert.equal(p.paths.filter(({ layer, pts: q }) => layer === "mark" && q.length === 5 && Math.hypot(q[0][0] - q[4][0], q[0][1] - q[4][1]) > 0.1).length, 5, p.name);
    });
  });

  describe("sprues", () => {
    const D3 = { sub: (a, b) => a.map((x, i) => x - b[i]) };
    const bed = PRINT_BEDS["prusa-core-one"];
    const printed = { join: "clips", sheetMm: 3, clipWidthMm: 4, clipSize: "medium", gripMm: 0.35 };
    const connectors = { ...printed, clipPlace: "intersections" }, clips = { ...printed, clipPlace: "middle", clipsBy: "print" };
    const plated = async (state, opts) => {
      await loadCsg();
      return buildConnectors(cut(state, { ...opts, sprues: true }), buildSolid, joinSolids);
    };
    /** How many separate pieces a mesh is. */
    const pieces = ({ indices }) => {
      const to = new Map(), root = (v) => { while (to.get(v) !== v) v = to.get(v); return v; };
      for (const v of indices) to.set(v, v);
      for (let k = 0; k < indices.length; k += 3) for (const q of [indices[k + 1], indices[k + 2]]) to.set(root(indices[k]), root(q));
      return new Set([...to.keys()].map(root)).size;
    };

    /** Edges with no triangle on their other side. */
    const openEdges = ({ indices }) => {
      const seen = new Set();
      for (let k = 0; k < indices.length; k += 3) for (let e = 0; e < 3; e++) seen.add(`${indices[k + e]} ${indices[k + ((e + 1) % 3)]}`);
      return [...seen].filter((e) => !seen.has(e.split(" ").reverse().join(" "))).length;
    };

    it("make each plate one piece, on the bed, touching parts only by points", async () => {
      for (const [base, opts] of [["rhombictriaconta", connectors], ["octahedron", connectors], ["icosidodeca", clips], ["dodecahedron", clips]]) {
        const { plates, dims } = await plated({ base, circumdiameterMm: 200 }, opts);
        for (const plate of plates) {
          const { sprue, items } = plate, name = `${base} ${plate.letter}`;
          assert.ok(sprue.runners >= items.length - 1, name);
          assert.equal(sprue.loose, 0, name);
          assert.equal(pieces(plate.mesh), 1, name);
          assert.equal(openEdges(plate.mesh), 0, name);
          assert.equal(plateMesh(plate, dims.t).indices.length, plate.mesh.indices.length);
          const { positions: P } = plate.mesh;
          for (let k = 0; k < P.length; k += 3) assert.ok(P[k] > 0.9 && P[k] < bed.w - 0.9 && P[k + 1] > 0.9 && P[k + 1] < bed.h - 0.9 && P[k + 2] > -1e-6, name);
          const cores = items.flatMap(({ part, tf }) => part.feet.map((ring) => offsetPolygon(ring.map((p) => apply(tf, p)), -0.5)));
          for (const { pts } of sprue.part.paths) for (const q of pts) assert.ok(!cores.some((c) => pointInPoly(q, c)), `${name}: no more than a point goes in`);
        }
      }
    });

    it("make a pattern: one in the same place in every gap of a row, and the rows tied at both ends", () => {
      const at = ({ part, tf }) => part.feet.map((ring) => ring.map((p) => apply(tf, p)));
      const mid = (pts) => { const b = bbox(pts); return [(b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2]; };
      for (const [state, opts] of [
        // The plate of five rows of 11 and one of 5 that had its row ends joined twice.
        [{ base: "dodecahedron", truncate: 100 / 3, circumdiameterMm: 200 }, { ...connectors, clipSize: "small", clipWidthMm: 5 }],
        [{ base: "icosahedron", truncate: 100 / 3, circumdiameterMm: 200 }, connectors],
        [{ base: "icosidodeca", circumdiameterMm: 200 }, clips],
        [{ base: "icosahedron", truncate: 20, circumdiameterMm: 300 }, { ...clips, clipSize: "large" }],
      ]) {
        for (const { letter, items, sprue } of cut(state, { ...opts, sprues: true }).plates) {
          const name = `${state.base} ${letter}`, covers = items.map(at), runs = sprue.part.paths.slice(0, sprue.runners).map((x) => x.pts);
          const holds = runs.map((pts) => covers.flatMap((rings, i) => (rings.some((r) => polysOverlap(pts, r)) ? [i] : [])));
          const rows = [];
          items.forEach(({ row }, i) => (rows[row] ??= []).push(i));
          assert.ok(rows.length > 2, name);
          const seen = new Map();
          for (const row of rows) for (const [k, j] of row.slice(1).entries()) {
            const i = row[k], both = runs.filter((_, n) => holds[n].includes(i) && holds[n].includes(j));
            assert.equal(both.length, 1, `${name}: gap ${i}-${j}`);
            const [here, next, run] = [mid(covers[i].flat()), mid(covers[j].flat()), mid(both[0])];
            const gap = [items[i].tf.a, items[j].tf.a, items[i].part.name, items[j].part.name, ...next.map((x, d) => (x - here[d]).toFixed(1))].join(" ");
            const place = run.map((x, d) => x - here[d]), was = seen.get(gap) ?? place;
            seen.set(gap, was);
            assert.ok(Math.hypot(place[0] - was[0], place[1] - was[1]) < 0.02, `${name}: gap ${i}-${j} is like another, its runner isn't`);
          }
          // Part to part at the ends of the rows, or upright from runner to runner in their end gaps.
          const spans = rows.slice(1).flatMap((row, r) => (opts === clips || opts.clipPlace === "middle"
            ? [[row[0], row[1]], [row.at(-2), row.at(-1)]].map(([i, j]) => runs.some((pts, n) => {
              const b = bbox(pts), [x, y] = mid(pts), [a, c] = [i, j].map((k) => bbox(covers[k].flat()));
              return !holds[n].length && b.maxX - b.minX < 3.01 && x > a.maxX - 1 && x < c.minX + 1 && y < a.minY + 3 && y > bbox(covers[rows[r][0]].flat()).minY;
            }))
            : [row[0], row.at(-1)].map((i) => holds.some((h) => h.includes(i) && h.some((j) => items[j].row === r)))));
          assert.ok(spans.every(Boolean), `${name}: ${spans}`);
          assert.equal(sprue.runners, items.length - rows.length + spans.length, `${name}: and no more`);
        }
      }
    });

    it("start from the middle of what two facing sides have in common", () => {
      const beside = block(35);
      beside.tf.t[1] = 54;
      const { part, runners } = spruesFor([block(20), beside], bed);
      assert.equal(runners, 1, "there's no room for a second hold away from the first");
      const b = bbox(part.paths[0].pts);
      assert.ok(Math.abs((b.minY + b.maxY) / 2 - 57) < 1e-6 && Math.abs((b.minX + b.maxX) / 2 - 32.5) < 1e-6);
    });

    it("tie two rows once where there is one gap to do it in", () => {
      // Held by their undersides only, like clips.
      const under = (x, y, row) => ({ part: { feet: [[[0, 0], [10, 0], [10, 10], [0, 10]]], grab: [[[0, 0], [10, 0]]] }, tf: { a: 0, t: [x, y] }, row });
      const { runners, loose } = spruesFor([under(20, 20, 0), under(36, 20, 0), under(20, 40, 1), under(36, 40, 1)], bed);
      assert.deepEqual([runners, loose], [3, 0]);
    });

    it("have clips lie the same way up, unless turning some leaves fewer loose", () => {
      const angles = (plate) => new Set(plate.items.map(({ tf }) => tf.a.toFixed(6))).size;
      const regular = [{ base: "octahedron", circumdiameterMm: 200 }, { ...clips, sheetMm: 5, clipWidthMm: 5 }];
      for (const plate of cut(regular[0], { ...regular[1], sprues: true }).plates) assert.deepEqual([angles(plate), plate.sprue.loose], [1, 0]);
      assert.ok(cut(...regular).plates.some((p) => angles(p) > 1), "they nest without sprues");
      const [, spiky] = cut({ base: "icosahedron", spike: 1.5, circumdiameterMm: 200 }, { ...clips, clipSize: "large", sprues: true }).plates;
      assert.ok(angles(spiky) > 1 && spiky.sprue.loose <= 10, `${spiky.sprue.loose} loose`);
    });

    it("come out in as many pieces as they say", async () => {
      for (const [state, opts] of [
        // Clips whose back is a little behind the outline, where the chamfer swallows a short edge.
        [{ base: "icosahedron", spike: 0.608, jitter: 0.27, circumdiameterMm: 259 }, { ...clips, sheetMm: 1, clipWidthMm: 3, clipSize: "auto" }],
        // Joining these leaves specks with no volume on the bed.
        [{ base: "icosahedron", spike: 2.024, truncate: 26, circumdiameterMm: 300 }, { ...connectors, clipWidthMm: 3, gripMm: 0 }],
      ]) {
        const joined = (await plated(state, opts)).plates.filter((p) => p.sprue);
        assert.ok(joined.length > 0);
        for (const { letter, mesh, sprue } of joined) assert.equal(pieces(mesh), 1 + sprue.loose, `${state.base} ${letter}`);
      }
    });

    it("leave the parts themselves as they are", () => {
      for (const opts of [connectors, clips]) {
        const [on, off] = [true, false].map((sprues) => cut({ base: "octahedron", circumdiameterMm: 200 }, { ...opts, sprues }));
        assert.ok(off.plates.every((p) => !("sprue" in p)));
        assert.deepEqual(on.connectorKinds.map((k) => k.solids), off.connectorKinds.map((k) => k.solids));
        const shapes = (res) => res.parts.filter((p) => p.kind !== "connector").map((p) => p.paths);
        assert.deepEqual(shapes(on), shapes(off));
      }
    });

    it("hold up the ends of steep tabs with posts, clear of the base but for a point", () => {
      const postsOn = (res) => res.plates.find((p) => p.letter === "connectors").sprue.posts;
      assert.equal(postsOn(cut({ base: "rhombictriaconta", circumdiameterMm: 200 }, { ...connectors, sprues: true })), 0);
      const res = cut({ base: "octahedron", circumdiameterMm: 200 }, { ...connectors, sheetMm: 5, clipWidthMm: 5, sprues: true });
      const [kind] = res.connectorKinds;
      assert.ok(kind.posts.length >= kind.con.arms.length);
      assert.equal(postsOn(res), kind.posts.length * 6);
      const top = Math.max(...kind.solids.flat(2).map((p) => p[2]));
      for (const { solids: [post], foot } of kind.posts) {
        const zs = post.flat().map((p) => p[2]);
        assert.ok(Math.abs(Math.min(...zs)) < 1e-9 && Math.max(...zs) > 2 && Math.max(...zs) < top);
        assert.ok(!foot.some((q) => pointInPoly(q, kind.con.plate)), "stands beside the base");
        const b = bbox(foot);
        assert.ok(Math.min(b.maxX - b.minX, b.maxY - b.minY) >= 2, "on a foot that holds");
      }
    });

    it("reach the tab with every post, also where its cut-back end is narrower", () => {
      const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
      let posts = 0;
      for (const seed of [1, 4, 5]) {
        const res = cut({ base: "random", seed, points: 10, circumdiameterMm: 260 }, { ...connectors, clipSize: "large", sheetMm: 6, sprues: true });
        for (const { con, solids, posts: own } of res.connectorKinds) {
          for (const { solids: [post] } of own) {
            const pts = post.flat(), top = Math.max(...pts.map((p) => p[2])), ring = pts.filter((p) => p[2] > top - 1e-6);
            const tip = [0, 1, 2].map((k) => (Math.min(...ring.map((p) => p[k])) + Math.max(...ring.map((p) => p[k]))) / 2);
            // Inside the tab itself, a convex solid: behind every one of its triangles.
            const within = solids.some((tris) => tris.every(([a, b, c]) => {
              const [u, v] = [D3.sub(b, a), D3.sub(c, a)], n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
              return dot3(D3.sub(tip, a), n) < 1e-9;
            }));
            assert.ok(within, `seed ${seed}: a post ends beside its tab`);
            assert.ok(con.arms.some((a) => dot3(D3.sub(tip, a.c3), a.n3) > 0), "above the foot");
            posts++;
          }
        }
      }
      assert.ok(posts > 100);
    });

    const block = (x, more) => ({ part: { feet: [[[0, 0], [10, 0], [10, 10], [0, 10]]], grab: [[[10, 0], [10, 10]], [[0, 10], [0, 0]]], ...more }, tf: { a: 0, t: [x, 50] } });
    it("say how many parts nothing could be joined to", () => {
      const { runners, loose } = spruesFor([block(20), block(35), block(150)], bed);
      assert.deepEqual([runners, loose], [2, 1], "two holds between near ones, none across the bed");
      assert.equal(spruesFor([block(20), block(150)], bed), null);
      // The plates' own warning, whether a plate got any sprues or none.
      const plate = (xs) => { const items = xs.map((x) => block(x)); return { items, sprue: spruesFor(items, bed) }; };
      assert.equal(looseParts([plate([20, 35]), plate([20, 35, 150]), plate([20, 150]), plate([20]), { items: [block(20), block(150)] }]), 2);
      assert.equal(looseWarning(0), null);
      const spiky = { base: "octahedron", spike: 1.5, circumdiameterMm: 200 }, res = cut(spiky, { ...clips, sprues: true });
      assert.ok(res.stats.looseParts > 0);
      assert.ok(res.warnings.includes(looseWarning(res.stats.looseParts)), res.warnings.join(" | "));
      assert.doesNotMatch(cut(spiky, clips).warnings.join(" "), /loose/, "only with sprues");
    });

    it("keep off the bar that joins a post to its part", () => {
      const link = [[12, -4], [13, -4], [13, 11], [12, 11]], foot = [[11, 11], [14, 11], [14, 14], [11, 14]];
      const items = [block(20, { posts: [{ solids: [], foot, link }] }), block(45)];
      const { part, runners, loose } = spruesFor(items, bed), bar = link.map((p) => apply(items[0].tf, p));
      assert.equal(loose, 0);
      for (const { pts } of part.paths.slice(0, runners)) assert.ok(!polysOverlap(pts, bar));
    });

    it("come out the same whatever the rounding noise", () => {
      let seed = 1;
      const jog = (p) => p.map((x) => { seed = (seed * 48271) % 2147483647; return x + (seed / 2147483647 - 0.5) * 2e-12 * Math.max(1, Math.abs(x)); });
      const drawn = (sprue) => sprue.part.paths.map(({ pts }) => pts.map((p) => p.map((x) => Math.round(x * 100) / 100 + 0)));
      for (const [state, opts] of [[{ base: "cube", truncate: 20, circumdiameterMm: 200 }, clips], [{ base: "octahedron", circumdiameterMm: 200 }, connectors], [{ base: "icosidodeca", circumdiameterMm: 200 }, clips]]) {
        for (const { items, sprue } of cut(state, { ...opts, sprues: true }).plates) {
          const moved = items.map(({ part, tf, row }) => ({
            row,
            part: { ...part, grab: part.grab.map((e) => e.map(jog)), feet: part.feet.map((r) => r.map(jog)), posts: part.posts?.map((x) => ({ ...x, foot: x.foot.map(jog), link: x.link.map(jog) })) },
            tf: { a: jog([tf.a])[0], t: jog(tf.t) },
          }));
          const [was, now] = [sprue, spruesFor(moved, bed)].map(drawn);
          assert.equal(now.length, was.length);
          now.forEach((ring, i) => ring.forEach((p, k) => assert.ok(Math.hypot(p[0] - was[i][k][0], p[1] - was[i][k][1]) < 0.02, `${state.base}: runner ${i} moved`)));
        }
      }
    });
  });

  describe("eased corners", () => {
    const D3 = { dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], sub: (a, b) => a.map((x, i) => x - b[i]) };
    /** The sharpest a closed path turns at one point, in degrees. */
    const sharpest = (pts) => Math.max(...pts.map((p, i) => {
      const a = pts[(i - 1 + pts.length) % pts.length], b = pts[(i + 1) % pts.length];
      const u = [p[0] - a[0], p[1] - a[1]], v = [b[0] - p[0], b[1] - p[1]];
      return (Math.abs(Math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1])) * 180) / Math.PI;
    }));
    const openings = { generator: OPENING_GENERATORS.polygon, borderFraction: 0.5, filletMm: 0 };

    it("leaves no sharp corner on a panel, a slot or an opening", () => {
      for (const kerfMm of [0, 0.15]) {
        const opts = { join: "clips", clipPlace: "intersections", sheetMm: 2, clipWidthMm: 4, kerfMm, openings };
        const state = { base: "rhombictriaconta", circumdiameterMm: 200 };
        const [eased, sharp] = [0.5, 0].map((cornerMm) => cut(state, { ...opts, cornerMm }).parts.filter((p) => p.kind === "panel"));
        for (const [i, p] of eased.entries()) {
          const paths = p.paths.filter((x) => x.layer === "cut"), was = sharp[i].paths.filter((x) => x.layer === "cut");
          assert.equal(paths.length, was.length);
          assert.ok(paths.length > 5, "with its opening");
          for (const [k, { pts }] of paths.entries()) {
            assert.ok(sharpest(pts) < 50 && sharpest(was[k].pts) > 60, `${sharpest(pts)}°`);
            const off = 1 - Math.abs(area(pts) / area(was[k].pts));
            assert.ok(off > 0 && off < 0.02, `only just: ${off}`);
          }
        }
      }
    });

    it("eases openings whose Fillet is smaller, and leaves larger ones", () => {
      /** The tightest a path curves: its length over how far it turns, where it turns 60° or more. */
      const tightest = (pts) => Math.min(...pts.map((_, i) => {
        let turned = 0, l = 0;
        for (let k = 0; k < pts.length && turned < Math.PI / 3; k++) {
          const [a, b, c] = [0, 1, 2].map((n) => pts[(i + k + n) % pts.length]), u = [b[0] - a[0], b[1] - a[1]], v = [c[0] - b[0], c[1] - b[1]];
          turned += Math.abs(Math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1]));
          l += Math.hypot(...v);
        }
        return l / turned;
      }));
      for (const subdiv of [0, 1]) for (const [filletMm, kerfMm, least] of [[0.1, 0, 0.45], [0.2, 0.2, 0.35], [0.1, 0.4, 0.25], [1, 0, 0.45]]) {
        const res = cut({ base: "cube", circumdiameterMm: 200, subdiv }, { join: "ties", sheetMm: 2, kerfMm, cornerMm: 0.5, openings: { ...openings, filletMm } });
        const holes = res.parts.flatMap((p) => p.paths.filter((x) => x.layer === "cut").slice(1)).map((x) => x.pts).filter((pts) => Math.abs(area(pts)) > 60);
        assert.ok(holes.length >= 6);
        for (const pts of holes) assert.ok(tightest(pts) > least, `Fillet ${filletMm}, Kerf ${kerfMm}: ${tightest(pts)} mm`);
      }
    });

    it("eases a printed tab with its slot, so the whole tab still goes in", () => {
      const state = { base: "random", circumdiameterMm: 260 };
      for (const clipWidthMm of [2, 4]) {
        const res = cut(state, { join: "clips", clipPlace: "intersections", sheetMm: 2, clipWidthMm, clearanceMm: 0.1, cornerMm: 0.5 });
        for (const arm of res.connectorKinds.flatMap((k) => k.uses.flatMap((u) => u.con.arms))) {
          const holes = res.parts.find((p) => p.panel === arm.panel.id).paths.slice(1).filter((p) => p.layer === "cut");
          const { u, w, origin } = arm.panel.frame, on = (p) => [D3.dot(D3.sub(p, origin), u), D3.dot(D3.sub(p, origin), w)];
          const slot = holes.find(({ pts }) => { const [x, y] = centroid(pts); return Math.hypot(x + arm.center[0], y - arm.center[1]) < 0.3; });
          assert.ok(slot);
          const con = res.connectorKinds.flatMap((k) => k.uses).find((x) => x.con.arms.includes(arm)).con;
          const axes = [arm.g3, arm.h3].map((d) => D3.sub(con.world(d), con.world([0, 0, 0]))), mid = on(con.world(arm.c3));
          const [g, h] = axes.map((d) => [D3.dot(d, u), D3.dot(d, w)]);
          for (const [x, y] of roundCorners(arm.shape.ring(), arm.shape.radii)) {
            const [p, q] = [0, 1].map((k) => mid[k] + g[k] * x + h[k] * y);
            assert.ok(pointInPoly([-p, q], slot.pts), "the tab catches");
          }
        }
      }
    });

    it("keeps slots square for clips cut from the sheet, whose tabs are", () => {
      const at = (clipsBy, cornerMm) => cut({ base: "dodecahedron", circumdiameterMm: 200 }, { join: "clips", clipsBy, cornerMm, gripMm: 0.2 });
      const slot = (res) => res.parts.find((p) => p.kind === "panel").paths[1].pts;
      assert.deepEqual(slot(at("cut", 0.5)), slot(at("cut", 0)));
      assert.ok(slot(at("print", 0.5)).length > 4);
      const clip = (cornerMm) => at("cut", cornerMm).parts.find((p) => p.kind === "clip").paths[0].pts.length;
      assert.equal(clip(0.5) - clip(0), 4 * 3, "but the four corners at the tips are eased");
      assert.deepEqual(at("print", 0.5).parts.filter((p) => p.kind === "clip"), at("print", 0).parts.filter((p) => p.kind === "clip"));
    });
  });

  it("glues edges too short for a joint", () => {
    // 3 mm sheet: joints need 2·6 + 2·3 = 18 mm of edge.
    const small = cut({ base: "cube", circumdiameterMm: 25 }, { join: "clips" });
    assert.equal(small.stats.glued, 12);
    assert.deepEqual(small.stats.clips, {});
    assert.equal(small.parts.filter((p) => p.kind === "clip").length, 0);
    assert.match(small.warnings.join(" "), /too short for a joint: glue them/);
    const big = cut({ base: "cube", circumdiameterMm: 140 }, { join: "clips" });
    assert.equal(big.stats.glued, 0);
  });

  it("closes whole faces when no Border clears the joints", () => {
    const res = cut(
      { base: "icosidodeca", circumdiameterMm: 100 },
      { join: "clips", openings: { generator: OPENING_GENERATORS.polygon, borderFraction: 0.36, filletMm: 4.5 } },
    );
    assert.ok(res.stats.minBorderFraction > 0.9);
    // One face has only glued edges, so nothing asks it to close.
    assert.equal(res.stats.filledPanels, 31);
    assert.match(res.warnings[0], /31 faces are cut closed so their openings stay clear of the joints$/);
  });
});

describe("sheet fold mode", () => {
  it("folds a spanning forest: folds = panels − nets", () => {
    for (const base of ["icosahedron", "dodecahedron", "icosidodeca"]) {
      const res = buildSheet(skeletonOf({ base, circumdiameterMm: 180 }), { mode: "fold", join: "flaps", board: falcon });
      assert.equal(res.stats.folds, res.stats.panels - res.stats.nets, base);
    }
  });

  it("fits flaps on the board together, not one at a time", () => {
    const res = buildSheet(skeletonOf({ base: "icosidodeca", circumdiameterMm: 100 }), {
      mode: "fold",
      join: "flaps",
      board: BOARD_PROFILES.a4,
    });
    assert.ok(!res.warnings.some((w) => /larger than the board/.test(w)), res.warnings.join(" | "));
  });

  it("sews open edges as seams or darts whose allowances clear every face", () => {
    const cases = [
      ["cube", { base: "cube" }],
      ["icosahedron", { base: "icosahedron" }],
      ["dodecahedron", { base: "dodecahedron" }],
      ["geodesic", { base: "icosahedron", subdiv: 1, soften: 1 }],
    ];
    for (const [name, state] of cases) {
      const res = buildSheet(skeletonOf({ ...state, circumdiameterMm: 160 }), { mode: "fold", join: "sew", foldStyle: "mark", board: falcon });
      const st = res.stats;
      assert.equal(st.whipStitched, 0, `${name}: ${res.warnings.join(" | ")}`);
      assert.equal(st.seams + st.darts, st.openEdges, name);
      for (const net of res.parts.filter((p) => p.kind === "net")) {
        // Faces, allowances and darts: none overlaps another.
        const polys = net.faces;
        for (let i = 0; i < polys.length; i++) {
          for (let k = i + 1; k < polys.length; k++) assert.ok(!convexOverlap(polys[i], polys[k], 1e-3), `${name}: ${i} × ${k}`);
        }
      }
      for (const jn of res.joins.filter((x) => x.seam)) {
        const depth = Math.max(...jn.seam.profile.map((p) => p[1]));
        if (!jn.seam.dart) assert.ok(depth <= 6 + 1e-9 && depth >= 2, `${name}: allowance ${depth}`);
      }
    }
    // Stars: valleys are seams, one cone per point, and every edge gets an
    // allowance (folding across valleys left no room at the concave corners).
    const star = buildSheet(skeletonOf({ base: "dodecahedron", spike: 1, circumdiameterMm: 200 }), { mode: "fold", join: "sew", board: falcon });
    assert.equal(star.stats.whipStitched, 0, star.warnings.join(" | "));
    assert.ok(star.joins.filter((x) => x.joint.reflex).every((x) => !x.folded));
    // The dodecahedron's 36° notches between petals are too narrow for two
    // allowances: they stay as darts.
    const dodeca = buildSheet(skeletonOf({ base: "dodecahedron", circumdiameterMm: 160 }), { mode: "fold", join: "sew", board: falcon });
    assert.ok(dodeca.stats.darts > 0);
  });

  it("puts sewing holes on the stitch line, matching on both sides", () => {
    const res = buildSheet(skeletonOf({ base: "cube", circumdiameterMm: 160 }), { mode: "fold", join: "sew", sewHoles: true, board: falcon });
    const holes = res.parts.flatMap((p) => p.paths.filter((x) => x.closed && x.layer === "cut"));
    const perEdge = res.joins.filter((x) => x.seam).map((x) => Math.floor((x.joint.lengthMm - 4) / 5) + 1);
    assert.equal(holes.length, 2 * perEdge.reduce((a, b) => a + b, 0));
    assert.ok(!res.parts.some((p) => p.paths.some((x) => x.layer === "mark" && x.pts.length === 2 && Math.hypot(x.pts[1][0] - x.pts[0][0], x.pts[1][1] - x.pts[0][1]) === 2)));
  });

  it("numbers a seam on its allowance, off the face", () => {
    const res = buildSheet(skeletonOf({ base: "cube", circumdiameterMm: 160 }), { mode: "fold", join: "sew", board: falcon });
    for (const net of res.parts.filter((p) => p.kind === "net")) {
      const faces = net.faces.slice(0, net.panels.length);
      const strokes = net.paths.filter((x) => x.layer === "mark" && x.pts.length > 2);
      assert.ok(strokes.length > 0);
      for (const s of strokes) assert.ok(!s.pts.every((q) => faces.some((f) => pointInPoly(q, f))), "label on a face");
    }
  });

  it("centres the first net on the chosen face", () => {
    const sk = skeletonOf({ base: "icosidodeca", circumdiameterMm: 120 });
    for (const rootFace of [0, 7, 20]) {
      const res = buildSheet(sk, { mode: "fold", join: "tape", board: falcon, rootFace });
      const net = res.parts.find((p) => p.kind === "net" && p.name === "net 1");
      assert.ok(res.extracted.panels[net.panels[0]].faces.includes(rootFace), `face ${rootFace}`);
    }
  });
});

describe("sheet layout", () => {
  it("keeps parts on the board and apart", () => {
    const res = buildSheet(skeletonOf({ base: "octahedron", circumdiameterMm: 160 }), {
      mode: "cut", join: "fingers", sheetMm: 3, board: falcon, coupon: true,
    });
    for (const b of res.boards) {
      const hulls = b.items.map(({ part, tf }) => convexHull(part.paths.flatMap((p) => p.pts).map((q) => apply(tf, q))));
      for (const h of hulls) for (const [x, y] of h) assert.ok(x >= 0 && y >= 0 && x <= falcon.w && y <= falcon.h);
      for (let i = 0; i < hulls.length; i++)
        for (let j = i + 1; j < hulls.length; j++) assert.ok(!convexOverlap(hulls[i], hulls[j], 0), "parts overlap");
    }
  });

  it("writes a layered SVG in millimetres", () => {
    const res = buildSheet(skeletonOf({ base: "cube", circumdiameterMm: 100 }), {
      mode: "cut", join: "clips", sheetMm: 3, board: falcon,
    });
    const svg = boardSvg(res.boards[0], falcon);
    assert.match(svg, /width="381mm" height="305mm"/);
    assert.match(svg, /id="cut"[^>]*stroke="#FF0000"/);
    assert.match(svg, /id="mark"/);
  });
});
