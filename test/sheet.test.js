import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile } from "../src/compile.js";
import { DEFAULT_STATE } from "../src/schema.js";
import { OPENING_GENERATORS } from "../src/solid/shell.js";
import { extractPanels } from "../src/sheet/panels.js";
import { buildSheet, boardSvg, BOARD_PROFILES } from "../src/sheet/index.js";
import { area, apply, convexHull, edgeRect, convexOverlap, pointInPoly } from "../src/sheet/geom2.js";
import { plateMesh, weldPlates, PRINT_BEDS } from "../src/sheet/printclips.js";
import { printedClipSolid } from "../src/sheet/assembly.js";
import { chamferedPrism, clipPrism } from "../src/sheet/prism.js";
import { writeBinaryStl } from "../src/export/stl.js";
import { DEGENERATE_AREA2 } from "../src/mesh.js";
import { loadCsg, weldTouching } from "../src/solid/csg.js";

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

  it("places intersection clips symmetrically with every slot apart", () => {
    const res = cut({ base: "dodecahedron", circumdiameterMm: 200 }, { join: "clips", clipPlace: "intersections" });
    for (const jn of res.joins.filter((j) => j.kind === "clips")) {
      assert.equal(jn.at.length, 2);
      assert.ok(Math.abs(jn.at[0] + jn.at[1] - jn.joint.lengthMm) < 1e-9, "symmetric about the midpoint");
    }
    for (const part of res.parts.filter((p) => p.kind === "panel")) {
      const slots = part.paths.filter((p) => p.layer === "cut").slice(1).filter((p) => p.pts.length === 4).map((p) => p.pts);
      assert.equal(slots.length, 10);
      for (let i = 0; i < slots.length; i++) {
        for (let j = i + 1; j < slots.length; j++) assert.ok(!convexOverlap(slots[i], slots[j], 0), `${part.name} slots ${i}, ${j}`);
      }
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

  it("joins the clips at each intersection into one closed piece", async () => {
    await loadCsg();
    const res = cut({ base: "icosidodeca", circumdiameterMm: 220 }, { join: "clips", clipPlace: "intersections", clipSize: "large", clipWidthMm: 6 });
    const sk = skeletonOf({ base: "icosidodeca", circumdiameterMm: 220 });
    const { plates, welds, weldedClips, split } = weldPlates(res, sk, weldTouching, PRINT_BEDS["prusa-core-one"]);
    assert.equal(weldedClips, 120);
    assert.equal(welds.length, 30, "one piece per vertex");
    assert.equal(split, 0);
    for (const plate of plates) {
      const mesh = plateMesh(plate, 3);
      const { positions: P, indices } = mesh;
      const key = (k) => `${P[3 * k]},${P[3 * k + 1]},${P[3 * k + 2]}`;
      const edges = new Set();
      for (let t = 0; t < indices.length; t += 3) {
        for (let j = 0; j < 3; j++) edges.add(`${key(indices[t + j])}|${key(indices[t + ((j + 1) % 3)])}`);
      }
      let open = 0;
      for (const e of edges) {
        const [a, b] = e.split("|");
        if (!edges.has(`${b}|${a}`)) open++;
      }
      assert.equal(open, 0, `plate ${plate.letter} has open edges`);
      // float32 can lay a corner on the far edge of its triangle; the
      // triangles share their points, so the writer can flip that edge.
      const stl = new DataView(writeBinaryStl(mesh));
      let flat = 0;
      for (let t = 0; t < stl.getUint32(80, true); t++) {
        const p = Array.from({ length: 9 }, (_, k) => stl.getFloat32(84 + t * 50 + 12 + k * 4, true));
        const u = [p[3] - p[0], p[4] - p[1], p[5] - p[2]], v = [p[6] - p[0], p[7] - p[1], p[8] - p[2]];
        const a2 = Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]);
        if (a2 < DEGENERATE_AREA2) flat++;
      }
      assert.equal(flat, 0, `plate ${plate.letter} has a triangle with no area`);
    }
  });

  // Shapes whose clips used to stay loose or fall back to the middle.
  for (const [name, state, opts] of [
    ["rhombic triacontahedron", { base: "rhombictriaconta", circumdiameterMm: 135 }, { sheetMm: 2, clipWidthMm: 4, clipsPerEdge: 1 }],
    ["rhombic triacontahedron, 3 mm", { base: "rhombictriaconta", circumdiameterMm: 135 }, { sheetMm: 3, clipWidthMm: 4 }],
    ["cuboctahedron", { base: "cuboctahedron", circumdiameterMm: 150 }, {}],
    ["stella octangula", { base: "octahedron", spike: 1.732, circumdiameterMm: 220 }, {}],
    ["great dodecahedron", { base: "icosahedron", spike: 0.5628, circumdiameterMm: 220 }, { sheetMm: 2 }],
  ]) {
    it(`makes one piece per intersection: ${name}`, async () => {
      await loadCsg();
      const res = cut(state, { join: "clips", clipPlace: "intersections", ...opts });
      const sk = skeletonOf(state);
      const { welds, split } = weldPlates(res, sk, weldTouching, PRINT_BEDS["prusa-core-one"]);
      assert.equal(res.stats.offIntersection, 0);
      assert.equal(split, 0);
      const degree = new Map();
      for (const j of res.extracted.joints) for (const v of [j.v0, j.v1]) degree.set(v, (degree.get(v) ?? 0) + 1);
      assert.equal(welds.length, degree.size);
      for (const w of welds) assert.equal(w.clips.length, degree.get(w.vertex), "a clip from every edge");
    });
  }

  it("cuts each slot where its clip stands, on lopsided edges too", () => {
    // A rhombus is sharper at one end, so its clips aren't symmetric.
    const res = cut({ base: "rhombictriaconta", circumdiameterMm: 220 }, { join: "clips", clipPlace: "intersections" });
    const mid = (poly) => [0, 1].map((k) => poly.reduce((a, p) => a + p[k], 0) / poly.length);
    const { panels, joints } = res.extracted, { web, w, c } = res.dims;
    for (const clip of res.parts.filter((p) => p.kind === "clip")) {
      const j = joints[clip.joint - 1], jn = res.joins.find((x) => x.joint === j);
      for (const [pid, k, at] of [[j.a, j.ea, clip.at], [j.b, j.eb, j.lengthMm - clip.at]]) {
        const P = panels[pid].outline;
        const [x, y] = mid(edgeRect(P[k], P[(k + 1) % P.length], at, at, jn.trim + web, jn.trim + web + w + c));
        const slots = res.parts.find((p) => p.panel === pid).paths.slice(1).filter((p) => p.pts.length === 4).map((p) => mid(p.pts));
        assert.ok(slots.some((q) => Math.hypot(q[0] + x, q[1] - y) < 1e-6), `no slot for clip ${clip.joint} on panel ${pid}`);
      }
    }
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
      assert.deepEqual(weldTouching(solids), [], `${state.base}: clips overlap`);
    }
    const tight = cut({ base: "rhombicenneaconta", circumdiameterMm: 150 }, { join: "clips", clipSize: "small" });
    assert.ok(tight.stats.glued > 0);
    assert.match(tight.warnings.join(" "), /no room for a clip clear of its neighbours: glue them/);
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
    assert.ok(Math.abs(top - 1) < 1e-9, `the tab stands ${top} mm through a 1 mm sheet`);
  });

  describe("grip", () => {
    const onRhombic = (opts) => cut({ base: "rhombictriaconta", circumdiameterMm: 220 }, { join: "clips", clipsBy: "print", coupon: true, ...opts });

    it("closes every toothed solid, and its plate writes", () => {
      for (const sheetMm of [1, 2, 3, 5]) {
        for (const gripMm of [0.1, 0.35]) {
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
      // A gauge's slot is a tab long, or the teeth would miss its ends.
      const slot = on.parts.find((p) => p.kind === "coupon").paths[1].pts;
      assert.ok(Math.abs(slot[2][1] - slot[0][1] - on.dims.w - on.dims.c) < 1e-9);
      // Laser clips: teeth in the outline, gauges on the board.
      const laser = onRhombic({ clipsBy: "cut", gripMm: 0.2 }), plain = onRhombic({ clipsBy: "cut" });
      const points = (res) => res.parts.find((p) => p.kind === "clip").paths[0].pts.length;
      assert.ok(points(laser) > points(plain));
      assert.equal(laser.gripTest, null);
      const loops = (res) => res.parts.find((p) => p.kind === "coupon").paths.filter((p) => p.layer === "cut").length;
      assert.equal(loops(laser), loops(plain) + 3);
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
