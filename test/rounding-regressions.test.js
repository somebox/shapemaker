// Stage-2 rounding cases that used to throw "mesh is not closed",
// "directed edge twice", "repeated vertex" or "degenerate triangle".

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile } from "../src/compile.js";
import { assertMeshInvariants, collapseFloat32Edges, placeForStl, toMesh, trianglesWithin } from "../src/mesh.js";
import { writeBinaryStl } from "../src/export/stl.js";
import { selfIntersections } from "./self-intersect.js";

/** Triangles of a binary STL with no area, measured as the mesh check measures it. */
function flatInStl(buf) {
  const view = new DataView(buf);
  let flat = 0;
  for (let t = 0; t < view.getUint32(80, true); t++) {
    const p = Array.from({ length: 9 }, (_, k) => view.getFloat32(84 + t * 50 + 12 + k * 4, true));
    const u = [p[3] - p[0], p[4] - p[1], p[5] - p[2]], v = [p[6] - p[0], p[7] - p[1], p[8] - p[2]];
    const area2 = Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]);
    if (area2 < 1e-18) flat++;
  }
  return flat;
}

/** The shell's STL as the app writes it, placed on its resting face. */
const placedStl = (r) => writeBinaryStl(r.mesh, { matrix: r.orientation.matrix });

const CASES = [
  // Distort splits corners into short edges: strip and inset corner must agree.
  { base: "icosahedron", jitter: 30, roundingMm: 1.6 },
  { base: "icosahedron", jitter: 12.5, roundingMm: 2 },
  { base: "rhombicenneaconta", jitter: 30, roundingMm: 1 },
  { base: "icosidodeca", jitter: 12.5, roundingMm: 2 },
  // Tiny cap loops where earcut returned an incomplete triangulation.
  { base: "sphere", truncate: 25, roundingMm: 2 },
  { base: "random", truncate: 12.5, roundingMm: 2 },
  // An untrimmed sharp strip end and an inset corner on the same point.
  { base: "twistedglobe", jitter: 12.5, roundingMm: 0.5, openings: false },
  { base: "twistedglobe", jitter: 30, jitterMode: "both", roundingMm: 1 },
  // Subdivide 2 on a globe: a rounded strip ends at a corner whose other
  // spokes are sharp, and the flat fill closing its end stands edge-on to
  // the origin. Wound by its normal it ran with the face rings beside it
  // ("directed edge used twice"); it now winds against them.
  { base: "globe", points: 14, seed: 2919, wallMm: 2.4, roundingMm: 0.5, truncate: 15, jitter: 8, jitterMode: "radial", borderFraction: 0.36, filletMm: 0, subdiv: 2, edgeDiv: 4 },
  // Smooth with Subdivide bends a parent edge into runs; Truncate and
  // Distort leave some a few microns long under a band half a millimetre
  // wide. A knee mitre (first) or an end-row merge (second) moved an end
  // column past the run's first sample, the strip's first quad turned
  // over, and the strip, wound by that quad, ran with its faces ("directed
  // edge used twice"). Strips now wind against the face rings. Both still
  // cross themselves there, and say so.
  { base: "octahedron", seed: 60, wallMm: 2.4, roundingMm: 1, truncate: 40, jitter: 8, jitterMode: "surface", borderFraction: 0.2, filletMm: 1.5, subdiv: 2, edgeDiv: 10, openingStyle: "ellipse", soften: 20, wallModes: ["scaled"] },
  { base: "octahedron", seed: 2289, wallMm: 2.4, roundingMm: 0.5, truncate: 40, jitter: 8, jitterMode: "surface", borderFraction: 0.2, filletMm: 4.5, subdiv: 2, edgeDiv: 10, openingStyle: "ellipse", openingAxis: "normal", soften: 20, wallModes: ["even"] },
  // Smooth bends a parent face, and two strips' ends at one of its corners
  // stay microns apart, on nearly one ray from the face centre: the
  // opening's points on those two rays were one point in float32
  // ("degenerate triangle"). Such an edge is now collapsed.
  { base: "sphere", points: 12, seed: 107, wallMm: 2.4, roundingMm: 1.5, truncate: 15, borderFraction: 0.6, filletMm: 1.5, subdiv: 1, edgeDiv: 4, soften: 50, wallModes: ["scaled"] },
  { base: "sphere", points: 12, seed: 1546, wallMm: 2.4, roundingMm: 2, truncate: 40, borderFraction: 0.6, filletMm: 0, subdiv: 1, edgeDiv: 4, openingStyle: "ellipse", openingAxis: "normal", soften: 20, wallModes: ["even"] },
];

describe("Stage-2 rounding regressions", () => {
  for (const { wallModes = ["even", "scaled"], ...c } of CASES) {
    for (const wallMode of wallModes) {
      it(`${JSON.stringify(c)} (${wallMode})`, () => {
        const r = compile({ ...c, wallMode });
        assert.equal(r.validation.ok, true, r.validation.errors[0]?.message);
        assert.equal(r.metrics.watertight, true);
        assert.equal(flatInStl(placedStl(r)), 0);
      });
    }
  }
});

