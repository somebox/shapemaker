/**
 * The printed shell laid out on the radius field's own samples, for Smooth
 * under the field engine (section 12 of
 * docs/research/surface-controls-review.md).
 *
 * The ring layout (shell.js) lays each flat face out as rings round its
 * middle joined along spokes to its edges, then moves every point onto the
 * surface. Where a face's edge samples crowd (round a peak), the spokes fan
 * into long slivers. Here each face is triangulated instead from points
 * spread as the field's are:
 *
 * - its outline: the corners, and on each edge the field's own samples
 *   there (shared with the neighbour), or points as far apart as the
 *   field's samples nearby where the edge is no edge of the field's solid
 *   (a subdivided shape's seams);
 * - the opening's outline, laid out on the plain face as today, with
 *   points no further apart than the field's samples nearby;
 * - the field's samples inside the face, but those near either outline;
 *
 * by a constrained Delaunay triangulation in the face's plane (geom/cdt.js),
 * the opening cut out. Where the outer skin turns by more than a step
 * across an edge, a point goes in at its middle and the face is
 * triangulated again, in rounds by Quality. Every point then moves along
 * its ray onto the outer skin; the inner skin takes the same triangles on the same rays, and the
 * rim joins the two outlines along the rays (Tapered). The face's plane
 * seen from the centre is the sphere seen through it, so the triangles
 * keep their winding on both skins: each skin is star-shaped, and neither
 * crosses itself or the other.
 */

import { constrainedTriangles } from "../geom/cdt.js";
import { edgeList } from "../skeleton.js";

/** Samples nearer an outline than this share of the spacing there are left out (the outline has points of its own). */
const MARGIN = 0.45;

/**
 * Rounds of points added at the middle of edges across which the outer
 * skin turns by more than a step (the step and the rounds by Quality, as the ring layout's
 * rings: 75° / Detail, held to 5 to 15°; Draft one, Normal two, Fine three).
 */
const splitRounds = (edgeDiv) => (edgeDiv <= 4 ? 1 : edgeDiv <= 10 ? 2 : 3);
/** Points of an opening's outline nearer the last one kept than this (mm) are left out. */
const OUTLINE_LEAST_MM = 0.01;
/**
 * And those nearer than this share of the field's sample spacing there: a
 * fillet's arc of 4.5 mm in chords of a third of 1.5 mm sags under 0.01 mm.
 */
const OUTLINE_THIN = 0.33;

/** Edges shorter than this (mm) are not halved: Jitter's split corners leave edges of thousandths of a millimetre. */
const SPLIT_LEAST_MM = 0.05;
const splitStep = (edgeDiv) => (Math.max(5, Math.min(15, 75 / Math.max(1, edgeDiv))) * Math.PI) / 180;

/** A number for an unordered pair of point ids (ids under 2²⁶). */
const PAIR = 2 ** 26;
const pairOf = (a, b) => (a < b ? a * PAIR + b : b * PAIR + a);
/** A number for a grid cell (coordinates within ±2¹⁵). */
const cellOf = (i, j, k = 0) => ((i + 32768) * 65536 + (j + 32768)) * 65536 + (k + 32768);

/**
 * @param {{ positions: ArrayLike<number>, faces: number[][] }} skeleton  the faces the shell is laid out on (mm)
 * @param {{ origin: number[], u: number[], w: number[], normal: number[], inradius: number, edgeDistMin: number }[]} frames  theirs
 * @param {ReturnType<import("./fieldshaper.js").fieldShaper>} shaper
 * @param {{
 *   openings: boolean, hollow: boolean, borderMm: number|null, borderFraction: number|null,
 *   filletMm: number, filletSegments: number, openingGenerator: { generate: Function }, openingMinMm: number,
 *   edgeDiv: number,
 * }} opts
 * @returns {{ positions: Float64Array, indices: Uint32Array, faceIds: Uint32Array, faceMetrics: object[], closedFaces: number }}
 */
