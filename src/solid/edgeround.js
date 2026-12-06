/**
 * Stage-2 edge rounding: dihedral edge strips + corner patches.
 *
 * The rolling-ball construction assumes a convex dihedral (centre inside
 * both face planes). Reflex valleys (spike folds) skip: r = 0 on those
 * edges, so the points round and the gutters stay sharp.
 *
 * Rounding follows the MACRO feature graph: coplanar subdivision seams are
 * refinement, not dihedrals, so they never get a zero-radius strip. Each
 * macro edge carries r_e = min(roundingMm, local allowances of both adjacent
 * faces, constituent micro-edge budgets). A small feature never caps the
 * model. Smooth bends a parent's facets out of plane, but they stay one
 * macro face: Smooth already rounded those creases, so Form Rounding
 * follows the parent edges (now bent chains, mitred at each knee). As a
 * safety net a crease whose band would be narrower than the width floor
 * (1e-3 × circumradius) stays sharp — a micrometre strip is exactly
 * degenerate in float32.
 *
 * Internal seams carry no strip but keep their edgeDiv samples in the
 * face ring, and a strip carries them on each stretch between two of its
 * edge's subdivision vertices, so every side of every face has the points
 * it has without rounding and the opening (radially sampled on the ring's
 * rays) is built to the same outline.
 *
 * Construction per edge (faces a, b; in-plane inward edge normals t_a,
 * t_b — not orthogonal in general): a TRUE circular arc of radius r in
 * the cross-section plane, swept along the edge. The circle's centre sits
 * r inside both face planes (c = p + (r/sin ω)(t_a + t_b), ω = dihedral)
 * and touches each face along its tangency line at width w = r·cot(ω/2)
 * from the edge — so the strip surface IS the tangent cylinder of the
 * rolling-ball blend. Strips are trimmed at each true corner (3+ macros)
 * to the binding face's inset; the gap closes with a cap sampled from the
 * outer envelope of the corner's tangent sphere and the same cylinders.
 *
 * Each microface keeps its own inset ring (clipped to the macro boundary)
 * so the shell still emits one opening per subdivided face.
 *
 * All verts are pushed through the caller's list BEFORE the inner-shell
 * scale copy, so hollow depths mirror the rounding for free.
 */

import { edgeKey } from "../geom/edgesub.js";
import { earClip } from "../geom/capfill.js";
import { buildMacroTopology } from "./macro-topo.js";

/**
 * Ordered incident edges/faces around each vertex (cyclic fan).
 * @returns {Map<number, { edges: number[][], faces: number[] }>}
 */
function vertexFans(faces, directed) {
  const verts = new Set();
  for (const ring of faces) for (const v of ring) verts.add(v);

  const fans = new Map();
  for (const v of verts) {
    let n0 = null;
    for (const [key, f] of directed) {
      if (Math.floor(key / 0x100000) === v) { n0 = key % 0x100000; break; }
    }
    if (n0 == null) continue;
    const edges = [];
    const facesOrder = [];
    let n = n0;
    do {
      edges.push([v, n]);
      const f = directed.get(v * 0x100000 + n);
      facesOrder.push(f);
      const ring = faces[f];
      const i = ring.indexOf(v);
      n = ring[(i - 1 + ring.length) % ring.length];
    } while (n !== n0 && edges.length <= 64);
    fans.set(v, { edges, faces: facesOrder });
  }
  return fans;
}

/**
 * On a shallow corner cap, a fan triangle whose normal is within this
 * cosine of perpendicular to the line from the corner sphere's centre
 * counts as folded (about half a degree from edge-on).
 */
const CAP_EDGE_ON = 0.01;

/**
 * Two macro edges meeting at a knee count as one straight boundary when
 * they turn by less than five degrees there (this is the cosine).
 */
const KNEE_STRAIGHT_COS = Math.cos((5 * Math.PI) / 180);

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const norm = (a) => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

/**
 * Straight knees. Without subdivision tags, two macro edges meet at a
 * vertex that touches only two macros where the face across was split
 * into nearly coplanar parts (Distort and Truncate leave such pairs), so
 * both strips lie on one straight boundary. Those that do (a knee can also
 * be bent, or double back at the tip of a needle face) keep one width, the
 * narrower. A rounded strip ending against a sharp one steps the face
 * outline square in, and where that step runs backwards as seen from the
 * face centre, the opening's rays (and the rim lips on them) cross.
 *
 * Each strip of a run gets `run`, the strips of its run, so that later
 * narrowing can take the whole run along. The Rounding slider's ceiling
 * (`src/limits.js`) solves the same widths and calls this too.
 * @param {{ u: number, v: number, d: number[], w: number, run?: object[] }[]} edges
 *   strips, by index: `d` is the unit direction from vertex `u` to vertex `v`
 * @param {{ vertEdges: Map<number, number[]>, edges: { keys: string[] }[] }} topo
 * @param {Set<number>} cornerVerts
 * @param {Map<string, number>} edgeByTopo  edge key → index in `edges`
 * @param {(e: object, w: number) => void} setWidth
 */
export function shareRunWidths(edges, topo, cornerVerts, edgeByTopo, setWidth) {
  for (const [v, eids] of topo.vertEdges) {
    if (cornerVerts.has(v) || eids.length !== 2) continue;
    const [a, b] = eids.map((ti) => edges[edgeByTopo.get(topo.edges[ti].keys[0])]);
    if (!a || !b || a === b) continue;
    // Seen from the knee, the two edges of a straight boundary leave it
    // opposite ways. Two that leave it the same way double back on each
    // other: as parallel, and no run.
    const between = (a.u === v) === (b.u === v) ? dot(a.d, b.d) : -dot(a.d, b.d);
    if (between > -KNEE_STRAIGHT_COS) continue;
    const run = [...new Set([...(a.run ?? [a]), ...(b.run ?? [b])])];
    for (const e of run) e.run = run;
  }
  for (const e of edges) {
    if (!e.run || e.run[0] !== e) continue;
    const w = Math.min(...e.run.map((x) => x.w));
    for (const x of e.run) if (x.w > w) setWidth(x, w);
  }
}

/** How far short of a subdivision vertex a trim stops, as a fraction of the edge. */
const TRIM_VERTEX_MARGIN = 1e-6;

/**
 * How far a strip's trim may reach back from each end of its macro edge:
 * 0.45 of the edge, so the trims from its two ends leave part of the strip
 * between them, and short of the edge's first subdivision vertex from that
 * end. That vertex is a corner of the faces either side of the edge, and
 * the strip gives it a column for their rings; trimmed past, the face
 * between it and the corner would have no side on the edge at all (at
 * Subdivide 2 the first vertex sits at a quarter of the edge, where a
 * needle corner's trim can reach). The cap stops a millionth of the edge
 * short of the vertex: a trim may equal its cap, and a trim within a
 * billionth of the span of a vertex drops that vertex's column, as it does
 * an end's. The Rounding slider's ceiling (`src/limits.js`) narrows strips
 * to the same caps.
 * @param {number[]} verts  the edge's skeleton vertices, end to end
 * @param {(v: number) => number[]} P  vertex position
 * @returns {{ start: number, end: number }}  caps at `verts[0]` and at the last vertex
 */
export function trimCaps(verts, P) {
  const U = P(verts[0]), V = P(verts[verts.length - 1]);
  const len = Math.hypot(V[0] - U[0], V[1] - U[1], V[2] - U[2]);
  let start = 0.45 * len, end = 0.45 * len;
  if (!(len > 0)) return { start, end };
  const d = [(V[0] - U[0]) / len, (V[1] - U[1]) / len, (V[2] - U[2]) / len];
  const margin = TRIM_VERTEX_MARGIN * len;
  for (let i = 1; i < verts.length - 1; i++) {
    const along = dot(sub(P(verts[i]), U), d);
    if (along > 0 && along - margin < start) start = Math.max(along - margin, 0);
    if (len - along > 0 && len - along - margin < end) end = Math.max(len - along - margin, 0);
  }
  return { start, end };
}

/**
 * Build strips, corner fans, and per-face inset boundary rings.
 *
 * @param {{ positions: Float64Array, faces: number[][], macroFaceId?: number[] }} skeleton
 * @param {{ normal: number[] }[]} frames
 * @param {{
 *   radiusForEdge: (key: string) => number,
 *   allowForEdge?: (key: string) => number,
 *   segments: number,
 *   lengthwise: number[],
 *   pushVert: (x: number, y: number, z: number, host: number[][]) => number,
 *   getVert: (i: number) => number[],
 *   getHost?: (i: number) => number[][]|undefined,
 * }} opts
 *   `host` lists the skeleton vertices a new vertex moves with on the inner
 *   shell, as [vertex, weight], optionally followed by the xyz place of
 *   that vertex's own point on the rounding relative to the vertex.
 * @returns {{
 *   faceRings: Map<number, number[]>,
 *   quads: number[][],
 *   tris: number[][],
 *   radiusMin: number,
 *   radiusMax: number,
 *   roundedBy: { rounding: Set<number>, smooth: Set<number> },
 * }}
 *   `roundedBy`: the skeleton vertices along the strips whose radius
 *   Rounding set, and along those whose radius Smooth set. An edge takes
 *   the larger of the two, so along the second kind Rounding is not what
 *   was built, and turning it down changes nothing.
 */
