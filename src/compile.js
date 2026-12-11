/**
 * THE regeneration entrypoint.
 * compile(state) → { skeleton, restSkeleton, mesh, metrics, validation, orientation }
 * compileShape(state) → { skeleton, validation, state }, the same shape with
 * no printed shell, for production steps that don't need one.
 *
 * `restSkeleton` is the skeleton whose faces the printed shell rests on:
 * the shape's own, except for a subdivided shape under Smooth, whose shell
 * is laid out on the same faces before Smooth moved their corners (each
 * sub-face flat in the face it was cut from) and then curved onto a form.
 *
 * UI, hash parsing, export buttons, and tests all call these. They never throw
 * for bad input: every user-reachable failure comes back as `validation`, so a
 * stale URL hash or an out-of-range preset degrades instead of blanking.
 */

import { DEFAULT_STATE, PRINT_KEYS } from "./schema.js";
import { runPipeline, hullSkeletonForBase, shellSkeletonForBase, scaleSkeleton } from "./pipeline.js";
import { computeOrientation, defaultRestingFace, shellOrientation } from "./orient.js";
import { placeForStl, toMesh } from "./mesh.js";
import { computeMetrics, shapeMeasures } from "./metrics.js";
import { computeLimits, borderPrintabilityWarning, filletCeiling } from "./limits.js";
import { validateState } from "./validate.js";
import { csgLoadError, csgReady, needsCsg } from "./solid/csg.js";

/**
 * Result when nothing could be built. `limits` still describes the shape
 * when its skeleton builds, so the controls can show what fits.
 */
function emptyResult(state, validation) {
  return {
    skeleton: null, mesh: null, metrics: null, validation, orientation: null, state,
    limits: limitsForState(state),
  };
}

/**
 * Status line for Normal openings that cannot go fully straight: how many,
 * how far they tilt, and the wall that would straighten them all.
 * @param {{ axisLeanFaces: number|null, axisCentreFaces: number|null, axisFlatFaces: number|null, axisTiltMaxDeg: number|null, normalStraightWallMm: number|null }} info
 * @param {number} faceCount
 * @param {number} wallMm
 */
function straightAxisWarning(info, faceCount, wallMm) {
  if (!(info.axisLeanFaces > 0)) return null;
  const centre = info.axisCentreFaces ?? 0;
  const tilted = info.axisLeanFaces - centre;
  const parts = [];
  if (tilted > 0) {
    parts.push(
      `${tilted} of ${faceCount} openings tilt up to ${info.axisTiltMaxDeg.toFixed(1)}° ` +
      `beside a tight edge to keep an inner rim`,
    );
  }
  // On a form (Smooth): faces whose straight wall would lie along a skin.
  const flat = info.axisFlatFaces ?? 0;
  if (centre - flat > 0) {
    parts.push(
      `${centre - flat} of ${faceCount} openings follow the centre because a straight ` +
      `hole misses their inner face`,
    );
  }
  if (flat > 0) {
    parts.push(
      `${flat} of ${faceCount} openings follow the centre because a straight ` +
      `wall would lie along the smoothed surface`,
    );
  }
  const fit = info.normalStraightWallMm;
  // Only a wall below the current one is advice; a fit at or above it
  // would contradict the tilt (the per-edge limit is linear, the corners
  // of uneven shapes are not quite).
  const hint = fit != null && fit >= 0.1 && fit < wallMm
    ? ` — a Wall of ${(Math.floor(fit * 10) / 10).toFixed(1)} mm or less keeps them straight`
    : "";
  return { stage: "solid", key: "openingAxis", message: parts.join("; ") + hint };
}

/**
 * Slider ceilings for a state, or null when its skeleton cannot be built
 * (unknown base, a skeleton operator refusing the parameters).
 * @param {Partial<typeof DEFAULT_STATE>} state
 */
export function limitsForState(state) {
  const s = { ...DEFAULT_STATE, ...state };
  if (!(s.circumdiameterMm > 0)) return null;
  // Best effort on an already-failing state: any skeleton failure here is
  // reported by the compile that called it, so it only means "no limits".
  try {
    const unit = shellSkeletonForBase(s.base, s);
    return limitsFor(scaleSkeleton(unit, s.circumdiameterMm / 2), s);
  } catch {
    return null;
  }
}