// Cases that built closed but folded through themselves (prototype
// meshcheck's self-intersection test).
const CROSSING = [
  // A strip arc on the line from the corner sphere's centre through the
  // vertex: the cap's apex sat on its own boundary.
  { base: "tetrahedron", truncate: 30, roundingMm: 1.5, edgeDiv: 4 },
  // Corner fans folding between strips of very different radii.
  { base: "icosidodeca", jitter: 10, roundingMm: 3, edgeDiv: 4 },
  { base: "random", dual: true, roundingMm: 3, edgeDiv: 4 },
  // Tiny truncation faces: folded fans, and (Even) an inner rim lip cutting
  // the inner edge between samples.
  { base: "random", truncate: 30, roundingMm: 1.5, edgeDiv: 4 },
  // Even walls on a subdivided edge: the inner strip moved by its end
  // corners only, while the faces beside it moved by their own corners.
  { subdiv: 1, wallMm: 4, roundingMm: 1.5, wallModes: ["even"] },
  // A sharp 0.7 mm spoke from Jitter: the flat corner fill's best-fit
  // projection made an ear of a reflex corner, lying back across a face.
  { base: "cuboctahedron", jitter: 10, roundingMm: 1.5, edgeDiv: 4 },
  // Spike valleys: flat corner fills that tip just past edge-on are fine
  // and must keep their ear-clip (a fan there crosses the next face).
  { base: "random", spike: 1, roundingMm: 1.5 },
  // A face outline that steps 0.7 µm out to a sharp strip end and back:
  // the rim lips on the spur's two rays crossed.
  { base: "globe", jitter: 10, roundingMm: 0.5, wallModes: ["scaled"] },
  // Wide-radius fillets at slider ceiling across 3-valent, 4-valent, and spiked solids.
  { base: "cube", depth: "solid", openings: false, roundingMm: 23, wallModes: ["even"] },
  { base: "icosidodeca", depth: "solid", openings: false, roundingMm: 21, wallModes: ["even"] },
  { base: "icosidodeca", roundingMm: 5.7, wallModes: ["even"] },
  { base: "octahedron", spike: Math.sqrt(3), depth: "solid", openings: false, roundingMm: 6.6, wallModes: ["even"] },
  // Smoothed + rounded cubes and spiked stars (hollow Even/Scaled and solid closed).
  { base: "cube", soften: 50, roundingMm: 1.5, edgeDiv: 4 },
  { base: "cube", soften: 80, roundingMm: 2, depth: "solid", openings: false, edgeDiv: 4, wallModes: ["even"] },
  { base: "octahedron", spike: Math.sqrt(3), soften: 50, roundingMm: 0.5, borderFraction: 0.45, filletMm: 1, edgeDiv: 4 },
  { base: "octahedron", spike: Math.sqrt(3), soften: 80, roundingMm: 1.5, depth: "solid", openings: false, edgeDiv: 4, wallModes: ["even"] },
  // Rounding with Truncate on irregular shapes, from a sweep of random
  // states (each in the wall mode it was found in). The sphere and the
  // globe also had corner caps under a millimetre across whose fan left
  // fins against the strip ends: flat overlaps in double precision,
  // crossings in the float32 positions scanned here.
  // Even walls: the inner copy of the rounding at full size on an inner
  // face a fraction of the outer one. Strips wider than the inner border:
  { base: "random", wallMm: 2.4, roundingMm: 0.5, truncate: 40, borderFraction: 0.2, filletMm: 0, seed: 1311, wallModes: ["even"] },
  { base: "sphere", wallMm: 4, roundingMm: 3, jitter: 8, jitterMode: "both", truncate: 15, filletMm: 1.5, seed: 1441, points: 12, wallModes: ["even"] },
  { base: "random", roundingMm: 1.5, jitterMode: "both", truncate: 15, borderFraction: 0.2, filletMm: 0, seed: 181, wallModes: ["even"] },
  { base: "twistedglobe", roundingMm: 1.5, edgeDiv: 4, jitter: 20, jitterMode: "radial", truncate: 40, filletMm: 0, seed: 4909, wallModes: ["even"] },
  // strip ends trimmed for the outer edge overlapping on the inner one:
  { base: "cuboctahedron", wallMm: 4, roundingMm: 3, jitter: 20, jitterMode: "radial", truncate: 15, borderFraction: 0.2, seed: 3931, points: 12, wallModes: ["even"] },
  { base: "cuboctahedron", wallMm: 4, roundingMm: 1.5, jitter: 8, jitterMode: "radial", truncate: 15, openingStyle: "ellipse", borderFraction: 0.6, seed: 2962, points: 12, wallModes: ["even"] },
  // and needle faces whose inner copy is a different shape altogether.
  { base: "rhombicosidodeca", wallMm: 2.4, roundingMm: 1.5, jitter: 20, jitterMode: "radial", truncate: 40, borderFraction: 0.2, filletMm: 0, seed: 2619, wallModes: ["even"] },
  { base: "globe", wallMm: 4, roundingMm: 3, jitter: 8, jitterMode: "radial", truncate: 40, filletMm: 1.5, seed: 360, wallModes: ["even"] },
  // A rounded strip ending against a sharp one on a straight boundary (the
  // face across is split into two nearly coplanar parts): the outline
  // stepped square in, backwards as seen from the face centre, and the rim
  // lips on the two rays crossed.
  { base: "rhombicenneaconta", wallMm: 4, roundingMm: 0.5, jitter: 8, truncate: 40, filletMm: 1.5, seed: 2452, wallModes: ["scaled"] },
  // Even walls, inner faces tilted against the outer ones (a corner's inner
  // position is a best fit where four or more faces meet): strip ends
  // copied flat stood off the inner face, and the opening wall passed
  // through the band beside them.
  { base: "cuboctahedron", wallMm: 4, roundingMm: 3, jitter: 20, jitterMode: "surface", truncate: 15, borderFraction: 0.6, filletMm: 0, seed: 4847, edgeDiv: 4, wallModes: ["even"] },
  { base: "icosidodeca", wallMm: 2.4, roundingMm: 1.5, jitter: 8, jitterMode: "radial", truncate: 40, borderFraction: 0.2, filletMm: 1.5, seed: 4181, edgeDiv: 4, wallModes: ["even"] },
  // Needle faces from Subdivide on a distorted shape: the corner rounding
  // moved the outline off the centroid the opening is laid out around, or
  // in past the opening, and the opening's walls crossed. They stay closed.
  { base: "cube", wallMm: 2.4, roundingMm: 3, jitter: 20, jitterMode: "both", truncate: 15, borderFraction: 0.6, filletMm: 1.5, seed: 3876, subdiv: 1, edgeDiv: 4, wallModes: ["scaled"] },
  { base: "cuboctahedron", wallMm: 2.4, roundingMm: 3, jitter: 8, jitterMode: "radial", borderFraction: 0.6, filletMm: 1.5, seed: 2956, points: 12, subdiv: 1, edgeDiv: 4, wallModes: ["even"] },
  // A corner cap 0.09 mm deep on a truncated tetrahedron, its fan flat
  // against the one strip that runs untrimmed to the corner.
  { base: "tetrahedron", wallMm: 4, roundingMm: 0.5, jitter: 8, jitterMode: "radial", truncate: 40, borderFraction: 0.2, filletMm: 0, seed: 4138, wallModes: ["even"] },
  // The same faults with Smooth on, from a sweep of random states with
  // Smooth 20, 50 or 80: with Rounding and Truncate (a cube that stood
  // here was clean only because its wall had collapsed: see "does not
  // draw the inner rounding in to under half the wall" in wall-mode),
  { base: "tetrahedron", wallMm: 4, roundingMm: 1.5, jitter: 8, jitterMode: "both", truncate: 15, borderFraction: 0.36, filletMm: 0, seed: 3982, points: 12, soften: 80, wallModes: ["even"] },
  // with Smooth alone,
  { base: "dodecahedron", wallMm: 4, roundingMm: 0, truncate: 15, borderFraction: 0.2, filletMm: 4.5, seed: 2265, edgeDiv: 4, soften: 50, wallModes: ["even"] },
  // and with Subdivide. In the second, the corners of some needle faces
  // are drawn in while the shared point of two mitred strips at a knee
  // kept its place from before the mitre.
  { base: "octahedron", wallMm: 4, roundingMm: 0.5, jitter: 8, jitterMode: "surface", borderFraction: 0.36, filletMm: 1.5, seed: 4760, subdiv: 1, soften: 20, wallModes: ["even"] },
  { base: "dodecahedron", wallMm: 1.4, roundingMm: 1.5, jitter: 20, jitterMode: "radial", truncate: 15, borderFraction: 0.2, filletMm: 4.5, seed: 4409, subdiv: 1, soften: 20, wallModes: ["even"] },
  // Needle faces whose outline Smooth dents: the centroid lies inside the
  // outline but an edge runs backwards seen from it, and the opening band,
  // laid out along rays from the centroid, folded ("degenerate triangle").
  // Those faces now stay closed.
  { base: "cuboctahedron", wallMm: 1.4, roundingMm: 1.5, truncate: 15, borderFraction: 0.6, filletMm: 4.5, seed: 2600, edgeDiv: 4, subdiv: 1, openingAxis: "normal", soften: 50, wallModes: ["scaled"] },
  // Subdivide 2 puts a vertex at a quarter of each parent edge, and a
  // needle corner's trim (up to 0.45 of the edge) reached past it: the
  // vertex got no strip column, the face between it and the corner lost
  // its side on the edge, and its ring kept the raw skeleton vertex ("mesh
  // is not closed"). Trims now stop short of that vertex.
  { base: "icosidodeca", seed: 3999, wallMm: 2.4, roundingMm: 3, truncate: 15, jitter: 8, jitterMode: "radial", borderFraction: 0.36, filletMm: 1.5, subdiv: 2, edgeDiv: 4, openingStyle: "ellipse", wallModes: ["scaled"] },
  // Even walls: the inner fit halved a corner's inner rounding to 1/64,
  // and a cap a tenth of a millimetre across kept two points 1 nm apart,
  // one point in float32 ("degenerate triangle"). Such a halving is now
  // taken back, and the corner keeps its size.
  { base: "icosahedron", seed: 1795, wallMm: 1.4, roundingMm: 0.5, truncate: 15, borderFraction: 0.2, filletMm: 1.5, subdiv: 2, edgeDiv: 4, openingStyle: "ellipse", openingAxis: "normal", soften: 20, wallModes: ["even"] },
  // A needle face that stays closed among faces with openings: neither
  // the point carried in with it nor the mean point of its inner outline
  // sees all of that outline, and the inner fan passed through the next
  // face. It is fanned from the middle of the part of the outline's
  // inside that does see all of it.
  { base: "twistedglobe", wallMm: 2.4, roundingMm: 0.5, jitter: 20, jitterMode: "radial", truncate: 40, borderFraction: 0.36, filletMm: 0, seed: 2190, wallModes: ["even"] },
  // Straight sides on needle faces from Subdivide: the zip centre sits
  // 1.1 mm off the centroid of a face 0.3 mm wide, so the rim lips leave on
  // rays the boundary does not share. The band from the boundary to the
  // lip's first ring folded in the face plane (one quad's triangle turned
  // over against its neighbour), and the float32 scan saw it cross the lip.
  { base: "random", wallMm: 2.4, roundingMm: 0.5, truncate: 15, jitter: 8, jitterMode: "radial", borderFraction: 0.6, filletMm: 0, seed: 1483, points: 12, subdiv: 2, edgeDiv: 4, openingStyle: "ellipse", openingAxis: "normal", wallModes: ["scaled"] },
];

