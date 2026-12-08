import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { icosidodecahedronDirect, inradii } from "../src/points/icosidodeca.js";
import { buildShell, roundingSegmentsFor, lipArc } from "../src/solid/shell.js";
import { assertMeshInvariants } from "../src/mesh.js";
import { clearPipelineCache } from "../src/pipeline.js";
import { compile } from "../src/compile.js";
import { writeBinaryStl } from "../src/export/stl.js";
import { edgeList } from "../src/skeleton.js";
import { faceFrames, fromFaceFrame, projectToFrame } from "../src/faceframe.js";
import { buildMacroTopology } from "../src/solid/macro-topo.js";
import { buildEdgeRounding, shareRunWidths, trimCaps } from "../src/solid/edgeround.js";
import { edgeInteriorFractions } from "../src/geom/edgesub.js";
import { DEFAULT_STATE } from "../src/schema.js";
import { hullSkeletonForBase, scaleSkeleton } from "../src/pipeline.js";

const REF_TRIS = 7200;
const REF_VOLUME_CM3 = 16.14979675;
const VOLUME_EPS = 1e-4; // relative

describe("icosidodecahedron", () => {
  it("emits 30 verts and 20 triangles + 12 pentagons", () => {
    const { positions, faces } = icosidodecahedronDirect(50);
    assert.equal(positions.length, 30 * 3);
    const lengths = faces.map((f) => f.length).sort((a, b) => a - b);
    assert.deepEqual(lengths, [...Array(20).fill(3), ...Array(12).fill(5)]);
    // All verts on sphere of radius 50
    for (let i = 0; i < 30; i++) {
      const r = Math.hypot(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]);
      assert.ok(Math.abs(r - 50) < 1e-9, `vert ${i} r=${r}`);
    }
  });

  it("matches analytic inradii at Ø100", () => {
    const { r3, r5 } = inradii(50);
    assert.ok(Math.abs(r5 - 42.532540417602) < 1e-9);
    assert.ok(r3 > r5);
  });
});

describe("buildShell at prototype defaults", () => {
  const skel = icosidodecahedronDirect(50);
  const { mesh, info } = buildShell(skel, {
    wallMm: 1.4,
    borderMm: 3.2,
    filletMm: 4.5,
    edgeDiv: 10,
    openings: true,
    depth: "hollow",
  });

  it("emits exactly 7200 triangles", () => {
    assert.equal(info.triangleCount, REF_TRIS);
    assert.equal(mesh.indices.length / 3, REF_TRIS);
  });

  it("volume matches the Python reference within ε", () => {
    const cm3 = info.volume / 1000;
    const rel = Math.abs(cm3 - REF_VOLUME_CM3) / REF_VOLUME_CM3;
    assert.ok(rel < VOLUME_EPS, `volume ${cm3} vs ${REF_VOLUME_CM3} (rel ${rel})`);
  });

  it("passes mesh invariants", () => {
    const inv = assertMeshInvariants(mesh);
    assert.equal(inv.ok, true);
    assert.ok(inv.volume > 0);
  });

  it("assigns faceId for every triangle in range", () => {
    assert.equal(mesh.faceId.length, REF_TRIS);
    for (let i = 0; i < mesh.faceId.length; i++) {
      assert.ok(mesh.faceId[i] >= 0 && mesh.faceId[i] < 32);
    }
  });

  it("reports wall min ≈ 1.4 mm on pentagons", () => {
    assert.ok(Math.abs(info.wall.min - 1.4) < 1e-9);
    assert.ok(info.wall.max > info.wall.min); // triangles thicker
  });

  it("derives inradii generically, matching the analytic formula", () => {
    // The solidifier computes inradii from the skeleton (shape-agnostic).
    // Cross-check against the independent closed form for this solid.
    const { r3, r5 } = inradii(50);
    assert.ok(Math.abs(info.inradiusMm.min - r5) < 1e-9, "min = pentagon inradius");
    assert.ok(Math.abs(info.inradiusMm.max - r3) < 1e-9, "max = triangle inradius");
  });
});