/**
 * Wall, border, and rounding ceilings come from the skeleton (and macro
 * topology) the shell will actually solidify. Fillet may use the
 * pre-subdivision solid when subdivided: tiny sub-faces would crush that
 * slider to near-zero, and the shell clamps it per-face at solidify time.
 * With the shell built, the Fillet ceiling also leaves out the faces it
 * closed at their inner end (`solid.info.closedAtInnerEnd`).
 */
function limitsFor(skeleton, state, closedAtInnerEnd = null) {
  const limits = computeLimits(skeleton, state, closedAtInnerEnd);
  if ((state.subdiv ?? 0) > 0 && state.openings !== false) {
    // Only the Fillet ceiling is wanted of the pre-subdivision solid: its
    // wall and rounding limits are not, and take far longer to work out.
    const unit = hullSkeletonForBase(state.base, { ...state, subdiv: 0, soften: 0 });
    const preSub = filletCeiling(scaleSkeleton(unit, state.circumdiameterMm / 2), state);
    if (limits.filletMmMax != null && preSub != null) {
      limits.filletMmMax = Math.max(limits.filletMmMax, preSub);
    }
  }
  return limits;
}

/**
 * Full state from partial input. Border has two mutually exclusive spellings.
 * Fraction scales with face size; millimetres keep a constant strut (legacy /
 * headless fits). An explicit spelling displaces the other — including the
 * default fraction.
 * @param {Partial<typeof DEFAULT_STATE>} partial
 */
function withDefaults(partial) {
  const state = { ...DEFAULT_STATE, ...partial };
  const inMm = partial.borderMm !== undefined && partial.borderMm !== null;
  const inFrac =
    partial.borderFraction !== undefined && partial.borderFraction !== null;
  if (inMm && !inFrac) {
    state.borderMm = partial.borderMm;
    state.borderFraction = null;
  } else if (inFrac && !inMm) {
    state.borderFraction = partial.borderFraction;
    state.borderMm = null;
  } else if (!inMm && !inFrac) {
    state.borderMm = null;
  }
  return state;
}

/**
 * The resting face. An unknown index is recoverable — fall back and warn
 * rather than fail, so shared links survive shape changes.
 */
function resolveFace(skeleton, faceIndex, validation) {
  if (Number.isInteger(faceIndex) && faceIndex >= 0 && faceIndex < skeleton.faces.length) return faceIndex;
  const fallback = defaultRestingFace(skeleton);
  if (Number.isInteger(faceIndex) && faceIndex >= 0) {
    validation.warnings.push({
      stage: "orient",
      key: "faceIndex",
      message: `Resting face ${faceIndex} does not exist on this shape — using face ${fallback}`,
      clampTo: fallback,
    });
  }
  return fallback;
}

/**
 * The shape alone: the same skeleton compile() builds, with no shell, so
 * what only a printed shell cares about (wall, rounding, quality) can
 * neither fail it nor slow it down.
 * @param {Partial<typeof DEFAULT_STATE>} [partial]
 */
export function compileShape(partial = {}) {
  const state = withDefaults(partial);
  const printDefaults = Object.fromEntries(PRINT_KEYS.map((k) => [k, DEFAULT_STATE[k]]));
  const validation = validateState({ ...state, ...printDefaults });
  if (!validation.ok) return { skeleton: null, validation, state };
  let skeleton;
  try {
    skeleton = scaleSkeleton(hullSkeletonForBase(state.base, state), state.circumdiameterMm / 2);
  } catch (err) {
    if (!err?.validation) throw err; // internal invariant — a bug, not bad input
    validation.ok = false;
    validation.errors.push(asValidationEntry(err, "pipeline"));
    return { skeleton: null, validation, state };
  }
  return { skeleton, validation, state: { ...state, faceIndex: resolveFace(skeleton, state.faceIndex, validation) } };
}