describe("Stage-2 rounding does not fold through itself", () => {
  for (const { wallModes = ["even", "scaled"], ...c } of CROSSING) {
    for (const wallMode of wallModes) {
      it(`${JSON.stringify(c)} (${wallMode})`, () => {
        const r = compile({ ...c, wallMode });
        assert.equal(r.validation.ok, true, r.validation.errors[0]?.message);
        // `mesh.positions` is the float32 copy an STL holds, not the
        // builder's doubles (`positions64`): some of these crossed only
        // once rounded, and this is the scan that sees it.
        assert.deepEqual(selfIntersections(r.mesh, 5), []);
        assert.equal(flatInStl(placedStl(r)), 0);
      });
    }
  }
});

/**
 * The shell as its STL holds it, for the crossing scan: placed on its
 * resting face, with any repair placing needs (`placeForStl`, as
 * `writeBinaryStl` writes it), and rounded to float32.
 */
function asStl(r) {
  const { positions, indices } = placeForStl(r.mesh, r.orientation.matrix);
  return { positions: new Float32Array(positions), indices };
}

/**
 * The triangles of face `f` that lie flat in a plane parallel to it (the
 * band of the outer face and the band of the inner face), one entry per
 * plane, farthest along the face's normal first: whether any turn with the
 * normal and whether any turn against it. The outer band faces out and the
 * inner band in, so each plane should turn one way only, [true, false]
 * then [false, true]; a band folded in its plane has triangles both ways.
 */
function bandTurns(r, f) {
  const sp = r.skeleton.positions;
  const ring = r.skeleton.faces[f].map((i) => [sp[3 * i], sp[3 * i + 1], sp[3 * i + 2]]);
  const n = [0, 0, 0];
  ring.forEach((a, k) => {
    const b = ring[(k + 1) % ring.length];
    n[0] += (a[1] - b[1]) * (a[2] + b[2]);
    n[1] += (a[2] - b[2]) * (a[0] + b[0]);
    n[2] += (a[0] - b[0]) * (a[1] + b[1]);
  });
  const dot = (p) => p[0] * n[0] + p[1] * n[1] + p[2] * n[2];
  const { positions64: P, indices: I, faceId } = r.mesh;
  const planes = new Map();
  for (let t = 0; t < faceId.length; t++) {
    if (faceId[t] !== f) continue;
    const [a, b, c] = [0, 1, 2].map((k) => P.subarray(3 * I[3 * t + k], 3 * I[3 * t + k] + 3));
    const d = [a, b, c].map(dot);
    if (Math.max(...d) - Math.min(...d) > 1e-7 * Math.hypot(...n)) continue;
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const turn = dot([u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]);
    const key = (d[0] / Math.hypot(...n)).toFixed(5);
    const plane = planes.get(key) ?? { d: d[0], along: false, against: false };
    if (turn > 0) plane.along = true;
    else plane.against = true;
    planes.set(key, plane);
  }
  return [...planes.values()].sort((p, q) => q.d - p.d).map((p) => [p.along, p.against]);
}