export function buildEdgeRounding(skeleton, frames, opts) {
  const { positions, faces } = skeleton;
  const {
    radiusForEdge,
    allowForEdge,
    smoothAllowForEdge,
    roundValleys = false,
    segments: baseSegments,
    lengthwise,
    pushVert,
    getVert,
    getHost,
  } = opts;
  const topo = buildMacroTopology(skeleton, frames);
  const {
    macroFaceId, directed, outerRing, cornerVerts, internalKeys,
  } = topo;
  const fans = vertexFans(faces, directed);

  const P = (vi) => [positions[vi * 3], positions[vi * 3 + 1], positions[vi * 3 + 2]];

  // Strip-width floor. Smooth leaves creases of a fraction of a degree
  // between sub-facets; the rolling-ball band there is w = r·tan(turn/2),
  // micrometres wide at r ≈ 1 mm. Those strips and their corner caps are
  // exactly degenerate once positions downcast to float32, and they add
  // nothing visible. Below the floor the crease stays sharp (r = 0) — the
  // same path reflex valleys take. Scale-relative so Size does not change
  // which creases qualify.
  let circumradius = 0;
  for (let i = 0; i < positions.length; i += 3) {
    circumradius = Math.max(
      circumradius,
      Math.hypot(positions[i], positions[i + 1], positions[i + 2]),
    );
  }
  const wFloor = 1e-3 * circumradius;
  // Strip end rows closer than this at a shared vertex are one vertex.
  // Well under the width floor (so rows of one column never merge) and
  // well over float32 resolution (so a merged pair is really coincident).
  const mergeTol = 1e-5 * circumradius;
  /** Closest two lengthwise samples of a stretch, as a share of its length. */
  let sampleStep = 1;
  for (let i = 0; i <= lengthwise.length; i++) {
    sampleStep = Math.min(
      sampleStep,
      (i < lengthwise.length ? lengthwise[i] : 1) - (i > 0 ? lengthwise[i - 1] : 0),
    );
  }

  const macroAngleAt = (m, v) => {
    const ring = outerRing[m];
    if (!ring || ring.length < 3) return Math.PI / 2;
    const i = ring.indexOf(v);
    if (i < 0) return Math.PI / 2;
    const prev = P(ring[(i - 1 + ring.length) % ring.length]);
    const next = P(ring[(i + 1) % ring.length]);
    const p = P(v);
    const a = norm(sub(prev, p));
    const b = norm(sub(next, p));
    return Math.acos(Math.max(-1, Math.min(1, dot(a, b))));
  };

  const edges = [];
  for (const me of topo.edges) {
    const u = me.verts[0], v = me.verts[me.verts.length - 1];
    const U = P(u), V = P(v);
    const d = norm(sub(V, U));
    const t0 = norm(cross(frames[me.fa].normal, d));
    const t1 = norm(cross(frames[me.fb].normal, mul(d, -1)));
    const flat = dot(frames[me.fa].normal, frames[me.fb].normal) > 1 - 1e-9;
    // Outward-normal test: the other face's centroid sits outside this
    // plane iff the dihedral is reflex (a spike valley). The rolling-ball
    // centre formula puts c on the wrong side of those folds — skip them
    // and only round ridges (convex edges and pyramid apexes).
    const reflex = dot(
      frames[me.fa].normal,
      sub(frames[me.fb].origin, frames[me.fa].origin),
    ) > 1e-9;
    const cosw = Math.max(-1, Math.min(1, dot(t0, t1)));
    const sinw = Math.sqrt(Math.max(1 - cosw * cosw, 0));
    const cotHalf = sinw > 1e-9 ? (1 + cosw) / sinw : 1;
    let rRound = 0;
    if (!flat && !reflex) {
      let rReq = Math.min(...me.keys.map((k) => radiusForEdge(k)));
      let budget = Math.min(...me.keys.map((k) => allowForEdge?.(k) ?? rReq));
      if (!(rReq > 0) || !Number.isFinite(rReq)) rReq = 0;
      if (!(budget > 0) || !Number.isFinite(budget)) budget = 0;
      if (rReq * cotHalf > budget) rReq = budget / cotHalf;
      if (!(rReq > 0) || !Number.isFinite(rReq) || rReq * cotHalf < wFloor) {
        rReq = 0;
      }
      rRound = rReq;
    }
    let rSmooth = 0;
    if (!flat && (!reflex || roundValleys) && smoothAllowForEdge) {
      let wSmooth = Math.min(...me.keys.map((k) => smoothAllowForEdge(k)));
      if (!(wSmooth >= wFloor) || !Number.isFinite(wSmooth)) wSmooth = 0;
      rSmooth = cotHalf > 1e-9 ? wSmooth / cotHalf : wSmooth;
    }
    const r = Math.max(rRound, rSmooth);
    const w = r * cotHalf;
    const len = Math.hypot(...sub(V, U));
    if (!(len > 1e-12) || !Number.isFinite(len)) continue;
    edges.push({
      verts: me.verts,
      keys: me.keys,
      fa: me.fa,
      fb: me.fb,
      ma: me.ma,
      mb: me.mb,
      u, v, U, V, d, t0, t1, r, rRound, w, cosw, sinw, cotHalf, len, reflex,
      cap: trimCaps(me.verts, P),
      bySmooth: rSmooth >= rRound,
    });
  }

  const edgeByTopo = new Map();
  for (let i = 0; i < edges.length; i++) {
    for (const k of edges[i].keys) edgeByTopo.set(k, i);
  }

  const otherEdgeAtMacro = (m, v, self) => {
    const list = topo.vertEdges.get(v) || [];
    for (const ti of list) {
      const k0 = topo.edges[ti].keys[0];
      const ei = edgeByTopo.get(k0);
      if (ei == null || edges[ei] === self) continue;
      const e = edges[ei];
      if (e.ma === m || e.mb === m) return e;
    }
    return null;
  };

  // Corner trim: how far along e the strip stops so the two strips of
  // macro m meet at the inset corner. It depends on e and its neighbour,
  // so on a short edge (a jittered corner splits into a cluster of them)
  // two wide strips can demand more than the edge holds, and at a needle
  // corner of a subdivided face more than the stretch to the edge's first
  // subdivision vertex (`trimCaps`). The inset corner and the strip end
  // must agree, so instead of clipping the trim, both strips narrow until
  // it fits; one that still cannot goes sharp.
  const trimAt = (e, vert, m) => {
    const gamma = macroAngleAt(m, vert);
    const wOther = otherEdgeAtMacro(m, vert, e)?.w ?? e.w;
    return Math.max(
      (e.w * Math.cos(gamma) + wOther) / Math.max(Math.sin(gamma), 1e-6),
      0,
    );
  };
  const setWidth = (e, w) => {
    e.w = w;
    e.r = e.w < wFloor ? 0 : e.cotHalf > 1e-9 ? e.w / e.cotHalf : e.w;
    if (e.r === 0) e.w = 0;
    if (e.rRound > e.r) e.rRound = e.r;
  };

  if (!skeleton.macroFaceId) shareRunWidths(edges, topo, cornerVerts, edgeByTopo, setWidth);
  /** Scale a strip's width, and with it the rest of its straight run. */
  const narrow = (e, k) => {
    for (const x of e.run ?? [e]) setWidth(x, x.w * k);
  };
  for (let pass = 0; pass < 12; pass++) {
    let changed = false;
    for (const e of edges) {
      for (const vert of [e.u, e.v]) {
        if (!cornerVerts.has(vert)) continue;
        for (const m of [e.ma, e.mb]) {
          const l = trimAt(e, vert, m);
          const cap = vert === e.u ? e.cap.start : e.cap.end;
          if (!(l > cap)) continue;
          const other = otherEdgeAtMacro(m, vert, e);
          const k = pass < 11 ? (0.999 * cap) / l : 0;
          if (e.w > 0) narrow(e, k);
          if (other && other.w > 0) narrow(other, k);
          changed = true;
        }
      }
    }
    if (!changed) break;
  }

  for (const e of edges) {
    e.trim = {};
    for (const vert of [e.u, e.v]) {
      if (!cornerVerts.has(vert)) {
        e.trim[vert] = { lMax: 0, perFace: {} };
        continue;
      }
      let lMax = 0;
      const perFace = {};
      const cap = vert === e.u ? e.cap.start : e.cap.end;
      for (const m of [e.ma, e.mb]) {
        perFace[m] = Math.min(trimAt(e, vert, m), cap);
        lMax = Math.max(lMax, perFace[m]);
      }
      e.trim[vert] = { lMax, perFace };
    }
  }

  let maxArcMm = 0;
  for (const e of edges) {
    if (!(e.r > 0)) continue;
    const turn = Math.acos(Math.max(-1, Math.min(1, -e.cosw)));
    maxArcMm = Math.max(maxArcMm, e.r * turn);
  }
  const J = Math.min(
    12,
    Math.max(baseSegments, Math.round((maxArcMm * baseSegments) / 2.4)),
  );

  for (const e of edges) {
    const lu = e.trim[e.u].lMax, lv = e.trim[e.v].lMax;
    const U2 = add(e.U, mul(e.d, lu));
    const V2 = add(e.V, mul(e.d, -lv));
    const span = sub(V2, U2);
    const t0edge = e.len > 0 ? lu / e.len : 0;
    const t1edge = e.len > 0 ? 1 - lv / e.len : 1;
    const denom = (t1edge - t0edge) || 1;
    // Columns. The edge's own vertices come first: its two ends, and the
    // subdivision vertices between them that the end trims leave on the
    // strip. Each stretch between two of them is one side of a face on
    // either side of the edge, and takes the lengthwise samples to itself,
    // as an internal seam does and as every edge does without rounding.
    // Spread once over the whole edge, they leave a subdivided face's side
    // one to four points (the middle sides of a 4:1 split a single one),
    // and the face's opening, sampled on the rays to those points, is then
    // built as a chord across its own outline.
    const stops = [{ frac: 0, vert: e.u }];
    for (let i = 1; i < e.verts.length - 1; i++) {
      const vi = e.verts[i];
      const t = dot(sub(P(vi), e.U), e.d) / e.len;
      const frac = (t - t0edge) / denom;
      if (frac > 1e-9 && frac < 1 - 1e-9) stops.push({ frac, vert: vi });
    }
    stops.push({ frac: 1, vert: e.v });
    stops.sort((a, b) => a.frac - b.frac);
    const spanLen = Math.hypot(span[0], span[1], span[2]);
    const merged = [];
    for (const c of stops) {
      const last = merged[merged.length - 1];
      if (last && Math.abs(last.frac - c.frac) < 1e-9) {
        last.vert = c.vert;
        continue;
      }
      // A stretch too short to hold its samples apart (the trim can end
      // just short of a subdivision vertex) keeps its two ends only.
      if (last && (stops.length === 2 || (c.frac - last.frac) * spanLen * sampleStep >= mergeTol)) {
        const from = last.frac, width = c.frac - last.frac;
        for (const fr of lengthwise) merged.push({ frac: from + width * fr, vert: -1 });
      }
      merged.push({ frac: c.frac, vert: c.vert });
    }
    // Inner-shell displacement weights per column, piecewise linear along
    // the edge's own vertices. The end columns move exactly with their
    // corner, as the corner cap does, so cap and strip stay stitched
    // however small the cap is; a column at a subdivision vertex moves with
    // that vertex, as the faces' inner rims beside it do (blending only the
    // two end corners there folds the inner strip into its neighbours on a
    // thick Even wall).
    // Each weight carries where that vertex's own column sits relative to
    // the vertex (the end trim along the edge plus the row's offset), so
    // the shell can draw the inner copy of the strip in towards a corner
    // whose inner faces are too small for it (the inner-fit pass in shell.js).
    // A vertex inside the strip's chain is taken as standing on the strip's
    // line, where its column is. Smooth can leave one a fraction of a
    // micron off it, within what still chains as one straight run; the
    // inner strip stays straight there.
    const anchors = merged.filter((c) => c.vert >= 0);
    const lastAnchor = anchors[anchors.length - 1];
    const hostAt = (frac, off) => {
      let i = 0;
      while (i < anchors.length - 2 && anchors[i + 1].frac <= frac) i++;
      const a = anchors[i], b = anchors[i + 1];
      const t = (frac - a.frac) / (b.frac - a.frac);
      const entry = (c, wgt) => {
        const along = c === anchors[0] ? lu : c === lastAnchor ? -lv : 0;
        return [
          c.vert, wgt,
          e.d[0] * along + off[0], e.d[1] * along + off[1], e.d[2] * along + off[2],
        ];
      };
      return [entry(a, 1 - t), entry(b, t)];
    };

    const grid = [];
    if (e.r === 0) {
      const row = [];
      for (const c of merged) {
        const p = add(U2, mul(span, c.frac));
        row.push(pushVert(p[0], p[1], p[2], hostAt(c.frac, [0, 0, 0])));
      }
      for (let j = 0; j <= J; j++) grid.push(row);
    } else {
      const offs = [];
      if (e.sinw > 1e-6 && e.r > 1e-12) {
        const cRel = mul(add(e.t0, e.t1), e.r / e.sinw);
        const u0 = mul(sub(mul(e.t0, e.w), cRel), 1 / e.r);
        const u1 = mul(sub(mul(e.t1, e.w), cRel), 1 / e.r);
        const A = Math.acos(Math.min(1, Math.max(-1, dot(u0, u1))));
        const sinA = Math.max(Math.sin(A), 1e-9);
        for (let j = 0; j <= J; j++) {
          const phi = (A * j) / J;
          const ua = Math.sin(A - phi) / sinA, ub = Math.sin(phi) / sinA;
          const u = add(mul(u0, ua), mul(u1, ub));
          offs.push(add(cRel, mul(u, e.r)));
        }
      } else {
        for (let j = 0; j <= J; j++) {
          const th = (Math.PI / 2) * (j / J);
          offs.push(add(
            mul(e.t0, e.w * (1 - Math.sin(th))),
            mul(e.t1, e.w * (1 - Math.cos(th))),
          ));
        }
      }
      for (let j = 0; j <= J; j++) {
        const off = offs[j];
        const row = [];
        for (const c of merged) {
          const p = add(add(U2, mul(span, c.frac)), off);
          if (!Number.isFinite(p[0]) || !Number.isFinite(p[1]) || !Number.isFinite(p[2])) {
            throw new Error("rounding strip produced a non-finite vertex");
          }
          row.push(pushVert(p[0], p[1], p[2], hostAt(c.frac, off)));
        }
        grid.push(row);
      }
    }
    e.grid = grid;
    e.cols = merged.length;
    e.colAt = new Map();
    for (let i = 0; i < merged.length; i++) {
      if (merged[i].vert >= 0) e.colAt.set(merged[i].vert, i);
    }
  }

  const vertOnEdge = new Map();
  for (let ei = 0; ei < edges.length; ei++) {
    for (const v of edges[ei].verts) vertOnEdge.set(v, ei);
  }

  for (const [v, eids] of topo.vertEdges) {
    const cands = [];
    for (const ti of eids) {
      const k0 = topo.edges[ti].keys[0];
      const ei = edgeByTopo.get(k0);
      if (ei == null) continue;
      const e = edges[ei];
      const col = e.u === v ? 0 : e.cols - 1;
      for (let j = 0; j <= J; j++) {
        const row = e.grid[j];
        const p = getVert(row[col]);
        const hit = cands.find(
          (c) => Math.hypot(c.p[0] - p[0], c.p[1] - p[1], c.p[2] - p[2]) < mergeTol,
        );
        if (hit) row[col] = hit.idx;
        else cands.push({ idx: row[col], p });
      }
    }
  }

  /** End column (row 0..J) of an edge record at vertex v. */
  const columnAt = (e, v) => {
    const col = e.u === v ? 0 : e.cols - 1;
    return e.grid.map((row) => row[col]);
  };
  const distIdx = (i, k) => {
    const p = getVert(i), q = getVert(k);
    return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
  };

  // Knees: a parent edge Smooth bent at a subdivision vertex is two macro
  // edges meeting at a vertex that touches only two macros — no corner,
  // no trim, no cap — and their end columns differ by the bend. Mitre by
  // averaging the two columns into one shared column: symmetric, no
  // sliver quads, and the strips kink by half the bend offset (tens of
  // microns) instead of leaving a gap.
  for (const [v, eids] of topo.vertEdges) {
    if (cornerVerts.has(v) || eids.length !== 2) continue;
    const recs = eids
      .map((ti) => edges[edgeByTopo.get(topo.edges[ti].keys[0])])
      .filter(Boolean);
    if (recs.length !== 2) continue;
    if (!(recs[0].r > 0) || !(recs[1].r > 0)) continue;
    const [eA, eB] = recs;
    const a = columnAt(eA, v);
    const b = columnAt(eB, v);
    const colB = eB.u === v ? 0 : eB.cols - 1;
    const reversed =
      distIdx(a[0], b[0]) + distIdx(a[J], b[J]) >
      distIdx(a[0], b[J]) + distIdx(a[J], b[0]);
    for (let j = 0; j <= J; j++) {
      const jb = reversed ? J - j : j;
      if (a[j] === b[jb]) continue;
      const pa = getVert(a[j]), pb = getVert(b[jb]);
      pa[0] = (pa[0] + pb[0]) / 2;
      pa[1] = (pa[1] + pb[1]) / 2;
      pa[2] = (pa[2] + pb[2]) / 2;
      eB.grid[jb][colB] = a[j];
      // The shared point has moved, and with it its place relative to the
      // knee vertex, which the inner-fit pass scales (see `hostAt`).
      const pv = P(v);
      for (const h of getHost?.(a[j]) ?? []) {
        if (h[0] !== v || h.length < 5) continue;
        h[2] = pa[0] - pv[0]; h[3] = pa[1] - pv[1]; h[4] = pa[2] - pv[2];
      }
    }
  }

  const cornerIdx = new Map();
  const stripEnd = (e, v, m) => {
    const col = e.u === v ? 0 : e.cols - 1;
    const row = e.ma === m ? e.grid[0] : e.grid[J];
    return { row, col, idx: row[col] };
  };
  const near = (i, p) => {
    const q = getVert(i);
    return Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]) < mergeTol;
  };
  /** p strictly between a and b, within mergeTol of the line through them. */
  const onSegment = (a, b, p) => {
    const ab = sub(b, a), ap = sub(p, a);
    const l2 = dot(ab, ab);
    if (!(l2 > 0)) return false;
    const t = dot(ap, ab) / l2;
    if (t <= 0 || t >= 1) return false;
    const off = sub(ap, mul(ab, t));
    return Math.hypot(off[0], off[1], off[2]) < mergeTol;
  };
  for (const v of cornerVerts) {
    const eids = topo.vertEdges.get(v) || [];
    const macros = new Set();
    for (const ti of eids) {
      const k0 = topo.edges[ti].keys[0];
      const ei = edgeByTopo.get(k0);
      if (ei == null) continue;
      macros.add(edges[ei].ma);
      macros.add(edges[ei].mb);
    }
    for (const m of macros) {
      let eA = null;
      for (const ti of eids) {
        const k0 = topo.edges[ti].keys[0];
        const ei = edgeByTopo.get(k0);
        if (ei == null) continue;
        const e = edges[ei];
        if (e.ma === m || e.mb === m) {
          eA = e;
          break;
        }
      }
      if (!eA) continue;
      const along = eA.u === v ? eA.d : mul(eA.d, -1);
      const tf = eA.ma === m ? eA.t0 : eA.t1;
      const lf = eA.trim[v].perFace[m] ?? eA.trim[v].lMax;
      const pos = add(add(P(v), mul(along, lf)), mul(tf, eA.w));
      const endA = stripEnd(eA, v, m);
      const eB = otherEdgeAtMacro(m, v, eA);
      const endB = eB ? stripEnd(eB, v, m) : null;
      let idx;
      if (near(endA.idx, pos)) {
        idx = endA.idx;
        if (endB && endB.idx !== idx && near(endB.idx, pos)) endB.row[endB.col] = idx;
      } else if (endB && near(endB.idx, pos)) {
        idx = endB.idx;
      } else if (endB && onSegment(getVert(endA.idx), getVert(endB.idx), pos)) {
        // The macro boundary runs straight through v (two collinear
        // strips; the split is on the other side): the inset corner lies
        // on the tangency line between the two strip ends, where a point
        // of its own only mints zero-area caps. Reuse one end — the knee
        // ribbon fills the straight gap between the strips.
        idx = endA.idx;
      } else {
        // Two macros whose spokes at v are all sharp (r = 0) both keep the
        // raw vertex, and so does the end of any sharp strip at v that is
        // untrimmed; share one index so the cap loop sees a pinch, not
        // two coincident points it could not stitch.
        for (const m2 of macros) {
          const i2 = cornerIdx.get(m2 * 0x100000 + v);
          if (i2 !== undefined && near(i2, pos)) {
            idx = i2;
            break;
          }
        }
        for (const ti of eids) {
          if (idx !== undefined) break;
          const ei = edgeByTopo.get(topo.edges[ti].keys[0]);
          if (ei == null) continue;
          for (const i2 of columnAt(edges[ei], v)) {
            if (near(i2, pos)) {
              idx = i2;
              break;
            }
          }
        }
        if (idx === undefined) idx = pushVert(pos[0], pos[1], pos[2], [[v, 1]]);
      }
      cornerIdx.set(m * 0x100000 + v, idx);
    }
  }

  const stripPoint = (v, m) => {
    const ei = vertOnEdge.get(v);
    if (ei == null) return null;
    const e = edges[ei];
    const col = e.colAt.get(v);
    if (col == null) return null;
    const row = e.ma === m ? e.grid[0] : e.grid[J];
    return row[col];
  };

  const represent = (v, f) => {
    const m = macroFaceId[f];
    if (cornerVerts.has(v)) {
      const idx = cornerIdx.get(m * 0x100000 + v);
      if (idx !== undefined) return idx;
    }
    const sp = stripPoint(v, m);
    if (sp != null) return sp;
    return v;
  };

  const appendSlice = (out, e, m, a, b) => {
    const row = e.ma === m ? e.grid[0] : e.grid[J];
    const ca = e.colAt.get(a);
    const cb = e.colAt.get(b);
    if (ca == null || cb == null) return;
    const cIdx = cornerVerts.has(a) ? cornerIdx.get(m * 0x100000 + a) : undefined;
    const first = row[ca];
    if (cIdx !== undefined && cIdx !== first) out.push(cIdx);
    if (ca <= cb) {
      for (let t = ca; t <= cb; t++) out.push(row[t]);
    } else {
      for (let t = ca; t >= cb; t--) out.push(row[t]);
    }
    const cNext = cornerVerts.has(b) ? cornerIdx.get(m * 0x100000 + b) : undefined;
    if (cNext !== undefined && out[out.length - 1] === cNext) out.pop();
  };

  // Internal seams (coplanar subdivision refinement) carry no strip, but
  // the face ring still needs the edgeDiv samples along them: the opening
  // outline is radially sampled on the ring's rays, so a two-point seam
  // would flatten a fillet arc into a chord (and a subdiv-2 face with
  // three seams into a bare triangle). Both faces share one seam, so the
  // interior points are minted once per key and walked in either
  // direction — no cracks, no T-junctions.
  const seamExtra = new Map();
  const seamInterior = (key, a, b, f) => {
    let idx = seamExtra.get(key);
    if (idx) return a < b ? idx : [...idx].reverse();
    // Interpolate between the two representatives, not the raw skeleton
    // verts: both lie in the face plane, so the seam stays straight and
    // meets the strip/corner points exactly.
    const lo = a < b ? a : b, hi = a < b ? b : a;
    const A = getVert(represent(lo, f)), B = getVert(represent(hi, f));
    const relA = sub(A, P(lo)), relB = sub(B, P(hi));
    idx = [];
    for (const t of lengthwise) {
      idx.push(pushVert(
        A[0] + (B[0] - A[0]) * t,
        A[1] + (B[1] - A[1]) * t,
        A[2] + (B[2] - A[2]) * t,
        [[lo, 1 - t, ...relA], [hi, t, ...relB]],
      ));
    }
    seamExtra.set(key, idx);
    return a < b ? idx : [...idx].reverse();
  };

  const faceRings = new Map();
  for (let f = 0; f < faces.length; f++) {
    const ring = faces[f];
    const m = macroFaceId[f];
    const out = [];
    for (let k = 0; k < ring.length; k++) {
      const a = ring[k], b = ring[(k + 1) % ring.length];
      const key = edgeKey(a, b);
      const rec = internalKeys.has(key) ? null : edges[edgeByTopo.get(key)];
      if (!rec) {
        out.push(represent(a, f));
        out.push(...seamInterior(key, a, b, f));
        out.push(represent(b, f));
        continue;
      }
      appendSlice(out, rec, m, a, b);
    }
    const clean = [];
    for (const i of out) {
      if (i == null || !Number.isFinite(i)) continue;
      if (clean.length === 0 || clean[clean.length - 1] !== i) clean.push(i);
    }
    if (clean.length > 1 && clean[0] === clean[clean.length - 1]) clean.pop();
    // A spur out to a sharp strip end and straight back (a few microns,
    // where Jitter leaves faces almost coplanar) pairs its two edges with
    // each other; left in, the rim lips on its two rays cross.
    cancelRetraced(clean);
    if (clean.length < 3) {
      throw new Error(`rounding face ring ${f} has ${clean.length} vertices`);
    }
    faceRings.set(f, clean);
  }

  const quads = [];
  const tris = [];

  const outward = (i0, i1, i2) => {
    const [ax, ay, az] = getVert(i0);
    const [bx, by, bz] = getVert(i1);
    const [cx, cy, cz] = getVert(i2);
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    return nx * (ax + bx + cx) + ny * (ay + by + cy) + nz * (az + bz + cz) > 0;
  };

  /**
   * Clearly facing the origin. A flat fill across a spike valley can tip
   * a few degrees past edge-on (cos ≈ −0.05) and still lie clear of
   * everything; a reflex ear turned back across a face points about 35°
   * from straight in (cos ≈ −0.8).
   */
  const facesInward = (i0, i1, i2) => {
    const a = getVert(i0), b = getVert(i1), c = getVert(i2);
    const n = cross(sub(b, a), sub(c, a));
    const g = add(add(a, b), c);
    return dot(n, g) < -0.5 * Math.hypot(...n) * Math.hypot(...g);
  };

  /**
   * Whether a strip's quads, as its grid lists them, must be reversed. The
   * faces beside it say: the ring of `fa` runs along row 0 and that of `fb`
   * along row J, and the quads must run the other way. The first quad's
   * normal says the same on an ordinary strip, but Smooth can leave a run a
   * few microns long whose end column a knee mitre or an end-row merge has
   * moved past its first sample; that quad is turned over, and the whole
   * strip came out running with its faces. The normal decides only where
   * neither ring holds two neighbouring points of the strip.
   */
  const stripFlips = (e) => {
    let vote = 0;
    const tally = (ring, row, sign) => {
      if (!ring) return;
      const at = new Map();
      ring.forEach((v, i) => at.set(v, i));
      const n = ring.length;
      for (let t = 0; t + 1 < row.length; t++) {
        const a = at.get(row[t]), b = at.get(row[t + 1]);
        if (a === undefined || b === undefined || row[t] === row[t + 1]) continue;
        if ((a + 1) % n === b) vote += sign;
        else if ((b + 1) % n === a) vote -= sign;
      }
    };
    // Unflipped, a quad runs row 0 from column t to t + 1, and row J back.
    tally(faceRings.get(e.fa), e.grid[0], 1);
    tally(faceRings.get(e.fb), e.grid[J], -1);
    return vote !== 0 ? vote > 0 : !outward(e.grid[0][0], e.grid[0][1], e.grid[1][1]);
  };

  let radiusMin = Infinity;
  let radiusMax = 0;
  for (const e of edges) {
    if (e.rRound > 0) {
      radiusMin = Math.min(radiusMin, e.rRound);
      radiusMax = Math.max(radiusMax, e.rRound);
    }
    if (e.r === 0) continue;
    if (e.cols < 2) continue;
    const flip = stripFlips(e);
    for (let j = 0; j < J; j++) {
      for (let t = 0; t < e.cols - 1; t++) {
        let q = [e.grid[j][t], e.grid[j][t + 1], e.grid[j + 1][t + 1], e.grid[j + 1][t]];
        if (flip) q = [q[3], q[2], q[1], q[0]];
        q.push(e.fa);
        quads.push(q);
      }
    }
  }

  /**
   * Triangulate an outward-ordered loop from its 2D projection. earcut
   * drops collinear points and can skip part of a self-crossing
   * projection, and either would leave a hole in the cap. Its result is
   * kept only when it closes the loop exactly — every loop edge once in
   * loop order, every diagonal once each way — and every triangle faces
   * away from the origin, as all of a star-shaped surface does: on a
   * strongly bent loop the best-fit projection can turn a reflex corner
   * into an ear whose triangle lies back across a neighbouring face.
   * @returns {boolean} whether triangles were emitted
   */
  const tryEarcut = (ordered, pts2d, fid) => {
    const n = ordered.length;
    let local = null;
    try {
      local = earClip(pts2d, [...ordered.keys()]);
    } catch {
      local = null;
    }
    if (local && local.length === 3 * (n - 2)) {
      const used = new Map();
      for (let i = 0; i < local.length; i += 3) {
        for (let s = 0; s < 3; s++) {
          const key = local[i + s] * 0x100000 + local[i + (s + 1) % 3];
          used.set(key, (used.get(key) ?? 0) + 1);
        }
      }
      let closed = true;
      for (const [key, count] of used) {
        const a = Math.floor(key / 0x100000), b = key % 0x100000;
        const boundary = b === (a + 1) % n;
        const back = used.get(b * 0x100000 + a) ?? 0;
        if (count !== 1 || (boundary ? back !== 0 : back !== 1)) { closed = false; break; }
      }
      for (let i = 0; closed && i < n; i++) {
        if (!used.has(i * 0x100000 + (i + 1) % n)) closed = false;
      }
      for (let i = 0; closed && i < local.length; i += 3) {
        const a = ordered[local[i]], b = ordered[local[i + 1]], c = ordered[local[i + 2]];
        if (facesInward(a, b, c)) closed = false;
      }
      if (closed) {
        for (let i = 0; i < local.length; i += 3) {
          capEmitTri(ordered[local[i]], ordered[local[i + 1]], ordered[local[i + 2]], fid, tris);
        }
        return true;
      }
    }
    return false;
  };

  /** Fan an outward-ordered loop from a new vertex at its centroid. */
  const centroidFan = (ordered, fid) => {
    const n = ordered.length;
    let cx = 0, cy = 0, cz = 0;
    for (const i of ordered) {
      const p = getVert(i);
      cx += p[0]; cy += p[1]; cz += p[2];
    }
    const c = pushVert(cx / n, cy / n, cz / n, [[capHost, 1]]);
    for (let i = 0; i < n; i++) capEmitTri(c, ordered[i], ordered[(i + 1) % n], fid, tris);
  };

  /**
   * Flat-fill one simple loop (no repeated index) with outward winding
   * in its best-fit plane. Used for the lobes of a pinched corner.
   * Outward is the way the face rings and strips beside it say, where it
   * shares an edge with them: a lobe can stand edge-on to the origin (the
   * end of a rounded strip butting into a sharp corner, its plane square
   * to the strip), and its normal then says nothing.
   */
  const capLobe = (lobe, fid) => {
    let nx = 0, ny = 0, nz = 0, sx = 0, sy = 0, sz = 0;
    for (let i = 0; i < lobe.length; i++) {
      const a = getVert(lobe[i]);
      const b = getVert(lobe[(i + 1) % lobe.length]);
      nx += (a[1] - b[1]) * (a[2] + b[2]);
      ny += (a[2] - b[2]) * (a[0] + b[0]);
      nz += (a[0] - b[0]) * (a[1] + b[1]);
      sx += a[0]; sy += a[1]; sz += a[2];
    }
    if (!(Math.hypot(nx, ny, nz) > 0)) return;
    const shared = windingBeside(lobe);
    const keep = shared !== 0 ? shared > 0 : nx * sx + ny * sy + nz * sz > 0;
    const ordered = keep ? lobe : [...lobe].reverse();
    const nrm = norm(keep ? [nx, ny, nz] : [-nx, -ny, -nz]);
    const axis = Math.abs(nrm[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const e1 = norm(cross(nrm, axis));
    const e2 = cross(nrm, e1);
    const c0 = mul([sx, sy, sz], 1 / lobe.length);
    const pts2d = new Float64Array(ordered.length * 2);
    for (let i = 0; i < ordered.length; i++) {
      const d = sub(getVert(ordered[i]), c0);
      pts2d[i * 2] = dot(d, e1);
      pts2d[i * 2 + 1] = dot(d, e2);
    }
    if (!tryEarcut(ordered, pts2d, fid)) centroidFan(ordered, fid);
  };

  /**
   * Cap a loop that visits some vertex more than once: split at the
   * first repeated vertex into lobes, and cap each lobe (recursively —
   * a lobe may pinch again) once it is a simple loop of ≥ 3 vertices.
   */
  const capPinched = (loop, fid) => {
    cancelRetraced(loop);
    if (loop.length < 3) return;
    const seen = new Set();
    let pinch = -1;
    for (const i of loop) {
      if (seen.has(i)) { pinch = i; break; }
      seen.add(i);
    }
    if (pinch < 0) {
      capLobe(loop, fid);
      return;
    }
    const start = loop.indexOf(pinch);
    const rot = [...loop.slice(start), ...loop.slice(0, start)];
    let lobe = [];
    for (let i = 1; i <= rot.length; i++) {
      const idx = rot[i % rot.length];
      if (idx === pinch) {
        if (lobe.length >= 2) capPinched([pinch, ...lobe], fid);
        lobe = [];
      } else {
        lobe.push(idx);
      }
    }
  };

  /**
   * Directed edges between two of the shell's vertices are keyed
   * a·2²⁶ + b: dense meshes pass 2²⁰ vertices, where a·2²⁰ + b would give
   * two edges one key.
   */
  const SIDE_KEY = 2 ** 26;

  /** Directed boundary edges of the strip quads (a→b→c→d→a). */
  const stripDirected = new Set();
  for (const [a, b, c, d] of quads) {
    stripDirected.add(a * SIDE_KEY + b);
    stripDirected.add(b * SIDE_KEY + c);
    stripDirected.add(c * SIDE_KEY + d);
    stripDirected.add(d * SIDE_KEY + a);
  }

  /**
   * Directed edges of the face rings and the strips, which the corner caps
   * close against and must run the other way. Made on first use.
   */
  let besideCaps = null;
  /**
   * How a cap loop shares edges with the surface beside it: 1 when it runs
   * against it as given, −1 when it runs with it (it must be reversed), 0
   * when it shares no edge.
   */
  const windingBeside = (loop) => {
    if (!besideCaps) {
      besideCaps = new Set();
      for (const ring of faceRings.values()) {
        for (let k = 0; k < ring.length; k++) besideCaps.add(ring[k] * SIDE_KEY + ring[(k + 1) % ring.length]);
      }
      for (const q of quads) {
        for (let k = 0; k < 4; k++) besideCaps.add(q[k] * SIDE_KEY + q[(k + 1) % 4]);
      }
    }
    let vote = 0;
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i], b = loop[(i + 1) % loop.length];
      if (besideCaps.has(a * SIDE_KEY + b)) vote--;
      else if (besideCaps.has(b * SIDE_KEY + a)) vote++;
    }
    return Math.sign(vote);
  };

  /**
   * Mitre between two strips meeting end-on at a vertex: pair their end
   * columns row by row (nearest ends together) and fill the gap with
   * quads. Winding comes from topology, not geometry — a sliver's normal
   * is ill-conditioned, but the strip's own quads already traverse the
   * column one way and the ribbon must run the other. Rows the merge
   * step unified fall out as degenerate quads.
   */
  const emitRibbon = (a, bIn, fid) => {
    let b = bIn;
    const dist = distIdx;
    if (dist(a[0], b[0]) + dist(a[J], b[J]) > dist(a[0], b[J]) + dist(a[J], b[0])) {
      b = [...b].reverse();
    }
    let flip = null;
    for (let j = 0; j < J && flip === null; j++) {
      if (a[j] === a[j + 1]) continue;
      if (stripDirected.has(a[j] * SIDE_KEY + a[j + 1])) flip = true;
      else if (stripDirected.has(a[j + 1] * SIDE_KEY + a[j])) flip = false;
    }
    // Column a may be a single point (sharp strip): orient from b, whose
    // rows the ribbon traverses the opposite way.
    for (let j = 0; j < J && flip === null; j++) {
      if (b[j] === b[j + 1]) continue;
      if (stripDirected.has(b[j] * SIDE_KEY + b[j + 1])) flip = false;
      else if (stripDirected.has(b[j + 1] * SIDE_KEY + b[j])) flip = true;
    }
    if (flip === null) flip = false;
    for (let j = 0; j < J; j++) {
      const q = [a[j], a[j + 1], b[j + 1], b[j]];
      if (new Set(q).size < 3) continue;
      const o = flip ? [q[3], q[2], q[1], q[0]] : q;
      capEmitTri(o[0], o[1], o[2], fid, tris);
      capEmitTri(o[0], o[2], o[3], fid, tris);
    }
  };

  // Mixed knees (one strip rounded, the other floored to sharp): the
  // sharp column is a single point, so fan the rounded column onto it.
  for (const [v, eids] of topo.vertEdges) {
    if (cornerVerts.has(v) || eids.length !== 2) continue;
    const recs = eids
      .map((ti) => edges[edgeByTopo.get(topo.edges[ti].keys[0])])
      .filter(Boolean);
    if (recs.length !== 2) continue;
    if ((recs[0].r > 0) === (recs[1].r > 0)) continue;
    emitRibbon(columnAt(recs[0], v), columnAt(recs[1], v), recs[0].fa);
  }

  let capHost = -1;
  for (const v of cornerVerts) {
    const fan = fans.get(v);
    if (!fan) continue;
    capHost = v;
    const spokes = [];
    for (let i = 0; i < fan.edges.length; i++) {
      const other = fan.edges[i][1];
      const key = edgeKey(v, other);
      if (internalKeys.has(key)) continue;
      const ei = edgeByTopo.get(key);
      if (ei == null) continue;
      const f = fan.faces[i];
      spokes.push({ other, ei, f, m: macroFaceId[f] });
    }
    const k = spokes.length;
    if (k < 3) continue;

    const loop = [];
    for (let i = 0; i < k; i++) {
      const e = edges[spokes[i].ei];
      const col = e.u === v ? 0 : e.cols - 1;
      const prevM = spokes[(i - 1 + k) % k].m;
      const startSide0 = e.ma === prevM;
      for (let j = 0; j <= J; j++) {
        const jj = startSide0 ? j : J - j;
        loop.push(e.grid[jj][col]);
      }
      loop.push(cornerIdx.get(spokes[i].m * 0x100000 + v));
    }
    const clean = [];
    for (const i of loop) {
      if (i == null) continue;
      if (clean.length === 0 || clean[clean.length - 1] !== i) clean.push(i);
    }
    while (clean.length > 1 && clean[0] === clean[clean.length - 1]) clean.pop();
    if (clean.length < 3) continue;

    // Retraced runs (a, b, a) are interior, not boundary: two strips
    // whose end columns merged into the same vertices leave a loop that
    // walks out and back. Cancel them before looking for anything to cap.
    cancelRetraced(clean);
    if (clean.length < 3) continue;

    // Pinched loop: when some spokes are sharp (r = 0 — a floored smooth
    // crease or a spike valley) the faces between them keep the raw
    // vertex, and the loop passes through it once per such face. The cap
    // is then several separate wedges meeting at that vertex: split there
    // and fill each lobe flat, instead of triangulating a figure-8.
    if (new Set(clean).size < clean.length) {
      capPinched(clean, spokes[0].f);
      continue;
    }

    // Knee: exactly two rounded spokes whose end columns face each other
    // — a macro edge Smooth bent at a subdivision midpoint, with any
    // sharp seams' points already merged into the column ends. The gap is
    // the mitre between the two strips: a ribbon of quads pairing the
    // columns row by row, not a cap (a cap here is a sliver hexagon).
    {
      const rounded = spokes.filter((sp) => edges[sp.ei].r > 0);
      if (rounded.length === 2) {
        const a = columnAt(edges[rounded[0].ei], v);
        const b = columnAt(edges[rounded[1].ei], v);
        const members = new Set([...a, ...b]);
        if (clean.every((i) => members.has(i))) {
          emitRibbon(a, b, edges[rounded[0].ei].fa);
          continue;
        }
      }
    }

    // Any sharp spoke (floored smooth crease, spike valley): the corner's
    // tangent sphere has radius 0, so the spherical cap below has no
    // apex to place — its centre is the raw vertex and its samples land
    // on the loop's own chords. The loop is then the small wedge between
    // rounded columns and sharp edge points: fill it flat.
    if (spokes.some((sp) => !(edges[sp.ei].r > 0))) {
      capPinched(clean, spokes[0].f);
      continue;
    }

    // Saddle / concave-valley corner (e.g. inner joints of a spiked star
    // when Smooth fillets both ridges and valleys): incident faces alternate
    // convex and reflex dihedrals, so there is no single inward sphere centre X.
    // Fill with a multi-ring harmonic saddle patch relaxed from the boundary loop.
    if (spokes.some((sp) => edges[sp.ei].reflex)) {
      const capFid = spokes[0].f;
      let nx = 0, ny = 0, nz = 0, sx = 0, sy = 0, sz = 0, perim = 0;
      for (let i = 0; i < clean.length; i++) {
        const a = getVert(clean[i]);
        const b = getVert(clean[(i + 1) % clean.length]);
        nx += (a[1] - b[1]) * (a[2] + b[2]);
        ny += (a[2] - b[2]) * (a[0] + b[0]);
        nz += (a[0] - b[0]) * (a[1] + b[1]);
        sx += a[0]; sy += a[1]; sz += a[2];
        perim += Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
      }
      const loopArea = Math.hypot(nx, ny, nz) / 2;
      if (!(loopArea > 1e-9 * perim * perim)) continue;
      const outwardLoop = nx * sx + ny * sy + nz * sz > 0;
      const ordered = outwardLoop ? clean : [...clean].reverse();
      const M = ordered.length;
      const L = Math.max(3, J);
      const c0 = mul([sx, sy, sz], 1 / M);
      const gridRings = [ordered];
      for (let l = 1; l < L; l++) {
        const t = l / L;
        const ring = ordered.map((idx) => {
          const b = getVert(idx);
          const p = add(mul(b, 1 - t), mul(c0, t));
          return pushVert(p[0], p[1], p[2], [[v, 1]]);
        });
        gridRings.push(ring);
      }
      const apex = pushVert(c0[0], c0[1], c0[2], [[v, 1]]);
      for (let iter = 0; iter < 12; iter++) {
        for (let l = 1; l < L; l++) {
          for (let i = 0; i < M; i++) {
            const pPrev = getVert(gridRings[l][(i - 1 + M) % M]);
            const pNext = getVert(gridRings[l][(i + 1) % M]);
            const pOut = getVert(gridRings[l - 1][i]);
            const pIn = l + 1 < L ? getVert(gridRings[l + 1][i]) : getVert(apex);
            const cur = getVert(gridRings[l][i]);
            cur[0] = (pPrev[0] + pNext[0] + pOut[0] + pIn[0]) / 4;
            cur[1] = (pPrev[1] + pNext[1] + pOut[1] + pIn[1]) / 4;
            cur[2] = (pPrev[2] + pNext[2] + pOut[2] + pIn[2]) / 4;
          }
        }
        let ax = 0, ay = 0, az = 0;
        for (const idx of gridRings[L - 1]) {
          const p = getVert(idx);
          ax += p[0]; ay += p[1]; az += p[2];
        }
        const ap = getVert(apex);
        ap[0] = ax / M; ap[1] = ay / M; ap[2] = az / M;
      }
      for (let l = 0; l < L - 1; l++) {
        const r0 = gridRings[l], r1 = gridRings[l + 1];
        for (let i = 0; i < M; i++) {
          const i2 = (i + 1) % M;
          capEmitTri(r0[i], r0[i2], r1[i2], capFid, tris);
          capEmitTri(r0[i], r1[i2], r1[i], capFid, tris);
        }
      }
      const rLast = gridRings[L - 1];
      for (let i = 0; i < M; i++) {
        capEmitTri(apex, rLast[i], rLast[(i + 1) % M], capFid, tris);
      }
      continue;
    }

    let rMin = Infinity;
    let rMaxSpoke = 0;
    let nAvg = [0, 0, 0];
    for (const s of spokes) {
      rMin = Math.min(rMin, edges[s.ei].r);
      rMaxSpoke = Math.max(rMaxSpoke, edges[s.ei].r);
    }
    let A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    let rhs = [0, 0, 0];
    const seen = new Set();
    const seenFaces = [];
    for (const s of spokes) {
      if (seen.has(s.m)) continue;
      seen.add(s.m);
      seenFaces.push(s.f);
      const n = frames[s.f].normal;
      nAvg = add(nAvg, n);
      const dPlane = dot(n, P(v));
      const target = dPlane - rMin;
      for (let r = 0; r < 3; r++) {
        for (let c = 0; c < 3; c++) A[r][c] += n[r] * n[c];
        rhs[r] += n[r] * target;
      }
    }
    nAvg = norm(nAvg);
    const X = solve3(A, rhs) ?? sub(P(v), mul(nAvg, rMin));
    const capFid = spokes[0].f;

    let nx = 0, ny = 0, nz = 0, sx = 0, sy = 0, sz = 0, perim = 0;
    for (let i = 0; i < clean.length; i++) {
      const a = getVert(clean[i]);
      const b = getVert(clean[(i + 1) % clean.length]);
      nx += (a[1] - b[1]) * (a[2] + b[2]);
      ny += (a[2] - b[2]) * (a[0] + b[0]);
      nz += (a[0] - b[0]) * (a[1] + b[1]);
      sx += a[0]; sy += a[1]; sz += a[2];
      perim += Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    }
    const loopArea = Math.hypot(nx, ny, nz) / 2;
    if (!(loopArea > 1e-9 * perim * perim)) continue;
    const outwardLoop = nx * sx + ny * sy + nz * sz > 0;
    const ordered = outwardLoop ? clean : [...clean].reverse();
    /** Ear-clip the loop in its best-fit plane; false if that fails. */
    const flatCap = () => {
      const nrm = outwardLoop
        ? norm([nx, ny, nz])
        : norm([-nx, -ny, -nz]);
      const axis = Math.abs(nrm[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
      const e1 = norm(cross(nrm, axis));
      const e2 = cross(nrm, e1);
      const c0 = mul([sx, sy, sz], 1 / clean.length);
      const pts2d = new Float64Array(ordered.length * 2);
      for (let i = 0; i < ordered.length; i++) {
        const d = sub(getVert(ordered[i]), c0);
        pts2d[i * 2] = dot(d, e1);
        pts2d[i * 2 + 1] = dot(d, e2);
      }
      return tryEarcut(ordered, pts2d, capFid);
    };

    // The fan below sweeps rings from the loop to an apex along directions
    // out of X, so the apex must sit inside the loop as seen from X. The
    // line from X through v does on a symmetric corner, but unequal strip
    // widths (Truncate's hexagon–triangle corners, Jitter, Dual) can put a
    // strip's arc on that line or past it; aim at the loop's mean direction
    // then, and fill flat if even that is not inside.
    let dirApex = norm(sub(P(v), X));
    const loopDirs = ordered.map((i) => norm(sub(getVert(i), X)));
    if (!windsOnceAround(loopDirs, dirApex)) {
      dirApex = norm(loopDirs.reduce(add, [0, 0, 0]));
      if (!windsOnceAround(loopDirs, dirApex)) {
        if (!flatCap()) centroidFan(ordered, capFid);
        continue;
      }
    }
    const cyls = [];
    for (const s of spokes) {
      const e = edges[s.ei];
      if (!e || !(e.r > 1e-12)) continue;
      const n1 = frames[e.fa].normal;
      const n2 = frames[e.fb].normal;
      const d12 = dot(n1, n2);
      if (!(1 + d12 > 1e-9)) continue;
      const A0 = sub(P(v), mul(add(n1, n2), e.r / (1 + d12)));
      const axis = norm(sub(P(s.other), P(v)));
      const det = 1 - d12 * d12;
      cyls.push({ A: A0, axis, r: e.r, n1, n2, d12, det, sTan: dot(sub(X, A0), axis) });
    }
    const envelope = (d) => {
      let rho = rMin;
      for (const { A: Ac, axis, r, n1, n2, d12, det, sTan } of cyls) {
        const w = sub(X, Ac);
        const wPar = dot(w, axis), dPar = dot(d, axis);
        const wp = [w[0] - axis[0] * wPar, w[1] - axis[1] * wPar, w[2] - axis[2] * wPar];
        const dp = [d[0] - axis[0] * dPar, d[1] - axis[1] * dPar, d[2] - axis[2] * dPar];
        const a = dot(dp, dp);
        if (a < 1e-14) continue;
        const b = dot(wp, dp);
        const c = dot(wp, wp) - r * r;
        const disc = b * b - a * c;
        if (disc <= 0) continue;
        const exit = (-b + Math.sqrt(disc)) / a;
        if (exit <= rho) continue;
        const p = add(X, mul(d, exit));
        if (dot(sub(p, Ac), axis) < sTan - 1e-9) continue;
        const pv = sub(p, Ac);
        const pPar = dot(pv, axis);
        const u = [pv[0] - axis[0] * pPar, pv[1] - axis[1] * pPar, pv[2] - axis[2] * pPar];
        if (det > 1e-12) {
          const u1 = dot(u, n1), u2 = dot(u, n2);
          const c1 = (u1 - d12 * u2) / det;
          const c2 = (u2 - d12 * u1) / det;
          if (c1 < -1e-9 * r || c2 < -1e-9 * r) continue;
        }
        rho = exit;
      }
      return rho;
    };
    const rApex = envelope(dirApex);
    const planes = seenFaces.map((f) => {
      const n = frames[f].normal;
      return { n, d: dot(n, P(v)) };
    });
    const clampRadial = (dir, rho) => {
      for (const { n, d } of planes) {
        const dn = dot(n, dir);
        if (dn > 1e-12) {
          const allowed = (d - dot(n, X)) / dn;
          if (allowed < rho) rho = Math.max(allowed, 0);
        }
      }
      return add(X, mul(dir, rho));
    };
    const compact = loopArea / (perim * perim);
    // An incomplete or failed ear-clip falls through to the apex fan.
    if (compact < 0.03 && flatCap()) continue;

    // On 4+-valent corners with uniform spoke radius, the incident offset
    // planes do not share a single sphere centre X, and taking the union of
    // all 4+ edge cylinders in envelope(dir) projects star ridges across the
    // cap. Smoothly blending each ray's radius from its boundary distance
    // |b − X| at t = 0 to rMin at t = 1 keeps C⁰/C¹ continuity with the
    // boundary loop and produces a clean spherical dome.
    const uniformMultiCorner =
      seenFaces.length >= 4 && rMaxSpoke - rMin <= 1e-5 * rMin;
    const apexPos = clampRadial(dirApex, uniformMultiCorner ? rMin : rApex);
    const apex = pushVert(apexPos[0], apexPos[1], apexPos[2], [[v, 1]]);

    const L = Math.max(2, J);
    let prev = ordered;
    const fanStart = tris.length;
    const interior = new Set([apex]);
    const capTri = (a, b, c) => {
      if (a === b || b === c || a === c) return;
      tris.push([a, b, c, capFid]);
    };
    const capQuad = (a, b, c, d) => {
      capTri(a, b, c);
      capTri(a, c, d);
    };
    for (let l = 1; l < L; l++) {
      const t = l / L;
      const ring = new Array(ordered.length);
      for (let i = 0; i < ordered.length; i++) {
        const b = getVert(ordered[i]);
        const bRel = sub(b, X);
        const rho0 = Math.hypot(bRel[0], bRel[1], bRel[2]) || rMin;
        const dir = norm(
          add(mul(mul(bRel, 1 / rho0), 1 - t), mul(dirApex, t)),
        );
        const rho = uniformMultiCorner
          ? (1 - t) * rho0 + t * rMin
          : envelope(dir);
        const p = clampRadial(dir, rho);
        const nearPt = (idx) => {
          const q = getVert(idx);
          return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < 1e-9;
        };
        if (nearPt(prev[i])) {
          ring[i] = prev[i];
        } else if (i > 0 && nearPt(ring[i - 1])) {
          ring[i] = ring[i - 1];
        } else if (i === ordered.length - 1 && nearPt(ring[0])) {
          ring[i] = ring[0];
        } else if (nearPt(apex)) {
          ring[i] = apex;
        } else {
          ring[i] = pushVert(p[0], p[1], p[2], [[v, 1]]);
          interior.add(ring[i]);
        }
      }
      for (let i = 0; i < ordered.length; i++) {
        const i2 = (i + 1) % ordered.length;
        capQuad(prev[i], prev[i2], ring[i2], ring[i]);
      }
      prev = ring;
    }
    for (let i = 0; i < prev.length; i++) {
      const a = prev[i], b = prev[(i + 1) % prev.length];
      capTri(apex, a, b);
    }

    // Even with the apex inside the loop, rings blended between very
    // different strip radii can fold. Every fan triangle must face away
    // from X; if one turns toward it, the loop fills flat instead. On a
    // shallow cap (its apex less than twice the width floor above the
    // loop's plane, so flat costs nothing to see) so does one that stands edge-on
    // to X: a ring there can land on a strip's end column instead of
    // inside the loop, leaving a fin flat against the strip end. In double
    // precision the two only overlap in one plane; rounded to float32 for
    // the STL, they cross.
    const rise = dot(sub(apexPos, mul([sx, sy, sz], 1 / clean.length)), norm([nx, ny, nz]));
    const edgeOnLimit = Math.abs(rise) < 2 * wFloor ? CAP_EDGE_ON : 0;
    let folded = false;
    for (let ti = fanStart; ti < tris.length && !folded; ti++) {
      const [a, b, c] = tris[ti];
      const pa = getVert(a), pb = getVert(b), pc = getVert(c);
      const n = cross(sub(pb, pa), sub(pc, pa));
      const nl = Math.hypot(n[0], n[1], n[2]);
      const g = mul(add(add(pa, pb), pc), 1 / 3);
      const out = sub(g, X);
      const edgeOn = edgeOnLimit * nl * Math.hypot(out[0], out[1], out[2]);
      if (nl > 1e-12 * perim * perim && dot(n, out) < edgeOn) folded = true;
    }
    if (folded) {
      tris.length = fanStart;
      if (!flatCap()) centroidFan(ordered, capFid);
      continue;
    }

    const nudged = new Set();
    for (let ti = fanStart; ti < tris.length; ti++) {
      const [a, b, c] = tris[ti];
      const pa = getVert(a), pb = getVert(b), pc = getVert(c);
      const ux2 = pb[0] - pa[0], uy2 = pb[1] - pa[1], uz2 = pb[2] - pa[2];
      const vx2 = pc[0] - pa[0], vy2 = pc[1] - pa[1], vz2 = pc[2] - pa[2];
      const area2 = Math.hypot(
        uy2 * vz2 - uz2 * vy2,
        uz2 * vx2 - ux2 * vz2,
        ux2 * vy2 - uy2 * vx2,
      );
      if (area2 > 1e-10) continue;
      const target = [a, b, c].find((i) => interior.has(i) && !nudged.has(i));
      if (target === undefined) continue;
      const pT = getVert(target);
      pT[0] -= nAvg[0] * 1e-3;
      pT[1] -= nAvg[1] * 1e-3;
      pT[2] -= nAvg[2] * 1e-3;
      nudged.add(target);
    }
  }

  if (!Number.isFinite(radiusMin)) radiusMin = 0;
  const roundedBy = { rounding: new Set(), smooth: new Set() };
  for (const e of edges) {
    if (e.r === 0) continue;
    const along = e.bySmooth ? roundedBy.smooth : roundedBy.rounding;
    for (const vert of e.verts) along.add(vert);
  }
  return { faceRings, quads, tris, radiusMin, radiusMax, roundedBy };
}

/**
 * Whether unit directions `qs` (from a centre) wind exactly once about
 * the axis `a`, every step turning the same way — the loop they trace is
 * star-shaped around that axis.
 */
function windsOnceAround(qs, a) {
  const ref = Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const e1 = norm(cross(a, ref));
  const e2 = cross(a, e1);
  let total = 0, sign = 0;
  for (let i = 0; i < qs.length; i++) {
    const p = qs[i], q = qs[(i + 1) % qs.length];
    // A direction on (or behind) the axis has no angle around it.
    if (!(dot(p, a) > 1e-9) || !(Math.hypot(dot(p, e1), dot(p, e2)) > 1e-9)) return false;
    let step = Math.atan2(dot(q, e2), dot(q, e1)) - Math.atan2(dot(p, e2), dot(p, e1));
    if (step > Math.PI) step -= 2 * Math.PI;
    if (step < -Math.PI) step += 2 * Math.PI;
    if (step === 0) continue;
    if (sign === 0) sign = Math.sign(step);
    else if (Math.sign(step) !== sign) return false;
    total += step;
  }
  return Math.abs(Math.abs(total) - 2 * Math.PI) < 1e-6;
}

/** Remove every (a, b, a) run from a cyclic index loop, in place. */
function cancelRetraced(loop) {
  for (let changed = true; changed && loop.length > 2;) {
    changed = false;
    for (let i = 0; i < loop.length; i++) {
      const n = loop.length;
      if (loop[(i - 1 + n) % n] !== loop[(i + 1) % n]) continue;
      const j = (i + 1) % n;
      loop.splice(Math.max(i, j), 1);
      loop.splice(Math.min(i, j), 1);
      changed = true;
      break;
    }
  }
  while (loop.length > 1 && loop[0] === loop[loop.length - 1]) loop.pop();
}

function capEmitTri(a, b, c, fid, tris) {
  if (a === b || b === c || a === c) return;
  tris.push([a, b, c, fid]);
}

function solve3(A, b) {
  const det =
    A[0][0] * (A[1][1] * A[2][2] - A[1][2] * A[2][1]) -
    A[0][1] * (A[1][0] * A[2][2] - A[1][2] * A[2][0]) +
    A[0][2] * (A[1][0] * A[2][1] - A[1][1] * A[2][0]);
  if (Math.abs(det) < 1e-12) return null;
  const solveCol = (col) => {
    const M = A.map((row) => row.slice());
    for (let r = 0; r < 3; r++) M[r][col] = b[r];
    return (
      M[0][0] * (M[1][1] * M[2][2] - M[1][2] * M[2][1]) -
      M[0][1] * (M[1][0] * M[2][2] - M[1][2] * M[2][0]) +
      M[0][2] * (M[1][0] * M[2][1] - M[1][1] * M[2][0])
    ) / det;
  };
  return [solveCol(0), solveCol(1), solveCol(2)];
}