/**
 * The shape alone, ready to show: compileShape() plus its faces as a flat
 * mesh (one fan per face, faceId per triangle, so a face click still finds
 * its face), the resting orientation, its edge lengths, extents and limits. Cut and Fold
 * draw their own parts, so this is all the app builds for them.
 * @param {Partial<typeof DEFAULT_STATE>} [partial]
 */
export function compileShapeView(partial = {}) {
  const shape = compileShape(partial);
  if (!shape.validation.ok) return { ...shape, mesh: null, metrics: null, orientation: null, limits: null };
  const { skeleton, state } = shape;
  const indices = [], faceId = [];
  skeleton.faces.forEach((f, fi) => {
    for (let k = 1; k < f.length - 1; k++) {
      indices.push(f[0], f[k], f[k + 1]);
      faceId.push(fi);
    }
  });
  const mesh = toMesh(Float64Array.from(skeleton.positions), Uint32Array.from(indices), Uint32Array.from(faceId));
  const orientation = computeOrientation(skeleton, state.faceIndex);
  const { edgeMm, extentsMm } = shapeMeasures(skeleton, orientation.matrix);
  return { ...shape, mesh, orientation, metrics: null, edgeMm, extentsMm, limits: limitsFor(skeleton, state) };
}

/**
 * @param {number} n  faces that stay closed
 * @param {number} rounded  those of them closed by their rounded outline
 * @param {number} faces  faces on the shape
 * @param {string} small  what the others are: "too thin for an opening"
 */
function closedMessage(n, rounded, faces, small) {
  const of = `${n} of ${faces} faces`;
  if (rounded === 0) return `${of} are ${small} and stay closed`;
  if (rounded === n) {
    return `${of} have no room for an opening inside their rounded edges and stay closed`;
  }
  return `${of} stay closed: ${n - rounded} ${small}, ` +
    `${rounded} with no room for one inside their rounded edges`;
}

/**
 * The warning for faces no repair could fit, with advice that names only
 * what can change them. Under Even walls most of these are inner faces
 * too small for their rounding, and a thinner wall leaves them larger,
 * unless every one of them failed on its outer outline, which the wall
 * leaves as it is. A Scaled inner surface is a copy of the outer one, and
 * a solid shape has none: there too the outline itself is at fault, which
 * only the rounding changes. Of Rounding and Smooth, the one that set the
 * radius of the strips along those faces is named. An edge is rounded by
 * the larger of the two radii, so the other is not what was built there,
 * and turning it down changes nothing. Where both set strips there, both
 * are named, Smooth first: it lowers the count more often. Where the
 * shell does not say (no strip is built: Smooth under Subdivide shapes
 * the form), the one that is on is named, Rounding before Smooth.
 * Exported for tests.
 * @param {number} n  faces that could not be fitted
 * @param {number} faces  faces on the shape
 * @param {{ depth: string, wallMode: string, roundingMm: number, soften: number }} state
 * @param {{ outer?: number, roundedBy?: { rounding: boolean, smooth: boolean } }} [built]
 *   from the shell: how many of the n failed on their outer outline, and
 *   which of Rounding and Smooth set the strips along the n
 */
export function unfitWarning(n, faces, state, { outer = 0, roundedBy } = {}) {
  const evenWall = state.depth === "hollow" && state.wallMode === "even";
  const thinner = evenWall && outer < n;
  const controls = [];
  if (roundedBy?.smooth) controls.push("soften");
  if (roundedBy?.rounding) controls.push("roundingMm");
  if (controls.length === 0) {
    if (state.roundingMm > 0) controls.push("roundingMm");
    else if (state.soften > 0) controls.push("soften");
  }
  const less = controls.map((key) => (key === "soften" ? "less Smooth" : "less rounding")).join(" or ");
  const advice = thinner
    ? `; a thinner wall usually helps${less ? `, ${less} sometimes` : ""}`
    : less ? `; ${less} can help` : "";
  return {
    stage: "solid",
    key: thinner ? "wallMm" : controls[0] ?? "roundingMm",
    message: `${n} of ${faces} faces could not be fitted and may pass through their neighbours${advice}`,
  };
}

/**
 * @param {Partial<typeof DEFAULT_STATE>} [partial]
 */
