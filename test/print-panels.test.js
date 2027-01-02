/**
 * Panels: 3D-printed faces and their connectors. The parts are put together
 * as the app shows them and measured there, with the mesh library's own
 * volumes.
 */
import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import initManifold from "../vendor/manifold/manifold.js";
import { compileShape } from "../src/compile.js";
import { fromFaceFrame } from "../src/faceframe.js";
import { JOB_DEFS, assemblyOf, finishProduction, headline, listArtifacts, mergeJob, normalizeJob, produce, runJob, serializeJob, settingNote, sheetOptions, sheetViews, shapeOnly, summarize } from "../src/production/index.js";
import { bodiesOverlap, hullBody } from "../src/sheet/bodies.js";
import { buildSheet } from "../src/sheet/index.js";
import { PRINT_BEDS } from "../src/sheet/printclips.js";
import { standing } from "../src/sheet/connectors.js";
import { PLAYS, TAB_PLAY, slotDepth } from "../src/sheet/printpanels.js";

let M;
before(async () => { M = await initManifold(); M.setup(); });

const plan = (state = {}, panels = {}) => produce(compileShape(state), { process: "panels", panels });
const make = (state, panels) => finishProduction(plan(state, panels));

/** Triangles as a solid, its corners matched up. */
function solidOf(tris) {
  const at = new Map(), pos = [], idx = [];
  for (const tri of tris) for (const p of tri) {
    const key = p.map((x) => Math.round(x * 1e5)).join();
    if (!at.has(key)) { at.set(key, pos.length / 3); pos.push(...p); }
    idx.push(at.get(key));
  }
  const kept = [];
  for (let i = 0; i < idx.length; i += 3) if (new Set(idx.slice(i, i + 3)).size === 3) kept.push(...idx.slice(i, i + 3));
  return new M.Manifold(new M.Mesh({ numProp: 3, vertProperties: Float32Array.from(pos), triVerts: Uint32Array.from(kept) }));
}
const localTris = ({ positions: P, indices: I }) => Array.from({ length: I.length / 3 }, (_, i) => [0, 1, 2].map((k) => { const q = 3 * I[3 * i + k]; return [P[q], P[q + 1], P[q + 2]]; }));

/** Pairs of parts that run into each other in the finished model, with how many mm³ they share. */
function clashes(prod, least = 0.02) {
  const parts = assemblyOf(prod).solids.map((s) => ({ name: s.tag === "ppanel" ? `panel ${s.panel}` : `connector ${s.vertex ?? s.joint}`, m: solidOf(s.tris) }));
  const box = parts.map(({ m }) => m.boundingBox()), out = [];
  const apart = (a, b) => [0, 1, 2].some((k) => a.max[k] < b.min[k] || b.max[k] < a.min[k]);
  for (let i = 0; i < parts.length; i++) for (let j = i + 1; j < parts.length; j++) {
    if (apart(box[i], box[j])) continue;
    const both = parts[i].m.intersect(parts[j].m), mm3 = both.volume();
    both.delete();
    if (mm3 > least) out.push(`${parts[i].name} and ${parts[j].name}: ${mm3.toFixed(2)} mm³`);
  }
  for (const { m } of parts) m.delete();
  return out;
}

/**
 * A part as a printer makes it: 0.2 mm layers, each the outline halfway up
 * it, with every wall `grow` out of true, but its outside ones `edge`.
 */
function asPrinted(mesh, grow, edge = grow, layer = 0.2) {
  const m = solidOf(localTris(mesh)), high = m.boundingBox().max[2], layers = [];
  for (let z = 0; z < high - 1e-6; z += layer) {
    const cut = m.slice(z + layer / 2);
    if (cut.isEmpty()) { cut.delete(); continue; }
    // The outlines without their holes, then the holes by themselves.
    const solid = M.CrossSection.ofPolygons(cut.toPolygons().filter((r) => r.reduce((s, [x, y], i) => { const [u, v] = r[(i + 1) % r.length]; return s + x * v - u * y; }, 0) > 0));
    const holes = solid.subtract(cut), out = solid.offset(edge, "Miter", 2), left = holes.offset(-grow, "Miter", 2), wide = out.subtract(left);
    if (!wide.isEmpty()) layers.push(wide.extrude(layer + 1e-4).translate([0, 0, z]));
    for (const x of [cut, solid, holes, out, left, wide]) x.delete();
  }
  const all = M.Manifold.union(layers);
  for (const x of [m, ...layers]) x.delete();
  return all;
}