describe("shell stays base-agnostic (locked decision 8)", () => {
  it("solid/shell.js contains no base-specific branches or imports", () => {
    const src = readFileSync(
      new URL("../src/solid/shell.js", import.meta.url),
      "utf8",
    );
    // Everything shell knows about the polyhedron arrives via skeleton.js /
    // faceframe.js. A base name or registry import here means the M3 seam
    // failed and irregular hulls (M5) will break it.
    assert.ok(!/from\s+"\.\.\/bases/.test(src), "shell imports the base registry");
    assert.ok(!/from\s+"\.\.\/points\//.test(src), "shell imports a point generator");
    assert.ok(
      !/\bbase\s*===|===\s*"(tetrahedron|cube|octahedron|dodecahedron|icosahedron|icosidodeca)"/.test(src),
      "shell branches on a base id",
    );
  });
});

describe("skeleton/faceframe (shape-agnostic layer)", () => {
  const skel = icosidodecahedronDirect(50);

  it("edgeList finds 60 unique edges", () => {
    assert.equal(edgeList(skel.faces).length, 60);
  });

  it("face frames are orthonormal and outward-facing", () => {
    for (const f of faceFrames(skel)) {
      const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
      assert.ok(Math.abs(dot(f.u, f.u) - 1) < 1e-12, "u unit");
      assert.ok(Math.abs(dot(f.w, f.w) - 1) < 1e-12, "w unit");
      assert.ok(Math.abs(dot(f.u, f.w)) < 1e-12, "u ⟂ w");
      assert.ok(Math.abs(dot(f.normal, f.normal) - 1) < 1e-12, "normal unit");
      // Outward: normal points away from the origin (convex, origin inside)
      assert.ok(dot(f.normal, f.origin) > 0, "normal outward");
    }
  });

  it("round-trips face-local 2D through world coordinates", () => {
    const f = faceFrames(skel)[0];
    const [x, y] = [3.7, -2.1];
    const [X, Y, Z] = fromFaceFrame(f, x, y);
    const [x2, y2] = projectToFrame(f, X, Y, Z);
    assert.ok(Math.abs(x - x2) < 1e-9 && Math.abs(y - y2) < 1e-9);
  });
});

describe("rim rounding (Stage 1)", () => {
  const skel = icosidodecahedronDirect(50);
  const baseOpts = {
    wallMm: 1.4,
    borderMm: 3.2,
    filletMm: 4.5,
    edgeDiv: 10,
    openings: true,
    depth: "hollow",
  };

  it("roundingSegmentsFor matches Draft/Normal/Fine", () => {
    assert.equal(roundingSegmentsFor(4), 2);
    assert.equal(roundingSegmentsFor(10), 3);
    assert.equal(roundingSegmentsFor(20), 6);
  });

  it("roundingMm=0 is byte-identical to omitting the opt", () => {
    const a = buildShell(skel, baseOpts);
    const b = buildShell(skel, { ...baseOpts, roundingMm: 0 });
    const bufA = new Uint8Array(writeBinaryStl(a.mesh));
    const bufB = new Uint8Array(writeBinaryStl(b.mesh));
    assert.deepEqual(bufA, bufB);
  });

  it("roundingMm=0.6 at Normal rounds rims AND dihedral edges, lower volume", () => {
    const hard = buildShell(skel, baseOpts);
    const soft = buildShell(skel, { ...baseOpts, roundingMm: 0.6 });
    // Stage-1 rim rings (21600) + Stage-2 edge strips and corner fans.
    assert.equal(soft.info.triangleCount, 35760);
    assertMeshInvariants(soft.mesh);
    assert.ok(soft.info.volume < hard.info.volume);
    assert.ok(soft.info.roundingMm.max <= 0.6 + 1e-12);
    assert.ok(soft.info.roundingMm.min > 0);
  });

  it("extreme roundingMm still clamps to a watertight mesh", () => {
    const r = buildShell(skel, { ...baseOpts, roundingMm: 50 });
    assertMeshInvariants(r.mesh);
    assert.ok(r.info.roundingMm.max < 50);
  });
});

describe("rim lip fillet (lipArc)", () => {
  const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
  const dot = (p, q) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];

  it("is the quarter circle when the wall is perpendicular to the face", () => {
    const p = [3, -2, 5], a = [1, 0, 0], b = [0, 0, -1], r = 0.7, J = 6;
    const pts = lipArc(p, a, b, r, J);
    for (let j = 0; j <= J; j++) {
      const th = (j / J) * (Math.PI / 2);
      const q = [
        p[0] + r * (1 - Math.sin(th)) * a[0] + r * (1 - Math.cos(th)) * b[0],
        p[1] + r * (1 - Math.sin(th)) * a[1] + r * (1 - Math.cos(th)) * b[1],
        p[2] + r * (1 - Math.sin(th)) * a[2] + r * (1 - Math.cos(th)) * b[2],
      ];
      assert.ok(dist(pts[j], q) < 1e-12, `j=${j}`);
    }
  });

  it("stays a true radius-r arc tangent to both rays on a tilted wall", () => {
    // Off-axis micro-face: the wall (toward the origin) leans 12° off the
    // face normal. The old skewed quarter-circle was neither radius r nor
    // tangent to the wall.
    const tilt = (12 * Math.PI) / 180;
    const p = [0, 0, 0], a = [1, 0, 0];
    const b = [Math.sin(tilt), 0, -Math.cos(tilt)]; // wall direction
    const r = 0.5, J = 4;
    const pts = lipArc(p, a, b, r, J);
    const cosw = dot(a, b), sinw = Math.sqrt(1 - cosw * cosw);
    const w = (r * (1 + cosw)) / sinw; // r·cot(ω/2)
    const c = [p[0] + (r / sinw) * (a[0] + b[0]), 0, p[2] + (r / sinw) * (a[2] + b[2])];
    assert.ok(dist(pts[0], [w, 0, 0]) < 1e-12, "starts on the face at r·cot(ω/2)");
    assert.ok(dist(pts[J], [w * b[0], 0, w * b[2]]) < 1e-12, "ends on the wall at r·cot(ω/2)");
    for (const q of pts) assert.ok(Math.abs(dist(q, c) - r) < 1e-12, "every sample at radius r");
    // Tangency: the radius at each end is perpendicular to that ray.
    assert.ok(Math.abs(dot([pts[0][0] - c[0], 0, pts[0][2] - c[2]], a)) < 1e-12);
    assert.ok(Math.abs(dot([pts[J][0] - c[0], 0, pts[J][2] - c[2]], b)) < 1e-12);
  });
});

describe("edge rounding (Stage 2)", () => {
  it("rounds a solid cube's dihedral edges and corners", () => {
    clearPipelineCache();
    const r = compile({ base: "cube", depth: "solid", openings: false, roundingMm: 2 });
    assert.equal(r.validation.ok, true);
    assertMeshInvariants(r.mesh);
    clearPipelineCache();
    const sharp = compile({ base: "cube", depth: "solid", openings: false });
    // Material is removed along all 12 edges + 8 corners …
    assert.ok(r.metrics.volumeMm3 < sharp.metrics.volumeMm3);
    assert.ok(sharp.metrics.volumeMm3 - r.metrics.volumeMm3 < 1500, "removal stays local");
    // … and no vertex reaches the original sharp corners any more.
    const pos = r.mesh.positions64;
    let maxR = 0;
    for (let i = 0; i < pos.length; i += 3) {
      maxR = Math.max(maxR, Math.hypot(pos[i], pos[i + 1], pos[i + 2]));
    }
    assert.ok(maxR < 49, `corner still sharp: max vertex radius ${maxR}`);
  });

  it("clamps per feature: tight faces give less, the rest gets the full radius", () => {
    clearPipelineCache();
    const r = compile({ base: "icosidodeca", roundingMm: 1.2 });
    assert.equal(r.validation.ok, true);
    assertMeshInvariants(r.mesh);
    // Triangle faces afford less than pentagons — proportional, not global.
    assert.ok(r.metrics.roundingMm.min < r.metrics.roundingMm.max);
    assert.ok(Math.abs(r.metrics.roundingMm.max - 1.2) < 1e-9);
  });

  for (const state of [
    { base: "tetrahedron", roundingMm: 1 },
    { base: "cube", depth: "hollow", openings: false, roundingMm: 1 },
    { base: "rhombictriaconta", roundingMm: 0.8 },
    { base: "globe", borderMm: 0.6, filletMm: 0.8, roundingMm: 0.3 },
    { base: "sphere", borderMm: 1, filletMm: 1.5, roundingMm: 0.5 },
  ]) {
    it(`${state.base} (${state.depth ?? "hollow"}/${state.openings === false ? "closed" : "open"}) survives rounding`, () => {
      clearPipelineCache();
      const r = compile(state);
      assert.equal(r.validation.ok, true, r.validation.errors[0]?.message);
      assertMeshInvariants(r.mesh);
    });
  }
});

describe("strips on one straight boundary share a width", () => {
  /**
   * Two strips that meet at vertex 1, a knee: the first comes in along +x
   * with width 2, the second leaves at `turn` degrees off straight on with
   * width 1. Each is stored from either end. Returns the widths after.
   */
  const widthsAfter = (turn, firstFromKnee, secondFromKnee) => {
    const t = (turn * Math.PI) / 180;
    const out = [Math.cos(t), Math.sin(t), 0];
    const back = out.map((x) => -x);
    const edges = [
      firstFromKnee ? { u: 1, v: 0, d: [-1, 0, 0], w: 2 } : { u: 0, v: 1, d: [1, 0, 0], w: 2 },
      secondFromKnee ? { u: 1, v: 2, d: out, w: 1 } : { u: 2, v: 1, d: back, w: 1 },
    ];
    const topo = {
      vertEdges: new Map([[0, [0]], [1, [0, 1]], [2, [1]]]),
      edges: [{ keys: ["0,1"] }, { keys: ["1,2"] }],
    };
    shareRunWidths(edges, topo, new Set(), new Map([["0,1", 0], ["1,2", 1]]), (e, w) => { e.w = w; });
    return edges.map((e) => e.w);
  };
  const eachWay = (turn, want) => {
    for (const firstFromKnee of [false, true]) {
      for (const secondFromKnee of [false, true]) {
        assert.deepEqual(widthsAfter(turn, firstFromKnee, secondFromKnee), want, `turn ${turn}`);
      }
    }
  };

  it("gives both the narrower width where they turn by less than five degrees", () => {
    for (const turn of [0, 2, 4.9, -4.9]) eachWay(turn, [1, 1]);
  });

  it("leaves each its own width at a bend", () => {
    for (const turn of [5.1, 34, 90, -120, 170]) eachWay(turn, [2, 1]);
  });

  it("leaves each its own width where the second doubles back on the first", () => {
    // The tip of a needle face: the two edges are as parallel as on a
    // straight boundary, and leave the knee the same way.
    for (const turn of [175.1, 178, 180, -176]) eachWay(turn, [2, 1]);
  });
});

describe("a rounding vertex carries its place relative to the vertices it moves with", () => {
  /**
   * The rounding of a shape, built on its own. Each new vertex comes with
   * the skeleton vertices it moves with on the inner shell and where each
   * one's own point of the rounding sits. Returns how far the vertices
   * are from the blend of those points, in mm, at worst.
   */
  const worstOff = (state) => {
    clearPipelineCache();
    const sk = scaleSkeleton(hullSkeletonForBase(state.base, { ...state, circumdiameterMm: 100 }), 50);
    const P = sk.positions;
    const verts = [], hosts = [];
    for (let i = 0; i < P.length / 3; i++) {
      verts.push([P[i * 3], P[i * 3 + 1], P[i * 3 + 2]]);
      hosts.push([[i, 1]]);
    }
    const nCorners = verts.length;
    buildEdgeRounding(sk, faceFrames(sk), {
      radiusForEdge: () => 1.5,
      allowForEdge: () => 4,
      segments: 4,
      lengthwise: [0.25, 0.5, 0.75],
      pushVert: (x, y, z, host) => {
        verts.push([x, y, z]);
        hosts.push(host);
        return verts.length - 1;
      },
      getVert: (i) => verts[i],
      getHost: (i) => hosts[i],
    });
    let worst = 0, placed = 0;
    for (let i = nCorners; i < verts.length; i++) {
      if (!hosts[i].every((h) => h.length === 5)) continue;
      placed++;
      const at = [0, 0, 0];
      for (const [v, w, x, y, z] of hosts[i]) {
        at[0] += w * (P[v * 3] + x);
        at[1] += w * (P[v * 3 + 1] + y);
        at[2] += w * (P[v * 3 + 2] + z);
      }
      worst = Math.max(worst, Math.hypot(verts[i][0] - at[0], verts[i][1] - at[1], verts[i][2] - at[2]));
    }
    assert.ok(placed > 100, `${placed} vertices with a place`);
    return worst;
  };

  for (const [what, state] of [
    ["at strip ends trimmed for a corner", { base: "cube" }],
    ["at the vertices inside a straight chain", { base: "icosidodeca", subdiv: 2 }],
    // The two strips' end columns are averaged into one there, which
    // moves it: the place stored for it has to move too.
    ["at mitred knees", { base: "dodecahedron", subdiv: 1, soften: 50 }],
    ["at mitred knees between unlike faces", { base: "cuboctahedron", subdiv: 2, soften: 50 }],
  ]) {
    it(`${what}: ${JSON.stringify(state)}`, () => {
      const off = worstOff(state);
      assert.ok(off < 1e-9, `${off} mm off`);
    });
  }
});

describe("edge rounding with subdivision", () => {
  function parentEdgeMidpoints(base) {
    clearPipelineCache();
    const { skeleton } = compile({ base, subdiv: 0, openings: false, depth: "solid" });
    const mids = [];
    const pos = skeleton.positions;
    const seen = new Set();
    for (const ring of skeleton.faces) {
      for (let k = 0; k < ring.length; k++) {
        const a = ring[k], b = ring[(k + 1) % ring.length];
        const key = a < b ? `${a},${b}` : `${b},${a}`;
        if (seen.has(key)) continue;
        seen.add(key);
        mids.push([
          (pos[a * 3] + pos[b * 3]) / 2,
          (pos[a * 3 + 1] + pos[b * 3 + 1]) / 2,
          (pos[a * 3 + 2] + pos[b * 3 + 2]) / 2,
        ]);
      }
    }
    return mids;
  }

  function meshHasPoint(mesh, x, y, z, tol = 1e-6) {
    const p = mesh.positions64;
    for (let i = 0; i < p.length; i += 3) {
      if (Math.hypot(p[i] - x, p[i + 1] - y, p[i + 2] - z) < tol) return true;
    }
    return false;
  }

  for (const base of ["tetrahedron", "octahedron", "icosahedron"]) {
    for (const subdiv of [1, 2]) {
      for (const style of ["radial", "grid"]) {
        it(`${base} subdiv=${subdiv} ${style} rounds watertight`, () => {
          clearPipelineCache();
          const r = compile({
            base, subdiv, subdivStyle: style, roundingMm: 0.5, edgeDiv: 4,
          });
          assert.equal(r.validation.ok, true, r.validation.errors[0]?.message);
          assertMeshInvariants(r.mesh);
          // The smallest radius is a rim lip's. On the tetrahedron's faces
          // along a parent edge the opening wall leans 55° under the
          // border, and the lip is held to the flat the edge strip leaves
          // beside the opening as designed: 0.39 mm at Subdivide 2.
          assert.ok(r.metrics.roundingMm.min > 0.35, JSON.stringify(r.metrics.roundingMm));
          assert.ok(Math.abs(r.metrics.roundingMm.max - 0.5) < 1e-6);
        });
      }
    }
  }

  it("icosahedron subdiv=1 removes parent-edge midpoints and lowers solid volume", () => {
    clearPipelineCache();
    const sharp = compile({
      base: "icosahedron", subdiv: 1, depth: "solid", openings: false, edgeDiv: 4,
    });
    clearPipelineCache();
    const rounded = compile({
      base: "icosahedron", subdiv: 1, roundingMm: 0.5,
      depth: "solid", openings: false, edgeDiv: 4,
    });
    assert.equal(rounded.validation.ok, true, rounded.validation.errors[0]?.message);
    assertMeshInvariants(rounded.mesh);
    assert.ok(rounded.metrics.volumeMm3 < sharp.metrics.volumeMm3);
    for (const [x, y, z] of parentEdgeMidpoints("icosahedron")) {
      assert.equal(
        meshHasPoint(rounded.mesh, x, y, z),
        false,
        `parent-edge midpoint still sharp at ${x.toFixed(3)},${y.toFixed(3)},${z.toFixed(3)}`,
      );
    }
  });

  it("closed shells round too (solid and hollow)", () => {
    for (const extra of [
      { depth: "solid", openings: false },
      { depth: "hollow", openings: false },
    ]) {
      clearPipelineCache();
      const r = compile({
        base: "icosahedron", subdiv: 1, roundingMm: 0.5, edgeDiv: 4, ...extra,
      });
      assert.equal(r.validation.ok, true, r.validation.errors[0]?.message);
      assertMeshInvariants(r.mesh);
      assert.ok(r.metrics.roundingMm.max > 0);
    }
  });

  it("tiny rounding is a no-op; 0.1 mm applies without overshoot", () => {
    clearPipelineCache();
    const z = compile({ base: "cube", roundingMm: 1e-8, edgeDiv: 4 });
    assert.equal(z.validation.ok, true);
    assert.equal(z.metrics.roundingMm.max, 0);
    clearPipelineCache();
    const r = compile({ base: "cube", roundingMm: 0.1, edgeDiv: 4 });
    assert.equal(r.validation.ok, true);
    assert.ok(Math.abs(r.metrics.roundingMm.max - 0.1) < 1e-9);
    assert.ok(r.metrics.roundingMm.min <= 0.1 + 1e-12);
  });

  it("keeps the opening outline on subdivided faces (rings sample the seams)", () => {
    // Before the seam fix a subdiv-2 face with three internal seams had a
    // 3-point boundary ring, so its fillet was radially sampled on 3 rays
    // — a bare triangle — and volume ROSE with rounding.
    // Normal quality: at Draft the opening is sampled on so few rays that
    // the ray placement alone moves the polygon area by ~1%.
    for (const [base, subdiv] of [
      ["icosahedron", 1], ["icosahedron", 2], ["cube", 2], ["dodecahedron", 1],
    ]) {
      clearPipelineCache();
      const sharp = compile({ base, subdiv });
      clearPipelineCache();
      const round = compile({ base, subdiv, roundingMm: 1 });
      assert.equal(round.validation.ok, true, round.validation.errors[0]?.message);
      assertMeshInvariants(round.mesh);
      const d0 = sharp.metrics.openingMinDiameterMm;
      const d1 = round.metrics.openingMinDiameterMm;
      assert.ok(
        Math.abs(d1 - d0) < 0.05 * d0,
        `${base} subdiv=${subdiv}: opening ${d0.toFixed(3)} → ${d1.toFixed(3)} mm`,
      );
      const v0 = sharp.metrics.volumeMm3, v1 = round.metrics.volumeMm3;
      assert.ok(v1 < v0 && v1 > 0.9 * v0, `${base} subdiv=${subdiv}: volume ${v0} → ${v1}`);
    }
  });

  it("builds a subdivided face's opening as designed, and reports it as built", () => {
    // An opening is built from its samples along the rays to the points of
    // the face's boundary ring, joined by straight segments, and the
    // smallest opening is that rim's width. A rounding strip used to spread
    // one edge's samples over the whole parent edge, which left a
    // subdivided face's side on it one to four points: on the icosahedron
    // at Subdivide 2 the rim ran straight between two of them, 3.61 mm
    // across an opening designed 4.86 mm wide, while the figure, read off
    // the nearest sample, said 4.86.
    // Designed: the inset's own width, twice the edge distance less the
    // border. The rim is inscribed in the outline, so it is never wider;
    // the nearest sample was, by 5% on the dodecahedron's faces.
    for (const [base, subdiv] of [
      ["icosahedron", 1], ["icosahedron", 2], ["cube", 2], ["dodecahedron", 1],
    ]) {
      for (const roundingMm of [0, 1]) {
        clearPipelineCache();
        const r = compile({ base, subdiv, roundingMm });
        assert.equal(r.validation.ok, true, r.validation.errors[0]?.message);
        const frac = r.state.borderFraction;
        let least = Infinity;
        for (const f of r.metrics.faceMetrics) {
          const designed = 2 * f.borderMinMm * (1 / frac - 1);
          const built = f.openingMinDiameterMm;
          assert.ok(
            built <= designed * (1 + 1e-9) && built > 0.95 * designed,
            `${base} subdiv=${subdiv} rounding=${roundingMm} face ${f.faceIndex}: ` +
              `built ${built.toFixed(3)} mm, designed ${designed.toFixed(3)}`,
          );
          least = Math.min(least, built);
        }
        assert.equal(r.metrics.openingMinDiameterMm, least);
      }
    }
  });

  it("gives every side of a subdivided face its edge samples under rounding", () => {
    // A side is a seam inside the parent face, or one stretch of a rounded
    // parent edge between two subdivision vertices. Either way it carries
    // the edge samples: ten segments to a side at Normal, thirty points to
    // a triangle's ring. The middle sides of a 4:1 split used to get one.
    for (const subdiv of [1, 2]) {
      const state = { ...DEFAULT_STATE, base: "icosahedron", subdiv };
      const skeleton = scaleSkeleton(hullSkeletonForBase(state.base, state), 50);
      const verts = [];
      for (let i = 0; i < skeleton.positions.length; i += 3) {
        verts.push([skeleton.positions[i], skeleton.positions[i + 1], skeleton.positions[i + 2]]);
      }
      const { faceRings } = buildEdgeRounding(skeleton, faceFrames(skeleton), {
        radiusForEdge: () => 1,
        allowForEdge: () => 1,
        segments: roundingSegmentsFor(10),
        lengthwise: edgeInteriorFractions(10),
        pushVert: (x, y, z) => verts.push([x, y, z]) - 1,
        getVert: (i) => verts[i],
      });
      assert.equal(faceRings.size, 20 * 4 ** subdiv);
      for (const [f, ring] of faceRings) {
        assert.equal(ring.length, 30, `subdiv=${subdiv} face ${f}`);
        assert.equal(new Set(ring).size, 30, `subdiv=${subdiv} face ${f}`);
      }
    }
  });

  it("keeps a subdivision vertex's column where a corner trim reaches just to it", () => {
    // At Subdivide Twice an icosahedron's parent edge has its first
    // subdivision vertex a quarter of the way along, and every corner is
    // 60°, so two strips of width w trim w·cot 30° from it. A trim within a
    // billionth of the span short of that vertex passed the cap, and the
    // vertex's column was dropped as one at the strip's end: the faces
    // either side of it lost their side on the edge (rings of 11 and 21
    // points where 12 and 30 are built).
    const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
    const state = { ...DEFAULT_STATE, base: "icosahedron", subdiv: 2 };
    const skeleton = scaleSkeleton(hullSkeletonForBase(state.base, state), 50);
    const pos = skeleton.positions;
    const P = (i) => [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]];
    const valence = new Map();
    for (const ring of skeleton.faces) for (const v of ring) valence.set(v, (valence.get(v) ?? 0) + 1);
    const corners = [...valence].filter(([, n]) => n === 5).map(([v]) => v);
    const [a, b] = [corners[0], corners.slice(1).sort((x, y) => dist(P(x), P(corners[0])) - dist(P(y), P(corners[0])))[0]];
    const len = dist(P(a), P(b));
    const onEdge = [];
    for (let i = 0; i < pos.length / 3; i++) {
      if (Math.abs(dist(P(i), P(a)) + dist(P(i), P(b)) - len) < 1e-9) onEdge.push(i);
    }
    onEdge.sort((x, y) => dist(P(x), P(a)) - dist(P(y), P(a)));
    assert.equal(onEdge.length, 5);
    const quarter = dist(P(onEdge[1]), P(a));
    const { start } = trimCaps(onEdge, P);
    assert.ok(start < quarter && start > quarter - 1e-5 * len, `cap ${start} for a vertex at ${quarter}`);

    const ringSizes = (w) => {
      const verts = [];
      for (let i = 0; i < pos.length; i += 3) verts.push([pos[i], pos[i + 1], pos[i + 2]]);
      const { faceRings } = buildEdgeRounding(skeleton, faceFrames(skeleton), {
        radiusForEdge: () => 100,
        allowForEdge: () => w,
        segments: roundingSegmentsFor(10),
        lengthwise: edgeInteriorFractions(10),
        pushVert: (x, y, z) => verts.push([x, y, z]) - 1,
        getVert: (i) => verts[i],
      });
      const sizes = {};
      for (const ring of faceRings.values()) sizes[ring.length] = (sizes[ring.length] ?? 0) + 1;
      return sizes;
    };
    const reach = quarter * Math.tan(Math.PI / 6);
    const built = ringSizes(reach * 0.999);
    assert.deepEqual(built, { 12: 60, 30: 260 });
    for (const k of [1 - 1e-11, 1 - 1e-13, 1, 1 + 1e-13]) {
      assert.deepEqual(ringSizes(reach * k), built, `width ${k} of the reach`);
    }
  });

  it("congruent microfaces get identical openings under rounding", () => {
    clearPipelineCache();
    const r = compile({ base: "dodecahedron", subdiv: 1, roundingMm: 1, edgeDiv: 4 });
    assert.equal(r.validation.ok, true, r.validation.errors[0]?.message);
    const d = r.metrics.faceMetrics.map((f) => f.openingMinDiameterMm);
    assert.equal(d.length, 120);
    assert.ok(Math.max(...d) - Math.min(...d) < 1e-6, `spread ${Math.max(...d) - Math.min(...d)}`);
  });

  it("shallow smooth creases round without float32-degenerate triangles", () => {
    // Smooth 2 % leaves 0.1–0.3° creases between sub-facets; their
    // micrometre-wide strips and caps used to collapse to zero area once
    // positions downcast to float32 (assertMeshInvariants checks that
    // buffer). Those creases now stay sharp below the width floor.
    // Both quality levels: the knee/cap topology depends on the arc
    // segment count, and the edgeDiv-10 case regressed while 4 passed.
    for (const base of ["dodecahedron", "icosahedron"]) {
      for (const subdiv of [1, 2]) {
        for (const [soften, edgeDiv] of [[2, 4], [10, 4], [2, 10]]) {
          clearPipelineCache();
          const r = compile({ base, subdiv, soften, roundingMm: 0.5, edgeDiv });
          assert.equal(
            r.validation.ok, true,
            `${base} subdiv=${subdiv} soften=${soften}: ${r.validation.errors[0]?.message}`,
          );
          assertMeshInvariants(r.mesh);
          assert.ok(Math.abs(r.metrics.roundingMm.max - 0.5) < 1e-6);
        }
      }
    }
  });

  it("Smooth keeps subdivision siblings in one macro face (parent graph)", () => {
    // Under Smooth the sub-facets of a pentagon are no longer coplanar,
    // but they must still be ONE macro: 12 faces, 30 parent edges split
    // into 60 bent halves, 20 true corners — never 120 facets / 62 corners.
    for (const soften of [0, 20, 100]) {
      clearPipelineCache();
      const state = { base: "dodecahedron", subdiv: 1, soften, circumdiameterMm: 100 };
      const sk = scaleSkeleton(hullSkeletonForBase("dodecahedron", state), 50);
      const topo = buildMacroTopology(sk, faceFrames(sk));
      assert.equal(new Set(topo.macroFaceId).size, 12, `soften ${soften}: macros`);
      assert.equal(topo.cornerVerts.size, 20, `soften ${soften}: corners`);
      assert.equal(topo.edges.length, soften === 0 ? 30 : 60, `soften ${soften}: edges`);
      assert.equal(topo.internalKeys.size, 120, `soften ${soften}: seams`);
    }
    // And the rounded mesh on a smoothed skeleton carries caps only at true
    // corners: its triangle count stays within 1.3× of the unsmoothed
    // rounded mesh. (The shell on the skeleton itself, as Through sides and
    // sheets have it; a print with other sides is curved onto a form.)
    const shellOn = (soften) => {
      clearPipelineCache();
      const state = { base: "dodecahedron", subdiv: 1, soften, circumdiameterMm: 100 };
      return buildShell(scaleSkeleton(hullSkeletonForBase("dodecahedron", state), 50), {
        wallMm: 1.4, borderFraction: 0.36, filletMm: 4.5, roundingMm: 1, edgeDiv: 10, wallMode: "even",
      });
    };
    const flat = shellOn(0), bent = shellOn(50);
    assertMeshInvariants(bent.mesh);
    assert.ok(
      bent.info.triangleCount < 1.3 * flat.info.triangleCount,
      `${bent.info.triangleCount} vs ${flat.info.triangleCount}`,
    );
    assert.ok(Math.abs(bent.info.roundingMm.max - 1) < 1e-6);
  });

  it("bent macro edges (smooth 50) round on mixed-face solids", () => {
    // A subdivision midpoint on a parent edge becomes a knee where two
    // collinear strips meet; on mixed-face solids the split is on one
    // side only, so the other macro's inset corner sat on the shared
    // tangency line and minted zero-area cap triangles.
    for (const base of ["icosidodeca", "cuboctahedron"]) {
      clearPipelineCache();
      const r = compile({ base, subdiv: 2, soften: 50, roundingMm: 1 });
      assert.equal(r.validation.ok, true, `${base}: ${r.validation.errors[0]?.message}`);
      assertMeshInvariants(r.mesh);
    }
  });

  it("smooth-bent icosahedron still rounds watertight", () => {
    clearPipelineCache();
    const r = compile({
      base: "icosahedron", subdiv: 1, soften: 40, roundingMm: 0.5, edgeDiv: 4,
    });
    assert.equal(r.validation.ok, true, r.validation.errors[0]?.message);
    assertMeshInvariants(r.mesh);
  });

  it("Smooth + Rounding composes cleanly on auto-refined cubes and spiked stars", () => {
    for (const state of [
      { base: "cube", soften: 50, roundingMm: 1.5 },
      { base: "octahedron", spike: Math.sqrt(3), soften: 80, roundingMm: 1.5, depth: "solid", openings: false },
    ]) {
      clearPipelineCache();
      const r = compile(state);
      assert.equal(r.validation.ok, true, r.validation.errors[0]?.message);
      assertMeshInvariants(r.mesh);
      assert.ok(Math.abs(r.metrics.roundingMm.max - 1.5) < 1e-6);
    }

    // Small physical roundingMm on a smoothed closed cube must not jump to the
    // full face allowance, and metrics.roundingMm reports only physical rounding.
    // On a convex shape Smooth is a form (solid/form.js) and Rounding adds its
    // millimetres to the form's radius, so neither slider hides the other.
    clearPipelineCache();
    const smoothOnly = compile({ base: "cube", depth: "solid", openings: false, soften: 50, roundingMm: 0 });
    const smoothPlusSmall = compile({ base: "cube", depth: "solid", openings: false, soften: 50, roundingMm: 1.5 });
    assert.ok(Math.abs(smoothPlusSmall.metrics.roundingMm.max - 1.5) < 1e-6);
    assert.ok(
      Math.abs(smoothPlusSmall.metrics.formRadiusMm - smoothOnly.metrics.formRadiusMm - 1.5) < 1e-9,
    );
    assert.ok(smoothPlusSmall.metrics.volumeMm3 < smoothOnly.metrics.volumeMm3);

    // Smooth keeps the border as laid out on the plain face. The opening
    // keeps its place as seen from the centre and moves in with the surface,
    // so it is smaller in millimetres (test/form.test.js).
    clearPipelineCache();
    const open0 = compile({ base: "cube", soften: 0 });
    const open80 = compile({ base: "cube", soften: 80 });
    assert.equal(open80.validation.ok, true);
    assert.ok(open80.metrics.openingMinDiameterMm < open0.metrics.openingMinDiameterMm);
    assert.ok(
      Math.abs(open80.metrics.borderMm.min - open0.metrics.borderMm.min) < 1e-9,
    );
  });
});