describe("the band from a Straight face's edge to its rim", () => {
  // Needle faces from Subdivide: the zip centre sits off the centroid, so
  // the rim lips leave on rays the boundary does not share, and one quad of
  // the band from the boundary to the lip turned over in the face plane.
  const base = { base: "random", truncate: 15, jitterMode: "radial", borderFraction: 0.6, filletMm: 0, subdiv: 2, edgeDiv: 4, openingStyle: "ellipse", openingAxis: "normal", wallMode: "scaled" };

  it("takes the other diagonal where it holds, and keeps the rim's radius", () => {
    // Seed 1483 (in CROSSING above): on three faces one quad of the outer
    // band turned over. The other diagonal holds on every quad, so each
    // keeps the radius it had before the band was checked.
    const r = compile({ ...base, seed: 1483, points: 12, wallMm: 2.4, roundingMm: 0.5, jitter: 8 });
    assert.equal(r.validation.ok, true, r.validation.errors[0]?.message);
    const kept = { 256: 0.11896417320173769, 258: 0.11949447128211332, 259: 0.1525053664104845 };
    for (const [f, mm] of Object.entries(kept)) {
      const used = r.metrics.faceMetrics[f].roundingUsedMm;
      assert.ok(Math.abs(used - mm) < 1e-9, `face ${f}: rim rounding ${used} mm, was ${mm} mm`);
      assert.deepEqual(bandTurns(r, Number(f)), [[true, false], [false, true]], `face ${f}`);
    }
    assert.deepEqual(selfIntersections(asStl(r), 5), []);
  });

  it("halves the rim's radius where neither diagonal holds, and zips the inner band for the radius kept", () => {
    // Seed 269: on face 2334 a quad of the outer band turns over on both
    // diagonals at the full radius (0.0847 mm), and holds at half of it.
    // The inner band is zipped to the lip's last ring at that half radius:
    // the radius halves for both bands together, so the inner one must
    // turn one way as well, and the STL close without crossing itself.
    const r = compile({ ...base, seed: 269, wallMm: 4, roundingMm: 3, jitter: 20 });
    assert.equal(r.validation.ok, true, r.validation.errors[0]?.message);
    const used = r.metrics.faceMetrics[2334].roundingUsedMm;
    assert.ok(Math.abs(used - 0.0847161420390566 / 2) < 1e-9, `face 2334: rim rounding ${used} mm`);
    assert.deepEqual(bandTurns(r, 2334), [[true, false], [false, true]]);
    assert.deepEqual(selfIntersections(asStl(r), 5), []);
    assert.equal(flatInStl(placedStl(r)), 0);
  });
});

