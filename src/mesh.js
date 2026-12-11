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
 * Connected bodies of a closed triangle mesh, and its genus summed over
 * them: the holes through it (a ball has none, a ring one).
 * @param {ArrayLike<number>} indices
 * @param {number} vertexCount
 * @returns {{ bodies: number, genus: number }}
 */
export function meshTopology(indices, vertexCount) {
  const parent = new Int32Array(vertexCount);
  for (let i = 0; i < vertexCount; i++) parent[i] = i;
  const find = (i) => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  const used = new Uint8Array(vertexCount);
  let vertices = 0;
  const F = indices.length / 3;
  for (let t = 0; t < F; t++) {
    const a = indices[t * 3], b = indices[t * 3 + 1], c = indices[t * 3 + 2];
    for (const v of [a, b, c]) {
      if (!used[v]) {
        used[v] = 1;
        vertices++;
      }
    }
    parent[find(a)] = find(b);
    parent[find(b)] = find(c);
  }
  let bodies = 0;
  for (let i = 0; i < vertexCount; i++) if (used[i] && find(i) === i) bodies++;
  // Closed: every edge has two triangles, so V − E + F = V − F / 2.
  return { bodies, genus: bodies - (vertices - F / 2) / 2 };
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
 *   groups is never collapsed (a shell's outer and inner surfaces), nor
 *   one between two points of group 2 or more, which name no one surface
 *   (a split half's cut points on edges through the wall)
 * @returns {{ positions: Float64Array, indices: Uint32Array, faceIds: Uint32Array,
 *   group: ArrayLike<number>|null, collapsed: number, from: Int32Array|null }}
 *   `group` per vertex of the result; `from`, where an edge collapsed, the
 *   triangle of `indices` each one is
 */
export function collapseFloat32Edges(positions64, indices, faceId, group = null) {
  const P = positions64;
  const f = Math.fround;
  const same = (a, b) =>
    f(P[a * 3]) === f(P[b * 3]) && f(P[a * 3 + 1]) === f(P[b * 3 + 1]) && f(P[a * 3 + 2]) === f(P[b * 3 + 2]);
  const joins = (a, b) => a !== b && (!group || (group[a] === group[b] && group[a] < 2)) && same(a, b);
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
  if (!any) return { positions: positions64, indices, faceIds: faceId, group, collapsed: 0, from: null };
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
  if (!collapsed) return { positions: positions64, indices, faceIds: faceId, group, collapsed: 0, from: null };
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
  const from = new Int32Array(kept);
  let o = 0;
  eachKept((t, C, c) => {
    indicesOut[o * 3] = remap[C[c * 3]];
    indicesOut[o * 3 + 1] = remap[C[c * 3 + 1]];
    indicesOut[o * 3 + 2] = remap[C[c * 3 + 2]];
    from[o] = t;
    faceIds[o++] = faceId[t];
  });
  return { positions, indices: indicesOut, faceIds, group: groupOut, collapsed, from };
}

/**
 * The mesh as an STL file holds it: each point as the mesh stores it,
 * moved by `matrix` and rounded to float32 again. Placing a shape turns
 * and moves it, and two ends of an edge a float32 step apart can round to
 * one point there, so the triangles on that edge have no area in the
 * file although the mesh as built passed {@link assertMeshInvariants}.
 * Such edges are collapsed as {@link collapseFloat32Edges} collapses them
 * where the mesh is built, never between two of the surfaces `mesh.surface`
 * names (outer 0, inner 1) nor at a split's cut point through the wall
 * (2), which is on neither and can be either side of it. A corner a
 * few nanometres off the long edge of its triangle can also land on it,
 * and that edge is flipped ({@link flipCaps}), only where the corner and
 * the edge are on one surface: elsewhere it is a wall with no thickness
 * there. A mesh that names no surfaces is not repaired, for the same
 * reason. The result must pass the mesh check, or this throws, also where
 * no triangle loses its area: a wall thinner than a float32 step has its
 * two surfaces on one set of points there, and no volume. Where only some
 * of the walls are that thin the solid still has volume, so where placing
 * closes the wall between the inner and outer surfaces
 * ({@link assertSurfacesApart}) this throws too. A mesh where no triangle
 * loses its area comes back moved and otherwise as it is.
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
    if (mesh.surface) assertSurfacesApart(F0, indices, mesh.surface, { P: placed, indices, from: null });
    return { positions: placed, indices, faceId: mesh.faceId, collapsed: 0 };
  }
  const faceId = mesh.faceId ?? new Uint32Array(indices.length / 3);
  if (!mesh.surface) {
    // Which points are on which surface is not known: refused as it is.
    assertMeshInvariants(toMesh(placed, indices, faceId));
  }
  const out = collapseFloat32Edges(placed, indices, faceId, mesh.surface);
  let { indices: tris, faceIds: ids, from } = out;
  let flipped = 0;
  const F = new Float32Array(out.positions);
  if (losesArea(F, tris)) ({ indices: tris, faceId: ids, flipped, from } = flipCaps(F, tris, ids, out.group, from));
  assertMeshInvariants(toMesh(out.positions, tris, ids));
  assertSurfacesApart(F, tris, out.group, { P: placed, indices, from });
  return {
    positions: out.positions,
    indices: tris,
    faceId: mesh.faceId ? ids : undefined,
    collapsed: out.collapsed,
    flipped,
  };
}

/** Triangles under each leaf of the trees {@link assertSurfacesApart} builds. */
const APART_LEAF = 8;

/**
 * Refuse a placed mesh where rounding to float32 closes the wall between
 * its inner and outer surfaces. It can put the inner face of a wall
 * thinner than a float32 step on the outer face, or through it, and the
 * solid still has volume where its other walls are whole: the mesh check
 * passes, and the STL has a wall with no thickness there. Only triangles
 * with all three corners on one surface are measured (`surface` 0 outer,
 * 1 inner): one through the wall, at a rim or on a cut, meets both.
 *
 * An outer and an inner triangle are refused where they come within a
 * sixteenth of the float32 step at the mesh's largest coordinate (0.48 nm
 * 100 mm from the origin) as placed, and were not that near as built: the
 * same two triangles before any repair, at their points placed but not
 * rounded (`built`). Both are measured the same way, so where rounding
 * moves no point nothing is refused, and two that already touch or cross
 * as built (a fold that Smooth leaves, which the build warns of) are not
 * placing's doing. A triangle a flip made was not there as built, and is
 * refused wherever it comes that near.
 *
 * Each surface's triangles get a tree of boxes ({@link boxTree}), and the
 * two trees are walked together: only triangles under two boxes that near
 * are measured.
 * @param {Float32Array} F  positions as the STL holds them
 * @param {Uint32Array} indices
 * @param {ArrayLike<number>} surface  per point
 * @param {{ P: Float64Array, indices: Uint32Array, from: Int32Array|null }} built
 *   the points placed but not rounded, the triangles as built, and for
 *   each triangle of `indices` the one it was (−1 none, or null: itself)
 */
function assertSurfacesApart(F, indices, surface, built) {
  const nT = indices.length / 3;
  // 0 outer, 1 inner, 2 neither.
  const kind = new Uint8Array(nT);
  let nIn = 0, nOut = 0;
  for (let t = 0; t < nT; t++) {
    const s = surface[indices[t * 3]];
    const k = s <= 1 && s === surface[indices[t * 3 + 1]] && s === surface[indices[t * 3 + 2]] ? s : 2;
    kind[t] = k;
    if (k === 1) nIn++;
    else if (k === 0) nOut++;
  }
  if (!nIn || !nOut) return;

  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < F.length; i += 3) {
    for (let d = 0; d < 3; d++) {
      if (F[i + d] < lo[d]) lo[d] = F[i + d];
      if (F[i + d] > hi[d]) hi[d] = F[i + d];
    }
  }
  const big = Math.max(-lo[0], -lo[1], -lo[2], hi[0], hi[1], hi[2]);
  const near = big > 0 ? 2 ** (Math.floor(Math.log2(big)) - 27) : 0;

  const O = boxTree(F, indices, kind, 0, nOut, lo, hi);
  const I = boxTree(F, indices, kind, 1, nIn, lo, hi);
  const normals = { outer: new Float64Array(APART_LEAF * 4), inner: new Float64Array(APART_LEAF * 4), leaf: 0 };
  // Pairs of nodes, the outer one first. Of two that are near, the one
  // over more triangles is opened.
  const stack = new Int32Array(512);
  let top = 0;
  stack[top++] = 1;
  stack[top++] = 1;
  while (top) {
    const i = stack[--top], o = stack[--top];
    if (boxesApart(O.box, o * 6, I.box, i * 6, near)) continue;
    const oLeaf = o >= O.size, iLeaf = i >= I.size;
    if (!oLeaf && (iLeaf || O.size >> (31 - Math.clz32(o)) >= I.size >> (31 - Math.clz32(i)))) {
      stack[top++] = 2 * o; stack[top++] = i;
      stack[top++] = 2 * o + 1; stack[top++] = i;
    } else if (!iLeaf) {
      stack[top++] = o; stack[top++] = 2 * i;
      stack[top++] = o; stack[top++] = 2 * i + 1;
    } else {
      leavesApart(F, indices, O, o, I, i, near, built, normals);
    }
  }
}

/**
 * Measure the triangles under leaf o of the outer tree and leaf i of the
 * inner one, and throw at the first two within `near` on F that were not
 * as built. A triangle's normal and its length are found once a pair
 * needs them, into `normals` (the walk meets one outer leaf with many
 * inner ones in turn, so the outer leaf's are kept).
 */
function leavesApart(F, indices, O, o, I, i, near, built, normals) {
  const { outer, inner } = normals;
  const k0 = (o - O.size) * APART_LEAF, kEnd = Math.min(O.order.length, k0 + APART_LEAF);
  const j0 = (i - I.size) * APART_LEAF, jEnd = Math.min(I.order.length, j0 + APART_LEAF);
  if (normals.leaf !== o) {
    outer.fill(NaN);
    normals.leaf = o;
  }
  inner.fill(NaN);
  const corners = (T, t) => [T[t * 3] * 3, T[t * 3 + 1] * 3, T[t * 3 + 2] * 3];
  for (let k = k0; k < kEnd; k++) {
    if (boxesApart(O.tri, k * 6, I.box, i * 6, near)) continue;
    const t = O.order[k], s = (k - k0) * 4;
    for (let j = j0; j < jEnd; j++) {
      if (boxesApart(O.tri, k * 6, I.tri, j * 6, near)) continue;
      const u = I.order[j], r = (j - j0) * 4;
      if (Number.isNaN(outer[s + 3])) normalInto(F, indices, t, outer, s);
      if (clearOfPlane(F, indices, t, outer, s, u, near)) continue;
      if (Number.isNaN(inner[r + 3])) normalInto(F, indices, u, inner, r);
      if (clearOfPlane(F, indices, u, inner, r, t, near)) continue;
      if (!trianglesWithin(F, corners(indices, t), corners(indices, u), near)) continue;
      const tb = built.from ? built.from[t] : t, ub = built.from ? built.from[u] : u;
      if (tb >= 0 && ub >= 0 && trianglesWithin(built.P, corners(built.indices, tb), corners(built.indices, ub), near)) continue;
      throw new Error(
        `placing closes the wall between the inner and outer surfaces at triangles ${u} and ${t}: ` +
        `they come within ${(near * 1e6).toPrecision(2)} nm, and were farther apart as built`,
      );
    }
  }
}

/** Triangle t's normal and its length into out at s. */
function normalInto(F, indices, t, out, s) {
  const a = indices[t * 3] * 3, b = indices[t * 3 + 1] * 3, c = indices[t * 3 + 2] * 3;
  const e1x = F[b] - F[a], e1y = F[b + 1] - F[a + 1], e1z = F[b + 2] - F[a + 2];
  const e2x = F[c] - F[a], e2y = F[c + 1] - F[a + 1], e2z = F[c + 2] - F[a + 2];
  const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
  out[s] = nx;
  out[s + 1] = ny;
  out[s + 2] = nz;
  out[s + 3] = Math.sqrt(nx * nx + ny * ny + nz * nz);
}

/** Whether boxes P at i and Q at j (low x y z, high x y z) are more than `gap` apart along an axis. */
function boxesApart(P, i, Q, j, gap) {
  return P[i] > Q[j + 3] + gap || P[i + 3] < Q[j] - gap
    || P[i + 1] > Q[j + 4] + gap || P[i + 4] < Q[j + 1] - gap
    || P[i + 2] > Q[j + 5] + gap || P[i + 5] < Q[j + 2] - gap;
}

/**
 * Whether every corner of triangle u is more than `gap` to one side of the
 * plane of triangle t, whose normal and its length are in N at s.
 */
function clearOfPlane(F, indices, t, N, s, u, gap) {
  const a = indices[t * 3] * 3;
  const nx = N[s], ny = N[s + 1], nz = N[s + 2], lim = gap * N[s + 3];
  let above = 0, below = 0;
  for (let e = 0; e < 3; e++) {
    const p = indices[u * 3 + e] * 3;
    const h = (F[p] - F[a]) * nx + (F[p + 1] - F[a + 1]) * ny + (F[p + 2] - F[a + 2]) * nz;
    if (h > lim) above++;
    else if (h < -lim) below++;
  }
  return above === 3 || below === 3;
}

/**
 * A tree of boxes over the `n` triangles of one kind: the triangles sorted
 * along a Morton curve through their centres (10 bits an axis, in the box
 * lo–hi), {@link APART_LEAF} of them under each leaf, and each one's own
 * box kept in that order (`tri`). A complete binary tree: node 1 the root,
 * node m's children 2m and 2m + 1, leaf l at size + l. A box (low x y z,
 * high x y z) holds float32 positions, so a Float32Array keeps it exactly;
 * a leaf past the last triangle has an empty box, which nothing comes
 * near.
 * @returns {{ order: Uint32Array, box: Float32Array, tri: Float32Array, size: number }}
 */
function boxTree(F, indices, kind, want, n, lo, hi) {
  let order = new Uint32Array(n), code = new Uint32Array(n);
  const spread = (v) => {
    v = (v | (v << 16)) & 0x030000ff;
    v = (v | (v << 8)) & 0x0300f00f;
    v = (v | (v << 4)) & 0x030c30c3;
    return (v | (v << 2)) & 0x09249249;
  };
  const scale = [0, 1, 2].map((d) => 1024 / (hi[d] - lo[d] || 1));
  for (let t = 0, k = 0; k < n; t++) {
    if (kind[t] !== want) continue;
    const a = indices[t * 3] * 3, b = indices[t * 3 + 1] * 3, c = indices[t * 3 + 2] * 3;
    let m = 0;
    for (let d = 0; d < 3; d++) {
      const x = Math.floor(((F[a + d] + F[b + d] + F[c + d]) / 3 - lo[d]) * scale[d]);
      m |= spread(x < 0 ? 0 : x > 1023 ? 1023 : x) << d;
    }
    order[k] = t;
    code[k++] = m;
  }
  // A radix sort, 15 bits a pass.
  let orderTo = new Uint32Array(n), codeTo = new Uint32Array(n);
  const count = new Uint32Array(32769);
  for (let shift = 0; shift < 30; shift += 15) {
    count.fill(0);
    for (let k = 0; k < n; k++) count[((code[k] >>> shift) & 32767) + 1]++;
    for (let v = 0; v < 32768; v++) count[v + 1] += count[v];
    for (let k = 0; k < n; k++) {
      const at = count[(code[k] >>> shift) & 32767]++;
      orderTo[at] = order[k];
      codeTo[at] = code[k];
    }
    [order, orderTo] = [orderTo, order];
    [code, codeTo] = [codeTo, code];
  }

  const tri = new Float32Array(n * 6);
  for (let k = 0; k < n; k++) {
    const t = order[k] * 3, a = indices[t] * 3, b = indices[t + 1] * 3, c = indices[t + 2] * 3;
    for (let d = 0; d < 3; d++) {
      const x = F[a + d], y = F[b + d], z = F[c + d];
      tri[k * 6 + d] = x < y ? (x < z ? x : z) : (y < z ? y : z);
      tri[k * 6 + 3 + d] = x > y ? (x > z ? x : z) : (y > z ? y : z);
    }
  }
  const leaves = Math.ceil(n / APART_LEAF);
  let size = 1;
  while (size < leaves) size *= 2;
  const box = new Float32Array(2 * size * 6);
  for (let l = 0; l < size; l++) {
    const nb = (size + l) * 6;
    box.fill(Infinity, nb, nb + 3);
    box.fill(-Infinity, nb + 3, nb + 6);
    for (let k = l * APART_LEAF, end = Math.min(n, k + APART_LEAF); k < end; k++) {
      for (let d = 0; d < 3; d++) {
        if (tri[k * 6 + d] < box[nb + d]) box[nb + d] = tri[k * 6 + d];
        if (tri[k * 6 + 3 + d] > box[nb + 3 + d]) box[nb + 3 + d] = tri[k * 6 + 3 + d];
      }
    }
  }
  for (let m = size - 1; m >= 1; m--) {
    const nb = m * 6, l = 2 * m * 6, r = l + 6;
    for (let d = 0; d < 3; d++) {
      box[nb + d] = Math.min(box[l + d], box[r + d]);
      box[nb + 3 + d] = Math.max(box[l + 3 + d], box[r + 3 + d]);
    }
  }
  return { order, box, tri, size };
}

const sub = (p, q) => [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
const dot = (p, q) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
const cross = (p, q) => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
/** p + s·d */
const along = (p, d, s) => [p[0] + d[0] * s, p[1] + d[1] * s, p[2] + d[2] * s];
const clamp01 = (x) => Math.min(1, Math.max(0, x));

/**
 * Whether two triangles come within `gap` of each other: an edge of one
 * passes through the other, or a corner of one is that near the other, or
 * an edge of each is (the nearest points of two triangles apart are one
 * of those). Exported for tests.
 * @param {ArrayLike<number>} F
 * @param {number[]} A  three offsets into F
 * @param {number[]} B  three offsets into F
 * @param {number} gap
 */
export function trianglesWithin(F, A, B, gap) {
  const S = A.map((i) => [F[i], F[i + 1], F[i + 2]]);
  const T = B.map((i) => [F[i], F[i + 1], F[i + 2]]);
  const g2 = gap * gap;
  const n = cross(sub(S[1], S[0]), sub(S[2], S[0]));
  const m = cross(sub(T[1], T[0]), sub(T[2], T[0]));
  for (let e = 0; e < 3; e++) {
    if (segmentThrough(S[e], S[(e + 1) % 3], T) || segmentThrough(T[e], T[(e + 1) % 3], S)) return true;
    if (pointTriangle2(S[e], T, m) < g2 || pointTriangle2(T[e], S, n) < g2) return true;
    for (let f = 0; f < 3; f++) {
      if (segmentSegment2(S[e], S[(e + 1) % 3], T[f], T[(f + 1) % 3], n) < g2) return true;
    }
  }
  return false;
}

/** Whether segment p q meets triangle (a b c) where it crosses the triangle's plane. */
function segmentThrough(p, q, [a, b, c]) {
  const n = cross(sub(b, a), sub(c, a));
  const sp = dot(sub(p, a), n), sq = dot(sub(q, a), n);
  if ((sp > 0 && sq > 0) || (sp < 0 && sq < 0) || sp === sq) return false;
  const x = along(p, sub(q, p), sp / (sp - sq));
  return dot(cross(sub(b, a), sub(x, a)), n) >= 0
    && dot(cross(sub(c, b), sub(x, b)), n) >= 0
    && dot(cross(sub(a, c), sub(x, c)), n) >= 0;
}

/**
 * Squared distance from p to triangle (a b c), whose normal is n =
 * (b − a) × (c − a). Whether p is over the face is told by the side of
 * each edge it is on, signed areas along n: they keep a sliver's height,
 * which Ericson's regions by dot products (Real-Time Collision Detection,
 * 5.1.5) lose, their differences being of products the square of that
 * height smaller. Over the face it is the height above the plane, and
 * elsewhere the distance to the nearest edge.
 */
function pointTriangle2(p, [a, b, c], n) {
  const ap = sub(p, a), nn = dot(n, n);
  if (
    nn > 0
    && dot(cross(sub(b, a), ap), n) >= 0
    && dot(cross(sub(c, b), sub(p, b)), n) >= 0
    && dot(cross(sub(a, c), sub(p, c)), n) >= 0
  ) {
    const h = dot(ap, n);
    return (h * h) / nn;
  }
  return Math.min(pointSegment2(p, a, b), pointSegment2(p, b, c), pointSegment2(p, c, a));
}

/** Squared distance from p to segment a b. */
function pointSegment2(p, a, b) {
  const ab = sub(b, a), ap = sub(p, a), len2 = dot(ab, ab);
  const x = sub(ap, along([0, 0, 0], ab, len2 > 0 ? clamp01(dot(ap, ab) / len2) : 0));
  return dot(x, x);
}

/**
 * Squared distance between segments p1 q1 and p2 q2 (Ericson, 5.1.9). For
 * two all but parallel, that solve is ill-conditioned and can miss where
 * they cross by far more than the rounding of their points; so where the
 * two cross seen along `n` (a normal of the plane they nearly share), the
 * points they cross at, found from signed areas, are measured as well.
 * Each way gives two points on the segments, so the nearer pair is right.
 */
function segmentSegment2(p1, q1, p2, q2, n) {
  const d1 = sub(q1, p1), d2 = sub(q2, p2), r = sub(p1, p2);
  const a = dot(d1, d1), e = dot(d2, d2), f = dot(d2, r), c = dot(d1, r), b = dot(d1, d2);
  const denom = a * e - b * b;
  let s = denom > 0 ? clamp01((b * f - c * e) / denom) : 0;
  let t = (b * s + f) / e;
  if (t < 0) {
    t = 0;
    s = clamp01(-c / a);
  } else if (t > 1) {
    t = 1;
    s = clamp01((b - c) / a);
  }
  const x = sub(along(p1, d1, s), along(p2, d2, t));
  let best = dot(x, x);
  const s1 = dot(cross(d1, sub(p2, p1)), n), s2 = dot(cross(d1, sub(q2, p1)), n);
  const s3 = dot(cross(d2, sub(p1, p2)), n), s4 = dot(cross(d2, sub(q1, p2)), n);
  if (s1 * s2 < 0 && s3 * s4 < 0) {
    const y = sub(along(p1, d1, s3 / (s3 - s4)), along(p2, d2, s1 / (s1 - s2)));
    best = Math.min(best, dot(y, y));
  }
  return best;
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
 * of the other is a wall with no thickness, and stays to be refused; a
 * cut point through the wall, 2, is on none),
 * where the triangle beside the edge has area (a flat one is flipped by
 * itself, under these same rules, or is refused), where the new edge is
 * not one already, and where both halves have area and face as the
 * triangle they split did. Each flip leaves one triangle
 * fewer with no area and makes none, so the passes end.
 * @param {Float32Array} F  positions as the STL holds them
 * @param {Uint32Array} indices
 * @param {Uint32Array} faceId
 * @param {ArrayLike<number>} surface  per point
 * @param {Int32Array|null} [from]  per triangle, the one it was before
 *   (null: itself)
 * @returns {{ indices: Uint32Array, faceId: Uint32Array, flipped: number, from: Int32Array }}
 *   `from` with −1 for each triangle a flip made
 */
function flipCaps(F, indices, faceId, surface, from = null) {
  const T = Uint32Array.from(indices);
  const ids = Uint32Array.from(faceId);
  const nT = T.length / 3;
  const was = from ? Int32Array.from(from) : Int32Array.from({ length: nT }, (_, t) => t);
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
      if (surface[c] > 1 || surface[a] !== surface[c] || surface[b] !== surface[c]) continue;
      const u = across(b, a);
      if (u === undefined) continue;
      let d = -1;
      for (let e = 0; e < 3; e++) if (T[u * 3 + e] !== a && T[u * 3 + e] !== b) d = T[u * 3 + e];
      if (d < 0 || about.get(c).some((s) => has(s, c) && has(s, d))) continue;
      // A flat triangle beside the edge has no halves to split into, and
      // its normal is only rounding: it is flipped by itself or refused.
      if (area2Of(F, b, a, d) < DEGENERATE_AREA2) continue;
      if (area2Of(F, a, d, c) < DEGENERATE_AREA2 || area2Of(F, d, b, c) < DEGENERATE_AREA2) continue;
      const n = normal(b, a, d);
      if (dot(n, normal(a, d, c)) <= 0 || dot(n, normal(d, b, c)) <= 0) continue;
      T.set([a, d, c], t * 3);
      T.set([d, b, c], u * 3);
      ids[t] = ids[u];
      was[t] = was[u] = -1;
      about.get(d)?.push(t);
      about.get(c).push(u);
      flipped++;
    }
  }
  return { indices: T, faceId: ids, flipped, from: was };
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
