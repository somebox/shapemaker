/**
 * Mesh invariants: edge-manifold + consistent orientation, non-zero area,
 * winding via volume sign. No repair pass — correct by construction.
 */

/**
 * @typedef {{ positions: Float32Array, indices: Uint32Array, faceId: Uint32Array, positions64?: Float64Array }} Mesh
 */

/**
 * Twice the area, in mm², under which a triangle counts as having none. It
 * is measured on the single-precision positions the mesh stores, where
 * three points a little off one line can come to lie on it.
 */
export const DEGENERATE_AREA2 = 1e-18;

/**
 * Validate mesh invariants. Throws on hard failures.
 * @param {Mesh} mesh
 * @returns {{ ok: true, volume: number, triangleCount: number }}
 */
export function assertMeshInvariants(mesh) {
  const { positions, indices, faceId } = mesh;

  // Structural checks first: a malformed buffer otherwise surfaces as a
  // confusing volume or winding failure several loops later.
  if (indices.length % 3 !== 0) {
    throw new Error(`index count ${indices.length} is not a multiple of 3`);
  }
  const nTris = indices.length / 3;
  if (nTris === 0) throw new Error("mesh has no triangles");

  const nVerts = positions.length / 3;
  if (positions.length % 3 !== 0) throw new Error("positions is not a flat xyz array");
  for (let i = 0; i < indices.length; i++) {
    if (indices[i] >= nVerts) {
      throw new Error(`index ${indices[i]} out of range [0, ${nVerts})`);
    }
  }
  for (let i = 0; i < positions.length; i++) {
    if (!Number.isFinite(positions[i])) throw new Error(`non-finite position at ${i}`);
  }
  if (faceId && faceId.length !== nTris) {
    throw new Error(`faceId length ${faceId.length} ≠ triangle count ${nTris}`);
  }
  for (let t = 0; t < nTris; t++) {
    const a = indices[t * 3], b = indices[t * 3 + 1], c = indices[t * 3 + 2];
    if (a === b || b === c || a === c) {
      throw new Error(`triangle ${t} repeats a vertex (${a}, ${b}, ${c})`);
    }
  }

  // Directed edges grouped by tail vertex (flat arrays: a Set keyed on
  // u·nVerts + v leaves small-integer range on large meshes and costs
  // hundreds of ms). Each directed edge must appear exactly once
  // (manifold AND consistent orientation) and have its reverse (closed).
  const start = new Uint32Array(nVerts + 1);
  for (let i = 0; i < indices.length; i++) start[indices[i] + 1]++;
  for (let v = 0; v < nVerts; v++) start[v + 1] += start[v];
  const fill = start.slice(0, nVerts);
  const head = new Uint32Array(indices.length);
  for (let t = 0; t < nTris; t++) {
    const a = indices[t * 3], b = indices[t * 3 + 1], c = indices[t * 3 + 2];
    head[fill[a]++] = b;
    head[fill[b]++] = c;
    head[fill[c]++] = a;
  }
  const seen = new Int32Array(nVerts).fill(-1);
  for (let u = 0; u < nVerts; u++) {
    for (let k = start[u]; k < start[u + 1]; k++) {
      const v = head[k];
      if (seen[v] === u) {
        throw new Error(`directed edge ${u},${v} used twice — winding/manifold failure`);
      }
      seen[v] = u;
    }
  }
  for (let u = 0; u < nVerts; u++) {
    for (let k = start[u]; k < start[u + 1]; k++) {
      const v = head[k];
      let back = false;
      for (let j = start[v]; j < start[v + 1] && !back; j++) back = head[j] === u;
      if (!back) throw new Error(`boundary edge ${u},${v} — mesh is not closed`);
    }
  }

  // Non-degenerate areas + signed volume
  let volume6 = 0;
  for (let t = 0; t < nTris; t++) {
    const i0 = indices[t * 3] * 3;
    const i1 = indices[t * 3 + 1] * 3;
    const i2 = indices[t * 3 + 2] * 3;
    const ax = positions[i0], ay = positions[i0 + 1], az = positions[i0 + 2];
    const bx = positions[i1], by = positions[i1 + 1], bz = positions[i1 + 2];
    const cx = positions[i2], cy = positions[i2 + 1], cz = positions[i2 + 2];
    const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
    const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    const area2 = Math.hypot(nx, ny, nz);
    if (area2 < DEGENERATE_AREA2) throw new Error(`degenerate triangle ${t}`);
    // tet volume contribution: a · (b × c) / 6, but using origin:
    // V = (1/6) sum det(a,b,c)
    volume6 += ax * (by * cz - bz * cy)
             - ay * (bx * cz - bz * cx)
             + az * (bx * cy - by * cx);
  }
  const volume = volume6 / 6.0;
  if (!(volume > 0)) {
    throw new Error(`signed volume is not positive: ${volume}`);
  }

  return { ok: true, volume, triangleCount: nTris };
}

