/**
 * Metrics computed once in compile. Viewer/UI never re-derive.
 *
 * Orientation-invariant: tris, volume, wall, edge stats, watertight
 * Placed (needs matrix): bbox/extents, height, longest near-horizontal edge,
 * print risk (flat-bridge edges + overhang faces)
 *
 * Placed bbox = bbox of transformed skeleton corners (30 pts), not the full
 * mesh; on Smooth's form, where the corners are not the print, the mesh's.
 */

import { transformPoint } from "./orient.js";
import { newell } from "./skeleton.js";
import { SPIKE_T_MAX } from "./schema.js";

/** Edges within this tilt of horizontal flag as flat-bridge risk. */
export const FLAT_TILT_RAD = (5 * Math.PI) / 180;

/**
 * Outward normal z (placed) below this → overhang risk
 * (≈ 45° past vertical toward the bed).
 */
export const OVERHANG_NZ = -Math.SQRT1_2;

/**
 * Geometry at placed z below this sits on the plate: supported, not a risk.
 * The resting face lands at exactly z = 0 by construction (orient.js).
 */
const BED_EPS_MM = 0.01;

/**
 * @param {object} args
 * @param {{ positions: Float64Array, faces: number[][], edges: number[][] }} args.skeleton
 * @param {{ positions: Float64Array, faces: number[][], edges: number[][], edgePaths?: EdgePaths|null }} [args.printed]
 *   where the print's corners are, where that is not the skeleton (a shell
 *   moved onto a form): its print risk is read there, along its edges'
 *   paths where it has them
 * @param {{ positions: ArrayLike<number>, positions64?: Float64Array, indices: ArrayLike<number>, faceId?: ArrayLike<number> }} [args.printedMesh]
 *   the print itself, where its size is not the skeleton's (on a form):
 *   its box and height are read from it, and which faces rest on the bed
 * @param {{ triangleCount: number, volume: number, wall: {min: number|null, max: number|null}, borderMm: object }} args.info
 * @param {{ matrix: Float64Array }} args.orientation
 * @param {boolean} args.watertight
 * @param {{ wallMmMax: number|null, borderMmMax: number|null, filletMmMax: number|null, roundingMmMax?: number|null }} [args.limits]
 */
export function computeMetrics({ skeleton, printed = skeleton, printedMesh = null, info, orientation, watertight, limits }) {
  const edgeStats = edgeLengthStats(skeleton);
  const placed = placePositions(printed.positions, orientation.matrix);
  const bbox = printedMesh ? placedMeshBBox(printedMesh, orientation.matrix) : placedBBox(placed);
  const risk = printRisk(printed, placed, orientation.matrix, printedMesh);

  return {
    // invariant
    triangleCount: info.triangleCount,
    volumeMm3: info.volume,
    volumeCm3: info.volume / 1000,
    wallMm: info.wall,
    borderMm: info.borderMm,
    filletMm: info.filletMm,
    roundingMm: info.roundingMm ?? { min: null, max: null },
    openingMinDiameterMm: info.openingMinDiameterMm,
    formRadiusMm: info.formRadiusMm ?? null,
    faceMetrics: info.faceMetrics,
    edgeMm: edgeStats,
    watertight,
    limits: limits ?? {
      wallMmMax: null,
      borderMmMax: null,
      borderFractionMax: null,
      filletMmMax: null,
      roundingMmMax: null,
      spikeMin: 0,
      spikeMax: SPIKE_T_MAX,
    },
    // placed
    bboxMm: bbox.bbox,
    extentsMm: bbox.extents,
    heightMm: bbox.extents[2],
    longestHorizontalMm: risk.longestMm,
    printRisk: risk.printRisk,
  };
}

/**
 * @typedef {{ offsets: Uint32Array, points: Float64Array }} EdgePaths
 *   lines as points along them: line e's are offsets[e] … offsets[e+1] − 1
 */

/**
 * The print-risk scans, on the skeleton's corners or, for a print on a
 * form, along its edges' paths (`edgePaths`) with its mesh saying which
 * faces rest on the bed.
 */
function printRisk(skeleton, placed, matrix, mesh) {
  const flat = skeleton.edgePaths
    ? flatPathScan(skeleton.edgePaths, matrix)
    : flatEdgeScan(skeleton.edges, placed);
  const onBed = mesh ? bedFaces(mesh, matrix, skeleton.faces.length) : null;
  return {
    longestMm: flat.longestMm,
    printRisk: {
      flatEdgeIndices: flat.flatEdgeIndices,
      ...(flat.flatPaths ? { flatPaths: flat.flatPaths } : {}),
      overhangFaceIndices: overhangScan(skeleton.faces, placed, onBed),
    },
  };
}