/** A solid stood where `to` puts its axes. */
function stood(m, to) {
  const o = to([0, 0, 0]), axes = [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map((e) => to(e).map((x, i) => x - o[i]));
  return m.transform([...axes.flatMap((a) => [...a, 0]), ...o, 1]);
}

/**
 * How far out of true a panel's outline prints, at most, mm. Two printers whose
 * slots differ by 0.2 mm both left the gap the design has: 0.19, measured as 0.2.
 */
const EDGE = 0.03;

/** The corner test's parts, printed that much out of true and put together: the connector, and the panels with their normals. */
function printedCorner({ sheet }, grow) {
  const { tests, connectorKinds, extracted, dims } = sheet, { items, vertex } = tests.find((x) => x.id === "corner-test");
  const kind = connectorKinds.find((k) => k.uses.some((u) => u.con.vertex === vertex)), use = kind.uses.find((u) => u.con.vertex === vertex);
  const connector = stood(asPrinted(items.find((i) => i.part.kind === "connector").part.mesh, grow), standing(kind, use));
  const panels = items.filter((i) => i.part.kind === "corner").map(({ part }) => {
    const f = extracted.panels[part.panel].frame;
    const to = ([x, y, z]) => fromFaceFrame(f, -x, y).map((q, i) => q + f.normal[i] * (dims.t - z));
    return { id: part.panel, normal: f.normal, to, body: part.body, m: stood(asPrinted(part.mesh, grow, Math.min(grow, EDGE)), to) };
  });
  return { connector, panels, arms: use.con.arms };
}

const SHAPES = [
  ["icosidodecahedron", {}, {}],
  ["tetrahedron, tabs right through", { base: "tetrahedron" }, { tabs: "through" }],
  ["tetrahedron", { base: "tetrahedron" }, {}],
  ["cube", { base: "cube" }, {}],
  ["cube, thick", { base: "cube" }, { sheetMm: 6 }],
  ["cuboctahedron", { base: "cuboctahedron" }, {}],
  ["icosidodecahedron, flat holes", {}, { raisedHoles: false }],
  ["rhombicosidodecahedron", { base: "rhombicosidodeca", circumdiameterMm: 150 }, { sheetMm: 2.5 }],
  ["random", { base: "random", circumdiameterMm: 200 }, {}],
];

describe("printed panels", () => {
  for (const [name, state, opts] of SHAPES) {
    describe(name, () => {
      let prod;
      before(async () => { prod = await make(state, opts); });

      it("are closed solids, flat on the bed, that need no supports", () => {
        const panels = prod.sheet.parts.filter((p) => p.kind === "panel");
        assert.equal(panels.length, prod.sheet.stats.panels);
        for (const { name: part, mesh, body } of panels) {
          const m = solidOf(localTris(mesh)), { min, max } = m.boundingBox();
          assert.equal(m.status(), "NoError", part);
          const high = body.t + Math.max(0, ...body.collars.map((x) => x.high));
          assert.ok(m.volume() > 0 && Math.abs(min[2]) < 1e-6 && Math.abs(max[2] - high) < 1e-6, part);
          m.delete();
          // Only the rim by the bed faces down, at 45° but for slivers at its sharp corners.
          let slivers = 0;
          for (const [a, b, c] of localTris(mesh)) {
            const u = b.map((x, i) => x - a[i]), w = c.map((x, i) => x - a[i]);
            const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]], l = Math.hypot(...n);
            const top = Math.max(a[2], b[2], c[2]);
            if (l < 1e-6 || top < 1e-6 || n[2] > -1e-3 * l) continue;
            assert.ok(top < 0.4 + 1e-6, `${part} hangs over at ${top} mm`);
            if (-n[2] / l > Math.SQRT1_2 + 0.02) slivers += l / 2;
          }
          assert.ok(slivers < 0.5, `${part}: ${slivers.toFixed(2)} mm² steeper than 45°`);
        }
      });

      it("go together without running into each other or their connectors", () => {
        assert.deepEqual(clashes(prod), []);
      });

      it("close their seams on the outside", () => {
        const { panels } = prod.sheet.extracted, t = prod.job.panels.sheetMm;
        const corners = prod.sheet.parts.filter((p) => p.kind === "panel").map((p) => {
          const f = panels[p.panel].frame;
          return p.body.outer.map(([x, y]) => fromFaceFrame(f, -x, y).map((q, i) => q + f.normal[i] * t));
        });
        // How far a point is from the nearest outside edge of a panel.
        const toEdge = (q, ring) => Math.min(...ring.map((a, i) => {
          const b = ring[(i + 1) % ring.length], d = b.map((x, k) => x - a[k]), s = q.map((x, k) => x - a[k]);
          const f = Math.min(1, Math.max(0, (d[0] * s[0] + d[1] * s[1] + d[2] * s[2]) / (d[0] ** 2 + d[1] ** 2 + d[2] ** 2)));
          return Math.hypot(...s.map((x, k) => x - d[k] * f));
        }));
        for (const j of prod.sheet.extracted.joints) {
          // The side of A nearest B, halfway along.
          const ring = corners[j.a], mids = ring.map((a, i) => a.map((x, k) => (x + ring[(i + 1) % ring.length][k]) / 2));
          const gap = Math.min(...mids.map((q) => toEdge(q, corners[j.b])));
          assert.ok(gap < 0.25, `edge ${j.id} is ${gap.toFixed(2)} mm open`);
        }
      });

      it("go together as printed too, with walls out of true by what Fit allows and a little more", () => {
        // A tab that's snug at a Fit has used all of it: a quarter for each of the four walls that meet.
        const { connector, panels, arms } = printedCorner(prod, prod.sheet.dims.c / 4 + 0.02);
        const shared = (a, b) => { const both = a.intersect(b), mm3 = both.volume(); both.delete(); return mm3; };
        const out = (p, mm) => p.m.translate(p.normal.map((x) => x * mm));
        // Home, a panel rests on the steps of a sloping shoulder. From there out, its tab touches nothing.
        for (const p of panels) for (const mm of [0.15, 0.6, 1.2, 2, 2.8, 3.5].filter((x) => x < arms.find((a) => a.panel.id === p.id).long)) {
          assert.ok(shared(out(p, mm), connector) < 0.02, `panel ${p.id} jams on its tab ${mm} mm out`);
        }
        panels.forEach((p, i) => panels.slice(i + 1).forEach((q) => assert.ok(shared(p.m, q.m) < 0.02, `panels ${p.id} and ${q.id} meet before they're home`)));
      });

      it("end together along each seam of the corner test", () => {
        const { arms, panels } = printedCorner(prod, 0);
        const ends = arms.flatMap(({ panel, corner, sides }) => {
          const { inner, outer } = panels.find((p) => p.id === panel.id).body;
          return sides.flatMap(({ along, m }) => [inner, outer].map((ring) => {
            // The edge that lies along this side, seen from outside like the arm.
            const pts = ring.map(([x, y]) => [-x, y]), on = pts.flatMap((p, i) => {
              const q = pts[(i + 1) % pts.length], l = Math.hypot(q[0] - p[0], q[1] - p[1]);
              const way = ((q[0] - p[0]) * along[0] + (q[1] - p[1]) * along[1]) / l;
              return Math.abs(way) > 0.9999 && (p[0] - corner[0]) * m[0] + (p[1] - corner[1]) * m[1] < 1 ? [p, q] : [];
            });
            return Math.max(...on.map((q) => (q[0] - corner[0]) * along[0] + (q[1] - corner[1]) * along[1]));
          }));
        });
        assert.ok(Math.max(...ends) - Math.min(...ends) < 0.02, ends.map((x) => x.toFixed(2)).join());
      });
    });
  }

  it("hide the tabs behind a millimetre, or let them through", async () => {
    for (const t of [2.5, 3, 6]) {
      const { deep, long } = slotDepth(t, true);
      assert.ok(t - deep >= 1 - 1e-9 && long < deep && long >= 1.2, `${t} mm: ${deep} deep, ${long} long`);
    }
    for (const [tabs, open] of [["hidden", 0], ["through", 3]]) {
      const { sheet } = await make({ base: "cube" }, { tabs });
      const { mesh, body } = sheet.parts.find((p) => p.kind === "panel"), m = solidOf(localTris(mesh));
      // Low in the panel, above its rim: its opening, and the slots if they come that far.
      const cut = m.slice(0.7), holes = cut.toPolygons().length - 1 - body.openings.length;
      assert.equal(holes, open === 0 ? 0 : body.pockets.length, tabs);
      cut.delete(); m.delete();
    }
  });

  it("keep their openings: joints don't grow with the panels", () => {
    for (const sheetMm of [2.5, 3, 4]) assert.equal(plan({}, { sheetMm }).sheet.stats.filledPanels, 0, `${sheetMm} mm`);
  });

  it("are numbered only where it matters which goes where", () => {
    const strokes = (prod) => prod.sheet.parts.filter((p) => p.kind === "panel").reduce((n, p) => n + p.body.strokes.length, 0);
    const same = plan(), other = plan({ base: "random", circumdiameterMm: 200 });
    assert.ok(same.sheet.stats.alike && strokes(same) === 0);
    assert.ok(!other.sheet.stats.alike && strokes(other) > 0);
    assert.equal(strokes(plan({ base: "random", circumdiameterMm: 200 }, { labels: false })), 0);
    // Rhombi have sharp corners and blunt ones, so a panel could go in turned.
    assert.ok(!plan({ base: "rhombictriaconta", circumdiameterMm: 150 }).sheet.stats.alike);
  });

  it("come with a fit tile and a corner of the design", async () => {
    const { sheet } = await make();
    const [tile, corner] = sheet.tests;
    assert.deepEqual(sheet.tests.map((x) => x.id), ["fit-tile", "corner-test"]);
    assert.deepEqual(tile.items.map((i) => i.part.kind), ["tile", "gauge", "gauge"]);
    assert.equal(tile.items[0].part.body.pockets.length, 10);
    // The handles' tabs are the connectors' at Normal, so the slot one is snug in is the Fit to set.
    const across = (pts) => Math.max(...pts.map((q) => q[0])) - Math.min(...pts.map((q) => q[0]));
    for (const { part } of tile.items.slice(1)) {
      // Its block first, then the tab.
      const wide = across(part.solids[1].flat());
      assert.ok(Math.abs(across(tile.items[0].part.body.pockets[0]) - 2 * TAB_PLAY - wide) < 1e-3, `${part.name}: ${wide}`);
    }
    // Each step of Fit makes the slot a tenth wider all round.
    const wide = tile.items[0].part.body.pockets.filter((_, i) => i % 2 === 0).map((p) => Math.max(...p.map((q) => q[0])) - Math.min(...p.map((q) => q[0])));
    wide.slice(1).forEach((w, i) => assert.ok(Math.abs(w - wide[i] - 0.1) < 0.02, wide.join()));
    // One connector and a trimmed panel for each of its tabs.
    assert.deepEqual(corner.items.map((i) => i.part.kind).sort(), ["connector", "corner", "corner", "corner", "corner"]);
    for (const { part } of corner.items) {
      const m = solidOf(localTris(part.mesh));
      assert.ok(m.volume() > 0);
      m.delete();
      if (part.kind === "corner") assert.equal(part.body.pockets.length, 1);
    }
  });
});