describe("edges float32 cannot hold", () => {
  // A tetrahedron whose edge 1–3 is split at vertex 4, a picometre from 3:
  // closed, but its two triangles on edge 4–3 have no area in float32.
  const positions = Float64Array.from([
    0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10,
    0, 0, 10 + 1e-9,
  ]);
  const indices = Uint32Array.from([0, 2, 1, 0, 1, 4, 0, 4, 3, 1, 2, 4, 4, 2, 3, 2, 0, 3]);
  const faceId = Uint32Array.from([0, 1, 1, 2, 2, 3]);

  it("become one point, and their triangles go", () => {
    assert.throws(() => assertMeshInvariants(toMesh(positions, indices, faceId)), /degenerate triangle/);
    const out = collapseFloat32Edges(positions, indices, faceId);
    assert.equal(out.collapsed, 1);
    assert.deepEqual([...out.indices], [0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3]);
    assert.deepEqual([...out.faceIds], [0, 1, 2, 3]);
    assert.deepEqual([...out.positions], [...positions.slice(0, 12)]);
    assert.equal(assertMeshInvariants(toMesh(out.positions, out.indices, out.faceIds)).triangleCount, 4);
  });

  it("stay when their ends are on different surfaces", () => {
    // 3 and 4 as an outer point and an inner one: a wall with no thickness.
    const group = Uint8Array.from([0, 0, 0, 0, 1]);
    const out = collapseFloat32Edges(positions, indices, faceId, group);
    assert.equal(out.collapsed, 0);
    assert.equal(out.indices, indices);
  });

  it("leave a mesh without them as it is", () => {
    const tet = Uint32Array.from([0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3]);
    const out = collapseFloat32Edges(positions.slice(0, 12), tet, faceId.slice(0, 4));
    assert.equal(out.collapsed, 0);
    assert.equal(out.indices, tet);
  });

  it("stay where collapsing them would pinch the surface to one vertex", () => {
    // A closed three-sided tube with a waist: rings at heights 0, 10 and
    // 20, capped by an apex at each end. Its waist ring is 1e-8 mm across,
    // one point in float32. Collapsed, it left two cones meeting at one
    // vertex: no wall there, and every edge still has its two triangles,
    // so the mesh check passed it.
    const tube = (waist) => {
      const radii = [10, waist, 10];
      const pos = [];
      for (let r = 0; r < 3; r++) {
        for (let j = 0; j < 3; j++) {
          const a = (2 * Math.PI * j) / 3;
          pos.push(5 + radii[r] * Math.cos(a), 5 + radii[r] * Math.sin(a), 10 * r);
        }
      }
      pos.push(5, 5, -5, 5, 5, 25);
      const at = (r, j) => r * 3 + (j % 3);
      const idx = [];
      for (let r = 0; r < 2; r++) {
        for (let j = 0; j < 3; j++) {
          idx.push(at(r, j), at(r, j + 1), at(r + 1, j + 1), at(r, j), at(r + 1, j + 1), at(r + 1, j));
        }
      }
      for (let j = 0; j < 3; j++) idx.push(9, at(0, j + 1), at(0, j), 10, at(2, j), at(2, j + 1));
      return { pos: Float64Array.from(pos), idx: Uint32Array.from(idx) };
    };
    const fat = tube(3);
    const ids = new Uint32Array(fat.idx.length / 3);
    assert.equal(assertMeshInvariants(toMesh(fat.pos, fat.idx, ids)).triangleCount, 18);
    const thin = tube(1e-8);
    const out = collapseFloat32Edges(thin.pos, thin.idx, ids);
    assert.equal(out.collapsed, 0);
    assert.equal(out.indices, thin.idx);
    assert.throws(() => assertMeshInvariants(toMesh(out.positions, out.indices, out.faceIds)), /degenerate triangle/);
  });

  it("stay where collapsing them would leave a triangle wound both ways", () => {
    // The tetrahedron above, with a tetrahedral cavity whose edge 4–5 is
    // a picometre long. The edge meets the link condition (its ends share
    // only 6 and 7), but collapsed it left the cavity's other two
    // triangles on the same three corners, facing opposite ways: a sheet
    // with no thickness, which the mesh check passed.
    const pos = Float64Array.from([
      ...positions.slice(0, 12),
      2, 2, 2, 2, 2, 2 + 1e-9, 3, 2, 2, 2, 3, 2,
    ]);
    const idx = Uint32Array.from([
      0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3,
      4, 6, 7, 4, 5, 6, 6, 5, 7, 7, 5, 4,
    ]);
    const ids = new Uint32Array(8);
    const out = collapseFloat32Edges(pos, idx, ids);
    assert.equal(out.collapsed, 0);
    assert.equal(out.indices, idx);
    assert.throws(() => assertMeshInvariants(toMesh(out.positions, out.indices, out.faceIds)), /degenerate triangle/);
  });

  it("all go, in whatever order the triangles come", () => {
    // The tetrahedron above with its apex cut to a triangle 3–4–5 and a
    // small cap 6 on it, all four one point in float32. While the cap has
    // its apex, the ends of 3–4 share three neighbours (0, 5 and 6) and it
    // is refused; once an edge to 6 goes, it meets the link condition. Gone
    // over once, the triangles left 3–4 or another such edge in place
    // where it came first, and the mesh was refused.
    const shape = (spread) => {
      const at = (x, y, z) => [2 + x * spread, 2 + y * spread, 10 + z * spread];
      return Float64Array.from([
        0, 0, 0, 10, 0, 0, 0, 10, 0,
        ...at(-0.5, -0.5, -1), ...at(0.5, -0.5, -1), ...at(-0.5, 0.5, -1), ...at(-0.2, -0.2, 0),
      ]);
    };
    const tris = [
      [0, 1, 4], [0, 4, 3], [1, 2, 5], [1, 5, 4], [2, 0, 3], [2, 3, 5],
      [3, 4, 6], [4, 5, 6], [5, 3, 6], [0, 2, 1],
    ];
    const ids = new Uint32Array(tris.length);
    assert.equal(assertMeshInvariants(toMesh(shape(1), Uint32Array.from(tris.flat()), ids)).triangleCount, 10);
    const thin = shape(1e-9);
    const orders = [];
    for (let r = 0; r < tris.length; r++) {
      const turned = [...tris.slice(r), ...tris.slice(0, r)];
      orders.push(turned, [...turned].reverse());
    }
    for (const order of orders) {
      const out = collapseFloat32Edges(thin, Uint32Array.from(order.flat()), ids);
      assert.equal(out.collapsed, 3, JSON.stringify(order));
      assert.equal(assertMeshInvariants(toMesh(out.positions, out.indices, out.faceIds)).triangleCount, 4);
    }
  });

  // Placing a shape on its face turns and moves it, and the STL rounds it to
  // float32 again: ends a float32 step apart where the mesh was checked can
  // be one point in the file. Here the tetrahedron's vertex 4 is 2 nm from
  // 3 along x, where x is 0 and a float32 step is far finer; moved 100 mm
  // along each axis, where a step is 7.6 nm, they are one point.
  const up = Float64Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 100, 100, 100, 1]);
  const near = Float64Array.from([...positions.slice(0, 12), 2e-6, 0, 10]);

  const oneSurface = (n) => new Uint8Array(n);

  it("that placing brings to one point go from the STL too", () => {
    const mesh = { ...toMesh(near, indices, faceId), surface: oneSurface(5) };
    assert.equal(assertMeshInvariants(mesh).triangleCount, 6);
    const out = placeForStl(mesh, up);
    assert.equal(out.collapsed, 1);
    assert.deepEqual([...out.faceId], [0, 1, 2, 3]);
    const stl = writeBinaryStl(mesh, { matrix: up });
    assert.equal(new DataView(stl).getUint32(80, true), 4);
    assert.equal(flatInStl(stl), 0);
    // Not placed, the mesh is written as it is.
    assert.equal(new DataView(writeBinaryStl(mesh)).getUint32(80, true), 6);
  });

  it("that placing brings to one point are not repaired where no surfaces are named", () => {
    const mesh = toMesh(near, indices, faceId);
    assert.throws(() => placeForStl(mesh, up), /degenerate triangle/);
  });

  it("that placing brings to one point across the wall refuse the STL", () => {
    const mesh = { ...toMesh(near, indices, faceId), surface: Uint8Array.from([0, 0, 0, 0, 1]) };
    assert.throws(() => placeForStl(mesh, up), /degenerate triangle/);
    assert.throws(() => writeBinaryStl(mesh, { matrix: up }), /degenerate triangle/);
    // Two cut points on edges through the wall (2) name no one surface:
    // they can be either side of it, and are not made one either.
    const cut = { ...mesh, surface: Uint8Array.from([0, 0, 0, 2, 2]) };
    assert.throws(() => placeForStl(cut, up), /degenerate triangle/);
  });

  it("that placing lays a corner on are flipped", () => {
    // A tetrahedron A B D E whose face A B E is split at 4, two
    // picometres off the middle of A B towards E: a flat triangle A B 4 and two
    // halves. Placed 100 mm along each axis, 4 is on A B in float32 and
    // A B 4 has no area. The base A D B beside that edge is split at 4
    // instead, and A B 4 goes; the surface is where it was.
    const pos = Float64Array.from([0, 0, 0, 2, 0, 0, 1, 2, 0, 1, 1, 2, 1, 1e-9, 2e-9]);
    const idx = Uint32Array.from([0, 2, 1, 0, 1, 4, 0, 4, 3, 4, 1, 3, 1, 2, 3, 2, 0, 3]);
    const mesh = { ...toMesh(pos, idx, Uint32Array.from([0, 1, 1, 1, 2, 3])), surface: oneSurface(5) };
    assert.equal(assertMeshInvariants(mesh).triangleCount, 6);
    const out = placeForStl(mesh, up);
    assert.equal(out.flipped, 1);
    assert.deepEqual([...out.indices], [2, 1, 4, 0, 2, 4, 0, 4, 3, 4, 1, 3, 1, 2, 3, 2, 0, 3]);
    assert.deepEqual([...out.faceId], [0, 0, 1, 1, 2, 3]);
    assert.equal(flatInStl(writeBinaryStl(mesh, { matrix: up })), 0);
    // With 4 on the inner surface and A B on the outer one, the wall has no
    // thickness where 4 lands: not flipped, refused.
    const across = { ...mesh, surface: Uint8Array.from([0, 0, 0, 0, 1]) };
    assert.throws(() => placeForStl(across, up), /degenerate triangle/);
    // Nor where A, B and 4 are cut points through the wall, on no one surface.
    const cut = { ...mesh, surface: Uint8Array.from([2, 2, 0, 0, 2]) };
    assert.throws(() => placeForStl(cut, up), /degenerate triangle/);
  });

  it("are not flipped into a triangle with no area", () => {
    // A tetrahedron A D P Q with B on its edge A D, and a sliver B A D
    // along that edge with D 1e-25 off it. On the Q side, the flat
    // triangle A B 5 has 5 4e-19 above A B. Its flip would replace the
    // sliver, whose normal is only rounding, with A D 5 and D B 5, folded
    // onto each other.
    const pos = Float64Array.from([0, 0, 0, 2, 0, 0, 20, 1e-25, 0, 10, 10, 0, 10, 5, 10, 1, 0, 4e-19]);
    const idx = Uint32Array.from([1, 0, 2, 0, 1, 5, 2, 0, 3, 1, 2, 4, 5, 1, 4, 0, 5, 4, 0, 4, 3, 4, 2, 3]);
    const faceId = Uint32Array.from([0, 1, 2, 3, 4, 5, 6, 7]);
    const mesh = (surface) => ({ ...toMesh(pos, idx, faceId), surface: Uint8Array.from(surface) });
    // On one surface the sliver is flipped into the base first, and then
    // A B 5 into what took its place.
    const out = placeForStl(mesh([0, 0, 0, 0, 0, 0]), null);
    assert.equal(out.flipped, 2);
    assert.deepEqual([...out.indices], [3, 1, 5, 0, 3, 5, 3, 2, 1, 1, 2, 4, 5, 1, 4, 0, 5, 4, 0, 4, 3, 4, 2, 3]);
    // With D a cut point through the wall, or on the inner surface, the
    // sliver is not flipped, and A B 5 is not flipped into it either.
    assert.throws(() => placeForStl(mesh([0, 0, 2, 0, 0, 0]), null), /degenerate triangle/);
    assert.throws(() => placeForStl(mesh([0, 0, 1, 0, 0, 0]), null), /degenerate triangle/);
  });

  it("that placing brings to one point and cannot go refuse the STL", () => {
    // The cavity above with its edge 4–5 2 nm long, eight float32 steps
    // at 2 mm: placed, collapsing it would leave a triangle wound both ways.
    const pos = Float64Array.from([
      ...positions.slice(0, 12),
      2, 2, 2, 2, 2, 2 + 2e-6, 3, 2, 2, 2, 3, 2,
    ]);
    const idx = Uint32Array.from([
      0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3,
      4, 6, 7, 4, 5, 6, 6, 5, 7, 7, 5, 4,
    ]);
    const mesh = { ...toMesh(pos, idx, new Uint32Array(8)), surface: oneSurface(8) };
    assert.equal(assertMeshInvariants(mesh).triangleCount, 8);
    assert.throws(() => writeBinaryStl(mesh, { matrix: up }), /degenerate triangle/);
  });
});