/**
 * Print risk for an orientation other than the compiled one (face remap in
 * the session adapter). Same scans computeMetrics runs.
 * @param {{ positions: Float64Array, faces: number[][], edges: number[][], edgePaths?: EdgePaths|null }} skeleton
 * @param {Float64Array} matrix column-major 4×4
 * @param {{ positions: ArrayLike<number>, positions64?: Float64Array, indices: ArrayLike<number>, faceId?: ArrayLike<number> }|null} [mesh]
 *   the print, on a form (as computeMetrics' `printedMesh`)
 * @returns {{ flatEdgeIndices: number[], flatPaths?: EdgePaths & { edgeOf: number[] }, overhangFaceIndices: number[] }}
 */
/**
 * What a shape measures without a shell: edge lengths, and its extents in
 * the pose `matrix` puts it in. Cut and Fold read these in place of metrics.
 */
export function shapeMeasures(skeleton, matrix) {
  return { edgeMm: edgeLengthStats(skeleton), extentsMm: placedBBox(placePositions(skeleton.positions, matrix)).extents };
}

export function computePrintRisk(skeleton, matrix, mesh = null) {
  return printRisk(skeleton, placePositions(skeleton.positions, matrix), matrix, mesh).printRisk;
}

/** Transform all skeleton vertices into the placed (printed) frame. */
function placePositions(positions, M) {
  const out = new Float64Array(positions.length);
  for (let i = 0; i < positions.length; i += 3) {
    const [x, y, z] = transformPoint(M, positions[i], positions[i + 1], positions[i + 2]);
    out[i] = x;
    out[i + 1] = y;
    out[i + 2] = z;
  }
  return out;
}

/**
 * One pass over placed edges: longest near-horizontal span (any height —
 * the Inspect readout) and bridge-risk edge indices (bed-contact edges are
 * supported by the plate and excluded).
 */
function flatEdgeScan(edges, placed) {
  let longestMm = 0;
  const flatEdgeIndices = [];
  for (let ei = 0; ei < edges.length; ei++) {
    const [i, j] = edges[ei];
    const az = placed[i * 3 + 2], bz = placed[j * 3 + 2];
    const dx = placed[j * 3] - placed[i * 3];
    const dy = placed[j * 3 + 1] - placed[i * 3 + 1];
    const dz = bz - az;
    const L = Math.hypot(dx, dy, dz);
    if (L < 1e-12) continue;
    const tilt = Math.abs(Math.asin(Math.max(-1, Math.min(1, dz / L))));
    if (tilt > FLAT_TILT_RAD) continue;
    longestMm = Math.max(longestMm, L);
    if (az > BED_EPS_MM || bz > BED_EPS_MM) flatEdgeIndices.push(ei);
  }
  return { longestMm, flatEdgeIndices };
}

/**
 * flatEdgeScan along edges that curve (a print on a form): each edge is
 * the path its points trace, placed by M, and what is flat is each run of
 * its pieces within FLAT_TILT_RAD of horizontal, not each edge's chord. A
 * curved edge whose ends stand level is mostly not flat at all. Runs on
 * the bed are supported, as edges are. `flatPaths` holds each flagged run
 * (model space, as the paths) and the edge it is on.
 * @param {EdgePaths} paths
 * @param {ArrayLike<number>} M
 */
function flatPathScan(paths, M) {
  const { offsets, points: Q } = paths;
  const nEdges = offsets.length - 1;
  const z = (k) => M[2] * Q[k * 3] + M[6] * Q[k * 3 + 1] + M[10] * Q[k * 3 + 2] + M[14];
  let longestMm = 0;
  const flatEdgeIndices = [];
  const spanOffsets = [0];
  const spanPoints = [];
  const edgeOf = [];
  for (let e = 0; e < nEdges; e++) {
    let run = 0; // flat, any height (the Inspect readout)
    let riskFrom = -1;
    let flagged = false;
    const endRisk = (k) => {
      if (riskFrom < 0) return;
      for (let q = riskFrom; q <= k; q++) spanPoints.push(Q[q * 3], Q[q * 3 + 1], Q[q * 3 + 2]);
      spanOffsets.push(spanPoints.length / 3);
      edgeOf.push(e);
      flagged = true;
      riskFrom = -1;
    };
    for (let k = offsets[e]; k + 1 < offsets[e + 1]; k++) {
      const az = z(k), bz = z(k + 1);
      // Placed xy differ from model xy by a rotation only: lengths agree.
      const L = Math.hypot(Q[k * 3 + 3] - Q[k * 3], Q[k * 3 + 4] - Q[k * 3 + 1], Q[k * 3 + 5] - Q[k * 3 + 2]);
      const flat = L >= 1e-12 && Math.abs(Math.asin(Math.max(-1, Math.min(1, (bz - az) / L)))) <= FLAT_TILT_RAD;
      if (!flat) {
        run = 0;
        endRisk(k);
        continue;
      }
      run += L;
      if (run > longestMm) longestMm = run;
      if (az > BED_EPS_MM || bz > BED_EPS_MM) {
        if (riskFrom < 0) riskFrom = k;
      } else {
        endRisk(k);
      }
    }
    endRisk(offsets[e + 1] - 1);
    if (flagged) flatEdgeIndices.push(e);
  }
  return {
    longestMm,
    flatEdgeIndices,
    flatPaths: { offsets: Uint32Array.from(spanOffsets), points: Float64Array.from(spanPoints), edgeOf },
  };
}

