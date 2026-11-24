/**
 * Stage runner + per-stage cache.
 *
 * points (normalized) → hull/skeleton (unit) → scale to mm → shell.
 * `faceIndex` is never part of a key — re-resting must not rebuild the solid.
 *
 * Size changes rebuild the solid only; QuickHull is not re-run.
 */

import { BASES, isKnownBase } from "./bases.js";
import { hullToSkeleton, MERGE_POLICY_ID, MERGE_SKIP_ID } from "./hull.js";
import { edgeList, assertStarShaped } from "./skeleton.js";
import { buildShell, createThroughMemory, OPENING_GENERATORS } from "./solid/shell.js";
import { validationError } from "./validate.js";
import { DEFAULT_STATE } from "./schema.js";
import { jitterPoints } from "./points/jitter.js";
import { perturbSkeletonPlanes } from "./plane-perturb.js";
import { subdivideSkeleton, effectiveSubdivLevel } from "./subdivide.js";
import { truncateSkeleton } from "./truncate.js";
import { dualSkeleton } from "./dual.js";
import { spikeSkeleton } from "./solid/spike.js";

/**
 * Generator + jitter params for a base — minimal, so cache keys stay small.
 * Jitter applies to any base; its seed rides along whenever jitter > 0.
 */
function generatorParams(base, state) {
  const jitter = state.jitter ?? DEFAULT_STATE.jitter;
  const subdiv = state.subdiv ?? DEFAULT_STATE.subdiv;
  const soften = state.soften ?? DEFAULT_STATE.soften;
  const truncate = state.truncate ?? DEFAULT_STATE.truncate;
  const spike = state.spike ?? DEFAULT_STATE.spike;
  const out = {
    ...(state.dual === true ? { dual: true } : {}),
    ...(truncate > 0 ? { truncate } : {}),
    ...(spike > 0 ? { spike } : {}),
    ...(jitter > 0
      ? {
          jitter,
          seed: state.seed ?? DEFAULT_STATE.seed,
          mode: state.jitterMode ?? DEFAULT_STATE.jitterMode,
        }
      : {}),
    ...(subdiv > 0
      ? {
          subdiv,
          subdivStyle: state.subdivStyle ?? DEFAULT_STATE.subdivStyle,
          soften,
        }
      : {}),
  };
  if (!BASES[base]?.parametric) return out;
  return {
    ...out,
    points: state.points ?? DEFAULT_STATE.points,
    seed: state.seed ?? DEFAULT_STATE.seed,
    separation: state.separation ?? DEFAULT_STATE.separation,
  };
}

/**
 * Merge policy — coplanar merge runs for exact regular generators; jittered
 * regulars keep it too, because their jitter is applied to face *planes*
 * after the merge (vertices re-derived via the dual hull, polygons kept).
 * Random bases with nonzero jitter still skip: jittered random points are
 * almost never coplanar, so merging would be a no-op with over-merge risk.
 */
function mergePolicy(base, params) {
  if (BASES[base]?.merge === false) return MERGE_SKIP_ID;
  if (params.jitter > 0 && !BASES[base]?.regular) return MERGE_SKIP_ID;
  return MERGE_POLICY_ID;
}

/**
 * On-sphere point jitter for non-regular bases; identity elsewhere. Regular
 * bases jitter after the hull stage via plane perturbation instead.
 */
function withJitter(base, cloud, params) {
  if (!(params.jitter > 0)) return cloud;
  if (BASES[base]?.regular) return cloud;
  return jitterPoints(cloud, {
    seed: params.seed,
    jitter: params.jitter,
    mode: params.mode,
  });
}