export function compile(partial = {}) {
  const state = withDefaults(partial);

  // 1. Pure parameter checks — before any geometry runs.
  const validation = validateState(state);
  if (!validation.ok) return emptyResult(state, validation);

  // Through sides run on a mesh library that loads on demand (loadCsg). The app
  // waits for it before building, so this is a failed load or a headless
  // caller that skipped the await.
  if (needsCsg(state) && !csgReady()) {
    validation.ok = false;
    validation.errors.push({
      stage: "solid",
      key: "openingAxis",
      message: csgLoadError()
        ? "Through sides couldn't load — reload to try again, or use Straight"
        : "Through sides aren't loaded yet (headless callers: await loadCsg() first)",
      clampTo: "normal",
    });
    return emptyResult(state, validation);
  }

  // 2. Geometry. Stages throw validationError() for constraints that need a
  //    skeleton to evaluate (border vs apothem, wall vs inradius).
  let skeleton, solid, layout;
  try {
    ({ skeleton, solid, layout } = runPipeline(state));
  } catch (err) {
    if (!err?.validation) throw err; // internal invariant — a bug, not bad input
    validation.ok = false;
    validation.errors.push(checkedWallOffer(state, asValidationEntry(err, "pipeline")));
    return emptyResult(state, validation);
  }
  // 3. Resting face. The shell rests on the faces it was laid out on.
  const faceIndex = resolveFace(skeleton, state.faceIndex, validation);
  const restSkeleton = layout ?? skeleton;
  // Where the print's corners are: the skeleton's, or on a form those of
  // the faces it was laid out on, where the shell landed (same faces and
  // edges). A print on a form rests, and is measured, on its mesh.
  const onForm = Boolean(solid.info.formCorners);
  const printSkeleton = onForm
    ? { ...skeleton, positions: solid.info.formCorners, edgePaths: solid.info.formEdges }
    : skeleton;

  let orientation, metrics;
  try {
    orientation = shellOrientation(restSkeleton, faceIndex, onForm ? solid.mesh : null);
    // The STL holds the shell placed on this face, rounded to float32
    // again: a mesh that cannot be written so fails here, as the mesh
    // check fails, not when its file is made.
    placeForStl(solid.mesh, orientation.matrix);
    const limits = limitsFor(restSkeleton, state, solid.info.closedAtInnerEnd);
    // State-derived, so shared links / presets / project opens see it too —
    // not only the edit that clamped a border.
    // With every face closed no border was built, and there is none to
    // call thin: the guidance would fall back on the widths asked for.
    const noneOpened = solid.info.openingMinDiameterMm === 0;
    const guidance = noneOpened
      ? null
      : borderPrintabilityWarning(state, limits, solid.info.borderMm);
    if (guidance) validation.warnings.push(guidance);
    const axisWarning = straightAxisWarning(solid.info, skeleton.faces.length, state.wallMm);
    if (axisWarning) validation.warnings.push(axisWarning);
    // Faces that stay closed, with the cause: too small for any opening,
    // or a rounded outline that leaves the opening no room, which less
    // rounding opens again.
    if (solid.info.throughClosedFaces > 0) {
      validation.warnings.push({
        stage: "solid",
        key: "openingAxis",
        message: closedMessage(
          solid.info.throughClosedFaces, solid.info.throughClosedByRoundingFaces ?? 0,
          skeleton.faces.length, "too small to cut through",
        ),
      });
    }
    if (solid.info.closedFaces > 0) {
      validation.warnings.push({
        stage: "solid",
        key: "openings",
        message: closedMessage(
          solid.info.closedFaces, solid.info.closedByRoundingFaces ?? 0,
          skeleton.faces.length, "too thin for an opening",
        ),
      });
    }
    // The form stops short of the Smooth asked for: where its Through holes
    // fit no further (a whole setting), where it costs too much to build, or
    // where it would stand proud of the shape.
    // (At the Smooth that gives the form's radius with the Rounding as it
    // is: the share of that radius is Smooth's and Rounding's together.)
    const heldSmooth = solid.info.formHoldSmooth;
    const formShare = solid.info.formShare ?? 1;
    const formSmooth = Math.round(solid.info.formSmooth ?? state.soften);
    if (heldSmooth != null) {
      validation.warnings.push({
        stage: "solid",
        key: "soften",
        message:
          `Smooth is held at ${formShare < 1 ? formSmooth : heldSmooth}% on this shape — ` +
          `past that the Through holes would run into each other or off the side of the form`,
      });
    } else if (formShare < 0.99) {
      validation.warnings.push({
        stage: "solid",
        key: "soften",
        message:
          `Smooth is held at about ${formSmooth}% on this shape — ` +
          (solid.info.formHeldProud
            ? `past that its form would bulge out past the shape's own faces`
            : `past that its form takes too long to build`),
      });
    }
    if (solid.info.formFallback === "through") {
      validation.warnings.push({
        stage: "solid",
        key: "soften",
        message:
          "Smooth rounds only the edges at this setting — the Through holes " +
          "would run into each other or off the side of any fuller form",
      });
    }
    if (solid.info.formFallback === "facets-through") {
      validation.warnings.push({
        stage: "solid",
        key: "soften",
        message:
          "Smooth leaves flat facets on this shape — Through sides on a " +
          "subdivided shape are cut from the facets, not from a curved form",
      });
    }
    // The radius field (a prototype): borders Smooth would make too thin are
    // wider. (Faces left with no room for an opening are in closedFaces.)
    const widened = solid.info.field?.widenedFaces ?? 0;
    if (widened > 0) {
      validation.warnings.push({
        stage: "solid",
        key: "soften",
        message: `Smooth narrows ${widened} of ${skeleton.faces.length} borders — they are wider to keep their struts`,
      });
    }
    if (solid.info.unfitFaces > 0) {
      validation.warnings.push(unfitWarning(solid.info.unfitFaces, skeleton.faces.length, state, {
        outer: solid.info.unfitOuterFaces,
        roundedBy: solid.info.unfitRoundedBy,
      }));
    }
    if (solid.info.looseDropped > 0) {
      const v = solid.info.looseVolumeMm3 / 1000;
      const cm3 = v < 0.01 ? "< 0.01" : v.toFixed(2);
      validation.warnings.push({
        stage: "solid",
        key: "breakOut",
        message:
          `Break out cut ${solid.info.looseDropped} loose ` +
          `piece${solid.info.looseDropped === 1 ? "" : "s"} free (${cm3} cm³); ` +
          `they are left out of the model`,
      });
    }
    metrics = computeMetrics({
      skeleton,
      printed: printSkeleton,
      printedMesh: onForm ? solid.mesh : null,
      info: solid.info,
      orientation,
      watertight: solid.info.watertight,
      limits,
    });
  } catch (err) {
    if (!err?.validation) throw err; // internal invariant — a bug, not bad input
    validation.ok = false;
    validation.errors.push(asValidationEntry(err, "orient"));
    return emptyResult(state, validation);
  }

  return {
    skeleton,
    restSkeleton,
    printSkeleton,
    mesh: solid.mesh,
    metrics,
    validation,
    orientation,
    state: { ...state, faceIndex },
  };
}