describe("a wall thinner than a float32 step", () => {
  // A 1 mm hollow cube whose wall is `wall` thick, and `top` at its top.
  // Placed 100 mm along each axis, where a float32 step is 7.6 nm, a 2 nm
  // wall has its inner points on its outer ones: no triangle loses its
  // area, but the solid has no volume.
  const cube = (wall, top = wall, peak = 0) => {
    const quads = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
    const pos = [], idx = [];
    const boxes = [[[0, 0, 0], [1, 1, 1], 0, false], [[wall, wall, wall], [1 - wall, 1 - wall, 1 - top], 8, true]];
    for (const [lo, hi, at, inward] of boxes) {
      for (let i = 0; i < 8; i++) pos.push(i & 1 ? hi[0] : lo[0], i & 2 ? hi[1] : lo[1], i & 4 ? hi[2] : lo[2]);
      for (const [a, b, c, d] of quads) {
        idx.push(...(inward ? [a, c, b, a, d, c] : [a, b, c, a, c, d]).map((v) => v + at));
      }
    }
    pos[(8 + 7) * 3 + 2] += peak; // the inner top corner at x = y = 1 − wall
    const surface = Uint8Array.from({ length: 16 }, (_, v) => (v < 8 ? 0 : 1));
    return { ...toMesh(Float64Array.from(pos), Uint32Array.from(idx), new Uint32Array(24)), surface };
  };
  const up = Float64Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 100, 100, 100, 1]);
  const moved = (mesh) => ({ positions: mesh.positions.map((v) => v + 100), indices: mesh.indices });

  it("refuses the STL, where its surfaces are one there", () => {
    const thin = cube(2e-6);
    assert.ok(assertMeshInvariants(thin).volume > 0);
    assert.equal(flatInStl(writeBinaryStl(thin)), 0);
    assert.throws(() => placeForStl(thin, up), /signed volume is not positive/);
    assert.throws(() => writeBinaryStl(thin, { matrix: up }), /signed volume is not positive/);
  });

  it("refuses the STL where it is one wall, though the solid has volume", () => {
    // The other walls 0.1 mm: placed, the inner top face is on the outer
    // one, and the mesh check passes.
    const thin = cube(0.1, 2e-6);
    assert.equal(flatInStl(writeBinaryStl(thin)), 0);
    assert.ok(assertMeshInvariants(moved(thin)).volume > 0);
    assert.throws(() => placeForStl(thin, up), /placing closes the wall .* within 0\.48 nm/);
    assert.throws(() => writeBinaryStl(thin, { matrix: up }), /placing closes the wall/);
    // Turned as well, its inner points land a little either side of the
    // outer face, and some of its inner edges pass through it.
    const c = Math.cos(0.3), s = Math.sin(0.3);
    const turned = [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 100, 100, 100, 1];
    const at = (P) => P.map((v, i) => {
      const p = i - (i % 3), d = i % 3;
      return turned[d] * P[p] + turned[4 + d] * P[p + 1] + turned[8 + d] * P[p + 2] + turned[12 + d];
    });
    assert.equal(selfIntersections({ positions: at(new Float64Array(thin.positions)), indices: thin.indices }).length, 0);
    assert.ok(selfIntersections({ positions: at(thin.positions), indices: thin.indices }).length > 0);
    assert.throws(() => placeForStl(thin, turned), /placing closes the wall/);
  });

  it("leaves surfaces that cross as built, as a fold the build warns of", () => {
    // An inner top corner 0.05 mm out through the top: placing did not
    // bring the surfaces together, so the STL is written as the shape is.
    const through = cube(0.1, 0.1, 0.15);
    assert.ok(selfIntersections(through).length > 0);
    assert.equal(new DataView(writeBinaryStl(through, { matrix: up })).getUint32(80, true), 24);
  });

  it("leaves surfaces that touch as built", () => {
    // The inner top face on the outer one: placing moves both alike.
    const flush = cube(0.1, 0);
    assert.equal(new DataView(writeBinaryStl(flush)).getUint32(80, true), 24);
    assert.equal(new DataView(writeBinaryStl(flush, { matrix: up })).getUint32(80, true), 24);
  });

  it("leaves a wall thinner than a step at the far end, where rounding keeps it", () => {
    // 100 mm long, with a 0.95 nm top wall at z = 1, where float32 holds it
    // exactly: under a step at x = 100 (7.6 nm), but placing changes nothing.
    const quads = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
    const pos = [], idx = [];
    const boxes = [[[0, 0, 0], [100, 1, 1], 0, false], [[0.1, 0.1, 0.1], [99.9, 0.9, 1 - 2 ** -20], 8, true]];
    for (const [lo, hi, at, inward] of boxes) {
      for (let i = 0; i < 8; i++) pos.push(i & 1 ? hi[0] : lo[0], i & 2 ? hi[1] : lo[1], i & 4 ? hi[2] : lo[2]);
      for (const [a, b, c, d] of quads) {
        idx.push(...(inward ? [a, c, b, a, d, c] : [a, b, c, a, c, d]).map((v) => v + at));
      }
    }
    const surface = Uint8Array.from({ length: 16 }, (_, v) => (v < 8 ? 0 : 1));
    const long = { ...toMesh(Float64Array.from(pos), Uint32Array.from(idx), new Uint32Array(24)), surface };
    assert.equal(placeForStl(long).indices.length, 72);
  });

  it("refuses a cavity that placing brings out through a face it merges", () => {
    // A tetrahedron whose corner 4 is 2 nm from 3: placed, they are one
    // point and the face 0 1 4 becomes 0 1 3. The cavity's corner 5 pokes
    // 0.2 nm out through the sliver 0 4 3 as built, a fold that is left;
    // the merge drops that sliver and puts 0 1 4, 1.9 nm from 5 as built,
    // across it. The check measures 0 1 4 as built, not 0 1 3.
    const pos = Float64Array.from([
      0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10, 2e-6, 0, 10,
      1e-7, -2e-7, 9.9, 0.4, 0.3, 9, 0.1, 0.4, 9.2, 0.6, 0.2, 9.1,
    ]);
    const idx = Uint32Array.from([
      0, 2, 1, 0, 1, 4, 0, 4, 3, 1, 2, 4, 4, 2, 3, 2, 0, 3,
      5, 7, 6, 5, 8, 7, 5, 6, 8, 6, 7, 8,
    ]);
    const mesh = { ...toMesh(pos, idx, new Uint32Array(10)), surface: Uint8Array.from([0, 0, 0, 0, 0, 1, 1, 1, 1]) };
    assert.ok(assertMeshInvariants(mesh).volume > 0);
    assert.throws(() => placeForStl(mesh, up), /placing closes the wall .* at triangles 4 and 1/);
  });

  it("is written where its surfaces stay apart", () => {
    const stl = writeBinaryStl(cube(0.1), { matrix: up });
    assert.equal(new DataView(stl).getUint32(80, true), 24);
    // A top wall of 20 nm, under three float32 steps there, keeps two.
    const top = cube(0.1, 2e-5);
    assert.equal(new DataView(writeBinaryStl(top, { matrix: up })).getUint32(80, true), 24);
    const z = new Float32Array(placeForStl(top, up).positions);
    assert.equal((z[4 * 3 + 2] - z[(8 + 4) * 3 + 2]) / 2 ** -17, 3);
  });
});