/**
 * Hull stage for one base. Operation order is load-bearing:
 * jitter (distort the form) → dual → truncate → spike → subdivide → smooth.
 * Dual sits right after jitter: it needs the simple convex solid (its
 * planes become the new vertices), and it must precede Truncate so a
 * triangulation's dual — all three-valent corners — truncates exactly.
 * Plane perturbation must run on the simple base solid — perturbing the
 * near-coplanar plane families a subdivision creates makes most of them
 * non-binding, silently discarding the subdivision and its smoothing. The
 * parametric bases follow the same order naturally (points jitter before
 * the hull). Spike runs after truncate so a soccer ball can still grow
 * pyramids; it must not re-hull (that would fill the valleys).
 */
function buildUnitSkeleton(base, cloud, merge, params) {
  let sk = hullToSkeleton(cloud, merge === MERGE_SKIP_ID ? { merge: false } : {});
  if (BASES[base]?.regular && params.jitter > 0) {
    sk = perturbSkeletonPlanes(sk, {
      seed: params.seed,
      jitter: params.jitter,
      mode: params.mode,
    });
  }
  if (params.dual) {
    try {
      sk = dualSkeleton(sk);
    } catch (err) {
      if (err?.validation) throw err;
      throw validationError(
        "points",
        "dual",
        "This shape has no clean dual — try less jitter or a different seed",
        { clampTo: false },
      );
    }
  }
  if (params.truncate > 0) {
    sk = truncateSkeleton(sk, params.truncate / 100);
  }
  if (params.spike > 0) {
    sk = spikeSkeleton(sk, params.spike);
  }
  const softenFrac = (params.soften ?? 0) / 100;
  const subdivLevel = effectiveSubdivLevel(
    params.subdiv,
    softenFrac,
    sk.faces.length,
  );
  if (subdivLevel > 0) {
    try {
      sk = subdivideSkeleton(
        sk,
        subdivLevel,
        softenFrac,
        params.subdivStyle,
      );
    } catch (err) {
      if (err?.validation) throw err;
      throw validationError(
        "points",
        "soften",
        "This smoothing level folds the surface — try a lower value",
        { clampTo: 0 },
      );
    }
  }
  if (params.spike > 0) {
    try {
      assertStarShaped(sk);
    } catch (err) {
      if (err?.validation) throw err;
      throw validationError(
        "points",
        "spike",
        "This spike height folds the surface — try a lower value",
        { clampTo: 0 },
      );
    }
  }
  return sk;
}

