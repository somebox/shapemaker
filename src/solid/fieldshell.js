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

import { triangulation } from "../geom/cdt.js";
import { closestOnTriangle, leastEdgeGap, rimFromAxis, segmentGap2 } from "../geom/nearest.js";
import { PairMap } from "./field.js";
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
/** But no fewer points than this on an opening's outline (if it had them). */
const OUTLINE_LEAST_POINTS = 12;

/** Edges shorter than this (mm) are not halved: Jitter's split corners leave edges of thousandths of a millimetre. */
const SPLIT_LEAST_MM = 0.05;
/**
 * Nor edges whose sag from the skin (L · θ / 8, an edge of length L whose
 * ends' normals differ by θ) is under this (mm): 0.2 / Detail, so 0.05 on
 * Draft, 0.02 on Normal, 0.01 on Fine. At Smooth 10 it spares 15 to 45 %
 * of the triangles; see docs/research/surface-controls-review.md 14.2.
 */
const splitSagLeast = (edgeDiv) => 0.2 / Math.max(1, edgeDiv);
const splitStep = (edgeDiv) => (Math.max(5, Math.min(15, 75 / Math.max(1, edgeDiv))) * Math.PI) / 180;

/** A number for an unordered pair of point ids (ids under 2²⁶). */
const PAIR = 2 ** 26;
const pairOf = (a, b) => (a < b ? a * PAIR + b : b * PAIR + a);
/** A number for a grid cell (coordinates within ±2¹⁵). */
const cellOf = (i, j, k = 0) => ((i + 32768) * 65536 + (j + 32768)) * 65536 + (k + 32768);

/**
 * An opening's rim as the field puts it (points on the outer skin) against
 * its face's outline there: its width across the line through the centre
 * and `origin` (twice the least distance of the rim from that line, along
 * its straight sides between its points as well as at them), and the least
 * and most distance from a rim point to the outline (its border).
 * @param {number[][]} rim
 * @param {number[][]} edge
 * @param {number[]} origin
 */
