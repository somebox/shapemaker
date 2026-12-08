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
import { formShapeHolds } from "./solid/form.js";
import { faceFrames } from "./faceframe.js";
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

/** A state with Smooth off: its skeleton before Smooth moved any corner. */
const flatState = (state) => ({ ...state, soften: 0 });

/**
 * Two slots per stage: enough for the preview/export pair, no unbounded
 * growth. Points and hulls keep four: a subdivided shape with Smooth reads
 * three skeletons a build (its own, the same before Smooth, and the solid
 * it was cut from).
 */
function createPipeline() {
  const points = new Map();
  const hulls = new Map();
  const solids = new Map();
  // What the solids of one shape found out about its Through holes on
  // Smooth's form, kept under the solid's key without Smooth: the next
  // Smooth on the same shape starts from it (createThroughMemory).
  const throughMemories = new Map();
  // Whether a solid Smooth's form could be made of (`parentTakesForm`).
  const formShapes = new Map();

  // LRU: a hit re-inserts the key so the most-recently-used entry survives
  // eviction (Map preserves insertion order; delete+set refreshes it).
  const remember = (map, key, make, slots = 2) => {
    if (map.has(key)) {
      const value = map.get(key);
      map.delete(key);
      map.set(key, value);
      return value;
    }
    const value = make();
    if (map.size >= slots) map.delete(map.keys().next().value);
    map.set(key, value);
    return value;
  };

  /** The unit skeleton of a state, and the key it is kept under. */
  const unit = (base, state) => {
    if (!isKnownBase(base)) {
      throw validationError("points", "base", `Unknown base "${base}"`);
    }
    const params = generatorParams(base, state);
    const pointsKey = JSON.stringify({ base, ...params });
    const cloud = remember(points, pointsKey, () =>
      withJitter(base, BASES[base].points(params), params),
    4);
    const merge = mergePolicy(base, params);
    const hullKey = JSON.stringify({ pointsKey, merge });
    const skeleton = remember(hulls, hullKey, () =>
      buildUnitSkeleton(base, cloud, merge, params),
    4);
    return { skeleton, hullKey };
  };

  /** Through sides, which a subdivided shape cuts from its flat facets (the radius field turns them Tapered, decision 2). */
  const throughFacets = (state) => state.smoothEngine !== "field" && (state.openings ?? DEFAULT_STATE.openings) &&
    (state.openingAxis ?? DEFAULT_STATE.openingAxis) === "through";
  /** The solid a subdivided shape was cut from, at the size it is built. */
  const parentOf = (base, state) =>
    scaleSkeleton(unit(base, { ...flatState(state), subdiv: 0 }).skeleton, state.circumdiameterMm / 2);
  /** Whether that solid is one Smooth's form can be made of (`formShapeHolds`), per solid and size. */
  const parentTakesForm = (base, state) => {
    const key = JSON.stringify({ hullKey: unit(base, { ...flatState(state), subdiv: 0 }).hullKey, d: state.circumdiameterMm });
    return remember(formShapes, key, () => {
      const parent = parentOf(base, state);
      return formShapeHolds(parent, faceFrames(parent));
    }, 4);
  };

  /**
   * What the printed shell of a subdivided shape with Smooth is laid out
   * on: the shape's own faces, with their corners where they were before
   * Smooth moved them, so each sub-face lies flat in the face it was cut
   * from. Null where the shell is laid out on the shape itself: no
   * Subdivide or no Smooth, Through sides (`throughFacets`), or a solid
   * cut from one no form is made of (the build would find so first, and
   * keep the facets). A form refused as it is built is found only by the
   * build (`run`).
   */
  const layoutOf = (base, state) => {
    if (!((state.subdiv ?? 0) > 0 && (state.soften ?? 0) > 0) || throughFacets(state)) return null;
    const shape = unit(base, state).skeleton;
    const flat = unit(base, flatState(state)).skeleton;
    // (Smooth moves corners and adds none; anything else is not this shape.)
    if (flat.positions.length !== shape.positions.length) return null;
    if (state.smoothEngine !== "field" && !parentTakesForm(base, state)) return null;
    return { positions: flat.positions, faces: shape.faces, macroFaceId: shape.macroFaceId };
  };

  return {
    /**
     * Normalized hull skeleton for a base (unit circumradius).
     * Used by base-change adaptation to obtain limits without a full compile.
     * @param {string} base
     * @param {object} [state]  supplies generator params for parametric bases
     */
    hullSkeleton(base, state = {}) {
      return unit(base, state).skeleton;
    },

    /**
     * The unit skeleton a state's printed shell is laid out on: the hull
     * skeleton, or a subdivided shape's flat layout under Smooth
     * (`layoutOf`). Limits are read from this one.
     */
    shellSkeleton(base, state = {}) {
      return layoutOf(base, state) ?? unit(base, state).skeleton;
    },

    /**
     * @param {object} state
     * @param {{ store?: boolean }} [opts]  `store: false` builds the shell
     *   without keeping it, for a trial of a state the user has not asked
     *   for: the two cached models stay, and building that state later is
     *   a build with its own cost. A shell already cached is still used.
     */
    run(state, { store = true } = {}) {
      const soften = state.soften ?? 0;
      const { skeleton: unitSkeleton, hullKey } = unit(state.base, state);
      // Smooth on a subdivided shape moves its skeleton's corners and
      // leaves flat facets between them (subdivide.js): that is the shape,
      // and what sheets are cut from. Its printed shell is curved instead,
      // as at Subdivide None: laid out on the same faces with their
      // corners unmoved, then moved onto the form of the solid they were
      // cut from (`formSkeleton` in buildShell).
      const smoothedSub = (state.subdiv ?? 0) > 0 && soften > 0;
      const layoutUnit = layoutOf(state.base, state);

      const roundingMm = state.roundingMm ?? 0;
      // (A smoothed skeleton has had its Smooth.)
      const shellSoften = smoothedSub ? 0 : soften;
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
        // Not a state key: a caller's choice of Smooth engine (a prototype).
        ...(state.smoothEngine ? { smoothEngine: state.smoothEngine } : {}),
        ...(state.fieldBorderRule ? { fieldBorderRule: state.fieldBorderRule } : {}),
        ...(state.fieldLayout ? { fieldLayout: state.fieldLayout } : {}),
      };
      const solidKey = JSON.stringify(solidParams);

      const build = () => {
        const R = state.circumdiameterMm / 2;
        const skeleton = scaleSkeleton(unitSkeleton, R);
        // A trial keeps nothing of its own Through memory either: it starts
        // from a copy of what earlier builds found, so the shell it holds
        // there is built again by the build that is kept.
        const throughKey = JSON.stringify({ ...solidParams, soften: undefined });
        const throughMemory = store
          ? remember(throughMemories, throughKey, () => createThroughMemory())
          : createThroughMemory(throughMemories.get(throughKey));
        const shell = (on, more) => buildShell(on, {
          wallMm: state.wallMm,
          borderMm: state.borderMm,
          borderFraction: state.borderFraction,
          filletMm: state.filletMm,
          roundingMm,
          edgeDiv: state.edgeDiv,
          openings: state.openings,
          depth: state.depth,
          openingGenerator:
            OPENING_GENERATORS[state.openingStyle ?? DEFAULT_STATE.openingStyle],
          openingAxis: state.openingAxis ?? DEFAULT_STATE.openingAxis,
          breakOut: state.breakOut ?? DEFAULT_STATE.breakOut,
          wallMode: state.wallMode ?? DEFAULT_STATE.wallMode,
          smoothEngine: state.smoothEngine,
          fieldBorderRule: state.fieldBorderRule,
          fieldLayout: state.fieldLayout,
          throughMemory,
          ...more,
        });
        /** The shell on the shape's own flat facets, and why. */
        const facets = (why) => {
          const solid = shell(skeleton, { soften: shellSoften });
          if (why) solid.info.formFallback = why;
          return { skeleton, solid, layout: null };
        };
        if (!layoutUnit) return facets(smoothedSub ? (throughFacets(state) ? "facets-through" : "facets") : null);
        const layout = scaleSkeleton(layoutUnit, R);
        try {
          const solid = shell(layout, { soften, formSkeleton: parentOf(state.base, state) });
          return { skeleton, solid, layout };
        } catch (err) {
          if (!err?.formUnavailable) throw err;
          // Spiked on some faces and dimpled on others, or a form that
          // does not hold.
          return facets("facets");
        }
      };
      return store ? remember(solids, solidKey, build) : solids.get(solidKey) ?? build();
    },

    clear() {
      points.clear();
      hulls.clear();
      solids.clear();
      throughMemories.clear();
      formShapes.clear();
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

/**
 * @param {object} state
 * @param {{ store?: boolean }} [opts]  see `run`
 */
export function runPipeline(state, opts) {
  return shared.run(state, opts);
}

/** Normalized unit hull for a base (shared cache). */
export function hullSkeletonForBase(base, state = {}) {
  return shared.hullSkeleton(base, state);
}

/** The unit skeleton a state's printed shell is laid out on (shared cache). */
export function shellSkeletonForBase(base, state = {}) {
  return shared.shellSkeleton(base, state);
}

/** Clear the shared cache (tests). */
export function clearPipelineCache() {
  shared.clear();
}