export function fieldShell(skeleton, frames, shaper, opts) {
  const { openings, hollow, borderMm, borderFraction, filletMm, filletSegments, openingGenerator, openingMinMm, edgeDiv } = opts;
  const field = shaper.field;
  const FP = field.positions;
  const corners = skeleton.positions;
  const faces = skeleton.faces;
  const nCorners = corners.length / 3;
  let reach = 0;
  for (let i = 0; i < nCorners; i++) reach = Math.max(reach, Math.hypot(corners[i * 3], corners[i * 3 + 1], corners[i * 3 + 2]));
  const tol = 1e-9 * reach;

  /** Plain points (on the faces) of the shell's outer skin; the inner skin has one for each, on the same ray. */
  const plain = [];
  /** The field's sample each point is (−1: none, it is looked up between samples). */
  const sampleOf = [];
  const add = (x, y, z, v = -1) => {
    plain.push(x, y, z);
    sampleOf.push(v);
    return plain.length / 3 - 1;
  };
  for (let i = 0; i < nCorners; i++) add(corners[i * 3], corners[i * 3 + 1], corners[i * 3 + 2]);
  // The skeleton's corners are the field's first samples, where the field is the skeleton's own.
  if (field.corners === nCorners) {
    for (let i = 0; i < nCorners; i++) {
      if (FP[i * 3] === corners[i * 3] && FP[i * 3 + 1] === corners[i * 3 + 1] && FP[i * 3 + 2] === corners[i * 3 + 2]) sampleOf[i] = i;
    }
  }

  // The field's samples by cell, to find those on an edge of the layout.
  const cell = Math.max(1, field.edgeMm);
  /** @type {Map<string, number[]>} */
  const grid = new Map();
  for (let i = 0; i < field.count; i++) {
    const k = cellOf(Math.floor(FP[i * 3] / cell), Math.floor(FP[i * 3 + 1] / cell), Math.floor(FP[i * 3 + 2] / cell));
    let l = grid.get(k);
    if (!l) grid.set(k, (l = []));
    l.push(i);
  }
  const spacing = (x, y, z) => shaper.spacingAt([x, y, z]);

  // Each edge's points, from its lower-numbered corner to the other.
  /** @type {Map<string, number[]>} */
  const edgePoints = new Map();
  for (const [a, b] of edgeList(faces)) {
    const A = [corners[a * 3], corners[a * 3 + 1], corners[a * 3 + 2]];
    const B = [corners[b * 3], corners[b * 3 + 1], corners[b * 3 + 2]];
    const d = [B[0] - A[0], B[1] - A[1], B[2] - A[2]];
    const len = Math.hypot(...d);
    const found = [];
    const seen = new Set();
    const steps = Math.ceil(len / cell) + 1;
    for (let s = 0; s <= steps; s++) {
      const f = s / steps;
      const cx = Math.floor((A[0] + d[0] * f) / cell), cy = Math.floor((A[1] + d[1] * f) / cell), cz = Math.floor((A[2] + d[2] * f) / cell);
      for (let i = cx - 1; i <= cx + 1; i++) for (let j = cy - 1; j <= cy + 1; j++) for (let k = cz - 1; k <= cz + 1; k++) {
        const list = grid.get(cellOf(i, j, k));
        if (!list) continue;
        for (const v of list) {
          if (seen.has(v)) continue;
          seen.add(v);
          const px = FP[v * 3] - A[0], py = FP[v * 3 + 1] - A[1], pz = FP[v * 3 + 2] - A[2];
          const u = (px * d[0] + py * d[1] + pz * d[2]) / (len * len);
          if (!(u > 1e-9 && u < 1 - 1e-9)) continue;
          if (Math.hypot(px - u * d[0], py - u * d[1], pz - u * d[2]) > tol) continue;
          found.push([u, v]);
        }
      }
    }
    found.sort((x, y) => x[0] - y[0]);
    if (found.length) {
      // Samples the field holds as one (Jitter's split corners) are one point here too.
      const least = OUTLINE_LEAST_MM / len;
      const kept = [];
      let last = 0;
      for (const [u, v] of found) {
        if (u - last < least || 1 - u < least) continue;
        kept.push(v);
        last = u;
      }
      edgePoints.set(pairOf(a, b), kept.map((v) => add(FP[v * 3], FP[v * 3 + 1], FP[v * 3 + 2], v)));
      continue;
    }
    // No edge of the field's solid (a seam of Subdivide): points as far apart as the field's samples.
    const h = Math.min(spacing(...A), spacing(...B), spacing(A[0] + d[0] / 2, A[1] + d[1] / 2, A[2] + d[2] / 2));
    const n = Math.ceil(len / h);
    const pts = [];
    for (let k = 1; k < n; k++) pts.push(add(A[0] + (d[0] * k) / n, A[1] + (d[1] * k) / n, A[2] + (d[2] * k) / n));
    edgePoints.set(pairOf(a, b), pts);
  }
  const pointsAlong = (a, b) => (a < b ? edgePoints.get(pairOf(a, b)) : [...edgePoints.get(pairOf(a, b))].reverse());
  /** The faces beside each edge. */
  const edgeFaces = new Map();
  faces.forEach((ring, fi) => {
    for (let k = 0; k < ring.length; k++) {
      const a = ring[k], b = ring[(k + 1) % ring.length];
      const key = pairOf(a, b);
      if (!edgeFaces.has(key)) edgeFaces.set(key, []);
      edgeFaces.get(key).push(fi);
    }
  });

  // The field's samples by face of the field's solid (vertices of its triangles there), and those faces' planes.
  const fieldFaceCount = Math.max(...field.triFace) + 1;
  const byFieldFace = Array.from({ length: fieldFaceCount }, () => new Set());
  for (let t = 0; t < field.triFace.length; t++) {
    for (let q = 0; q < 3; q++) byFieldFace[field.triFace[t]].add(field.tris[t * 3 + q]);
  }
  /** The corners of one triangle of each field face: they fix its plane. */
  const fieldPlane = Array.from({ length: fieldFaceCount }, () => []);
  for (let t = 0; t < field.triFace.length; t++) {
    const g = field.triFace[t];
    if (!fieldPlane[g].length) fieldPlane[g] = [field.tris[t * 3], field.tris[t * 3 + 1], field.tris[t * 3 + 2]];
  }
  /** The field's face in the plane of a layout face (−1: none). */
  const fieldFaceOf = (frame) => {
    const [nx, ny, nz] = frame.normal;
    for (let g = 0; g < fieldFaceCount; g++) {
      const vs = fieldPlane[g];
      if (vs.length < 3) continue;
      let ok = true;
      for (const v of vs) {
        if (Math.abs(nx * FP[v * 3] + ny * FP[v * 3 + 1] + nz * FP[v * 3 + 2] - frame.inradius) > 1e-7 * reach) { ok = false; break; }
      }
      if (ok) return g;
    }
    return -1;
  };

  /** Per face: what it is laid out from (`triangulate`). */
  const layouts = [];
  /** Per face: the opening's outline, as plain points (for the rim and the measures). */
  const outlines = [];
  const faceMetrics = [];
  let closedFaces = 0;

  for (let fi = 0; fi < faces.length; fi++) {
    const ring = faces[fi];
    const frame = frames[fi];
    const [ox, oy, oz] = frame.origin;
    const [ux, uy, uz] = frame.u;
    const [wx, wy, wz] = frame.w;
    const to2 = (x, y, z) => [(x - ox) * ux + (y - oy) * uy + (z - oz) * uz, (x - ox) * wx + (y - oy) * wy + (z - oz) * wz];
    const to3 = (x, y) => [ox + x * ux + y * wx, oy + x * uy + y * wy, oz + x * uz + y * wz];

    // The face's outline, counter-clockwise from outside.
    const boundary = [];
    for (let k = 0; k < ring.length; k++) {
      const a = ring[k], b = ring[(k + 1) % ring.length];
      boundary.push(a, ...pointsAlong(a, b));
    }
    const B2 = boundary.map((v) => to2(plain[v * 3], plain[v * 3 + 1], plain[v * 3 + 2]));

    // The opening, as today: the face's corners scaled about its centroid, filleted.
    let outline2 = null, radiusUsed = 0;
    const frac = borderMm != null ? borderMm / frame.edgeDistMin : borderFraction;
    if (openings && 2 * (1 - frac) * frame.edgeDistMin >= openingMinMm) {
      const corner2d = new Float64Array(ring.length * 2);
      for (let k = 0; k < ring.length; k++) {
        const [x, y] = to2(corners[ring[k] * 3], corners[ring[k] * 3 + 1], corners[ring[k] * 3 + 2]);
        corner2d[k * 2] = x;
        corner2d[k * 2 + 1] = y;
      }
      const made = openingGenerator.generate(corner2d, frac, filletMm, filletSegments);
      radiusUsed = made.radiusUsed;
      let pts = [];
      for (let i = 0; i < made.opening.length; i += 2) pts.push([made.opening[i], made.opening[i + 1]]);
      // Without points nearly on top of each other (the fillets at a split
      // corner's tiny edge), counter-clockwise.
      const kept = [];
      for (const p of pts) {
        const q = kept[kept.length - 1];
        if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) >= OUTLINE_LEAST_MM) kept.push(p);
      }
      while (kept.length > 3 && Math.hypot(kept[0][0] - kept[kept.length - 1][0], kept[0][1] - kept[kept.length - 1][1]) < OUTLINE_LEAST_MM) kept.pop();
      pts = kept;
      let area = 0;
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i], q = pts[(i + 1) % pts.length];
        area += p[0] * q[1] - q[0] * p[1];
      }
      if (area < 0) pts.reverse();
      // No nearer together than OUTLINE_THIN of the field's samples nearby
      // (the fillets' arcs come finer: their points would fan into slivers),
      // and no further apart than the samples.
      const h0 = pts.map((p) => spacing(...to3(p[0], p[1])));
      const thin = [pts[0]];
      for (let i = 1; i < pts.length; i++) {
        const q = thin[thin.length - 1], p = pts[i];
        if (Math.hypot(p[0] - q[0], p[1] - q[1]) >= OUTLINE_THIN * h0[i]) thin.push(p);
      }
      while (thin.length > 3 && Math.hypot(thin[0][0] - thin[thin.length - 1][0], thin[0][1] - thin[thin.length - 1][1]) < OUTLINE_THIN * h0[0]) thin.pop();
      const dense = [];
      for (let i = 0; i < thin.length; i++) {
        const p = thin[i], q = thin[(i + 1) % thin.length];
        dense.push(p);
        const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
        const h = spacing(...to3((p[0] + q[0]) / 2, (p[1] + q[1]) / 2));
        const n = Math.ceil(len / h);
        for (let k = 1; k < n; k++) dense.push([p[0] + ((q[0] - p[0]) * k) / n, p[1] + ((q[1] - p[1]) * k) / n]);
      }
      outline2 = dense;
    }

    // Measured where the field puts them: the opening's width across the
    // line through the centre and the face's middle, and its border.
    let borderMinMm = null, borderMaxMm = null, openingMinDiameterMm = 0;
    if (outline2) {
      const cl = Math.hypot(ox, oy, oz);
      const ax = ox / cl, ay = oy / cl, az = oz / cl;
      const edge = boundary.map((v) => shaper.outerPoint([plain[v * 3], plain[v * 3 + 1], plain[v * 3 + 2]]));
      let across = Infinity, lo = Infinity, hi = 0;
      for (const [x, y] of outline2) {
        const q = shaper.outerPoint(to3(x, y));
        const along = q[0] * ax + q[1] * ay + q[2] * az;
        across = Math.min(across, 2 * Math.hypot(q[0] - along * ax, q[1] - along * ay, q[2] - along * az));
        let near = Infinity;
        for (let k = 0; k < edge.length; k++) {
          const a = edge[k], b = edge[(k + 1) % edge.length];
          const abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2];
          const apx = q[0] - a[0], apy = q[1] - a[1], apz = q[2] - a[2];
          const ll = abx * abx + aby * aby + abz * abz;
          const u = ll > 0 ? Math.max(0, Math.min(1, (abx * apx + aby * apy + abz * apz) / ll)) : 0;
          near = Math.min(near, Math.hypot(apx - u * abx, apy - u * aby, apz - u * abz));
        }
        lo = Math.min(lo, near);
        hi = Math.max(hi, near);
      }
      if (across < openingMinMm) {
        // Too small to print as the field puts it: closed.
        outline2 = null;
      } else {
        borderMinMm = lo;
        borderMaxMm = hi;
        openingMinDiameterMm = across;
      }
    }
    if (openings && !outline2) closedFaces++;

    // The field's samples inside the face, clear of both outlines.
    const inside = [];
    const g = fieldFaceOf(frame);
    if (g >= 0) {
      const sides = outline2 ? [B2, outline2] : [B2];
      // Both outlines are star-shaped round the face's middle (the origin
      // here): which side of one a point is on is a look at the segment its
      // angle falls in.
      const polar = sides.map((poly) => {
        const ang = poly.map(([x, y]) => Math.atan2(y, x));
        const order = ang.map((_, i) => i).sort((i, j) => ang[i] - ang[j]);
        return { poly, ang, order };
      });
      const insideOf = ({ poly, ang, order }, x, y) => {
        const a = Math.atan2(y, x);
        // The last corner at or before a, round the circle.
        let lo = 0, hi = order.length;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (ang[order[mid]] <= a) lo = mid + 1;
          else hi = mid;
        }
        const k = order[(lo - 1 + order.length) % order.length];
        const p = poly[k], q = poly[(k + 1) % poly.length];
        return (q[0] - p[0]) * (y - p[1]) - (q[1] - p[1]) * (x - p[0]) > 0;
      };
      // Segments of both outlines by cell, for the nearness test.
      let reachM = 0;
      for (const v of byFieldFace[g]) reachM = Math.max(reachM, MARGIN * shaper.spacingAtSample(v));
      const cellM = Math.max(reachM, 1e-6 * frame.edgeDistMin);
      /** @type {Map<number, number[][]>} */
      const cells = new Map();
      for (const poly of sides) {
        for (let k = 0; k < poly.length; k++) {
          const a = poly[k], b = poly[(k + 1) % poly.length];
          for (let i = Math.floor(Math.min(a[0], b[0]) / cellM); i <= Math.floor(Math.max(a[0], b[0]) / cellM); i++) {
            for (let j = Math.floor(Math.min(a[1], b[1]) / cellM); j <= Math.floor(Math.max(a[1], b[1]) / cellM); j++) {
              const key = cellOf(i, j);
              let l = cells.get(key);
              if (!l) cells.set(key, (l = []));
              l.push([a[0], a[1], b[0], b[1]]);
            }
          }
        }
      }
      const nearAny = (x, y, m) => {
        const ci = Math.floor(x / cellM), cj = Math.floor(y / cellM);
        for (let i = ci - 1; i <= ci + 1; i++) for (let j = cj - 1; j <= cj + 1; j++) {
          const l = cells.get(cellOf(i, j));
          if (!l) continue;
          for (const [ax, ay, bx, by] of l) {
            const abx = bx - ax, aby = by - ay, apx = x - ax, apy = y - ay;
            const ll = abx * abx + aby * aby;
            const u = ll > 0 ? Math.max(0, Math.min(1, (abx * apx + aby * apy) / ll)) : 0;
            if (Math.hypot(apx - u * abx, apy - u * aby) < m) return true;
          }
        }
        return false;
      };
      /** Unknowns of the field already taken: samples it holds as one are one point here. */
      const taken = new Set();
      for (const v of byFieldFace[g]) {
        if (taken.has(field.node[v])) continue;
        const [x, y] = to2(FP[v * 3], FP[v * 3 + 1], FP[v * 3 + 2]);
        if (!insideOf(polar[0], x, y)) continue;
        if (outline2 && insideOf(polar[1], x, y)) continue;
        if (nearAny(x, y, MARGIN * shaper.spacingAtSample(v))) continue;
        taken.add(field.node[v]);
        inside.push([x, y, v]);
      }
    }

    // The face's points as plain ids: the opening's outline and the samples inside.
    let outlineIds = null;
    if (outline2) {
      outlineIds = outline2.map(([x, y]) => {
        const p = to3(x, y);
        return add(p[0], p[1], p[2]);
      });
    }
    const insideIds = inside.map(([, , v]) => add(FP[v * 3], FP[v * 3 + 1], FP[v * 3 + 2], v));
    layouts.push({ fi, to2, outlineIds, insideIds });
    outlines.push(outlineIds);
    faceMetrics.push({
      faceIndex: fi,
      sides: ring.length,
      borderMinMm: borderMinMm ?? 0,
      borderMaxMm: borderMaxMm ?? 0,
      filletUsedMm: outline2 ? radiusUsed : 0,
      roundingUsedMm: 0,
      openingMinDiameterMm,
      axisTiltDeg: 0,
      axisCentre: false,
      closed: !outline2,
    });
  }

  /** A face's outline as plain ids, counter-clockwise: corners and the points along its edges. */
  const boundaryOf = (fi) => {
    const ring = faces[fi];
    const out = [];
    for (let k = 0; k < ring.length; k++) out.push(ring[k], ...pointsAlong(ring[k], ring[(k + 1) % ring.length]));
    return out;
  };
  /** A face's triangles (plain ids): its outline and opening held, the opening cut out. */
  const triangulate = ({ fi, to2, outlineIds, insideIds }) => {
    const boundary = boundaryOf(fi);
    const ids = [...boundary, ...(outlineIds ?? []), ...insideIds];
    const xy = new Float64Array(ids.length * 2);
    ids.forEach((id, k) => {
      const [x, y] = to2(plain[id * 3], plain[id * 3 + 1], plain[id * 3 + 2]);
      xy[k * 2] = x;
      xy[k * 2 + 1] = y;
    });
    const segs = [];
    for (let k = 0; k < boundary.length; k++) segs.push(k, (k + 1) % boundary.length);
    if (outlineIds) {
      const o = boundary.length, n = outlineIds.length;
      for (let k = 0; k < n; k++) segs.push(o + k, o + ((k + 1) % n));
    }
    const T = constrainedTriangles(xy, segs);
    return Array.from(T, (k) => ids[k]);
  };
  let faceTris = layouts.map(triangulate);

  // Finer where the outer skin turns: every edge whose ends' normals differ
  // by more than the step gets a point at its middle, and its faces are
  // triangulated again with it. A point on a face's edge goes to both faces
  // that share it, and one on an opening's outline into that outline, so
  // the skins stay closed. The new points are read between the field's
  // samples, where the skin is smooth.
  {
    const step = Math.cos(splitStep(edgeDiv));
    const normal = [];
    const normalOf = (i) => {
      if (normal[i]) return normal[i];
      const v = sampleOf[i];
      const N = shaper.outer.N;
      normal[i] = v >= 0 ? [N[v * 3], N[v * 3 + 1], N[v * 3 + 2]] : shaper.outerNormal([plain[i * 3], plain[i * 3 + 1], plain[i * 3 + 2]]);
      return normal[i];
    };
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const keyOf = pairOf;
    const mid = (a, b) => add((plain[a * 3] + plain[b * 3]) / 2, (plain[a * 3 + 1] + plain[b * 3 + 1]) / 2, (plain[a * 3 + 2] + plain[b * 3 + 2]) / 2);
    for (let round = 0; round < splitRounds(edgeDiv); round++) {
      // Where each pair of neighbouring outline points is: on an edge of the layout, or on an opening.
      /** @type {Map<number, number>} */
      const onEdge = new Map();
      for (const [k, list] of edgePoints) {
        const a = Math.floor(k / PAIR), b = k % PAIR;
        const chain = [a, ...list, b];
        for (let i = 0; i + 1 < chain.length; i++) onEdge.set(keyOf(chain[i], chain[i + 1]), k);
      }
      /** @type {Map<number, number>} */
      const onOutline = new Map();
      layouts.forEach(({ outlineIds }, li) => {
        if (!outlineIds) return;
        for (let i = 0; i < outlineIds.length; i++) onOutline.set(keyOf(outlineIds[i], outlineIds[(i + 1) % outlineIds.length]), li);
      });
      const changed = new Set();
      const done = new Set();
      faceTris.forEach((T, li) => {
        for (let t = 0; t < T.length; t += 3) {
          for (let q = 0; q < 3; q++) {
            const a = T[t + q], b = T[t + ((q + 1) % 3)];
            const k = keyOf(a, b);
            if (done.has(k)) continue;
            done.add(k);
            if (dot(normalOf(a), normalOf(b)) >= step) continue;
            const l2 = (plain[a * 3] - plain[b * 3]) ** 2 + (plain[a * 3 + 1] - plain[b * 3 + 1]) ** 2 + (plain[a * 3 + 2] - plain[b * 3 + 2]) ** 2;
            if (l2 < SPLIT_LEAST_MM ** 2) continue;
            const m = mid(a, b);
            const e = onEdge.get(k);
            if (e !== undefined) {
              // Into the edge's points, between a and b; both its faces change.
              const ea = Math.floor(e / PAIR), eb = e % PAIR;
              const list = edgePoints.get(e);
              const chain = [ea, ...list, eb];
              let i = 0;
              while (!((chain[i] === a && chain[i + 1] === b) || (chain[i] === b && chain[i + 1] === a))) i++;
              list.splice(i, 0, m);
              for (const f of edgeFaces.get(e)) changed.add(f);
              continue;
            }
            const o = onOutline.get(k);
            if (o !== undefined) {
              const ids = layouts[o].outlineIds;
              let i = 0;
              while (!((ids[i] === a && ids[(i + 1) % ids.length] === b) || (ids[i] === b && ids[(i + 1) % ids.length] === a))) i++;
              ids.splice(i + 1, 0, m);
              changed.add(o);
              continue;
            }
            layouts[li].insideIds.push(m);
            changed.add(li);
          }
        }
      });
      if (!changed.size) break;
      for (const li of changed) faceTris[li] = triangulate(layouts[li]);
    }
  }
  let tris = [], triFace = [];
  faceTris.forEach((T, li) => {
    for (const v of T) tris.push(v);
    for (let t = 0; t < T.length / 3; t++) triFace.push(li);
  });

  // Onto the skins: outer points 0 … P − 1, inner points P … 2P − 1.
  const P = plain.length / 3;
  const positions = new Float64Array((hollow ? 2 : 1) * P * 3);
  for (let i = 0; i < P; i++) {
    const p = [plain[i * 3], plain[i * 3 + 1], plain[i * 3 + 2]];
    const v = sampleOf[i];
    const o = v >= 0 ? shaper.outerSample(v) : shaper.outerPoint(p);
    positions[i * 3] = o[0]; positions[i * 3 + 1] = o[1]; positions[i * 3 + 2] = o[2];
    if (hollow) {
      const q = v >= 0 ? shaper.innerSample(v) : shaper.innerPoint(p);
      positions[(P + i) * 3] = q[0]; positions[(P + i) * 3 + 1] = q[1]; positions[(P + i) * 3 + 2] = q[2];
    }
  }
  const indices = [];
  const faceIds = [];
  for (let t = 0; t < tris.length; t += 3) {
    indices.push(tris[t], tris[t + 1], tris[t + 2]);
    faceIds.push(triFace[t / 3]);
    if (hollow) {
      indices.push(P + tris[t + 2], P + tris[t + 1], P + tris[t]);
      faceIds.push(triFace[t / 3]);
    }
  }
  // Rims: each opening's outline on the outer skin to the same on the inner, along the rays.
  if (hollow) {
    for (let fi = 0; fi < outlines.length; fi++) {
      const o = outlines[fi];
      if (!o) continue;
      for (let k = 0; k < o.length; k++) {
        const a = o[k], b = o[(k + 1) % o.length];
        indices.push(a, b, P + b, a, P + b, P + a);
        faceIds.push(fi, fi);
      }
    }
  }
  return {
    positions,
    indices: Uint32Array.from(indices),
    faceIds: Uint32Array.from(faceIds),
    faceMetrics,
    closedFaces,
    /** Plain points (outer skin) laid out, inner ones the same again. */
    pointCount: P,
    /** For each point, the field's sample it is (−1: none). */
    sampleOf,
  };
}