describe("Fit", () => {
  const FIT = [0, 0.1, 0.2, 0.4], made = [];
  before(async () => { for (const clearanceMm of FIT) made.push(await make({}, { clearanceMm })); });

  it("changes the slots alone, so faces from two printers go in one model", () => {
    const files = made.map((prod) => listArtifacts(prod)), bytes = (i, id) => Buffer.from(files[i].find((f) => f.id === id).bytes());
    const faces = (prod) => prod.sheet.parts.filter((p) => p.kind === "panel").map(({ body: { outer, inner, openings } }) => ({ outer, inner, openings }));
    const slots = (prod) => prod.sheet.parts.filter((p) => p.kind === "panel").flatMap((p) => p.body.pockets), first = slots(made[0]);
    // One in each corner of each panel, so two for every edge.
    assert.equal(first.length, 2 * made[0].sheet.extracted.joints.length);
    for (const i of [1, 2, 3]) {
      assert.deepEqual(faces(made[i]), faces(made[0]));
      // The tile has a slot for every Fit, so it doesn't change either.
      for (const id of ["connectors", "fit-tile"]) assert.ok(bytes(i, id).equals(bytes(0, id)), `${id} at Fit ${FIT[i]}`);
      // Each straight side of a slot moves out by half of what Fit adds. The files' own bytes would
      // differ whatever the slots did, as the name in them has Fit in it.
      slots(made[i]).forEach((ring, k) => first[k].forEach(([x, y], n) => {
        const [u, v] = first[k][(n + 1) % first[k].length], l = Math.hypot(u - x, v - y);
        if (l < 1) return;
        const out = ((ring[n][0] - x) * (v - y) - (ring[n][1] - y) * (u - x)) / l;
        assert.ok(Math.abs(out - (FIT[i] - FIT[0]) / 2) < 1e-6, `slot ${k}, side ${n}: ${out} mm further out at Fit ${FIT[i]}`);
      }));
    }
  });

  it("is in the names of the files that depend on it, and no others", () => {
    const names = (prod) => listArtifacts(prod).map((f) => f.name.split("3mm_")[1]).filter(Boolean);
    [0, 1, 2, 4].forEach((n, i) => assert.deepEqual(names(made[i]), ["raised_fit-tile.stl", `raised_corner-test_fit${n}.stl`, `raised_triangles_fit${n}.stl`, `raised_pentagons_fit${n}.stl`, "raised_connectors.stl", "instructions.md"]));
  });
});

