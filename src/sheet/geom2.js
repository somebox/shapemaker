/**
 * Plain 2D helpers for sheet parts. Points are [x, y] pairs in millimetres;
 * polygons are arrays of points, counter-clockwise for outlines.
 */

/**
 * Orders two measures, a micrometre apart counting as equal. Symmetric shapes
 * tie everywhere, and rounding noise differs between Node versions, so noise
 * must never pick the order: the same design has to make the same files.
 */
export const compareMm = (a, b) => Math.round(a * 1e3) - Math.round(b * 1e3);

export const add = (p, q) => [p[0] + q[0], p[1] + q[1]];
export const sub = (p, q) => [p[0] - q[0], p[1] - q[1]];
export const mul = (p, s) => [p[0] * s, p[1] * s];
export const dot = (p, q) => p[0] * q[0] + p[1] * q[1];
export const cross = (p, q) => p[0] * q[1] - p[1] * q[0];
export const len = (p) => Math.hypot(p[0], p[1]);
export const unit = (p) => mul(p, 1 / len(p));
/** Left normal; for a CCW outline it points into the polygon. */
export const leftNormal = (d) => [-d[1], d[0]];

/** Signed area (positive for CCW). */
export function area(poly) {
  let a = 0;
  for (let i = 0; i < poly.length; i++) a += cross(poly[i], poly[(i + 1) % poly.length]);
  return a / 2;
}

export function centroid(poly) {
  let cx = 0, cy = 0, a = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length], c = cross(p, q);
    cx += (p[0] + q[0]) * c;
    cy += (p[1] + q[1]) * c;
    a += c;
  }
  if (Math.abs(a) < 1e-12) return mul(poly.reduce(add, [0, 0]), 1 / poly.length);
  return [cx / (3 * a), cy / (3 * a)];
}

/** Intersection of lines p + s·d and q + u·e; null when parallel. */
function lineX(p, d, q, e) {
  const den = cross(d, e);
  if (Math.abs(den) < 1e-12) return null;
  return add(p, mul(d, cross(sub(q, p), e) / den));
}

/**
 * Move each edge of a CCW polygon inward by its own distance (negative
 * moves it out) and rebuild the corners from the moved lines. Edge i runs
 * from poly[i] to poly[i + 1].
 */
export function offsetEdges(poly, dist) {
  const n = poly.length;
  const lines = poly.map((p, i) => {
    const d = unit(sub(poly[(i + 1) % n], p));
    return { p: add(p, mul(leftNormal(d), dist[i])), d };
  });
  return lines.map((l, i) => {
    const prev = lines[(i - 1 + n) % n];
    return lineX(prev.p, prev.d, l.p, l.d) ?? l.p;
  });
}

/** A dent shallower than this doesn't count, mm: what's cut off past it is no loss. */
const DENT = 0.5;

/**
 * offsetEdges for insets, where a short side may vanish: moving the lines on
 * past that point turns the polygon inside out and throws its corners far
 * away, so there it is cut by each line in turn. Empty when nothing is left.
 *
 * A dented polygon can be cut like that too, but not by a side that runs up
 * to the dent, as part of it lies beyond that side's line. If one of those has
 * to move, the result is empty: better no part than one that crosses itself.
 */
export function insetEdges(poly, dist) {
  const out = offsetEdges(poly, dist), n = poly.length;
  const turned = out.some((p, i) => dot(sub(out[(i + 1) % n], p), sub(poly[(i + 1) % n], poly[i])) < 0);
  if (!turned) return out;
  const dented = !isConvex(poly);
  let left = poly;
  for (let i = 0; i < n && left.length; i++) {
    if (dented && !dist[i]) continue;
    const m = leftNormal(unit(sub(poly[(i + 1) % n], poly[i])));
    if (dented && (dist[i] < 0 || poly.some((q) => dot(sub(q, poly[i]), m) < -DENT))) return [];
    left = cutBy(left, add(poly[i], mul(m, dist[i])), m);
  }
  return left.filter((p, i) => len(sub(p, left[(i + 1) % left.length])) > 1e-6);
}