/**
 * Which faces of the print rest on the bed: any of their triangles of
 * `mesh` (by its `faceId`), placed by M, reaching it. On a form the corners
 * of the face the print rests on stand above the bed while its middle (or
 * the rim of its opening) is on it.
 * @returns {Uint8Array}  1 for a face on the bed
 */
function bedFaces(mesh, M, nFaces) {
  const out = new Uint8Array(nFaces);
  const F = mesh.faceId;
  if (!F) return out;
  const P = mesh.positions64 ?? mesh.positions;
  const I = mesh.indices;
  for (let t = 0; t < F.length; t++) {
    const f = F[t];
    if (f >= nFaces || out[f]) continue;
    for (let c = 0; c < 3; c++) {
      const i = I[t * 3 + c] * 3;
      if (M[2] * P[i] + M[6] * P[i + 1] + M[10] * P[i + 2] + M[14] <= BED_EPS_MM) {
        out[f] = 1;
        break;
      }
    }
  }
  return out;
}

/**
 * Faces whose placed outward normal tilts past OVERHANG_NZ toward the bed.
 * The skeleton is consistently wound outward (assertSkeleton), so Newell on
 * the placed ring gives the outward normal directly. Faces resting on the
 * plate are supported and excluded: all their corners on it, or (`onBed`,
 * from the print's mesh) any of it.
 */
function overhangScan(faces, placed, onBed = null) {
  const overhangFaceIndices = [];
  for (let fi = 0; fi < faces.length; fi++) {
    if (onBed?.[fi]) continue; // bed contact
    const ring = faces[fi];
    let zMax = -Infinity;
    for (const vi of ring) zMax = Math.max(zMax, placed[vi * 3 + 2]);
    if (zMax <= BED_EPS_MM) continue; // bed contact
    const { normal } = newell(placed, ring);
    if (normal[2] < OVERHANG_NZ) overhangFaceIndices.push(fi);
  }
  return overhangFaceIndices;
}

function edgeLengthStats(skeleton) {
  const { positions, edges } = skeleton;
  let min = Infinity, max = -Infinity, sum = 0;
  for (const [i, j] of edges) {
    const L = Math.hypot(
      positions[i * 3] - positions[j * 3],
      positions[i * 3 + 1] - positions[j * 3 + 1],
      positions[i * 3 + 2] - positions[j * 3 + 2],
    );
    min = Math.min(min, L);
    max = Math.max(max, L);
    sum += L;
  }
  return { min, mean: sum / edges.length, max };
}

/** The box of the points of `mesh` that its triangles use, placed by `M` (column-major). */
function placedMeshBBox(mesh, M) {
  const P = mesh.positions64 ?? mesh.positions;
  const I = mesh.indices;
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let k = 0; k < I.length; k++) {
    const i = I[k] * 3;
    const x = P[i], y = P[i + 1], z = P[i + 2];
    for (let c = 0; c < 3; c++) {
      const v = M[c] * x + M[4 + c] * y + M[8 + c] * z + M[12 + c];
      if (v < lo[c]) lo[c] = v;
      if (v > hi[c]) hi[c] = v;
    }
  }
  return {
    bbox: { min: lo, max: hi },
    extents: [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]],
  };
}

function placedBBox(placed) {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < placed.length; i += 3) {
    const x = placed[i], y = placed[i + 1], z = placed[i + 2];
    minX = Math.min(minX, x); minY = Math.min(minY, y); minZ = Math.min(minZ, z);
    maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); maxZ = Math.max(maxZ, z);
  }
  return {
    bbox: { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] },
    extents: [maxX - minX, maxY - minY, maxZ - minZ],
  };
}