describe("Raised holes", () => {
  const armsOf = (prod) => prod.sheet.connectorKinds.flatMap((k) => k.uses.flatMap((u) => u.con.arms));
  const heights = (prod) => [...new Set(armsOf(prod).map((a) => a.raise))].sort();

  it("make every hole 4 mm deep, and its tab to match, whatever the thickness", async () => {
    for (const [sheetMm, high] of [[2.5, 2.5], [3, 2], [3.5, 1.5], [4, 1], [6, 1]]) {
      const prod = plan({}, { sheetMm });
      assert.deepEqual(heights(prod), [high], `${sheetMm} mm`);
      for (const { long } of armsOf(prod)) assert.ok(Math.abs(long - 3.6) < 1e-9, `${sheetMm} mm: ${long}`);
    }
    // As made: closed a millimetre from the outside, open from there to the collar's top.
    const { sheet } = await make(), { mesh, body } = sheet.parts.find((p) => p.kind === "panel"), m = solidOf(localTris(mesh));
    const at = (z) => { const cut = m.slice(z), rings = cut.toPolygons().length; cut.delete(); return rings; };
    const n = body.pockets.length;
    assert.deepEqual([0.9, 1.1, 2.9].map((z) => at(z) - 1 - body.openings.length), [0, n, n]);
    // Above the panel there's a collar round each hole and nothing else.
    assert.deepEqual([3.1, 4.9].map(at), [2 * n, 2 * n]);
    m.delete();
  });

  it("are lower beside sharp edges, and never thinner than two lines of a 0.4 mm nozzle", () => {
    const high = { tetrahedron: 0.6, cube: 1, octahedron: 1.4, dodecahedron: 1.6, cuboctahedron: 2, icosahedron: 2 };
    for (const [base, mm] of Object.entries(high)) {
      const prod = plan({ base }, { clearanceMm: 0.4 });
      assert.deepEqual(heights(prod), [mm], base);
      for (const { body } of prod.sheet.parts.filter((p) => p.kind === "panel")) for (const { slot, top } of body.collars) {
        const wall = Math.min(...slot.flatMap(([x, y]) => top.map(([a, b], i) => {
          const [c, d] = top[(i + 1) % top.length];
          return Math.abs((c - a) * (y - b) - (d - b) * (x - a)) / Math.hypot(c - a, d - b);
        })));
        assert.ok(wall > 0.8 - 1e-6, `${base}: ${wall}`);
      }
    }
  });

  it("stay that thick where the hole's mouth is opened", async () => {
    // The thinnest wall just under the collars' tops, as made.
    const wall = (prod, kind) => Math.min(...[...prod.sheet.parts, ...prod.sheet.tests[0].items.map((i) => i.part)].filter((p) => p.kind === kind).flatMap(({ mesh, body }) => {
      const m = solidOf(localTris(mesh));
      const walls = [...new Set(body.collars.map((x) => x.high))].map((high) => {
        const cut = m.slice(body.t + high - 0.002), rings = cut.toPolygons(), area = (r) => r.reduce((s, [x, y], i) => s + x * r[(i + 1) % r.length][1] - y * r[(i + 1) % r.length][0], 0);
        cut.delete();
        const outer = rings.filter((r) => area(r) > 0);
        return Math.min(...rings.filter((r) => area(r) < 0).flat().map(([x, y]) => Math.min(...outer.flatMap((ring) => ring.map(([a, b], i) => {
          const [c, d] = ring[(i + 1) % ring.length], [u, v] = [c - a, d - b], k = Math.min(1, Math.max(0, ((x - a) * u + (y - b) * v) / (u * u + v * v)));
          return Math.hypot(x - a - k * u, y - b - k * v);
        })))));
      });
      m.delete();
      return walls;
    }));
    for (const [state, panels] of [[{ base: "cube" }, { clipSize: "small" }], [{ base: "tetrahedron" }, {}], [{}, {}]]) {
      for (const clearanceMm of [0, 0.2, 0.4]) {
        const prod = await make(state, { ...panels, clearanceMm });
        for (const kind of ["panel", "tile"]) { const mm = wall(prod, kind); assert.ok(mm > 0.79 && mm < 2, `${JSON.stringify(state)}, Fit ${clearanceMm}, ${kind}: ${mm}`); }
      }
    }
  });

  it("keep the next foot's ledge its distance, corner to corner too", () => {
    const cube = (at) => hullBody(...[0, 1].map((z) => [[0, 0], [1, 0], [1, 1], [0, 1]].map(([x, y]) => [x + at, y + at, z + at])));
    // Corners pointing at each other, `gap` apart.
    const near = (gap, eps) => bodiesOverlap(cube(0), cube(1 + gap / Math.sqrt(3)), eps);
    assert.deepEqual([near(0.01, -0.2), near(0.19, -0.2), near(0.21, -0.2)], [true, true, false]);
    assert.deepEqual([near(0.01), near(-0.1)], [false, true]);
  });

  it("cost no shape a joint, and no connector its freedom from supports", () => {
    const costs = ({ sheet: { stats: s } }) => [s.lockedPairs, s.weakPanels, s.glued, s.looseEdges, s.shortConnectors];
    for (const state of [{ base: "random" }, { base: "globe" }, { base: "rhombicenneaconta" }, { base: "cube", spike: 0.5, circumdiameterMm: 200 }, { base: "icosahedron", spike: 0.3, circumdiameterMm: 200 }]) {
      const [flat, raised] = [false, true].map((raisedHoles) => plan(state, { raisedHoles })), [a, b] = [flat, raised].map(costs);
      const k = a.findIndex((x, i) => x !== b[i]);
      assert.ok(k < 0 || b[k] < a[k], `${JSON.stringify(state)}: ${a} flat, ${b} raised`);
      const hang = (prod) => prod.sheet.connectorKinds.some((x) => x.hangs);
      assert.ok(hang(flat) || !hang(raised), JSON.stringify(state));
    }
  });

  it("are on the fit tile, and its handles' tabs are as long as the connectors'", async () => {
    const { sheet } = await make(), [tile, ...handles] = sheet.tests[0].items.map((i) => i.part);
    assert.deepEqual(tile.body.collars.map((x) => x.high), Array(10).fill(2));
    assert.ok(tile.body.collars.every((x) => tile.body.pockets.includes(x.slot)));
    const flat = (await make({}, { raisedHoles: false })).sheet.tests[0].items.map((i) => i.part).slice(1);
    // How far the tab reaches along the way it leans, which is square to the handle's top.
    const [s, c] = [Math.sin(sheet.dims.tabLean), Math.cos(sheet.dims.tabLean)];
    const reach = ({ mesh }) => Math.max(...localTris(mesh).flat().map(([, y, z]) => z * c - y * s));
    handles.forEach((h, i) => assert.ok(Math.abs(reach(h) - reach(flat[i]) - 1.8) < 0.01, `${h.name}: ${reach(h) - reach(flat[i])}`));
  });

  it("leave Grip as it was: no more ridges on a longer tab", () => {
    const tris = (raisedHoles) => plan({}, { gripMm: 0.2, raisedHoles }).sheet.connectorKinds[0].solids.length;
    assert.equal(tris(true), tris(false));
  });

  it("come with Hidden tabs only", () => {
    const def = JOB_DEFS.panels.find((d) => d.key === "raisedHoles");
    assert.ok(def.default && def.when({ tabs: "hidden" }) && !def.when({ tabs: "through" }));
    assert.equal(plan({}, { tabs: "through" }).sheet.stats.raisedMm, null);
  });

  it("stay off in a design saved before there were any", () => {
    const { raisedHoles, ...before } = serializeJob(normalizeJob({ process: "panels" })).panels;
    assert.equal(raisedHoles, true);
    for (const job of [{ process: "panels", panels: before }, mergeJob({ process: "panels", panels: before }, normalizeJob({}))]) {
      const { panels } = normalizeJob(job);
      assert.deepEqual(panels, { ...before, raisedHoles: false });
      assert.equal(serializeJob({ process: "panels", panels }).panels.raisedHoles, false, "and once saved again");
    }
    for (const panels of ["garbage", 5, null, [1]]) assert.equal(normalizeJob({ process: "print", panels }).panels.raisedHoles, true, JSON.stringify(panels));
    // Settings that were never a whole design take today's default.
    assert.equal(normalizeJob({ process: "panels", panels: { sheetMm: 4 } }).panels.raisedHoles, true);
  });

  it("are in the files' names and the instructions, as the two don't go together", async () => {
    const [raised, flat] = await Promise.all([true, false].map((raisedHoles) => make({}, { raisedHoles })));
    const stls = (prod) => listArtifacts(prod).filter((f) => f.name.endsWith(".stl")).map((f) => f.name), text = (prod) => listArtifacts(prod).at(-1).bytes();
    assert.ok(stls(raised).every((name) => name.includes("_raised_")) && stls(flat).every((name) => !name.includes("raised")));
    assert.match(text(raised), /collars round them.*Only files with "raised" in their names go together/);
    assert.doesNotMatch(text(flat), /collar|raised/i);
    assert.equal(settingNote(raised, "raisedHoles"), "Collars 2 mm high.");
    assert.equal(settingNote(flat, "raisedHoles"), "");
    assert.match(summarize(raised).join(), /holes raised 2 mm/);
    assert.match(settingNote(plan({ base: "random", circumdiameterMm: 200 }), "raisedHoles"), /^Collars 0\.6–2 mm high, lower beside sharp edges\.$/);
  });
});