/**
 * Collapse the edges whose two ends are one point in float32, where the
 * mesh is checked and the STL holds it. Every triangle on such an edge has
 * no area there, so {@link assertMeshInvariants} refuses the mesh: the ends
 * become one vertex (the lower index, at its own position), the triangles
 * on the edge go, and the vertices nothing uses any more are dropped. A
 * mesh without such an edge comes back as it is.
 *
 * An edge is collapsed only where its two ends share no neighbour but the
 * corners opposite it, as in `collapseCoincident` (csg.js), and where no
 * two triangles are left on the same three corners. Elsewhere the collapse
 * would fuse two other edges into one, pinch the surface to one vertex
 * that two sheets meet at (a waist of three such edges round a tube), or
 * leave a triangle wound both ways (an edge of a tetrahedral cavity), all
 * of which every edge check passes. One collapse can make another edge
 * meet these conditions (an edge of a small cap is refused while the cap
 * still has its apex), so the triangles are gone over again until a pass
 * collapses nothing: the result does not hang on their order. An edge
 * that never meets them stays, and the mesh check refuses its triangles.
 *
 * Only the triangles with a corner at an end of such an edge are copied
 * and indexed: a collapse reads and changes no other, and makes no new
 * such edge (an edge it gives the vertex kept was one of the vertex
 * dropped, at the same float32 point). A mesh of millions of triangles
 * with one short edge costs a pass over its triangles and little more.
 * @param {Float64Array} positions64
 * @param {Uint32Array} indices
 * @param {Uint32Array} faceId
 * @param {ArrayLike<number>} [group]  per vertex: an edge between two
 *   groups is never collapsed (a shell's outer and inner surfaces)
 * @returns {{ positions: Float64Array, indices: Uint32Array, faceIds: Uint32Array,
 *   group: ArrayLike<number>|null, collapsed: number }}  `group` per vertex
 *   of the result
 */