describe("the wall check's distance test", () => {
  it("finds slivers whose edges cross, with no corner in the other", () => {
    // Two coplanar slivers 10 nm high, crossing like a star of David.
    const h = Math.fround(1e-8);
    const P = Float64Array.from([0, 0, 0, 1, 0, 0, 0.5, h, 0, 0, 0.6 * h, 0, 0.5, -0.4 * h, 0, 1, 0.6 * h, 0]);
    for (const k of [-20, -30, -40, -50]) assert.ok(trianglesWithin(P, [0, 3, 6], [9, 12, 15], 2 ** k), `2^${k}`);
    // Lifted 1 µm off the plane, they are not.
    const L = Float64Array.from(P.map((x, i) => (i >= 9 && i % 3 === 2 ? 1e-6 : x)));
    assert.ok(trianglesWithin(L, [0, 3, 6], [9, 12, 15], 2e-6));
    assert.ok(!trianglesWithin(L, [0, 3, 6], [9, 12, 15], 2 ** -30));
  });

  it("finds a sliver inside another, edges and corners clear of it", () => {
    // Both 2^-26 high along the diagonal, float32 exactly; the inner one
    // lies in the outer one's plane, its corners inside it.
    const h = 2 ** -26, s = 2 ** -28;
    const P = Float64Array.from([
      -1, -1, -1, 1, 1, 1, 0, h, -h,
      -s, -s + (3 * h) / 8, -s - (3 * h) / 8, s, s + (3 * h) / 8, s - (3 * h) / 8, 0, (7 * h) / 16, (-7 * h) / 16,
    ]);
    for (const k of [-27, -40, -60]) {
      assert.ok(trianglesWithin(P, [0, 3, 6], [9, 12, 15], 2 ** k), `2^${k}`);
      assert.ok(trianglesWithin(P, [9, 12, 15], [0, 3, 6], 2 ** k), `2^${k}, the other way`);
    }
    // Lifted 2^-20 off that plane, it is within 2^-19 and not 2^-27.
    const n = [-4 * h, 2 * h, 2 * h], len = Math.hypot(...n);
    const L = Float64Array.from(P.map((x, i) => (i >= 9 ? x + (n[i % 3] / len) * 2 ** -20 : x)));
    assert.ok(trianglesWithin(L, [0, 3, 6], [9, 12, 15], 2 ** -19));
    assert.ok(!trianglesWithin(L, [0, 3, 6], [9, 12, 15], 2 ** -27));
  });
});