/**
 * A built shell rested on another of its faces (main.js keeps the
 * underside when an edit numbers the faces anew). The STL holds the shell
 * in that pose, so it is checked there as compile checks its own
 * ({@link placeForStl}): this throws where the shell cannot be written so.
 * Limits and the metrics stay as compile found them.
 * @param {{ skeleton: object, restSkeleton?: object, printSkeleton?: object, mesh: import('./mesh.js').Mesh, state: object }} result  from compile()
 * @param {number} faceIndex
 */
export function restOnFace(result, faceIndex) {
  // On the faces the shell rests on, and down on its mesh where it lies on
  // Smooth's form, as compile() places it.
  const onForm = result.printSkeleton && result.printSkeleton !== result.skeleton ? result.mesh : null;
  const orientation = shellOrientation(result.restSkeleton ?? result.skeleton, faceIndex, onForm);
  placeForStl(result.mesh, orientation.matrix);
  return { ...result, orientation, state: { ...result.state, faceIndex } };
}

/**
 * The two skeletons to carry a resting face across, when a rebuild may
 * number the faces anew (main.js, with `followFace`). Where both are
 * prints with flat faces under them, those (`flatFaces`): a subdivided
 * print at Smooth 0 and its layout at any Smooth have their corners in the
 * same places. Otherwise the shapes themselves. Flat faces and a curved
 * shape's do not compare: switching Print to Cut or Fold on a cube at
 * Subdivide Twice and Smooth 100 would move 144 of its 192 faces, and so
 * would moving Smooth up from 0 against the curved shape.
 * @param {{ skeleton: object, restSkeleton?: object, state?: object }} last
 * @param {{ skeleton: object, restSkeleton?: object, state?: object }} next
 * @returns {[object, object]}
 */