export function collapseFloat32Edges(positions64, indices, faceId, group = null) {
  const P = positions64;
  const f = Math.fround;
  const same = (a, b) =>
    f(P[a * 3]) === f(P[b * 3]) && f(P[a * 3 + 1]) === f(P[b * 3 + 1]) && f(P[a * 3 + 2]) === f(P[b * 3 + 2]);
  const joins = (a, b) => a !== b && (!group || group[a] === group[b]) && same(a, b);
  const nT = indices.length / 3;
  const nV = P.length / 3;
  /** The ends of the edges to collapse. */
  const end = new Uint8Array(nV);
  let any = false;
  for (let j = 0; j < indices.length; j++) {
    const a = indices[j], b = indices[j % 3 === 2 ? j - 2 : j + 1];
    if (!joins(a, b)) continue;
    end[a] = end[b] = 1;
    any = true;
  }
  if (!any) return { positions: positions64, indices, faceIds: faceId, group, collapsed: 0 };
  const near = (t) => end[indices[t * 3]] || end[indices[t * 3 + 1]] || end[indices[t * 3 + 2]];
  let m = 0;
  for (let t = 0; t < nT; t++) if (near(t)) m++;
  // The triangles about the ends, in mesh order: which each is, its
  // corners as collapsed so far, and whether it stays.
  const tri = new Int32Array(m);
  const T = new Int32Array(m * 3);
  const alive = new Uint8Array(m).fill(1);
  /** @type {Map<number, number[]>} end → those triangles it has been a corner of */
  const vt = new Map();
  for (let t = 0, i = 0; t < nT; t++) {
    if (!near(t)) continue;
    tri[i] = t;
    for (let e = 0; e < 3; e++) {
      const v = (T[i * 3 + e] = indices[t * 3 + e]);
      if (!end[v]) continue;
      if (!vt.has(v)) vt.set(v, []);
      vt.get(v).push(i);
    }
    i++;
  }
  const has = (t, v) => T[t * 3] === v || T[t * 3 + 1] === v || T[t * 3 + 2] === v;
  const ring = (v) => {
    const s = new Set();
    for (const t of vt.get(v)) {
      if (!alive[t] || !has(t, v)) continue;
      for (let e = 0; e < 3; e++) if (T[t * 3 + e] !== v) s.add(T[t * 3 + e]);
    }
    return s;
  };
  let collapsed = 0;
  // Each pass that collapses an edge drops a vertex, so the passes end.
  for (let before = -1; collapsed > before; ) {
    before = collapsed;
    for (let t = 0; t < m; t++) {
      for (let k = 0; k < 3; k++) {
        if (!alive[t]) break;
        const a = T[t * 3 + k], b = T[t * 3 + (k + 1) % 3];
        if (!joins(a, b)) continue;
        // Link condition: two triangles on the edge, and no neighbour of
        // both ends but their two far corners.
        let shared = 0;
        for (const s of vt.get(a)) if (alive[s] && has(s, a) && has(s, b)) shared++;
        if (shared !== 2) continue;
        const nb = ring(b);
        let common = 0;
        for (const v of ring(a)) if (nb.has(v)) common++;
        if (common !== 2) continue;
        const keep = Math.min(a, b), drop = Math.max(a, b);
        if (leavesTwice(T, alive, vt.get(keep), vt.get(drop), keep, drop, has)) continue;
        for (const s of vt.get(drop)) {
          if (!alive[s] || !has(s, drop)) continue;
          if (has(s, keep)) {
            alive[s] = 0;
            continue;
          }
          for (let j = 0; j < 3; j++) if (T[s * 3 + j] === drop) T[s * 3 + j] = keep;
          vt.get(keep).push(s);
        }
        collapsed++;
      }
    }
  }
  if (!collapsed) return { positions: positions64, indices, faceIds: faceId, group, collapsed: 0 };
  /** Each triangle that stays, in mesh order, with the corners it has now. */
  const eachKept = (visit) => {
    for (let t = 0, i = 0; t < nT; t++) {
      if (i < m && tri[i] === t) {
        if (alive[i]) visit(t, T, i);
        i++;
      } else visit(t, indices, t);
    }
  };
  const remap = new Int32Array(nV).fill(-1);
  let kept = 0;
  eachKept((t, C, c) => {
    remap[C[c * 3]] = remap[C[c * 3 + 1]] = remap[C[c * 3 + 2]] = 0;
    kept++;
  });
  let n = 0;
  for (let v = 0; v < nV; v++) if (remap[v] === 0) remap[v] = n++;
  const positions = new Float64Array(n * 3);
  const groupOut = group ? new Uint8Array(n) : null;
  for (let v = 0; v < nV; v++) {
    const r = remap[v];
    if (r < 0) continue;
    positions[r * 3] = P[v * 3];
    positions[r * 3 + 1] = P[v * 3 + 1];
    positions[r * 3 + 2] = P[v * 3 + 2];
    if (groupOut) groupOut[r] = group[v];
  }
  const indicesOut = new Uint32Array(kept * 3);
  const faceIds = new Uint32Array(kept);
  let o = 0;
  eachKept((t, C, c) => {
    indicesOut[o * 3] = remap[C[c * 3]];
    indicesOut[o * 3 + 1] = remap[C[c * 3 + 1]];
    indicesOut[o * 3 + 2] = remap[C[c * 3 + 2]];
    faceIds[o++] = faceId[t];
  });
  return { positions, indices: indicesOut, faceIds, group: groupOut, collapsed };
}

/**
 * The mesh as an STL file holds it: each point as the mesh stores it,
 * moved by `matrix` and rounded to float32 again. Placing a shape turns
 * and moves it, and two ends of an edge a float32 step apart can round to
 * one point there, so the triangles on that edge have no area in the
 * file although the mesh as built passed {@link assertMeshInvariants}.
 * Such edges are collapsed as {@link collapseFloat32Edges} collapses them
 * where the mesh is built, never between two of the surfaces `mesh.surface`
 * names (outer 0, inner 1, a split's cut through the wall 2). A corner a
 * few nanometres off the long edge of its triangle can also land on it,
 * and that edge is flipped ({@link flipCaps}), only where the corner and
 * the edge are on one surface: elsewhere it is a wall with no thickness
 * there. A mesh that names no surfaces is not repaired, for the same
 * reason. The result must pass the mesh check, or this throws, also where
 * no triangle loses its area: a wall thinner than a float32 step has its
 * two surfaces on one set of points there, and no volume. A mesh where no
 * triangle loses its area comes back moved and otherwise as it is.
 * @param {{ positions: ArrayLike<number>, indices: Uint32Array, faceId?: Uint32Array, surface?: ArrayLike<number> }} mesh
 * @param {ArrayLike<number>|null} [matrix]  column-major 4×4
 * @returns {{ positions: Float64Array, indices: Uint32Array, faceId?: Uint32Array, collapsed: number, flipped?: number }}
 */