/** The part of a convex polygon on the side of the line through p that m points to. */
export function cutBy(poly, p, m) {
  const side = (q) => dot(sub(q, p), m);
  return poly.flatMap((q, k) => {
    const r = poly[(k + 1) % poly.length], sq = side(q), sr = side(r);
    const at = sq * sr < 0 ? [add(q, mul(sub(r, q), sq / (sq - sr)))] : [];
    return sq >= 0 ? [q, ...at] : at;
  });
}

/** Grow a CCW outline by `k` (shrink when negative); miter corners. */
export function offsetPolygon(poly, k) {
  if (!k) return poly;
  return offsetEdges(poly, poly.map(() => -k));
}

/** Convex hull (monotone chain), CCW. */
export function convexHull(points) {
  const pts = points.map((p) => [p[0], p[1]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return pts;
  const lower = [], upper = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(sub(lower.at(-1), lower.at(-2)), sub(p, lower.at(-2))) <= 0) lower.pop();
    lower.push(p);
  }
  for (const p of pts.slice().reverse()) {
    while (upper.length >= 2 && cross(sub(upper.at(-1), upper.at(-2)), sub(p, upper.at(-2))) <= 0) upper.pop();
    upper.push(p);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

/**
 * Rotation that puts the convex hull's minimum-area bounding box axis
 * aligned, long side horizontal. Returns the angle in radians.
 */
export function minAreaAngle(points) {
  const h = convexHull(points);
  let best = { area: Infinity, angle: 0 };
  for (let i = 0; i < h.length; i++) {
    const d = sub(h[(i + 1) % h.length], h[i]);
    const a = -Math.atan2(d[1], d[0]);
    const r = points.map((p) => rotate(p, a));
    const b = bbox(r), w = b.maxX - b.minX, ht = b.maxY - b.minY;
    if (w * ht < best.area - 1e-9) best = { area: w * ht, angle: w >= ht ? a : a + Math.PI / 2 };
  }
  return best.angle;
}

export const rotate = (p, a) => {
  const c = Math.cos(a), s = Math.sin(a);
  return [p[0] * c - p[1] * s, p[0] * s + p[1] * c];
};

export function bbox(points) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of points) {
    if (p[0] < minX) minX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] > maxY) maxY = p[1];
  }
  return { minX, minY, maxX, maxY };
}

/**
 * Do two convex polygons overlap by more than `eps`? Separating axis test;
 * polygons that only share an edge or touch do not count.
 */
export function convexOverlap(a, b, eps = 1e-3) {
  for (const poly of [a, b]) {
    for (let i = 0; i < poly.length; i++) {
      const n = leftNormal(unit(sub(poly[(i + 1) % poly.length], poly[i])));
      let aMin = Infinity, aMax = -Infinity, bMin = Infinity, bMax = -Infinity;
      for (const p of a) { const v = dot(p, n); aMin = Math.min(aMin, v); aMax = Math.max(aMax, v); }
      for (const p of b) { const v = dot(p, n); bMin = Math.min(bMin, v); bMax = Math.max(bMax, v); }
      if (aMax <= bMin + eps || bMax <= aMin + eps) return false;
    }
  }
  return true;
}

/** Rigid transform {a, t}: rotate by a, then translate by t. */
export const apply = (tf, p) => add(rotate(p, tf.a), tf.t);

/** The rigid transform that maps segment (p0, p1) onto (q0, q1). */
export function alignSegment(p0, p1, q0, q1) {
  const a = Math.atan2(q1[1] - q0[1], q1[0] - q0[0]) - Math.atan2(p1[1] - p0[1], p1[0] - p0[0]);
  return { a, t: sub(q0, rotate(p0, a)) };
}

/** Rectangle on segment a→b from along-distance s0..s1, inward depth d0..d1. */
export function edgeRect(a, b, s0, s1, d0, d1) {
  const u = unit(sub(b, a)), m = leftNormal(u);
  const at = (s, d) => add(add(a, mul(u, s)), mul(m, d));
  return [at(s0, d0), at(s1, d0), at(s1, d1), at(s0, d1)];
}

