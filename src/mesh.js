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
 * @param {Float64Array} positions64
 * @param {Uint32Array} indices
 * @param {Uint32Array} faceId
 * @param {ArrayLike<number>} [group]  per vertex: an edge between two
 *   groups is never collapsed (a shell's outer and inner surfaces)
 * @returns {{ positions: Float64Array, indices: Uint32Array, faceIds: Uint32Array, collapsed: number }}
 */
export function collapseFloat32Edges(positions64, indices, faceId, group = null) {
  const F = new Float32Array(positions64);
  const same = (a, b) =>
    F[a * 3] === F[b * 3] && F[a * 3 + 1] === F[b * 3 + 1] && F[a * 3 + 2] === F[b * 3 + 2];
  const nT = indices.length / 3;
  /** Corners as collapsed so far, made on the first collapse. */
  let T = null;
  /** @type {Uint8Array|null} */
  let alive = null;
  /** @type {number[][]|null} vertex → the triangles it has been a corner of */
  let vt = null;
  const has = (t, v) => T[t * 3] === v || T[t * 3 + 1] === v || T[t * 3 + 2] === v;
  const ring = (v) => {
    const s = new Set();
    for (const t of vt[v]) {
      if (!alive[t] || !has(t, v)) continue;
      for (let e = 0; e < 3; e++) if (T[t * 3 + e] !== v) s.add(T[t * 3 + e]);
    }
    return s;
  };
  let collapsed = 0;
  // Each pass that collapses an edge drops a vertex, so the passes end.
  for (let before = -1; collapsed > before; ) {
    before = collapsed;
    for (let t = 0; t < nT; t++) {
      for (let k = 0; k < 3; k++) {
        if (alive && !alive[t]) break;
        const at = T ?? indices;
        const a = at[t * 3 + k], b = at[t * 3 + (k + 1) % 3];
        if (a === b || !same(a, b) || (group && group[a] !== group[b])) continue;
        if (!T) {
          T = Int32Array.from(indices);
          alive = new Uint8Array(nT).fill(1);
          vt = Array.from({ length: F.length / 3 }, () => []);
          for (let j = 0; j < indices.length; j++) vt[indices[j]].push(Math.floor(j / 3));
        }
        // Link condition: two triangles on the edge, and no neighbour of
        // both ends but their two far corners.
        let shared = 0;
        for (const s of vt[a]) if (alive[s] && has(s, a) && has(s, b)) shared++;
        if (shared !== 2) continue;
        const nb = ring(b);
        let common = 0;
        for (const v of ring(a)) if (nb.has(v)) common++;
        if (common !== 2) continue;
        const keep = Math.min(a, b), drop = Math.max(a, b);
        if (leavesTwice(T, alive, vt, keep, drop, has)) continue;
        for (const s of vt[drop]) {
          if (!alive[s] || !has(s, drop)) continue;
          if (has(s, keep)) {
            alive[s] = 0;
            continue;
          }
          for (let j = 0; j < 3; j++) if (T[s * 3 + j] === drop) T[s * 3 + j] = keep;
          vt[keep].push(s);
        }
        collapsed++;
      }
    }
  }
  if (!collapsed) return { positions: positions64, indices, faceIds: faceId, collapsed: 0 };
  const keep = [];
  const keepFace = [];
  for (let t = 0; t < nT; t++) {
    if (!alive[t]) continue;
    keep.push(T[t * 3], T[t * 3 + 1], T[t * 3 + 2]);
    keepFace.push(faceId[t]);
  }
  const remap = new Int32Array(F.length / 3).fill(-1);
  for (const v of keep) remap[v] = 0;
  let n = 0;
  for (let v = 0; v < remap.length; v++) if (remap[v] === 0) remap[v] = n++;
  const positions = new Float64Array(n * 3);
  for (let v = 0; v < remap.length; v++) {
    const m = remap[v];
    if (m < 0) continue;
    positions[m * 3] = positions64[v * 3];
    positions[m * 3 + 1] = positions64[v * 3 + 1];
    positions[m * 3 + 2] = positions64[v * 3 + 2];
  }
  return {
    positions,
    indices: Uint32Array.from(keep, (v) => remap[v]),
    faceIds: Uint32Array.from(keepFace),
    collapsed,
  };
}

/**
 * Whether moving `drop` onto `keep` leaves two triangles on the same three
 * corners. An edge of a closed piece of four triangles (a tetrahedral
 * cavity) meets the link condition, and its collapse leaves the other two
 * as one triangle wound both ways: a sheet with no thickness, which every
 * edge check passes.
 * @returns {boolean}
 */
function leavesTwice(T, alive, vt, keep, drop, has) {
  const corners = (s, from, to) => {
    const c = [T[s * 3], T[s * 3 + 1], T[s * 3 + 2]].map((v) => (v === from ? to : v));
    return c.sort((x, y) => x - y).join();
  };
  const sets = new Set();
  for (const s of vt[keep]) {
    if (alive[s] && has(s, keep) && !has(s, drop)) sets.add(corners(s, -1, -1));
  }
  const seen = new Set();
  for (const s of vt[drop]) {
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
