/**
 * Constrained Delaunay triangulation in the plane: points, segments that
 * must be edges, and the region they bound (a polygon with holes).
 *
 * Points go in one at a time (Lawson's flips keep the triangulation
 * Delaunay), inside a large triangle of three extra points. Then each
 * segment is made an edge by flipping the edges it crosses (Sloan 1993),
 * and the edges no segment holds are made Delaunay again. Last, triangles
 * are kept by parity: walking in from the outside, every segment crossed
 * switches between outside and inside, so a hole's segments cut it out.
 *
 * The orientation and in-circle tests are plain floating point with a
 * small relative tolerance: a point within it of an edge splits that edge,
 * and a given point within it of a segment splits the segment (both parts
 * are held).
 * A point given twice (closer than DUPLICATE of the points' extent to one
 * already in) is not inserted again: segments that name it use the first.
 */

/** Relative tolerance of the orientation test (a share of the two edges' lengths multiplied). */
const ON_EDGE = 1e-12;
/** Points nearer each other than this share of the points' extent are one point. */
const DUPLICATE = 1e-10;

/**
 * @param {ArrayLike<number>} xy  flat x, y per point
 * @param {ArrayLike<number>} segs  flat pairs of point indices that must be edges
 * @param {{ check?: boolean }} [opts]  check: test every link and winding after each step (slow; for tests)
 * @returns {Uint32Array} triangles, flat, counter-clockwise, over the given points only
 */
export function constrainedTriangles(xy, segs, opts = {}) {
  return triangulation(xy, segs, opts).triangles();
}

/**
 * The same, kept: `insert(x, y)` adds a point afterwards (one on a segment
 * splits it, both halves held) and returns its index, numbered on from the
 * given points (n + 3, n + 4, …: the three extra points come between);
 * `triangles()` gives the kept triangles as they stand.
 * @param {ArrayLike<number>} xy
 * @param {ArrayLike<number>} segs
 * @param {{ check?: boolean }} [opts]
 * @returns {{ insert: (x: number, y: number) => number, triangles: () => Uint32Array }}
 */