/**
 * Round the corners of a polygon: radii[i] is the fillet radius at vertex
 * i (0 keeps it sharp). Each fillet shrinks until its tangent points fit
 * on the two edges; an edge between two fillets is shared in proportion
 * to what each asks for. Arcs are split into steps of at most `stepDeg`.
 */
export function filletCorners(poly, radii, stepDeg = 12) {
  const n = poly.length;
  const at = (i) => poly[(i + n) % n];
  const rOf = (i) => radii[(i + n) % n] ?? 0;
  // Half the turn at each vertex, and the tangent length its radius asks for.
  const half = poly.map((P, i) => {
    const u1 = unit(sub(at(i - 1), P)), u2 = unit(sub(at(i + 1), P));
    return Math.acos(Math.max(-1, Math.min(1, dot(u1, u2)))) / 2;
  });
  const usable = (i) => rOf(i) > 0 && half[(i + n) % n] > 1e-3 && half[(i + n) % n] < Math.PI / 2 - 1e-3;
  const want = (i) => (usable(i) ? rOf(i) / Math.tan(half[(i + n) % n]) : 0);
  // Share of the edge from i to j that vertex i may use.
  // A fillet may run right up to a sharp neighbour: a stub shorter than a
  // later inset would turn inside out.
  const share = (i, j) => (usable(j) ? want(i) / (want(i) + want(j)) : 1);
  const out = [];
  for (let i = 0; i < n; i++) {
    const P = poly[i];
    if (!usable(i)) {
      out.push(P);
      continue;
    }
    const prev = at(i - 1), next = at(i + 1);
    const u1 = unit(sub(prev, P)), u2 = unit(sub(next, P));
    const tLen = Math.min(want(i), len(sub(prev, P)) * share(i, i - 1), len(sub(next, P)) * share(i, i + 1));
    const r = tLen * Math.tan(half[i]);
    const C = add(P, mul(unit(add(u1, u2)), r / Math.sin(half[i])));
    const T1 = add(P, mul(u1, tLen)), T2 = add(P, mul(u2, tLen));
    const a1 = Math.atan2(T1[1] - C[1], T1[0] - C[0]);
    let sweep = Math.atan2(T2[1] - C[1], T2[0] - C[0]) - a1;
    // The arc turns the short way round, through the side away from P.
    if (sweep > Math.PI) sweep -= 2 * Math.PI;
    if (sweep < -Math.PI) sweep += 2 * Math.PI;
    const steps = Math.max(1, Math.ceil(Math.abs(sweep) / ((stepDeg * Math.PI) / 180)));
    for (let k = 0; k <= steps; k++) {
      const a = a1 + (sweep * k) / steps;
      out.push([C[0] + r * Math.cos(a), C[1] + r * Math.sin(a)]);
    }
  }
  // Two fillets that meet mid-edge share a tangent point: keep one.
  return out.filter((p, i) => len(sub(p, out[(i + 1) % out.length])) > 1e-6);
}

/** Corners that turn less than this are blunt enough as they are (and a drawn arc is made of them). */
const BLUNT = (25 * Math.PI) / 180;

/** The tangent of half the turn at each sharp corner of a polygon; 0 where it turns inward or hardly at all. */
function halfTurns(poly) {
  const n = poly.length, way = Math.sign(area(poly));
  return poly.map((p, i) => {
    const a = unit(sub(p, poly[(i - 1 + n) % n])), b = unit(sub(poly[(i + 1) % n], p));
    const turn = way * Math.atan2(cross(a, b), dot(a, b));
    return turn > BLUNT ? Math.tan(turn / 2) : 0;
  });
}

/** The radius each outward corner of a polygon has room for, `r` at most, when neighbours share an edge evenly. */
export function cornerRadii(poly, r) {
  const n = poly.length, tan = halfTurns(poly);
  const half = poly.map((p, i) => len(sub(poly[(i + 1) % n], p)) / 2);
  return tan.map((x, i) => (x ? Math.min(r, (0.98 * Math.min(half[i], half[(i - 1 + n) % n])) / x) : 0));
}