// The scan the suites above and form/through/wall-mode rely on: it has to
// find a crossing when there is one.
describe("the crossing scan", () => {
  /** Möller–Trumbore on the open segment p0→p1 and the open triangle: the scan's edge test, written plainly. */
  const segmentHitsTriangle = (p0, p1, v0, v1, v2, eps = 1e-9) => {
    const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const e1 = sub(v1, v0), e2 = sub(v2, v0), d = sub(p1, p0);
    const pv = cross(d, e2), det = dot(e1, pv), n = cross(e1, e2);
    // Nearly parallel to the plane: the sine of the edge's angle to it.
    if (!(Math.abs(det) > eps * Math.sqrt(dot(n, n) * dot(d, d)))) return false;
    const inv = 1 / det, tv = sub(p0, v0), qv = cross(tv, e1);
    const u = dot(tv, pv) * inv, v = dot(d, qv) * inv, t = dot(e2, qv) * inv;
    return u > eps && v > eps && u + v < 1 - eps && t > eps && t < 1 - eps;
  };
  /** The same pairs with no tree and no shortcuts: every triangle against every other. */
  const everyPair = ({ positions: P, indices: I }) => {
    const tri = (t) => [0, 1, 2].map((k) => [0, 1, 2].map((c) => P[I[t * 3 + k] * 3 + c]));
    const out = [];
    for (let t = 0; t < I.length / 3; t++) {
      const a = tri(t), A = [I[t * 3], I[t * 3 + 1], I[t * 3 + 2]];
      for (let u = t + 1; u < I.length / 3; u++) {
        if (A.includes(I[u * 3]) || A.includes(I[u * 3 + 1]) || A.includes(I[u * 3 + 2])) continue;
        const b = tri(u);
        if ([0, 1, 2].some((k) => segmentHitsTriangle(a[k], a[(k + 1) % 3], ...b)
          || segmentHitsTriangle(b[k], b[(k + 1) % 3], ...a))) out.push([t, u]);
      }
    }
    return out;
  };

  it("finds exactly the pairs that checking every pair finds", () => {
    let seed = 12345;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    // Triangles thrown into a box: large and small, every seventh nearly
    // flat, every fifth sharing a corner with an earlier one.
    for (const [count, size] of [[40, 30], [200, 20], [600, 8]]) {
      const positions = [], indices = [];
      for (let t = 0; t < count; t++) {
        const centre = [rnd() * 100, rnd() * 100, rnd() * 100], first = positions.length / 3;
        for (let v = 0; v < 3; v++) {
          for (let c = 0; c < 3; c++) positions.push(centre[c] + (rnd() - 0.5) * size * (t % 7 === 0 && c === 2 ? 1e-7 : 1));
        }
        indices.push(first, first + 1, t % 5 === 4 ? Math.floor(rnd() * first) : first + 2);
      }
      const want = everyPair({ positions, indices });
      assert.ok(want.length > 5, `${count} triangles: ${want.length} pairs cross`);
      assert.deepEqual(selfIntersections({ positions, indices }), want, `${count} triangles`);
      assert.deepEqual(selfIntersections({ positions: Float32Array.from(positions), indices }),
        everyPair({ positions: Float32Array.from(positions), indices }), `${count} triangles, float32`);
      // With only the first triangles tested against each other, and the rest against those.
      const own = Math.floor(count / 3);
      const first = want.filter(([t]) => t < own);
      assert.ok(first.length > 2 && first.length < want.length, `${count} triangles: ${first.length} of ${want.length} pairs`);
      assert.deepEqual(selfIntersections({ positions, indices }, Infinity, own), first, `${count} triangles, ${own} against all`);
      assert.deepEqual(selfIntersections({ positions, indices }, Infinity, 0), []);
      // A limit stops the scan early: that many pairs, each one a real one.
      const some = selfIntersections({ positions, indices }, 3);
      assert.equal(some.length, 3);
      for (const pair of some) assert.ok(want.some((w) => w[0] === pair[0] && w[1] === pair[1]));
    }
  });

  it("finds a crossing at any size", () => {
    // Two triangles, one edge of each through the other: their edge test's
    // determinant is 2 at 1 mm, and 2e-12 at 0.1 µm, under an absolute 1e-9.
    const P = [0, 0, 0, 2, 0, 0, 0, 2, 0, 0.5, 0.5, -1, 0.5, 0.5, 1, 3, 3, 0];
    for (const scale of [1e3, 1, 1e-2, 1e-4, 1e-6]) {
      const positions = Float64Array.from(P, (x) => x * scale);
      assert.deepEqual(selfIntersections({ positions, indices: [0, 1, 2, 3, 4, 5] }), [[0, 1]], `at ${scale}`);
      // And none once the second is moved clear of the first.
      const apart = Float64Array.from(P, (x, i) => (i >= 9 && i % 3 === 0 ? x + 5 : x) * scale);
      assert.deepEqual(selfIntersections({ positions: apart, indices: [0, 1, 2, 3, 4, 5] }), [], `apart at ${scale}`);
    }
  });

  it("finds a crossing through a sliver, with the corners in any order", () => {
    // A sliver 10 mm long and a nanometre high, an edge of the other
    // triangle through its middle, square to it. Against the lengths of
    // the sliver's two edges, not its area, that edge looked parallel to it.
    const P = [0, 0, 0, 10, 0, 0, 5, 1e-9, 0, 5, 0.5e-9, -1, 5, 0.5e-9, 1, 8, 3, 0];
    const turns = [[0, 1, 2], [1, 2, 0], [2, 0, 1]];
    for (const a of turns) {
      for (const b of turns) {
        const indices = [...a, ...b.map((k) => k + 3)];
        assert.deepEqual(selfIntersections({ positions: P, indices }), [[0, 1]], `sliver ${a}, other ${b}`);
        assert.deepEqual(everyPair({ positions: P, indices }), [[0, 1]], `every pair: sliver ${a}, other ${b}`);
      }
    }
  });

  it("finds a corner pushed through a built shell", () => {
    const r = compile({ base: "cube" });
    const indices = r.mesh.indices;
    assert.deepEqual(selfIntersections({ positions: r.mesh.positions64, indices }), []);
    // One vertex moved to the far side of the centre: its triangles now
    // run through both walls.
    const positions = Float64Array.from(r.mesh.positions64);
    for (let c = 0; c < 3; c++) positions[c] = -positions[c];
    const hits = selfIntersections({ positions, indices });
    assert.ok(hits.length > 0);
    assert.deepEqual(hits, everyPair({ positions, indices }));
    assert.equal(selfIntersections({ positions, indices }, 1).length, 1);
    assert.deepEqual(selfIntersections({ positions: [], indices: [] }), []);
  });

  it("stays quick and right when centres rise and then fall along the list", () => {
    // Centres at 0, 1, ... m ... 1, 0 along x, as round a ring. Halving a
    // list in this order by its middle triangle takes a pass per handful of
    // triangles, so the scan sorts what is left once that has cost enough.
    let seed = 2468;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const soup = (count, corner) => {
      const positions = [], indices = [];
      for (let t = 0; t < count; t++) {
        const tri = corner(t);
        const shift = Math.min(t, count - 1 - t) - (tri[0] + tri[3] + tri[6]) / 3;
        for (let v = 0; v < 3; v++) positions.push(tri[v * 3] + shift, tri[v * 3 + 1], tri[v * 3 + 2]);
        indices.push(t * 3, t * 3 + 1, t * 3 + 2);
      }
      return { positions, indices };
    };
    // Turned every way and larger than the step between them: neighbours cross.
    const crossing = soup(600, () => Array.from({ length: 9 }, () => (rnd() - 0.5) * 4));
    const want = everyPair(crossing);
    assert.ok(want.length > 100, `${want.length} pairs cross`);
    assert.deepEqual(selfIntersections(crossing), want);
    // Small and apart, the list's second half a row up: nothing crosses,
    // and halving the tree's nodes stays within its bound of 9 n log2 n
    // triangles passed over. Without the sort it passes over 90 times that
    // bound here.
    const n = 50000, tally = {};
    const apart = soup(n, (t) => [0, 0, 0, 0.5, 0, 0, 0, 0.5, 0].map((p, i) => (i % 3 === 1 && t >= n / 2 ? p + 2 : p)));
    assert.deepEqual(selfIntersections(apart, Infinity, Infinity, tally), []);
    assert.ok(tally.halving < 9 * n * Math.log2(n), `halving passed over ${tally.halving} triangles`);
  });
});