export function triangulation(xy, segs, { check: checking = false } = {}) {
  const n = xy.length / 2;
  // Room for the three extra points, and for points inserted later.
  let X = new Float64Array((n + 3) * 2 + 64);
  X.set(xy);
  /** Points in all, the three extra ones included. */
  let count = n + 3;
  let lox = Infinity, loy = Infinity, hix = -Infinity, hiy = -Infinity;
  for (let i = 0; i < n; i++) {
    lox = Math.min(lox, xy[i * 2]); hix = Math.max(hix, xy[i * 2]);
    loy = Math.min(loy, xy[i * 2 + 1]); hiy = Math.max(hiy, xy[i * 2 + 1]);
  }
  const cx = (lox + hix) / 2, cy = (loy + hiy) / 2;
  const span = Math.max(hix - lox, hiy - loy, 1e-9) * 64;
  X[n * 2] = cx - span; X[n * 2 + 1] = cy - span;
  X[n * 2 + 2] = cx + span; X[n * 2 + 3] = cy - span;
  X[n * 2 + 4] = cx; X[n * 2 + 5] = cy + span;

  // Triangles: corners (counter-clockwise) and the neighbour across the
  // edge opposite each corner (−1: none), and whether that edge is held.
  let cap = 2 * (n + 3) + 8;
  let tv = new Int32Array(cap * 3), tn = new Int32Array(cap * 3), th = new Uint8Array(cap * 3);
  let T = 0;
  const grow = () => {
    cap *= 2;
    const a = new Int32Array(cap * 3), b = new Int32Array(cap * 3), c = new Uint8Array(cap * 3);
    a.set(tv); b.set(tn); c.set(th);
    tv = a; tn = b; th = c;
  };
  /** A triangle of each point, to start walks round it. */
  let vt = new Int32Array(X.length / 2).fill(-1);
  const make = (a, b, c) => {
    if (T === cap) grow();
    const t = T++;
    tv[t * 3] = a; tv[t * 3 + 1] = b; tv[t * 3 + 2] = c;
    tn[t * 3] = tn[t * 3 + 1] = tn[t * 3 + 2] = -1;
    th[t * 3] = th[t * 3 + 1] = th[t * 3 + 2] = 0;
    vt[a] = t; vt[b] = t; vt[c] = t;
    return t;
  };
  const set = (t, a, b, c) => {
    tv[t * 3] = a; tv[t * 3 + 1] = b; tv[t * 3 + 2] = c;
    vt[a] = t; vt[b] = t; vt[c] = t;
  };
  const orient = (a, b, c) =>
    (X[b * 2] - X[a * 2]) * (X[c * 2 + 1] - X[a * 2 + 1]) - (X[b * 2 + 1] - X[a * 2 + 1]) * (X[c * 2] - X[a * 2]);
  /** The orientation of a, b, c, as 0 within the tolerance. */
  const side = (a, b, c) => {
    const o = orient(a, b, c);
    const bx = X[b * 2] - X[a * 2], by = X[b * 2 + 1] - X[a * 2 + 1];
    const cx = X[c * 2] - X[a * 2], cy = X[c * 2 + 1] - X[a * 2 + 1];
    return o * o <= ON_EDGE * ON_EDGE * (bx * bx + by * by) * (cx * cx + cy * cy) ? 0 : o;
  };
  /** d inside the circle through a, b, c (counter-clockwise), past a small tolerance. */
  const inCircle = (a, b, c, d) => {
    const dx = X[d * 2], dy = X[d * 2 + 1];
    const ax = X[a * 2] - dx, ay = X[a * 2 + 1] - dy;
    const bx = X[b * 2] - dx, by = X[b * 2 + 1] - dy;
    const cx2 = X[c * 2] - dx, cy2 = X[c * 2 + 1] - dy;
    const a2 = ax * ax + ay * ay, b2 = bx * bx + by * by, c2 = cx2 * cx2 + cy2 * cy2;
    const det = ax * (by * c2 - b2 * cy2) - ay * (bx * c2 - b2 * cx2) + a2 * (bx * cy2 - by * cx2);
    return det > 1e-12 * (a2 + b2 + c2) * Math.sqrt(a2 + b2 + c2);
  };
  /** Which corner of t is v (−1: none). */
  const cornerOf = (t, v) => (tv[t * 3] === v ? 0 : tv[t * 3 + 1] === v ? 1 : tv[t * 3 + 2] === v ? 2 : -1);
  /** Point t's edge opposite corner q (and its held flag) at u. */
  const link = (t, q, u, held = 0) => {
    tn[t * 3 + q] = u;
    th[t * 3 + q] = held;
  };
  /** In u, the corner opposite the edge u shares with t. */
  const across = (u, t) => (tn[u * 3] === t ? 0 : tn[u * 3 + 1] === t ? 1 : 2);

  const root = make(n, n + 1, n + 2);

  /** Every neighbour link both ways over the same two points, every triangle counter-clockwise (`opts.check`). */
  const check = (where) => {
    for (let t = 0; t < T; t++) {
      if (!(orient(tv[t * 3], tv[t * 3 + 1], tv[t * 3 + 2]) > 0)) throw new Error(`cdt ${where}: triangle ${t} is not counter-clockwise: ${[0, 1, 2].map((k) => tv[t * 3 + k] + "@" + X[tv[t * 3 + k] * 2].toFixed(4) + "," + X[tv[t * 3 + k] * 2 + 1].toFixed(4)).join(" ")} orient ${orient(tv[t * 3], tv[t * 3 + 1], tv[t * 3 + 2])}`);
      for (let q = 0; q < 3; q++) {
        const u = tn[t * 3 + q];
        if (u < 0) continue;
        const a = tv[t * 3 + (q + 1) % 3], b = tv[t * 3 + (q + 2) % 3];
        const r = across(u, t);
        if (tn[u * 3 + r] !== t || tv[u * 3 + (r + 1) % 3] !== b || tv[u * 3 + (r + 2) % 3] !== a) {
          throw new Error(`cdt ${where}: triangles ${t} and ${u} disagree`);
        }
      }
    }
  };

  /**
   * Flip the edge opposite corner q of t (with its neighbour u). t = (p, a, b)
   * with p at q, u = (o, b, a): afterwards t = (p, a, o) and u = (o, b, p).
   */
  const flip = (t, q) => {
    const u = tn[t * 3 + q];
    const p = tv[t * 3 + q], a = tv[t * 3 + (q + 1) % 3], b = tv[t * 3 + (q + 2) % 3];
    const r = across(u, t);
    const o = tv[u * 3 + r];
    // Outer neighbours: of t, across a-p (opposite b) and p-... keep the four.
    const tA = tn[t * 3 + (q + 2) % 3], hA = th[t * 3 + (q + 2) % 3]; // across p-a (opposite b)
    const tB = tn[t * 3 + (q + 1) % 3], hB = th[t * 3 + (q + 1) % 3]; // across b-p (opposite a)
    const uA = tn[u * 3 + (r + 1) % 3], huA = th[u * 3 + (r + 1) % 3]; // across a-o (opposite b in u)
    const uB = tn[u * 3 + (r + 2) % 3], huB = th[u * 3 + (r + 2) % 3]; // across o-b (opposite a in u)
    // t = (p, a, o): opposite p is a-o (uA), opposite a is o-p (u), opposite o is p-a (tA).
    set(t, p, a, o);
    link(t, 0, uA, huA); link(t, 1, u); link(t, 2, tA, hA);
    // u = (o, b, p): opposite o is b-p (tB), opposite b is p-o (t), opposite p is o-b (uB).
    set(u, o, b, p);
    link(u, 0, tB, hB); link(u, 1, t); link(u, 2, uB, huB);
    if (uA >= 0) tn[uA * 3 + across(uA, u)] = t;
    if (tB >= 0) tn[tB * 3 + across(tB, t)] = u;
    return u;
  };

  /** Lawson: make the edges on the stack Delaunay (never a held one). */
  const legalize = (stack) => {
    while (stack.length) {
      const q = stack.pop(), t = stack.pop();
      const u = tn[t * 3 + q];
      if (u < 0 || th[t * 3 + q]) continue;
      const p = tv[t * 3 + q], a = tv[t * 3 + (q + 1) % 3], b = tv[t * 3 + (q + 2) % 3];
      const o = tv[u * 3 + across(u, t)];
      if (!inCircle(p, a, b, o)) continue;
      // (Only a convex quad can flip; Delaunay ones always are.)
      if (!(side(p, a, o) > 0 && side(o, b, p) > 0)) continue;
      const u2 = flip(t, q);
      // New edges facing away from p: t's across p is a-o, u's across p is o-b.
      stack.push(t, 0, u2, 2);
    }
  };

  // Insert the points in a snake order over a grid, so each walk is short.
  const order = Array.from({ length: n }, (_, i) => i);
  const cells = Math.max(1, Math.ceil(Math.sqrt(n / 4)));
  const w = Math.max(hix - lox, 1e-12), h = Math.max(hiy - loy, 1e-12);
  const key = (i) => {
    const gy = Math.min(cells - 1, Math.floor(((X[i * 2 + 1] - loy) / h) * cells));
    const gx = Math.min(cells - 1, Math.floor(((X[i * 2] - lox) / w) * cells));
    return gy * cells + (gy % 2 ? cells - 1 - gx : gx);
  };
  const keys = order.map(key);
  order.sort((i, j) => keys[i] - keys[j] || i - j);

  /** The point a duplicate stands for (itself otherwise). */
  let alias = Int32Array.from({ length: X.length / 2 }, (_, i) => i);
  const near = DUPLICATE * Math.max(hix - lox, hiy - loy, 1e-9);
  const isExtra = (v) => v >= n && v < n + 3;
  let last = root;
  /** Put point p into the triangulation (or note it as a duplicate). */
  const place = (p) => {
    // Walk to the triangle that holds p.
    let t = last, q = -1;
    for (let steps = 0; ; steps++) {
      if (steps > 4 * T + 16) throw new Error("cdt: point location did not end");
      const a = tv[t * 3], b = tv[t * 3 + 1], c = tv[t * 3 + 2];
      const s0 = side(b, c, p), s1 = side(c, a, p), s2 = side(a, b, p);
      if (s0 < 0 && tn[t * 3] >= 0) { t = tn[t * 3]; continue; }
      if (s1 < 0 && tn[t * 3 + 1] >= 0) { t = tn[t * 3 + 1]; continue; }
      if (s2 < 0 && tn[t * 3 + 2] >= 0) { t = tn[t * 3 + 2]; continue; }
      q = s0 === 0 ? 0 : s1 === 0 ? 1 : s2 === 0 ? 2 : -1;
      break;
    }
    let dup = -1;
    for (let k = 0; k < 3; k++) {
      const v = tv[t * 3 + k];
      if (Math.hypot(X[v * 2] - X[p * 2], X[v * 2 + 1] - X[p * 2 + 1]) <= near) dup = v;
    }
    if (dup >= 0 && !isExtra(dup)) {
      alias[p] = dup;
      last = t;
      return;
    }
    const stack = [];
    if (q < 0) {
      // Inside t = (a, b, c): three triangles round p.
      const a = tv[t * 3], b = tv[t * 3 + 1], c = tv[t * 3 + 2];
      const na = tn[t * 3], nb = tn[t * 3 + 1], nc = tn[t * 3 + 2];
      const ha = th[t * 3], hb = th[t * 3 + 1], hc = th[t * 3 + 2];
      const t1 = make(p, b, c), t2 = make(p, c, a);
      set(t, p, a, b);
      // t = (p, a, b): opposite p is a-b (nc); t1 = (p, b, c): opposite p is b-c (na); t2 = (p, c, a): opposite p is c-a (nb).
      link(t, 0, nc, hc); link(t, 1, t1); link(t, 2, t2);
      link(t1, 0, na, ha); link(t1, 1, t2); link(t1, 2, t);
      link(t2, 0, nb, hb); link(t2, 1, t); link(t2, 2, t1);
      if (na >= 0) tn[na * 3 + across(na, t)] = t1;
      if (nb >= 0) tn[nb * 3 + across(nb, t)] = t2;
      stack.push(t, 0, t1, 0, t2, 0);
      vt[p] = t;
    } else {
      // On the edge opposite corner q of t: split it and its neighbour.
      const u = tn[t * 3 + q];
      const c = tv[t * 3 + q], a = tv[t * 3 + (q + 1) % 3], b = tv[t * 3 + (q + 2) % 3];
      // t = (c, a, b); p on a-b.
      const tA = tn[t * 3 + (q + 2) % 3], hA = th[t * 3 + (q + 2) % 3]; // across c-a
      const tB = tn[t * 3 + (q + 1) % 3], hB = th[t * 3 + (q + 1) % 3]; // across b-c
      const held = th[t * 3 + q];
      // t → (p, c, a), t1 → (p, b, c)
      const t1 = make(p, b, c);
      set(t, p, c, a);
      link(t, 0, tA, hA); link(t, 2, t1);
      link(t1, 0, tB, hB); link(t1, 1, t);
      if (tB >= 0) tn[tB * 3 + across(tB, t)] = t1;
      if (u >= 0) {
        const r = across(u, t);
        const d = tv[u * 3 + r];
        // u = (d, b, a); p on b-a. u → (p, a, d), u1 → (p, d, b)
        const uA = tn[u * 3 + (r + 1) % 3], huA = th[u * 3 + (r + 1) % 3]; // across a-d
        const uB = tn[u * 3 + (r + 2) % 3], huB = th[u * 3 + (r + 2) % 3]; // across d-b
        const u1 = make(p, d, b);
        set(u, p, a, d);
        // u = (p, a, d): across a-d is uA, across d-p is u1, across p-a is t.
        link(u, 0, uA, huA); link(u, 1, u1); link(u, 2, t, held);
        // u1 = (p, d, b): across d-b is uB, across b-p is t1, across p-d is u.
        link(u1, 0, uB, huB); link(u1, 1, t1, held); link(u1, 2, u);
        if (uB >= 0) tn[uB * 3 + across(uB, u)] = u1;
        // t = (p, c, a): across a-p is u. t1 = (p, b, c): across p-b is u1.
        link(t, 1, u, held);
        link(t1, 2, u1, held);
        stack.push(u, 0, u1, 0);
      } else {
        link(t, 1, -1, held);
        link(t1, 2, -1, held);
      }
      stack.push(t, 0, t1, 0);
      vt[p] = t;
    }
    legalize(stack);
    last = vt[p];
    if (checking) check(`after point ${p}`);
  };
  for (const p of order) place(p);

  // Segments: make each an edge, by flipping what it crosses.
  /** The triangle and corner whose opposite edge is a-b (a then b counter-clockwise), or null. */
  const edgeOf = (a, b) => {
    // Round a's triangles, both ways.
    const start = vt[a];
    let t = start;
    for (let guard = 0; guard < 4096; guard++) {
      const q = cornerOf(t, a);
      if (tv[t * 3 + (q + 1) % 3] === b) return [t, (q + 2) % 3];
      if (tv[t * 3 + (q + 2) % 3] === b) return [t, (q + 1) % 3];
      // Next triangle round a, counter-clockwise: across the edge a-(q+2).
      t = tn[t * 3 + (q + 1) % 3];
      if (t < 0 || t === start) break;
    }
    t = start;
    for (let guard = 0; guard < 4096; guard++) {
      const q = cornerOf(t, a);
      t = tn[t * 3 + (q + 2) % 3];
      if (t < 0 || t === start) break;
      const q2 = cornerOf(t, a);
      if (tv[t * 3 + (q2 + 1) % 3] === b) return [t, (q2 + 2) % 3];
      if (tv[t * 3 + (q2 + 2) % 3] === b) return [t, (q2 + 1) % 3];
    }
    return null;
  };
  const hold = (t, q) => {
    th[t * 3 + q] = 1;
    const u = tn[t * 3 + q];
    if (u >= 0) th[u * 3 + across(u, t)] = 1;
  };
  const crosses = (a, b, c, d) => {
    if (c === a || c === b || d === a || d === b) return false;
    const o1 = side(a, b, c), o2 = side(a, b, d), o3 = side(c, d, a), o4 = side(c, d, b);
    return o1 * o2 < 0 && o3 * o4 < 0;
  };
  /**
   * Point v lies on the segment a-b, strictly between its ends (within the
   * orientation's tolerance): the segment is held as a-v and v-b.
   */
  const onSegment = (a, b, v) => {
    if (v === a || v === b || isExtra(v) || side(a, b, v) !== 0) return false;
    const bx = X[b * 2] - X[a * 2], by = X[b * 2 + 1] - X[a * 2 + 1];
    const along = (X[v * 2] - X[a * 2]) * bx + (X[v * 2 + 1] - X[a * 2 + 1]) * by;
    return along > 0 && along < bx * bx + by * by;
  };
  /** Segments still to make edges, as pairs: a given point on one splits it. */
  const work = [];
  for (let s = segs.length - 2; s >= 0; s -= 2) work.push(alias[segs[s]], alias[segs[s + 1]]);
  segment: while (work.length) {
    const b = work.pop(), a = work.pop();
    if (a === b) continue;
    let e = edgeOf(a, b);
    if (!e) {
      // The edges a-b crosses, by walking from a's triangle that a-b leaves through.
      const queue = [];
      let t = vt[a], found = -1;
      // Round a for the triangle whose far edge a-b crosses.
      for (let guard = 0; guard < 8192 && found < 0; guard++) {
        const q = cornerOf(t, a);
        const c = tv[t * 3 + (q + 1) % 3], d = tv[t * 3 + (q + 2) % 3];
        // A point on the segment, beside its start: the segment runs along an edge to it.
        for (const v of [c, d]) {
          if (onSegment(a, b, v)) {
            work.push(v, b, a, v);
            continue segment;
          }
        }
        if (crosses(a, b, c, d)) found = t;
        else {
          t = tn[t * 3 + (q + 1) % 3];
          if (t < 0) throw new Error("cdt: a segment's start has no way in");
        }
      }
      if (found < 0) throw new Error("cdt: no triangle round a segment's start crosses it");
      // Walk along a-b, gathering the edges it crosses.
      let prev = found;
      const q0 = cornerOf(found, a);
      let c = tv[found * 3 + (q0 + 1) % 3], d = tv[found * 3 + (q0 + 2) % 3];
      for (let guard = 0; guard < 100000; guard++) {
        queue.push(c, d);
        // Across the edge c-d of prev: the neighbour opposite prev's third corner.
        let k = 0;
        while (tv[prev * 3 + k] === c || tv[prev * 3 + k] === d) k++;
        const u = tn[prev * 3 + k];
        if (u < 0) throw new Error("cdt: a segment leaves the triangulation");
        const r = across(u, prev);
        const o = tv[u * 3 + r];
        if (o === b) break;
        // A point on the segment further along: hold it as two, either side of it.
        if (onSegment(a, b, o)) {
          work.push(o, b, a, o);
          continue segment;
        }
        // Which of u's two other edges a-b leaves through.
        const x1 = tv[u * 3 + (r + 1) % 3], x2 = tv[u * 3 + (r + 2) % 3];
        if (crosses(a, b, o, x1)) { c = o; d = x1; } else if (crosses(a, b, o, x2)) { c = o; d = x2; } else throw new Error("cdt: a segment passes through a point");
        prev = u;
      }
      // Flip them away (Sloan): an edge whose quad is not convex waits its turn.
      let stall = 0;
      const made = [];
      while (queue.length) {
        const c1 = queue.shift(), d1 = queue.shift();
        const f = edgeOf(c1, d1);
        if (!f) continue;
        const [t1, q1] = f;
        const u = tn[t1 * 3 + q1];
        const p = tv[t1 * 3 + q1], o = tv[u * 3 + across(u, t1)];
        const ea = tv[t1 * 3 + (q1 + 1) % 3], eb = tv[t1 * 3 + (q1 + 2) % 3];
        if (!(side(p, ea, o) > 0 && side(o, eb, p) > 0)) {
          queue.push(c1, d1);
          if (++stall > 4 * queue.length + 64) throw new Error("cdt: a segment cannot be recovered");
          continue;
        }
        stall = 0;
        flip(t1, q1);
        if (crosses(a, b, p, o)) queue.push(p, o);
        else made.push(p, o);
      }
      e = edgeOf(a, b);
      if (!e) throw new Error("cdt: a segment was not recovered");
      hold(e[0], e[1]);
      // The new edges that are not segments: Delaunay again where they can be.
      const stack = [];
      for (let k = 0; k < made.length; k += 2) {
        const g = edgeOf(made[k], made[k + 1]);
        if (g) stack.push(g[0], g[1]);
      }
      legalize(stack);
    } else hold(e[0], e[1]);
    if (checking) check(`after segment ${a}-${b}`);
  }

  /** Keep by parity, walking in from the outer triangle's corners. */
  const triangles = () => {
    const parity = new Int8Array(T).fill(-1);
    const queue = [];
    for (let t = 0; t < T; t++) {
      // Only start from triangles touching the outside corners: they are all outside, whatever they cross.
      if (isExtra(tv[t * 3]) || isExtra(tv[t * 3 + 1]) || isExtra(tv[t * 3 + 2])) {
        parity[t] = 0;
        queue.push(t);
      }
    }
    for (let head = 0; head < queue.length; head++) {
      const t = queue[head];
      for (let q = 0; q < 3; q++) {
        const u = tn[t * 3 + q];
        if (u < 0 || parity[u] >= 0) continue;
        parity[u] = parity[t] ^ th[t * 3 + q];
        queue.push(u);
      }
    }
    const out = [];
    for (let t = 0; t < T; t++) {
      if (parity[t] !== 1) continue;
      const a = tv[t * 3], b = tv[t * 3 + 1], c = tv[t * 3 + 2];
      if (isExtra(a) || isExtra(b) || isExtra(c)) continue;
      out.push(a, b, c);
    }
    return Uint32Array.from(out);
  };

  /** Add a point once the segments stand; its index (that of the point it duplicates, if any). */
  const insert = (x, y) => {
    if (count * 2 + 2 > X.length) {
      const nx = new Float64Array(X.length * 2);
      nx.set(X);
      X = nx;
      const nv = new Int32Array(X.length / 2).fill(-1);
      nv.set(vt);
      vt = nv;
      const na = Int32Array.from({ length: X.length / 2 }, (_, i) => i);
      na.set(alias);
      alias = na;
    }
    const p = count++;
    X[p * 2] = x;
    X[p * 2 + 1] = y;
    place(p);
    return alias[p];
  };

  return { insert, triangles };
}