/**
 * Round a polygon's sharp outward corners, and leave its inward ones.
 * `radii`: one for all, or one each; a corner given its own always becomes as
 * many points, so rings of one shape stay in step.
 */
export function roundCorners(poly, radii, steps = 3) {
  const n = poly.length, tan = halfTurns(poly), room = cornerRadii(poly, Infinity);
  return poly.flatMap((p, i) => {
    const want = Array.isArray(radii) ? radii[i] : radii, r = Math.min(want, room[i]);
    if (!(want > 0) || (!tan[i] && !Array.isArray(radii))) return [p];
    const u = unit(sub(poly[(i - 1 + n) % n], p)), v = unit(sub(poly[(i + 1) % n], p)), k = r * tan[i];
    // Blunter in this ring than in its shape: next to nothing off it.
    if (!(k > 1e-3)) return Array.from({ length: steps + 1 }, (_, s) => add(p, add(mul(u, 1e-3 * (1 - s / steps)), mul(v, (1e-3 * s) / steps))));
    const c = add(p, mul(unit(add(u, v)), r * Math.hypot(1, tan[i])));
    const a = sub(add(p, mul(u, k)), c), turn = 2 * Math.atan(tan[i]) * Math.sign(area(poly));
    return Array.from({ length: steps + 1 }, (_, s) => add(c, rotate(a, (turn * s) / steps)));
  });
}

/** The point of a polygon nearest to q; q itself when it's inside. */
export const nearestIn = (poly, q) => (pointInPoly(q, poly) ? q : nearestOn(poly, q));

/** The point of a polygon's outline nearest to q. */
export function nearestOn(poly, q) {
  let best = null, least = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], e = sub(poly[(i + 1) % poly.length], a), l2 = dot(e, e);
    const p = l2 ? add(a, mul(e, Math.max(0, Math.min(1, dot(sub(q, a), e) / l2)))) : a, d = len(sub(q, p));
    if (d < least) [best, least] = [p, d];
  }
  return best;
}

/** Regular n-gon standing in for a circle. */
export function circle(cen, r, n) {
  return Array.from({ length: n }, (_, i) => {
    const g = (2 * Math.PI * i) / n;
    return [cen[0] + r * Math.cos(g), cen[1] + r * Math.sin(g)];
  });
}

export function pointInPoly(q, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > q[1]) !== (yj > q[1]) && q[0] < ((xj - xi) * (q[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Whether two simple polygons overlap: a vertex inside, or edges crossing. */
export function polysOverlap(P, Q) {
  // Only what reaches into the other's box can count.
  const p = bbox(P), q = bbox(Q);
  if (p.minX > q.maxX || q.minX > p.maxX || p.minY > q.maxY || q.minY > p.maxY) return false;
  const within = ([x, y], box) => x >= box.minX && x <= box.maxX && y >= box.minY && y <= box.maxY;
  if (P.some((v) => within(v, q) && pointInPoly(v, Q)) || Q.some((v) => within(v, p) && pointInPoly(v, P))) return true;
  const o = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const near = (poly, box) => poly.map((a, i) => [a, poly[(i + 1) % poly.length]]).filter(([a, b]) =>
    Math.min(a[0], b[0]) <= box.maxX && Math.max(a[0], b[0]) >= box.minX && Math.min(a[1], b[1]) <= box.maxY && Math.max(a[1], b[1]) >= box.minY);
  const edges = near(Q, p);
  return near(P, q).some(([a, b]) => edges.some(([c, d]) => o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0));
}

/** Is the polygon convex (either winding)? */
export function isConvex(poly) {
  let sign = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length], c = poly[(i + 2) % poly.length];
    const z = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (Math.abs(z) < 1e-9) continue;
    if (sign && Math.sign(z) !== sign) return false;
    sign = Math.sign(z);
  }
  return sign !== 0;
}

/** On/off dash segments from a to b. */
export function dashes(a, b, on, off) {
  const L = len(sub(b, a)), u = unit(sub(b, a)), out = [];
  for (let s = 0; s < L; s += on + off) out.push([add(a, mul(u, s)), add(a, mul(u, Math.min(L, s + on)))]);
  return out;
}