/** Two slots per stage: enough for the preview/export pair, no unbounded growth. */
function createPipeline() {
  const points = new Map();
  const hulls = new Map();
  const solids = new Map();
  // What the solids of one shape found out about its Through holes on
  // Smooth's form, kept under the solid's key without Smooth: the next
  // Smooth on the same shape starts from it (createThroughMemory).
  const throughMemories = new Map();

  // LRU: a hit re-inserts the key so the most-recently-used entry survives
  // eviction (Map preserves insertion order; delete+set refreshes it).
  const remember = (map, key, make) => {
    if (map.has(key)) {
      const value = map.get(key);
      map.delete(key);
      map.set(key, value);
      return value;
    }
    const value = make();
    if (map.size >= 2) map.delete(map.keys().next().value);
    map.set(key, value);
    return value;
  };

  return {
    /**
     * Normalized hull skeleton for a base (unit circumradius).
     * Used by base-change adaptation to obtain limits without a full compile.
     * @param {string} base
     * @param {object} [state]  supplies generator params for parametric bases
     */
    hullSkeleton(base, state = {}) {
      if (!isKnownBase(base)) {
        throw validationError("points", "base", `Unknown base "${base}"`);
      }
      const params = generatorParams(base, state);
      const pointsKey = JSON.stringify({ base, ...params });
      const cloud = remember(points, pointsKey, () =>
        withJitter(base, BASES[base].points(params), params),
      );
      const merge = mergePolicy(base, params);
      const hullKey = JSON.stringify({ pointsKey, merge });
      return remember(hulls, hullKey, () =>
        buildUnitSkeleton(base, cloud, merge, params),
      );
    },

    run(state) {
      if (!isKnownBase(state.base)) {
        throw validationError("points", "base", `Unknown base "${state.base}"`);
      }

      const params = generatorParams(state.base, state);
      const pointsKey = JSON.stringify({ base: state.base, ...params });
      const cloud = remember(points, pointsKey, () =>
        withJitter(state.base, BASES[state.base].points(params), params),
      );

      const merge = mergePolicy(state.base, params);
      const hullKey = JSON.stringify({ pointsKey, merge });
      const unitSkeleton = remember(hulls, hullKey, () =>
        buildUnitSkeleton(state.base, cloud, merge, params),
      );

      const roundingMm = state.roundingMm ?? 0;
      const shellSoften = (state.subdiv ?? 0) > 0 ? 0 : (state.soften ?? 0);
      const solidParams = {
        hullKey,
        circumdiameterMm: state.circumdiameterMm,
        wallMm: state.wallMm,
        borderMm: state.borderMm ?? null,
        borderFraction: state.borderFraction ?? null,
        filletMm: state.filletMm,
        roundingMm,
        ...(shellSoften > 0 ? { soften: shellSoften } : {}),
        edgeDiv: state.edgeDiv,
        openings: state.openings,
        openingStyle: state.openingStyle ?? DEFAULT_STATE.openingStyle,
        openingAxis: state.openingAxis ?? DEFAULT_STATE.openingAxis,
        breakOut: state.breakOut ?? DEFAULT_STATE.breakOut,
        wallMode: state.wallMode ?? DEFAULT_STATE.wallMode,
        depth: state.depth,
      };
      const solidKey = JSON.stringify(solidParams);

      const { skeleton, solid } = remember(solids, solidKey, () => {
        const R = state.circumdiameterMm / 2;
        const skeleton = scaleSkeleton(unitSkeleton, R);
        const throughMemory = remember(
          throughMemories,
          JSON.stringify({ ...solidParams, soften: undefined }),
          createThroughMemory,
        );
        const solid = buildShell(skeleton, {
          wallMm: state.wallMm,
          borderMm: state.borderMm,
          borderFraction: state.borderFraction,
          filletMm: state.filletMm,
          roundingMm,
          soften: shellSoften,
          edgeDiv: state.edgeDiv,
          openings: state.openings,
          depth: state.depth,
          openingGenerator:
            OPENING_GENERATORS[state.openingStyle ?? DEFAULT_STATE.openingStyle],
          openingAxis: state.openingAxis ?? DEFAULT_STATE.openingAxis,
          breakOut: state.breakOut ?? DEFAULT_STATE.breakOut,
          wallMode: state.wallMode ?? DEFAULT_STATE.wallMode,
          throughMemory,
        });
        return { skeleton, solid };
      });

      return { skeleton, solid };
    },

    clear() {
      points.clear();
      hulls.clear();
      solids.clear();
      throughMemories.clear();
    },
  };
}

/**
 * @param {{ positions: Float64Array, faces: number[][], edges?: number[][] }} unit
 * @param {number} radius
 */
export function scaleSkeleton(unit, radius) {
  const positions = new Float64Array(unit.positions.length);
  for (let i = 0; i < unit.positions.length; i++) {
    positions[i] = unit.positions[i] * radius;
  }
  const faces = unit.faces.map((f) => f.slice());
  const out = { positions, faces, edges: edgeList(faces) };
  if (unit.macroFaceId) out.macroFaceId = unit.macroFaceId.slice();
  if (unit.apexStart != null) out.apexStart = unit.apexStart;
  return out;
}

const shared = createPipeline();

/** @param {object} state */
export function runPipeline(state) {
  return shared.run(state);
}

/** Normalized unit hull for a base (shared cache). */
export function hullSkeletonForBase(base, state = {}) {
  return shared.hullSkeleton(base, state);
}

/** Clear the shared cache (tests). */
export function clearPipelineCache() {
  shared.clear();
}