export function placeForStl(mesh, matrix = null) {
  const { positions: src, indices } = mesh;
  const M = matrix;
  const placed = new Float64Array(src.length);
  for (let i = 0; i < src.length; i += 3) {
    const x = src[i], y = src[i + 1], z = src[i + 2];
    if (!M) {
      placed[i] = x;
      placed[i + 1] = y;
      placed[i + 2] = z;
      continue;
    }
    // As transformPoint (orient.js) has it, term for term.
    placed[i] = M[0] * x + M[4] * y + M[8] * z + M[12];
    placed[i + 1] = M[1] * x + M[5] * y + M[9] * z + M[13];
    placed[i + 2] = M[2] * x + M[6] * y + M[10] * z + M[14];
  }
  const F0 = new Float32Array(placed);
  if (!losesArea(F0, indices)) {
    assertMeshInvariants({ positions: F0, indices });
    return { positions: placed, indices, faceId: mesh.faceId, collapsed: 0 };
  }
  const faceId = mesh.faceId ?? new Uint32Array(indices.length / 3);
  if (!mesh.surface) {
    // Which points are on which surface is not known: refused as it is.
    assertMeshInvariants(toMesh(placed, indices, faceId));
  }
  const out = collapseFloat32Edges(placed, indices, faceId, mesh.surface);
  let { indices: tris, faceIds: ids } = out;
  let flipped = 0;
  const F = new Float32Array(out.positions);
  if (losesArea(F, tris)) ({ indices: tris, faceId: ids, flipped } = flipCaps(F, tris, ids, out.group));
  assertMeshInvariants(toMesh(out.positions, tris, ids));
  return {
    positions: out.positions,
    indices: tris,
    faceId: mesh.faceId ? ids : undefined,
    collapsed: out.collapsed,
    flipped,
  };
}

/**
 * Twice the area of triangle (a, b, c) on positions P, as the mesh check
 * measures it.
 */
function area2Of(P, a, b, c) {
  a *= 3; b *= 3; c *= 3;
  const e1x = P[b] - P[a], e1y = P[b + 1] - P[a + 1], e1z = P[b + 2] - P[a + 2];
  const e2x = P[c] - P[a], e2y = P[c + 1] - P[a + 1], e2z = P[c + 2] - P[a + 2];
  return Math.hypot(e1y * e2z - e1z * e2y, e1z * e2x - e1x * e2z, e1x * e2y - e1y * e2x);
}

/**
 * Split across the long edge of each triangle that has no area because one
 * corner lies on the edge between the other two. Placing a shape can bring
 * a corner a few nanometres off that edge onto it (a corner of a rounding
 * drawn in to a sixteenth of its size). The triangle beside the edge is
 * split at that corner into two halves of itself, and the flat one goes:
 * the edge is flipped, and the surface is where it was. Only where the
 * flat triangle's corners are on one surface (a corner of one on an edge
 * of the other is a wall with no thickness, and stays to be refused),
 * where the new edge is not one already, and where both halves have area
 * and face as the triangle they split did. Each flip leaves one triangle
 * fewer with no area and makes none, so the passes end.
 * @param {Float32Array} F  positions as the STL holds them
 * @param {Uint32Array} indices
 * @param {Uint32Array} faceId
 * @param {ArrayLike<number>} surface  per point
 * @returns {{ indices: Uint32Array, faceId: Uint32Array, flipped: number }}
 */