function rimMeasures(rim, edge, origin) {
  const cl = Math.hypot(origin[0], origin[1], origin[2]);
  const across = 2 * rimFromAxis(rim, [origin[0] / cl, origin[1] / cl, origin[2] / cl]);
  let lo = Infinity, hi = 0;
  for (const q of rim) {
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
  return { across, lo, hi };
}

/**
 * @param {{ positions: ArrayLike<number>, faces: number[][] }} skeleton  the faces the shell is laid out on (mm)
 * @param {{ origin: number[], u: number[], w: number[], normal: number[], inradius: number, edgeDistMin: number }[]} frames  theirs
 * @param {ReturnType<import("./fieldshaper.js").fieldShaper>} shaper
 * @param {{
 *   openings: boolean, hollow: boolean, borderMm: number|null, borderFraction: number|null,
 *   filletMm: number, filletSegments: number, openingGenerator: { generate: Function }, openingMinMm: number,
 *   edgeDiv: number, wallMm: number,
 * }} opts
 * @returns {{ positions: Float64Array, indices: Uint32Array, faceIds: Uint32Array, faceMetrics: object[], closedFaces: number }}
 */
export function fieldShell(skeleton, frames, shaper, opts) {
  return closeUnderFloor((shut) => layOut(skeleton, frames, shaper, opts, shut), opts.openingMinMm);
}

/**
 * Openings are measured where the field puts them, before the shell is
 * scaled back to the solid's largest radius (decision 3, below): as built
 * they are that much smaller. So the measures are scaled with the shell,
 * and an opening the scale brings under the floor is laid out again
 * closed, until none is: the scale can move with each face closed, and
 * each round closes one more face at least. Exported for tests: no shape
 * in the sweeps is laid out again even once.
 * @param {(shut: Set<number>) => { rescale: number, faceMetrics: object[] }} layOutWith
 *   the shell laid out with the faces in `shut` closed
 * @param {number} openingMinMm
 */
export function closeUnderFloor(layOutWith, openingMinMm) {
  const shut = new Set();
  for (;;) {
    const built = layOutWith(shut);
    const k = built.rescale;
    const under = built.faceMetrics.filter((f) => !f.closed && f.openingMinDiameterMm * k < openingMinMm);
    if (under.length) {
      const before = shut.size;
      for (const f of under) shut.add(f.faceIndex);
      if (shut.size === before) throw new Error("fieldShell: a face asked to stay closed was laid out open");
      continue;
    }
    for (const f of built.faceMetrics) {
      f.borderMinMm *= k;
      f.borderMaxMm *= k;
      f.openingMinDiameterMm *= k;
    }
    return built;
  }
}

/**
 * `fieldShell`, with the faces in `shut` kept closed.
 * @param {Set<number>} shut
 */
function layOut(skeleton, frames, shaper, opts, shut) {
  const { openings, hollow, borderMm, borderFraction, filletMm, filletSegments, openingGenerator, openingMinMm, edgeDiv, wallMm } = opts;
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
  /** A triangle of the field near each point, to start its looks from (−1: none yet). */
  const near = [];
  const add = (x, y, z, v = -1) => {
    plain.push(x, y, z);
    sampleOf.push(v);
    near.push(v >= 0 ? shaper.outer.geo.vtList[shaper.outer.geo.vtStart[v]] : -1);
    return plain.length / 3 - 1;
  };
  /** The unit direction of point i. */
  const dirOf = (i) => {
    const x = plain[i * 3], y = plain[i * 3 + 1], z = plain[i * 3 + 2];
    const l = Math.sqrt(x * x + y * y + z * z);
    return [x / l, y / l, z / l];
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
  let fieldFaceCount = 0;
  for (let t = 0; t < field.triFace.length; t++) fieldFaceCount = Math.max(fieldFaceCount, field.triFace[t] + 1);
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
    if (openings && !shut.has(fi) && 2 * (1 - frac) * frame.edgeDistMin >= openingMinMm) {
      const corner2d = new Float64Array(ring.length * 2);
      for (let k = 0; k < ring.length; k++) {
        const [x, y] = to2(corners[ring[k] * 3], corners[ring[k] * 3 + 1], corners[ring[k] * 3 + 2]);
        corner2d[k * 2] = x;
        corner2d[k * 2 + 1] = y;
      }
      const made = openingGenerator.generate(corner2d, frac, filletMm, filletSegments);
      radiusUsed = made.radiusUsed;
      // An opening that says it is narrower than the floor (an ellipse on a
      // long face) is held to it before its outline is thinned, as the ring
      // layout holds it.
      let pts = [];
      if (!(made.minWidth < openingMinMm)) {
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
        // An opening smaller than the samples keeps OUTLINE_LEAST_POINTS or so:
        // thinned to two, it came back out and back on itself.
        let perimeter = 0;
        for (let i = 0; i < pts.length; i++) {
          const p = pts[i], q = pts[(i + 1) % pts.length];
          perimeter += Math.hypot(q[0] - p[0], q[1] - p[1]);
        }
        const keep = (i) => Math.min(OUTLINE_THIN * spacing(...to3(pts[i][0], pts[i][1])), perimeter / OUTLINE_LEAST_POINTS);
        let thin = [pts[0]];
        for (let i = 1; i < pts.length; i++) {
          const q = thin[thin.length - 1], p = pts[i];
          if (Math.hypot(p[0] - q[0], p[1] - q[1]) >= keep(i)) thin.push(p);
        }
        while (thin.length > 3 && Math.hypot(thin[0][0] - thin[thin.length - 1][0], thin[0][1] - thin[thin.length - 1][1]) < keep(0)) thin.pop();
        if (thin.length < 3) thin = pts;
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
    }

    // Measured where the field puts them: the opening's width across the
    // line through the centre and the face's middle, and its border.
    let borderMinMm = null, borderMaxMm = null, openingMinDiameterMm = 0;
    if (outline2) {
      const edge = boundary.map((v) => shaper.outerPoint([plain[v * 3], plain[v * 3 + 1], plain[v * 3 + 2]]));
      const rim = outline2.map(([x, y]) => shaper.outerPoint(to3(x, y)));
      const { across, lo, hi } = rimMeasures(rim, edge, frame.origin);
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
  /**
   * A face's triangles (plain ids): its outline and opening held, the
   * opening cut out. The face keeps its triangulation (`cdt`) and the
   * plain id of each of its points (`local`), so points found later go
   * into it (`addTo`).
   */
  const triangulate = (lay) => {
    const { fi, to2, outlineIds, insideIds } = lay;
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
    lay.cdt = triangulation(xy, segs);
    lay.local = ids;
    return trianglesOf(lay);
  };
  /** A face's triangles as they stand, as plain ids. */
  const trianglesOf = (lay) => Array.from(lay.cdt.triangles(), (k) => lay.local[k]);
  /** Put plain point m into face li's triangulation. */
  const addTo = (li, m) => {
    const lay = layouts[li];
    const [x, y] = lay.to2(plain[m * 3], plain[m * 3 + 1], plain[m * 3 + 2]);
    const k = lay.cdt.insert(x, y);
    lay.local[k] = m;
  };
  let faceTris = layouts.map(triangulate);

  // Finer where the outer skin turns: every edge whose ends' normals differ
  // by more than the step gets a point at its middle, inserted into the
  // triangulations of its faces. A point on a face's edge goes to both faces
  // that share it, and one on an opening's outline into that outline, so
  // the skins stay closed. The new points are read between the field's
  // samples, where the skin is smooth.
  {
    const step = Math.cos(splitStep(edgeDiv));
    const sagLeast = splitSagLeast(edgeDiv);
    const normal = [];
    const normalOf = (i) => {
      if (normal[i]) return normal[i];
      const v = sampleOf[i];
      const N = shaper.outer.N;
      if (v >= 0) normal[i] = [N[v * 3], N[v * 3 + 1], N[v * 3 + 2]];
      else {
        const o = shaper.outer;
        o.exit(...dirOf(i), near[i]);
        near[i] = o.last;
        normal[i] = [o.nx, o.ny, o.nz];
      }
      return normal[i];
    };
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const keyOf = pairOf;
    const mid = (a, b) => {
      const m = add((plain[a * 3] + plain[b * 3]) / 2, (plain[a * 3 + 1] + plain[b * 3 + 1]) / 2, (plain[a * 3 + 2] + plain[b * 3 + 2]) / 2);
      // Looked up from where its ends were.
      near[m] = near[a] >= 0 ? near[a] : near[b];
      return m;
    };
    for (let round = 0; round < splitRounds(edgeDiv); round++) {
      // Where each pair of neighbouring outline points is: on an edge of the layout, or on an opening.
      /** @type {Map<number, number>} */
      // (Typed tables: a round looks at every edge of every face.)
      const edgeKeys = [...edgePoints.keys()];
      const onEdge = new PairMap(plain.length / 3);
      edgeKeys.forEach((k, at) => {
        const a = Math.floor(k / PAIR), b = k % PAIR;
        const chain = [a, ...edgePoints.get(k), b];
        for (let i = 0; i + 1 < chain.length; i++) onEdge.set(keyOf(chain[i], chain[i + 1]), at);
      });
      const onOutline = new PairMap(plain.length / 3);
      layouts.forEach(({ outlineIds }, li) => {
        if (!outlineIds) return;
        for (let i = 0; i < outlineIds.length; i++) onOutline.set(keyOf(outlineIds[i], outlineIds[(i + 1) % outlineIds.length]), li);
      });
      const changed = new Set();
      const done = new PairMap(plain.length);
      faceTris.forEach((T, li) => {
        for (let t = 0; t < T.length; t += 3) {
          for (let q = 0; q < 3; q++) {
            const a = T[t + q], b = T[t + ((q + 1) % 3)];
            const k = keyOf(a, b);
            if (done.has(k)) continue;
            done.set(k, 1);
            const c = dot(normalOf(a), normalOf(b));
            if (c >= step) continue;
            const l2 = (plain[a * 3] - plain[b * 3]) ** 2 + (plain[a * 3 + 1] - plain[b * 3 + 1]) ** 2 + (plain[a * 3 + 2] - plain[b * 3 + 2]) ** 2;
            if (l2 < SPLIT_LEAST_MM ** 2) continue;
            // Nor where the edge lies within a sag too small to see or print (L · θ / 8).
            if ((Math.sqrt(l2) * Math.acos(Math.min(1, c))) / 8 < sagLeast) continue;
            const m = mid(a, b);
            const at = onEdge.get(k);
            if (at !== undefined) {
              const e = edgeKeys[at];
              // Into the edge's points, between a and b; both its faces change.
              const ea = Math.floor(e / PAIR), eb = e % PAIR;
              const list = edgePoints.get(e);
              const chain = [ea, ...list, eb];
              let i = 0;
              while (!((chain[i] === a && chain[i + 1] === b) || (chain[i] === b && chain[i + 1] === a))) i++;
              list.splice(i, 0, m);
              for (const f of edgeFaces.get(e)) {
                addTo(f, m);
                changed.add(f);
              }
              continue;
            }
            const o = onOutline.get(k);
            if (o !== undefined) {
              const ids = layouts[o].outlineIds;
              let i = 0;
              while (!((ids[i] === a && ids[(i + 1) % ids.length] === b) || (ids[i] === b && ids[(i + 1) % ids.length] === a))) i++;
              ids.splice(i + 1, 0, m);
              addTo(o, m);
              changed.add(o);
              continue;
            }
            layouts[li].insideIds.push(m);
            addTo(li, m);
            changed.add(li);
          }
        }
      });
      if (!changed.size) break;
      for (const li of changed) faceTris[li] = trianglesOf(layouts[li]);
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
    const v = sampleOf[i];
    if (v >= 0) {
      const o = shaper.outerSample(v);
      positions[i * 3] = o[0]; positions[i * 3 + 1] = o[1]; positions[i * 3 + 2] = o[2];
      if (hollow) {
        const q = shaper.innerSample(v);
        positions[(P + i) * 3] = q[0]; positions[(P + i) * 3 + 1] = q[1]; positions[(P + i) * 3 + 2] = q[2];
      }
      continue;
    }
    // Between samples: read on each skin along its ray, from the triangle
    // a neighbour's look found (both skins share the field's triangles).
    const [dx, dy, dz] = dirOf(i);
    const ro = shaper.outer.exit(dx, dy, dz, near[i]);
    near[i] = shaper.outer.last;
    positions[i * 3] = dx * ro; positions[i * 3 + 1] = dy * ro; positions[i * 3 + 2] = dz * ro;
    if (hollow) {
      const ri = shaper.inner.exit(dx, dy, dz, near[i]);
      positions[(P + i) * 3] = dx * ri; positions[(P + i) * 3 + 1] = dy * ri; positions[(P + i) * 3 + 2] = dz * ri;
    }
  }
  // The openings once more, as built: the refinement above can put points
  // into a rim and a face's outline, read on the skin between the points
  // measured first, and a rim point read there can lie nearer the middle
  // than the straight side it split. (Before the scale back, as the first
  // measure: `fieldShell` scales them with the shell, and closes what is
  // then under the floor.)
  const at = (id) => [positions[id * 3], positions[id * 3 + 1], positions[id * 3 + 2]];
  for (let fi = 0; fi < outlines.length; fi++) {
    if (!outlines[fi]) continue;
    const { across, lo, hi } = rimMeasures(outlines[fi].map(at), boundaryOf(fi).map(at), frames[fi].origin);
    const f = faceMetrics[fi];
    f.openingMinDiameterMm = across;
    f.borderMinMm = lo;
    f.borderMaxMm = hi;
  }
  // Decision 3: the largest radius is the solid's. Read between samples
  // near a sharp tip, the skin can rise a little over its largest sample
  // (up to 0.1 mm in the sweeps, section 15): the shell is scaled back.
  // (Over the points of its triangles: a corner of the skeleton on no face
  // is a point of none.)
  let most = 0;
  for (const i of tris) most = Math.max(most, Math.hypot(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]));
  let rescale = 1;
  if (most > shaper.outer.rMax) {
    rescale = shaper.outer.rMax / most;
    for (let j = 0; j < positions.length; j++) positions[j] *= rescale;
  }
  const wall = hollow ? holdWall(positions, P, tris, wallMm) : null;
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
    /** The wall from the inner skin's vertices to the outer skin's triangles, as built (`holdWall`). */
    wall,
    /** What the shell was scaled by after it was laid on the skins (1: not at all). */
    rescale,
  };
}

/**
 * The least distance under `reach` between the two skins' triangles:
 * from a point of either skin to the other skin's triangles, and between
 * an edge of each (`leastEdgeGap`: a ridge across a groove is nearest
 * there, not at a corner); Infinity if none comes that near. `skin` names
 * each point's skin (0 outer, 1 inner, anything else neither: a point
 * inside the wall, of a rim or its rounding). A triangle is on a skin when
 * all its corners are, and a point is measured where it is on a triangle of
 * its own skin (a corner of the skeleton on no face is on none). Exact: the
 * triangles are looked up in a grid of cells at least `reach` wide (and as
 * wide as most triangles, so a triangle meets few cells), the 27 round the
 * point's, gathered once for all the points of a cell. Most points are
 * about a wall from the other skin, so few are passed over: on the field
 * slice it adds a tenth to the median build, and up to a third to the
 * largest.
 * @param {ArrayLike<number>} positions
 * @param {ArrayLike<number>} indices
 * @param {ArrayLike<number>} skin  per point
 * @param {number} reach
 * @returns {number}
 */
export function leastWall(positions, indices, skin, reach) {
  const T = indices.length / 3;
  // Each triangle's skin (2: on neither) and box; the cell, from the boxes' sizes.
  const triSkin = new Uint8Array(T);
  const onOwn = new Uint8Array(skin.length);
  /** Each measured point's distance to the other skin (`reach` where none is nearer). */
  const near = new Float64Array(skin.length).fill(reach);
  const box = new Float64Array(T * 6);
  const sizes = [];
  let extent = 0;
  for (let t = 0; t < T; t++) {
    const a = indices[t * 3], b = indices[t * 3 + 1], c = indices[t * 3 + 2];
    const s = skin[a];
    if (!(s === 0 || s === 1) || skin[b] !== s || skin[c] !== s) {
      triSkin[t] = 2;
      continue;
    }
    triSkin[t] = s;
    onOwn[a] = onOwn[b] = onOwn[c] = 1;
    let lx = Infinity, ly = Infinity, lz = Infinity, hx = -Infinity, hy = -Infinity, hz = -Infinity;
    for (let q = 0; q < 3; q++) {
      const v = indices[t * 3 + q] * 3;
      const x = positions[v], y = positions[v + 1], z = positions[v + 2];
      if (x < lx) lx = x;
      if (x > hx) hx = x;
      if (y < ly) ly = y;
      if (y > hy) hy = y;
      if (z < lz) lz = z;
      if (z > hz) hz = z;
    }
    const o = t * 6;
    box[o] = lx; box[o + 1] = ly; box[o + 2] = lz; box[o + 3] = hx; box[o + 4] = hy; box[o + 5] = hz;
    if (s === 0) sizes.push(Math.max(hx - lx, hy - ly, hz - lz));
    extent = Math.max(extent, -lx, -ly, -lz, hx, hy, hz);
  }
  sizes.sort((x, y) => x - y);
  const cell = Math.max(reach, sizes[Math.floor(0.9 * (sizes.length - 1))] || 0, extent / 4000);
  const B = 8192, H = 4096;
  const key = (i, j, k) => ((i + H) * B + (j + H)) * B + (k + H);
  const seen = new Int32Array(T).fill(-1);
  let stamp = 0;
  let cand = new Int32Array(1024);
  const q = [0, 0, 0];
  let best = reach * reach;
  for (let s = 0; s < 2; s++) {
    // The triangles of skin s by the cells their boxes meet.
    const grid = new Map();
    for (let t = 0; t < T; t++) {
      if (triSkin[t] !== s) continue;
      const o = t * 6;
      for (let i = Math.floor(box[o] / cell); i <= Math.floor(box[o + 3] / cell); i++) {
        for (let j = Math.floor(box[o + 1] / cell); j <= Math.floor(box[o + 4] / cell); j++) {
          for (let k = Math.floor(box[o + 2] / cell); k <= Math.floor(box[o + 5] / cell); k++) {
            const c = key(i, j, k);
            const l = grid.get(c);
            if (l) l.push(t);
            else grid.set(c, [t]);
          }
        }
      }
    }
    // The other skin's points by their cells: each cell's 27 round it are
    // gathered once, for all its points.
    const byCell = new Map();
    for (let v = 0; v < skin.length; v++) {
      if (skin[v] !== 1 - s || !onOwn[v]) continue;
      const c = key(Math.floor(positions[v * 3] / cell), Math.floor(positions[v * 3 + 1] / cell), Math.floor(positions[v * 3 + 2] / cell));
      const l = byCell.get(c);
      if (l) l.push(v);
      else byCell.set(c, [v]);
    }
    for (const [c, points] of byCell) {
      const ck = (c % B) - H, cj = (Math.floor(c / B) % B) - H, ci = Math.floor(c / (B * B)) - H;
      stamp++;
      let n = 0;
      for (let i = ci - 1; i <= ci + 1; i++) for (let j = cj - 1; j <= cj + 1; j++) for (let k = ck - 1; k <= ck + 1; k++) {
        const l = grid.get(key(i, j, k));
        if (!l) continue;
        for (const t of l) {
          if (seen[t] === stamp) continue;
          seen[t] = stamp;
          if (n === cand.length) {
            const g = new Int32Array(2 * n);
            g.set(cand);
            cand = g;
          }
          cand[n++] = t;
        }
      }
      for (const v of points) {
        const x = positions[v * 3], y = positions[v * 3 + 1], z = positions[v * 3 + 2];
        let own = reach * reach;
        for (let m = 0; m < n; m++) {
          const t = cand[m], o = t * 6;
          const dx = Math.max(box[o] - x, 0, x - box[o + 3]), dy = Math.max(box[o + 1] - y, 0, y - box[o + 4]), dz = Math.max(box[o + 2] - z, 0, z - box[o + 5]);
          if (dx * dx + dy * dy + dz * dz >= own) continue;
          closestOnTriangle(x, y, z, positions, indices[t * 3] * 3, indices[t * 3 + 1] * 3, indices[t * 3 + 2] * 3, q);
          const d2 = (q[0] - x) ** 2 + (q[1] - y) ** 2 + (q[2] - z) ** 2;
          if (d2 < own) own = d2;
        }
        near[v] = Math.sqrt(own);
        if (own < best) best = own;
      }
    }
  }
  // Between an edge of each, within the least the points found (only a
  // nearer gap counts), passing over edges each point's own distance
  // shows too short to come nearer.
  best = Math.min(best, leastEdgeGap(positions, indices, triSkin, Math.sqrt(best), undefined, near) ** 2);
  return best < reach * reach ? Math.sqrt(best) : Infinity;
}

/** A sample of the inner skin left under the wall moves to this share over it. */
const WALL_OVER = 0.005;
/** No inner point moves deeper than this share of the wall in all (the field's inner skin holds the wall at its samples; this only mends what lies between). */
const WALL_MEND_MOST = 0.75;
/** Only where a skin's normals turn by more than this (degrees) from a point to its neighbours is the wall measured there. */
const WALL_BEND_DEG = 8;

/**
 * The wall as built (9.3.3: measured between the skins' triangles, and
 * corrected once where it falls short). The field's inner skin holds the
 * wall at its samples; between them, both skins are read on their own, and
 * beside a sharp valley of the outer skin an inner point read between
 * samples can come nearer to the valley's flank than the wall (section 13
 * of the document). So every inner vertex is measured against the outer
 * skin's triangles (searched outward from those round the same point on
 * the outer skin), and one under the wall moves along its ray, in place,
 * until it is not: by what is missing, divided by how squarely the ray
 * meets the way to the closest place; then once more for those that moved.
 * The same the other way, from the outer skin's points to the inner one's
 * triangles; and between edges, where a ridge of the inner skin passes a
 * valley of the outer one (the only edges that can hold a nearest place).
 * Only points where either skin bends are mended (WALL_BEND_DEG), and no
 * inner point moves deeper than WALL_MEND_MOST of the wall in all. Along
 * its own ray an inner point stays a point of a star-shaped skin under the
 * outer one, so nothing can cross. Then every point of both skins is
 * measured once more, as built, for the least wall: the samples held the
 * wall before the shell was scaled back and read between them, and a mend
 * that ran out of room leaves a point short.
 * @param {Float64Array} positions  outer points 0 … P − 1, inner P … 2P − 1 (moved in place)
 * @param {number} P
 * @param {number[]} tris  the outer skin's triangles
 * @param {number} wallMm
 * @returns {{ min: number, moved: number, measured: number }}  the least wall
 *   of the finished skins, from a point of either to the other's triangles
 *   and between their edges
 *   (exact where it is under the wall: the search reaches no further); how
 *   many points moved; how many were mended. Exported for tests.
 */
export function holdWall(positions, P, tris, wallMm) {
  const T = tris.length / 3;
  // Triangles round each point, and each triangle's neighbours.
  const start = new Int32Array(P + 1);
  for (const v of tris) start[v + 1]++;
  for (let i = 0; i < P; i++) start[i + 1] += start[i];
  const fill = start.slice(0, P);
  const round = new Int32Array(tris.length);
  for (let k = 0; k < tris.length; k++) round[fill[tris[k]]++] = Math.floor(k / 3);
  const PAIR = 2 ** 26;
  const open = new Map();
  const adj = new Int32Array(T * 3).fill(-1);
  for (let t = 0; t < T; t++) {
    for (let q = 0; q < 3; q++) {
      const a = tris[t * 3 + q], b = tris[t * 3 + ((q + 1) % 3)];
      const k = a < b ? a * PAIR + b : b * PAIR + a;
      const o = open.get(k);
      if (o === undefined) open.set(k, t * 3 + q);
      else {
        adj[t * 3 + q] = Math.floor(o / 3);
        adj[o] = t;
        open.delete(k);
      }
    }
  }
  /** Each triangle's bounding sphere on a skin (`off` 0: outer, P: inner). */
  const spheres = (off) => {
    const cx = new Float64Array(T), cy = new Float64Array(T), cz = new Float64Array(T), cr = new Float64Array(T);
    for (let t = 0; t < T; t++) {
      const a = (off + tris[t * 3]) * 3, b = (off + tris[t * 3 + 1]) * 3, c = (off + tris[t * 3 + 2]) * 3;
      cx[t] = (positions[a] + positions[b] + positions[c]) / 3;
      cy[t] = (positions[a + 1] + positions[b + 1] + positions[c + 1]) / 3;
      cz[t] = (positions[a + 2] + positions[b + 2] + positions[c + 2]) / 3;
      cr[t] = Math.sqrt(Math.max(
        (positions[a] - cx[t]) ** 2 + (positions[a + 1] - cy[t]) ** 2 + (positions[a + 2] - cz[t]) ** 2,
        (positions[b] - cx[t]) ** 2 + (positions[b + 1] - cy[t]) ** 2 + (positions[b + 2] - cz[t]) ** 2,
        (positions[c] - cx[t]) ** 2 + (positions[c + 1] - cy[t]) ** 2 + (positions[c + 2] - cz[t]) ** 2,
      ));
    }
    return { cx, cy, cz, cr };
  };
  let ball = spheres(0);
  const seen = new Int32Array(T).fill(-1);
  const queue = new Int32Array(T);
  const q = [0, 0, 0];
  let stamp = 0;
  /**
   * Distance from point i of one skin (`from` 0: outer, P: inner) to the
   * other skin's triangles (`to` P or 0, whose spheres are in `ball`),
   * searched from the triangles round point i there; the way to the
   * closest place, and its triangle.
   */
  const measure = (i, from = P, to = 0) => {
    stamp++;
    const px = positions[(from + i) * 3], py = positions[(from + i) * 3 + 1], pz = positions[(from + i) * 3 + 2];
    let best = Infinity, bx = 0, by = 0, bz = 0, bt = -1, head = 0, tail = 0;
    for (let k = start[i]; k < start[i + 1]; k++) {
      const t = round[k];
      if (seen[t] !== stamp) { seen[t] = stamp; queue[tail++] = t; }
    }
    const { cx, cy, cz, cr } = ball;
    /** True when triangle u's sphere comes nearer than `limit`. */
    const within = (u, limit) => {
      const ex = cx[u] - px, ey = cy[u] - py, ez = cz[u] - pz, reach = limit + cr[u];
      return ex * ex + ey * ey + ez * ez < reach * reach;
    };
    while (head < tail) {
      const t = queue[head++];
      // (A triangle queued before a nearer place was found may no longer matter.)
      if (bt >= 0 && !within(t, best)) continue;
      closestOnTriangle(px, py, pz, positions, (to + tris[t * 3]) * 3, (to + tris[t * 3 + 1]) * 3, (to + tris[t * 3 + 2]) * 3, q);
      const qx = q[0] - px, qy = q[1] - py, qz = q[2] - pz;
      const d = Math.sqrt(qx * qx + qy * qy + qz * qz);
      if (d < best) { best = d; bx = q[0]; by = q[1]; bz = q[2]; bt = t; }
      const limit = best < wallMm ? best : wallMm;
      for (let e = 0; e < 3; e++) {
        const u = adj[t * 3 + e];
        if (u < 0 || seen[u] === stamp) continue;
        if (within(u, limit)) { seen[u] = stamp; queue[tail++] = u; }
      }
    }
    return { d: best, bx, by, bz, bt, px, py, pz };
  };
  /** How much deeper each inner point has gone. */
  const pushed = new Float64Array(P);
  /** Move inner point i along its ray, deeper by `by` mm (in all no more than WALL_MEND_MOST of the wall). */
  const deeper = (i, by) => {
    const step = Math.min(by, WALL_MEND_MOST * wallMm - pushed[i]);
    if (!(step > 0)) return;
    pushed[i] += step;
    const o = (P + i) * 3;
    const l = Math.hypot(positions[o], positions[o + 1], positions[o + 2]);
    const r = Math.max(0.05 * l, l - step);
    positions[o] *= r / l; positions[o + 1] *= r / l; positions[o + 2] *= r / l;
  };
  // Where either skin bends: a point whose normal differs from a
  // neighbour's by more than WALL_BEND_DEG. Elsewhere the two skins are
  // near parallel planes and the field's wall holds as it is.
  const bends = new Uint8Array(P);
  {
    const cosBend = Math.cos((WALL_BEND_DEG * Math.PI) / 180);
    for (const off of [0, P]) {
      const N = new Float64Array(P * 3);
      for (let t = 0; t < T; t++) {
        const a = (off + tris[t * 3]) * 3, b = (off + tris[t * 3 + 1]) * 3, c = (off + tris[t * 3 + 2]) * 3;
        const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2];
        const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2];
        const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        for (let k = 0; k < 3; k++) {
          const v = tris[t * 3 + k];
          N[v * 3] += nx; N[v * 3 + 1] += ny; N[v * 3 + 2] += nz;
        }
      }
      for (let i = 0; i < P; i++) {
        const l = Math.hypot(N[i * 3], N[i * 3 + 1], N[i * 3 + 2]) || 1;
        N[i * 3] /= l; N[i * 3 + 1] /= l; N[i * 3 + 2] /= l;
      }
      for (let t = 0; t < T; t++) {
        for (let k = 0; k < 3; k++) {
          const a = tris[t * 3 + k], b = tris[t * 3 + ((k + 1) % 3)];
          if (N[a * 3] * N[b * 3] + N[a * 3 + 1] * N[b * 3 + 1] + N[a * 3 + 2] * N[b * 3 + 2] < cosBend) bends[a] = bends[b] = 1;
        }
      }
    }
  }
  const bending = [];
  for (let i = 0; i < P; i++) if (bends[i]) bending.push(i);
  let which = bending;
  let moved = 0;
  for (let pass = 0; pass < 3 && which.length; pass++) {
    const next = [];
    for (const i of which) {
      const { d, bx, by, bz, px, py, pz } = measure(i);
      if (pass === 2 || d >= wallMm) continue;
      const l = Math.hypot(px, py, pz);
      const dx = px / l, dy = py / l, dz = pz / l;
      const along = ((bx - px) * dx + (by - py) * dy + (bz - pz) * dz) / (d || 1);
      deeper(i, ((1 + WALL_OVER) * wallMm - d) / Math.max(0.2, along));
      moved++;
      next.push(i);
    }
    which = next;
  }
  // And the other way: an outer point nearer the inner skin's triangles
  // than the wall (at a valley's floor, over the inner skin's corner, which
  // the triangles cut across) takes the corners of the nearest one deeper.
  ball = spheres(P);
  which = bending;
  for (let pass = 0; pass < 3 && which.length; pass++) {
    const next = [];
    for (const i of which) {
      const { d, bt, px, py, pz, bx, by, bz } = measure(i, 0, P);
      if (pass === 2 || d >= wallMm) continue;
      // The way from the outer point down to the closest place, against each corner's ray.
      const ux = (bx - px) / (d || 1), uy = (by - py) / (d || 1), uz = (bz - pz) / (d || 1);
      for (let k = 0; k < 3; k++) {
        const v = tris[bt * 3 + k], o = (P + v) * 3;
        const l = Math.hypot(positions[o], positions[o + 1], positions[o + 2]);
        const down = -(ux * positions[o] + uy * positions[o + 1] + uz * positions[o + 2]) / l;
        deeper(v, ((1 + WALL_OVER) * wallMm - d) / Math.max(0.5, down));
      }
      moved++;
      next.push(i);
    }
    which = next;
  }
  // And between edges: where an inner edge passes an outer one nearer than
  // the wall (a ridge across a groove), the nearest places are inside both
  // edges, which neither pass above measures. The inner edge's ends go
  // deeper along their rays: by what is missing, over how squarely they
  // meet the way between the two places at the inner one. Two skins are
  // nearest inside an edge of each only where the outer skin folds in (a
  // valley: a ball under it cannot touch the fold of a ridge) and the
  // inner one folds out (a ridge), so only those edges are looked at: ones
  // with an end where a skin bends, as above, the outer ones in a grid of
  // cells as long as most of them, and at least a wall wide.
  {
    // Per half-edge: 1 where the outer skin folds in there, 2 where the
    // inner one folds out (either, at the edge of a skin).
    const fold = new Uint8Array(3 * T);
    for (let k = 0; k < 3 * T; k++) {
      const u = adj[k], t = Math.floor(k / 3);
      if (u >= 0 && u < t) continue;
      const a = tris[k], b = tris[t * 3 + ((k + 1) % 3)];
      if (!bends[a] && !bends[b]) continue;
      if (u < 0) { fold[k] = 3; continue; }
      const c = tris[t * 3 + ((k + 2) % 3)];
      let d = tris[u * 3];
      if (d === a || d === b) d = tris[u * 3 + 1];
      if (d === a || d === b) d = tris[u * 3 + 2];
      for (const off of [0, P]) {
        const A = (off + a) * 3, B = (off + b) * 3, C = (off + c) * 3, D = (off + d) * 3;
        const ux = positions[B] - positions[A], uy = positions[B + 1] - positions[A + 1], uz = positions[B + 2] - positions[A + 2];
        const vx = positions[C] - positions[A], vy = positions[C + 1] - positions[A + 1], vz = positions[C + 2] - positions[A + 2];
        const up = (uy * vz - uz * vy) * (positions[D] - positions[A]) + (uz * vx - ux * vz) * (positions[D + 1] - positions[A + 1]) + (ux * vy - uy * vx) * (positions[D + 2] - positions[A + 2]);
        if (off === 0 ? up > 0 : up < 0) fold[k] |= off === 0 ? 1 : 2;
      }
    }
    let E = 0, Q = 0;
    for (let k = 0; k < 3 * T; k++) {
      if (fold[k] & 1) E++;
      if (fold[k] & 2) Q++;
    }
    /** The outer edges that fold in: their ends (outer point offsets) and boxes. */
    const ends = new Int32Array(2 * E), box = new Float64Array(6 * E), lengths = new Float64Array(E);
    /** The inner edges that fold out: their ends (outer point offsets). */
    const inner = new Int32Array(2 * Q);
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let k = 0, e = 0, q = 0; k < 3 * T; k++) {
      const t = Math.floor(k / 3);
      const a = tris[k], b = tris[t * 3 + ((k + 1) % 3)];
      if (fold[k] & 2) { inner[2 * q] = a * 3; inner[2 * q + 1] = b * 3; q++; }
      if (!(fold[k] & 1)) continue;
      ends[2 * e] = a * 3; ends[2 * e + 1] = b * 3;
      for (let c = 0; c < 3; c++) {
        const x = positions[a * 3 + c], y = positions[b * 3 + c];
        box[6 * e + c] = x < y ? x : y;
        box[6 * e + 3 + c] = x < y ? y : x;
        if (box[6 * e + c] < lo[c]) lo[c] = box[6 * e + c];
        if (box[6 * e + 3 + c] > hi[c]) hi[c] = box[6 * e + 3 + c];
      }
      lengths[e] = Math.hypot(positions[b * 3] - positions[a * 3], positions[b * 3 + 1] - positions[a * 3 + 1], positions[b * 3 + 2] - positions[a * 3 + 2]);
      e++;
    }
    if (E && Q) {
      lengths.sort();
      const span = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
      const cell = Math.max(wallMm, lengths[Math.floor(0.9 * (E - 1))], span / 128);
      const nx = Math.floor((hi[0] - lo[0]) / cell) + 1, ny = Math.floor((hi[1] - lo[1]) / cell) + 1, nz = Math.floor((hi[2] - lo[2]) / cell) + 1;
      const at3 = (x, c, n) => {
        const i = Math.floor((x - lo[c]) / cell);
        return i < 0 ? 0 : i >= n ? n - 1 : i;
      };
      const start = new Int32Array(nx * ny * nz + 1);
      const eachCell = (f, fn) => {
        const o = 6 * f;
        for (let i = at3(box[o], 0, nx); i <= at3(box[o + 3], 0, nx); i++) {
          for (let j = at3(box[o + 1], 1, ny); j <= at3(box[o + 4], 1, ny); j++) {
            for (let k = at3(box[o + 2], 2, nz); k <= at3(box[o + 5], 2, nz); k++) fn((i * ny + j) * nz + k);
          }
        }
      };
      for (let f = 0; f < E; f++) eachCell(f, (c) => start[c + 1]++);
      for (let c = 0; c < nx * ny * nz; c++) start[c + 1] += start[c];
      const list = new Int32Array(start[nx * ny * nz]);
      const put = start.slice(0, nx * ny * nz);
      for (let f = 0; f < E; f++) eachCell(f, (c) => { list[put[c]++] = f; });
      const seenEdge = new Int32Array(E).fill(-1);
      const onOuter = [0, 0, 0], onInner = [0, 0, 0, 0];
      const w2 = wallMm * wallMm;
      let which = new Int32Array(Q);
      for (let e = 0; e < Q; e++) which[e] = e;
      let mark = 0;
      for (let pass = 0; pass < 3 && which.length; pass++) {
        const next = [];
        for (const e of which) {
          mark++;
          const a = 3 * P + inner[2 * e], b = 3 * P + inner[2 * e + 1];
          const bl = [0, 0, 0], bh = [0, 0, 0];
          for (let c = 0; c < 3; c++) {
            const x = positions[a + c], y = positions[b + c];
            bl[c] = x < y ? x : y;
            bh[c] = x < y ? y : x;
          }
          let best = w2, ox = 0, oy = 0, oz = 0, ix = 0, iy = 0, iz = 0, along = 0;
          const i0 = at3(bl[0] - wallMm, 0, nx), i1 = at3(bh[0] + wallMm, 0, nx);
          const j0 = at3(bl[1] - wallMm, 1, ny), j1 = at3(bh[1] + wallMm, 1, ny);
          const k0 = at3(bl[2] - wallMm, 2, nz), k1 = at3(bh[2] + wallMm, 2, nz);
          for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
            const row = (i * ny + j) * nz;
            for (let c = row + k0; c <= row + k1; c++) {
              for (let m = start[c]; m < start[c + 1]; m++) {
                const f = list[m];
                if (seenEdge[f] === mark) continue;
                seenEdge[f] = mark;
                const o = 6 * f;
                const dx = Math.max(box[o] - bh[0], 0, bl[0] - box[o + 3]);
                const dy = Math.max(box[o + 1] - bh[1], 0, bl[1] - box[o + 4]);
                const dz = Math.max(box[o + 2] - bh[2], 0, bl[2] - box[o + 5]);
                if (dx * dx + dy * dy + dz * dz >= best) continue;
                const d2 = segmentGap2(positions, ends[2 * f], ends[2 * f + 1], a, b, onOuter, onInner);
                if (d2 < best) {
                  best = d2;
                  ox = onOuter[0]; oy = onOuter[1]; oz = onOuter[2];
                  ix = onInner[0]; iy = onInner[1]; iz = onInner[2];
                  along = onInner[3];
                }
              }
            }
          }
          if (pass === 2 || !(best < w2)) continue;
          const d = Math.sqrt(best);
          // The way from the outer place down to the inner one, against the inner place's ray.
          const l = Math.hypot(ix, iy, iz) || 1;
          const down = -((ix - ox) * ix + (iy - oy) * iy + (iz - oz) * iz) / ((d || 1) * l);
          const by = ((1 + WALL_OVER) * wallMm - d) / Math.max(0.5, down);
          // (The end nearer the place takes the most of it; both at least half.)
          deeper(inner[2 * e] / 3, by * Math.min(1, 1.5 - along));
          deeper(inner[2 * e + 1] / 3, by * Math.min(1, 0.5 + along));
          moved++;
          next.push(e);
        }
        which = next;
      }
    }
  }
  // The wall as built, from every point of each skin to the other: by a
  // grid where it is under the wall (the walk above can miss a flank
  // across a valley, nearer than the triangles round the point's own ray),
  // and by the walk where it is not.
  // (The outer skin's points first, the inner skin's after them.)
  const both = new Uint32Array(2 * tris.length);
  for (let j = 0; j < tris.length; j++) {
    both[j] = tris[j];
    both[tris.length + j] = P + tris[j];
  }
  const skin = new Uint8Array(2 * P).fill(1, P);
  let least = leastWall(positions, both, skin, wallMm);
  if (!(least < wallMm)) {
    ball = spheres(0);
    for (let i = 0; i < P; i++) if (start[i + 1] > start[i]) least = Math.min(least, measure(i).d);
    ball = spheres(P);
    for (let i = 0; i < P; i++) if (start[i + 1] > start[i]) least = Math.min(least, measure(i, 0, P).d);
  }
  return { min: least, moved, measured: bending.length };
}