export function faceSkeletons(last, next) {
  const a = flatFaces(last), b = flatFaces(next);
  return a && b ? [a, b] : [last.skeleton, next.skeleton];
}

/**
 * A print's faces with no corner moved by Smooth: the layout it was laid
 * out on, or its own skeleton where Smooth moved none. Null for a
 * subdivided print on its smoothed facets (a form that does not hold),
 * and for Cut and Fold, which have no `restSkeleton` and show the shape.
 */
function flatFaces(result) {
  if (!result.restSkeleton) return null;
  if (result.restSkeleton !== result.skeleton) return result.restSkeleton;
  const { subdiv = 0, soften = 0 } = result.state ?? {};
  return subdiv > 0 && soften > 0 ? null : result.skeleton;
}

/** The Wall control's step. A wall offered under it is hundredths of a millimetre. */
const WALL_STEP_MM = 0.1;

/**
 * A refused wall comes with the wall that fits (`clampTo`), which the app
 * offers as a one-click fix. That value is where the inner surface stops
 * folding, not a wall that was built. Under 0.1 mm the difference shows: on
 * shapes with so little room the mesh often cannot be built at the wall on
 * offer, and the fix turned a refusal that names the Wall into an internal
 * failure. So an offer that thin is built first, at the whole hundredths
 * the app would set (`fixPatch` in controls.js), and withdrawn if the mesh
 * fails at it. Offers of 0.1 mm and more are passed on unchecked, and so is
 * one under 0.01 mm, which the app has no wall to offer for.
 *
 * The trial is a whole build, so such a refusal costs as much as one. The
 * app counts it toward its timing policy (`measuredCompileMs` in perf.js).
 * Its shell is not kept: applying the offer builds it again, at its own
 * measured cost, and the cached models stay.
 * Exported for tests, which pass their own `failsInMesh`.
 * @param {object} state  the refused state, defaults filled in
 * @param {{ key?: string, clampTo?: unknown }} entry
 * @param {(state: object) => boolean} [failsInMesh]
 */
export function checkedWallOffer(state, entry, failsInMesh = shellFailsInMesh) {
  if (entry.key !== "wallMm" || typeof entry.clampTo !== "number") return entry;
  if (!(entry.clampTo < WALL_STEP_MM)) return entry;
  const wallMm = Math.floor(entry.clampTo * 100) / 100;
  if (!(wallMm > 0) || !failsInMesh({ ...state, wallMm })) return entry;
  return { ...entry, clampTo: undefined };
}

/**
 * Whether the shell of a state fails in the mesh: an error that names no
 * setting. A refusal by name is not that. Small faces can leave a border
 * set in millimetres too wide as well as the wall too thick, and the shell
 * reports one at a time, the wall first. Applying the wall on offer then
 * shows the Border's refusal with its own fix, so the offer stays.
 */
function shellFailsInMesh(state) {
  try {
    runPipeline(state, { store: false });
    return false;
  } catch (err) {
    return !err?.validation;
  }
}

/** Unwrap a thrown Error into the structured validation entry shape. */
function asValidationEntry(err, fallbackStage) {
  return {
    stage: err.validation?.stage ?? fallbackStage,
    key: err.validation?.key,
    message: err.message,
    clampTo: err.validation?.clampTo,
    faceIds: err.validation?.faceIds,
  };
}