describe("Play", () => {
  const made = new Map();
  before(async () => { for (const [name, tabPlayMm] of PLAYS) made.set(name, await make({}, { tabPlayMm })); });

  it("changes the connectors and nothing else", () => {
    const bytes = (prod, id) => Buffer.from(listArtifacts(prod).find((f) => f.id === id).bytes());
    const normal = made.get("Normal");
    for (const name of ["Tightest", "Tighter", "Looser"]) {
      for (const id of ["fit-tile", "triangles", "pentagons"]) assert.ok(bytes(made.get(name), id).equals(bytes(normal, id)), `${name}: ${id}`);
      for (const id of ["corner-test", "connectors"]) assert.ok(!bytes(made.get(name), id).equals(bytes(normal, id)), `${name}: ${id}`);
    }
    const volumes = PLAYS.map(([name]) => {
      const { items } = made.get(name).sheet.tests.find((x) => x.id === "corner-test"), m = solidOf(localTris(items.find((i) => i.part.kind === "connector").part.mesh)), v = m.volume();
      m.delete();
      return v;
    });
    assert.ok(volumes.every((v, i) => !i || volumes[i - 1] > v), volumes.join());
  });

  it("lets the walls be further out of true with each step", () => {
    // Four walls share what Fit leaves, and what Play does on both sides of the tab.
    const jams = (prod, grow) => {
      const { connector, panels } = printedCorner(prod, grow);
      return panels.some((p) => { const both = p.m.translate(p.normal.map((x) => 0.6 * x)).intersect(connector), mm3 = both.volume(); both.delete(); return mm3 > 0.02; });
    };
    for (const [name, mm] of PLAYS) {
      const prod = made.get(name), most = prod.sheet.dims.c / 4 + mm / 2;
      assert.ok(!jams(prod, most - 0.005), `${name} goes on`);
      assert.ok(jams(prod, most + 0.02), `${name} is no looser than it says`);
    }
  });

  it("goes together at either end of Fit", async () => {
    for (const [clearanceMm, tabPlayMm] of [[0, 0], [0.1, -0.05], [0.4, 0.1]]) {
      assert.deepEqual(clashes(await make({}, { clearanceMm, tabPlayMm })), [], `Fit ${clearanceMm}, Play ${tabPlayMm}`);
    }
  });

  it("presses on the slots only when both are as tight as they go", async () => {
    const pairs = clashes(await make({}, { clearanceMm: 0, tabPlayMm: -0.05 }));
    assert.ok(pairs.length > 0 && pairs.every((p) => /panel/.test(JSON.stringify(p)) && /connector/.test(JSON.stringify(p))), JSON.stringify(pairs.slice(0, 3)));
  });

  it("makes loose clips to match", () => {
    for (const [name, tabPlayMm] of PLAYS) {
      const clip = plan({ base: "random", circumdiameterMm: 200 }, { tabPlayMm }).sheet.parts.find((p) => p.kind === "clip");
      assert.ok(Math.abs(clip.thick - (2.5 - 2 * tabPlayMm)) < 1e-9, `${name}: ${clip.thick}`);
    }
  });

  it("is what the instructions say to change first", () => {
    const steps = (name) => listArtifacts(made.get(name)).at(-1).bytes();
    assert.match(steps("Normal"), /tabs are the same size.*If they need force, set Play, beside Fit, to Looser.*set it to Tighter, then Tightest/s);
    assert.match(steps("Looser"), /tabs are a step looser while Play is Looser.*If they still need force, take the next Fit up and print the test's panels again.*back to Normal/s);
    assert.match(steps("Tighter"), /tabs are a step tighter while Play is Tighter.*If they need force, set Play, beside Fit, back to Normal.*set it to Tightest in the same way/s);
    assert.match(steps("Tightest"), /tabs are two steps tighter while Play is Tightest.*If they need force, set Play, beside Fit, back to Tighter.*next Fit down and print the test's panels again/s);
  });

  it("is in the names of the files that depend on it, unless it's Normal", () => {
    const names = (prod) => listArtifacts(prod).map((f) => f.name.split("3mm_raised_")[1]).filter(Boolean);
    for (const [name, at] of [["Tightest", "_tightest"], ["Tighter", "_tighter"], ["Normal", ""], ["Looser", "_looser"]]) {
      assert.deepEqual(names(made.get(name)), ["fit-tile.stl", `corner-test_fit2${at}.stl`, "triangles_fit2.stl", "pentagons_fit2.stl", `connectors${at}.stl`]);
    }
    const clips = names(plan({ base: "random", circumdiameterMm: 200 }, { tabPlayMm: -0.05 })).filter((name) => name.startsWith("clips"));
    assert.ok(clips.length > 0 && clips.every((name) => /^clips[A-Z]+(-\d+)?_tightest\.stl$/.test(name)), clips.join());
  });

  it("is a setting of Panels alone", () => {
    for (const process of ["cut", "fold"]) assert.ok(!JOB_DEFS[process].some((d) => d.key === "tabPlayMm"), process);
  });
});

describe("the Panels process", () => {
  it("builds from the shape alone, on plates and no boards", () => {
    assert.ok(shapeOnly("panels") && !shapeOnly("print") && !shapeOnly("nonsense"));
    const prod = plan();
    assert.ok(prod.ok && prod.connectors.pending);
    assert.deepEqual(prod.warnings, []);
    assert.equal(prod.sheet.boards.length, 0);
    assert.equal(headline(prod), "32 panels · 30 connectors · 3 plates");
    assert.match(summarize(prod)[0], /3 mm thick/);
  });

  it("puts each shape of face on plates of its own, or all together", () => {
    const labels = (plates, state) => sheetViews(plan(state, { plates })).filter((v) => v.kind === "plate").map((v) => v.label);
    assert.deepEqual(labels("shape"), ["Triangles", "Pentagons", "Connectors"]);
    assert.deepEqual(labels("together", { circumdiameterMm: 80 }), ["Faces", "Connectors"]);
    const { sheet } = plan({ circumdiameterMm: 80 }, { plates: "together" });
    assert.equal(sheet.plates[0].items.length, 32);
  });

  it("lists the tests first, and gives every file bytes", async () => {
    const prod = await make({ base: "cube" });
    const files = listArtifacts(prod), stem = "cube_100mm_panels_3mm";
    assert.deepEqual(files.map((f) => f.name), ["_raised_fit-tile.stl", "_raised_corner-test_fit2.stl", "_raised_quads_fit2.stl", "_raised_connectors.stl", ".shapemaker.json", "_instructions.md"].map((end) => stem + end));
    assert.deepEqual(files.map((f) => f.group).slice(0, 3), ["Fit test", "Fit test", "Model files"]);
    for (const f of files) assert.ok((f.bytes().byteLength ?? f.bytes().length) > 100, f.name);
    // Nothing about lasers, boards or sanding in what it says.
    const text = [...files.map((f) => f.detail), files.at(-1).bytes(), ...summarize(prod)].join("\n");
    assert.doesNotMatch(text, /laser|kerf|\bcut\b|sand|engrav|plywood/i);
  });

  it("gives a test too big for one bed a file for each bed", async () => {
    const prod = plan(), whole = prod.sheet.tests[1], job = { ...sheetOptions(prod.job, prod.state), printBed: { w: 66, h: 66 } };
    const small = await finishProduction({ ...prod, sheet: buildSheet(prod.skeleton, job) });
    const corner = small.sheet.tests.filter((x) => x.test === "corner-test"), names = (beds) => beds.flatMap((b) => b.items.map((i) => i.part.name)).sort();
    assert.ok(corner.length > 1);
    assert.deepEqual(names(corner), names([whole]), "every part is on one of them");
    assert.deepEqual(corner.map((x) => [x.id, x.label]).slice(0, 2), [["corner-test", "Corner test 1"], ["corner-test-2", "Corner test 2"]]);
    const files = listArtifacts(small).filter((f) => f.id.startsWith("corner-test"));
    assert.equal(files.length, corner.length);
    for (const f of files) assert.match(f.detail, /^Then this/);
  });

  it("says when numbers aren't needed, for Panels only", () => {
    const prod = plan(), note = (process) => settingNote({ ...prod, process }, "labels");
    assert.match(note("panels"), /^Not needed here/);
    assert.equal(note("cut"), "", "Labels in Cut is a setting of its own");
  });

  it("says where loose clips go, and which edges to glue", async () => {
    const steps = async (state) => new TextDecoder().decode(await new Blob([listArtifacts(await make(state)).at(-1).bytes()]).arrayBuffer());
    assert.match(await steps({ base: "random", circumdiameterMm: 200 }), /A loose clip goes on the same way.* A: edge \d+; B: edge \d+\./);
    assert.match(await steps({ base: "globe", circumdiameterMm: 200 }), /\d+ edges have nothing to join them/);
    assert.doesNotMatch(await steps({}), /loose clip|nothing to join/);
  });

  it("offers no plates until they're made solid", () => {
    assert.deepEqual(listArtifacts(plan()).map((f) => f.name.split("3mm")[1]), [".shapemaker.json"]);
  });

  it("speaks of printing in its warnings, and says when a face is too big for the bed", () => {
    const big = plan({ base: "cube", circumdiameterMm: 270 }, { printBed: "bambu-a1-mini" });
    assert.deepEqual(big.warnings, []);
    const huge = plan({ base: "tetrahedron", circumdiameterMm: 300 }, { printBed: "bambu-a1-mini" });
    assert.ok(huge.warnings.some((w) => /faces are larger than the print bed/.test(w)), huge.warnings.join());
    const small = plan({ base: "globe", circumdiameterMm: 200 });
    assert.ok(small.warnings.length);
    for (const w of [...small.warnings, ...huge.warnings]) assert.doesNotMatch(w, /sheet|laser|\bcut\b|sand/i);
    assert.equal(PRINT_BEDS["bambu-a1-mini"].w, 180);
  });

  it("keeps its settings through a saved job", () => {
    const job = normalizeJob({ process: "panels", panels: { sheetMm: 4, tabs: "through", clearanceMm: 0.3, printBed: "bambu-a1-mini" } });
    assert.deepEqual(normalizeJob(serializeJob(job)), job);
    assert.equal(job.panels.plates, "shape");
    assert.equal(job.panels.tabPlayMm, 0.05, "a project from before Play opens as it was made");
    for (const [, tabPlayMm] of PLAYS) assert.equal(normalizeJob(serializeJob(normalizeJob({ process: "panels", panels: { tabPlayMm } }))).panels.tabPlayMm, tabPlayMm);
    // Fit's steps are the slots on the tile.
    assert.deepEqual(JOB_DEFS.panels.find((d) => d.key === "clearanceMm").options.map(([mm, text]) => [Math.round(mm * 10), text]), [[0, "0"], [1, "1"], [2, "2"], [3, "3"], [4, "4"]]);
  });

  it("gives up on parts nobody wants any more", async () => {
    const prod = plan({ base: "rhombicosidodeca", circumdiameterMm: 200 });
    assert.equal(await finishProduction(prod, { stale: () => true }), prod);
  });

  it("runs from start to finish in one call, as the command line does", async () => {
    const prod = await runJob(compileShape({ base: "cube" }), { process: "panels" });
    assert.ok(!prod.connectors.pending && prod.sheet.parts.every((p) => p.kind !== "panel" || p.mesh));
  });
});