function flipCaps(F, indices, faceId, surface) {
  const T = Uint32Array.from(indices);
  const ids = Uint32Array.from(faceId);
  const nT = T.length / 3;
  const flat = [];
  for (let t = 0; t < nT; t++) {
    if (area2Of(F, T[t * 3], T[t * 3 + 1], T[t * 3 + 2]) < DEGENERATE_AREA2) flat.push(t);
  }
  // A flip makes no triangle flat, so a triangle still flat has the
  // corners it had: only about those are the triangles looked up, and
  // for each such corner the ones it has been a corner of are kept.
  const corner = new Uint8Array(F.length / 3);
  for (const t of flat) corner[T[t * 3]] = corner[T[t * 3 + 1]] = corner[T[t * 3 + 2]] = 1;
  /** @type {Map<number, number[]>} */
  const about = new Map();
  for (let j = 0; j < T.length; j++) {
    if (!corner[T[j]]) continue;
    if (!about.has(T[j])) about.set(T[j], []);
    about.get(T[j]).push((j / 3) | 0);
  }
  const has = (s, v) => T[s * 3] === v || T[s * 3 + 1] === v || T[s * 3 + 2] === v;
  /** The triangle with the edge p → q, of those about p. */
  const across = (p, q) => {
    for (const s of about.get(p)) {
      for (let e = 0; e < 3; e++) if (T[s * 3 + e] === p && T[s * 3 + (e + 1) % 3] === q) return s;
    }
    return undefined;
  };
  const normal = (a, b, c) => {
    const u = [0, 1, 2].map((d) => F[b * 3 + d] - F[a * 3 + d]);
    const w = [0, 1, 2].map((d) => F[c * 3 + d] - F[a * 3 + d]);
    return [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
  };
  const dot = (p, q) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
  let flipped = 0;
  for (let before = -1; flipped > before; ) {
    before = flipped;
    for (const t of flat) {
      if (area2Of(F, T[t * 3], T[t * 3 + 1], T[t * 3 + 2]) >= DEGENERATE_AREA2) continue;
      // The long edge a → b, as t runs; c is the corner on it.
      let k = 0, longest = -1;
      for (let e = 0; e < 3; e++) {
        const p = T[t * 3 + e] * 3, q = T[t * 3 + (e + 1) % 3] * 3;
        const len = Math.hypot(F[q] - F[p], F[q + 1] - F[p + 1], F[q + 2] - F[p + 2]);
        if (len > longest) { longest = len; k = e; }
      }
      const a = T[t * 3 + k], b = T[t * 3 + (k + 1) % 3], c = T[t * 3 + (k + 2) % 3];
      if (surface[a] !== surface[c] || surface[b] !== surface[c]) continue;
      const u = across(b, a);
      if (u === undefined) continue;
      let d = -1;
      for (let e = 0; e < 3; e++) if (T[u * 3 + e] !== a && T[u * 3 + e] !== b) d = T[u * 3 + e];
      if (d < 0 || about.get(c).some((s) => has(s, c) && has(s, d))) continue;
      if (area2Of(F, a, d, c) < DEGENERATE_AREA2 || area2Of(F, d, b, c) < DEGENERATE_AREA2) continue;
      const n = normal(b, a, d);
      if (dot(n, normal(a, d, c)) <= 0 || dot(n, normal(d, b, c)) <= 0) continue;
      T.set([a, d, c], t * 3);
      T.set([d, b, c], u * 3);
      ids[t] = ids[u];
      about.get(d)?.push(t);
      about.get(c).push(u);
      flipped++;
    }
  }
  return { indices: T, faceId: ids, flipped };
}

/** Whether a triangle has no area on these positions, as the mesh check measures it. */
function losesArea(P, indices) {
  for (let t = 0; t < indices.length; t += 3) {
    if (area2Of(P, indices[t], indices[t + 1], indices[t + 2]) < DEGENERATE_AREA2) return true;
  }
  return false;
}

/**
 * Whether moving `drop` onto `keep` leaves two triangles on the same three
 * corners. An edge of a closed piece of four triangles (a tetrahedral
 * cavity) meets the link condition, and its collapse leaves the other two
 * as one triangle wound both ways: a sheet with no thickness, which every
 * edge check passes.
 * @returns {boolean}
 */
function leavesTwice(T, alive, keepTris, dropTris, keep, drop, has) {
  const corners = (s, from, to) => {
    const c = [T[s * 3], T[s * 3 + 1], T[s * 3 + 2]].map((v) => (v === from ? to : v));
    return c.sort((x, y) => x - y).join();
  };
  const sets = new Set();
  for (const s of keepTris) {
    if (alive[s] && has(s, keep) && !has(s, drop)) sets.add(corners(s, -1, -1));
  }
  const seen = new Set();
  for (const s of dropTris) {
    if (seen.has(s) || !alive[s] || !has(s, drop) || has(s, keep)) continue;
    seen.add(s);
    const c = corners(s, drop, keep);
    if (sets.has(c)) return true;
    sets.add(c);
  }
  return false;
}

/**
 * Downcast float64 positions to Float32Array for the Mesh type / GPU / STL.
 * @param {Float64Array} positions64
 * @param {Uint32Array} indices
 * @param {Uint32Array} faceId
 * @returns {import('./mesh.js').Mesh & { positions64: Float64Array }}
 */
export function toMesh(positions64, indices, faceId) {
  return {
    positions: new Float32Array(positions64),
    positions64,
    indices,
    faceId,
  };
}
