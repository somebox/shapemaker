/**
 * Shell solidifier — policy only: depth × OpeningGenerator → geom/*.
 * Port of prototype/icosidodecahedron.py build(), without orientation/repair.
 *
 * This module is deliberately shape-family agnostic: everything it needs about
 * the polyhedron arrives through skeleton.js / faceframe.js. That is what lets
 * M3 add platonic bases without editing the solidifier.
 *
 * Border: the inset is a centroid *scale* (Python's `1 - border/apothem`), not
 * a true polygon offset — the two coincide only on regular faces. The scale
 * fraction is therefore the authoritative quantity and millimetres are a
 * derived view, which is what makes M2's relative-border-primary UI cheap.
 */

import { selfIntersections } from "../geom/crossings.js";
import { edgeInteriorFractions, edgeKey } from "../geom/edgesub.js";
import { filletPolygon, insetScale } from "../geom/poly2.js";
import { inscribedMomentEllipse, ellipseMinorAxis, ellipsePolyline } from "../geom/ellipse.js";
import { rimFromAxis } from "../geom/nearest.js";
import {
  radialSample, quadToTris, edgeClearances, rayToRing, straightRing, zipperBand,
} from "../geom/annulus.js";
import { edgeList, inradiusRange } from "../skeleton.js";
import {
  cornerOffsets, evenWallFit, evenWallLimits, meanValueWeights, offsetWallRange,
} from "./offset.js";
import { faceFrames } from "../faceframe.js";
import { assertMeshInvariants, collapseFloat32Edges, DEGENERATE_AREA2, meshTopology, toMesh } from "../mesh.js";
import { validationError } from "../validate.js";
import { PRINTABLE_BORDER_MM } from "../limits.js";
import { outerSurface } from "./clearance.js";
import { buildEdgeRounding } from "./edgeround.js";
import { smoothShaper } from "./form.js";
import { fieldShaper } from "./fieldshaper.js";
import { fieldShell, leastWall } from "./fieldshell.js";
import { subtractAll } from "./csg.js";
import {
  polysNear, rimDrop, rimRadius, ringMiters, surfacePolys, throughCutter, throughDepth,
} from "./through.js";

/**
 * A hole generator works purely in face-local 2D. Adding `circle` or `mirror`
 * (v1.1) means adding one of these — the solidifier does not change.
 * `minWidth` is the opening's narrowest width in mm, given where it is not
 * the inset polygon's: the floor on openings is checked against it too.
 * `cornered` marks one whose opening keeps the face's corners, rounded.
 * @typedef {{
 *   cornered?: boolean,
 *   generate: (faceCorners2d: Float64Array, borderFraction: number, filletMm: number, filletSegments?: number) =>
 *     { opening: Float64Array, radiusUsed: number, minWidth?: number }
 * }} OpeningGenerator
 */

/**
 * Tessellation rule: fillet arc segments derived from edgeDiv — density is
 * ONE user concept with one knob. Normal (edgeDiv 10) → exactly 64, so the
 * parity anchors (7200 tris, 16.150 cm³) are identity-preserved; Draft 4 →
 * 26, Fine 20 → 128. The floor keeps degenerate-arc risk out at edgeDiv 1.
 * @param {number} edgeDiv
 */
export function filletSegmentsFor(edgeDiv) {
  return Math.max(4, Math.round(edgeDiv * 6.4));
}

/**
 * Openings narrower than this stay closed: nothing that small prints, and
 * the two sides of a slot a few microns wide end up crossing (as walls
 * under Even, where each leans its own way, or as cutter contacts under
 * Through).
 */
export const OPENING_MIN_MM = 0.2;

/**
 * The settings a build of `opts` uses for its sides and wall. The radius
 * field (a prototype, section 11 of docs/research/surface-controls-review.md)
 * above Smooth 0 makes every side Tapered (decision 2 of section 9.6) and
 * measures the wall square to the surface (one rule: the inner skin lies on
 * the outer skin's rays), whatever was asked. Limits read them so too.
 * @template {{ smoothEngine?: string, soften?: number, openingAxis?: string, wallMode?: string }} T
 * @param {T} opts
 * @returns {T}
 */
export function shellSides(opts) {
  const field = opts.smoothEngine === "field" && (opts.soften ?? 0) > 1e-4;
  return field ? { ...opts, openingAxis: "center", wallMode: "scaled" } : opts;
}

/**
 * Most each point of a Through cutter is nudged along each axis
 * (`throughCutter`), as a share of the largest inradius. Well above the
 * boolean's merge tolerance (~1e-5 of the size): a nudge near it creates
 * the contacts it should remove. It can bring a cutter edge √2 nudges
 * nearer the face centre, so the cutter is measured that much narrower.
 */
export const CUTTER_NUDGE = 1e-4;

/**
 * Inner flat a Normal opening keeps along every inner edge (about one
 * extrusion width), capped at half the outer border so a thin border on a
 * thin wall still goes straight. Rounding does not raise it: a straight
 * wall wins, and the rim radius shrinks to the inner flat that is left.
 */
const NORMAL_MIN_FLAT_MM = 0.4;

/**
 * Even walls: how many times the inner copy of a corner's rounding may
 * halve to fit its inner faces (down to 1/64 of its size).
 */
const INNER_FIT_HALVINGS = 6;

/**
 * Even walls: the share of the wall a halving must leave. Drawing a
 * corner's inner rounding in moves it towards the outer surface, which
 * stays where it is: the wall behind a rounded ridge thins with every
 * halving, and where the radius is several times the wall the copy comes
 * out through the outside. A halving that brings an inner point closer to
 * the outer surface than this share of the wall, or out through it, is
 * taken back, and the corner keeps the size it had. In a sweep of 1,200
 * random states a half leaves two that the repair had cleared of crossings
 * crossing again, with the warning; three quarters leaves one more, and
 * one that no longer builds.
 */
const INNER_FIT_WALL_KEPT = 0.5;

/**
 * Even walls: how far the inner boundary ring may stand off the inner
 * face, as rise over the width of the band between it and the opening,
 * before the inner rounding there is drawn in. A corner's inner position is
 * a best fit where four or more faces meet, so an inner face can tilt; a
 * strip end copied flat then sits above or below it, and an opening wall
 * beside a band that steep passes through it.
 */
const INNER_BAND_RISE = 0.1;

/**
 * On a form, how far straight down from the outer skin a Straight opening
 * looks for the inner skin, in plain walls. Further than that the line has
 * missed the inner face under its own.
 */
const STRAIGHT_REACH = 3;

/**
 * On a form, the least a Straight opening's wall may rise from either skin
 * (the sine of the angle between them: 10°, and 20° where the rim is
 * rounded). A wall drawn back from a tight edge leans, and one that lies
 * flatter than this along a bent skin passes through its facets, or turns
 * its rim's roundover over. (Plain skins are flat: there it cannot.)
 */
const STRAIGHT_RISE_MIN = 0.17;
const STRAIGHT_RISE_MIN_ROUNDED = 0.34;

/** On a form, where along a Straight opening's leaning wall it is checked to lie inside the wall's thickness. */
const STRAIGHT_WALL_CHECKS = [0.05, 0.25, 0.5, 0.75, 0.95];

/**
 * On a form, the step by which a Straight opening's wall turns toward the
 * centre when it would lie along a skin (a share of the way from its inner
 * rim point to the Tapered one), and the most a wall may turn further than
 * its neighbour.
 */
const STRAIGHT_TURN_STEP = 0.25;

/**
 * On a form with a rounded rim, the most a wall may lean as it is laid out
 * (before the move) on a face whose walls turn singly.
 */
const STRAIGHT_TURN_LAID_LEAN_MAX_DEG = 75;

/** On a form, the gentlest ramp tried between a turned wall and its neighbours before the face gives up Straight sides. */
const STRAIGHT_TURN_RAMP_MIN = 0.03;

/**
 * On a form, a Straight opening whose wall leans (drawn back from a tight
 * edge, or turned) is looked at again once the shell stands on the form:
 * its wall and rim against each other and the two skins beside them,
 * triangle by triangle (`straightCrossings`). The limits above keep a wall
 * off the skins as the form has them; the mesh has facets, and a leaning
 * wall can still pass through one. Such a face is built again with the
 * walls that crossed turned all the way to the centre, and with Tapered
 * sides if it crosses again. A face whose walls all run straight down is
 * not looked at, unless it lies beside a valley with a blend of its own:
 * no other has crossed.
 *
 * On a form, a straight face's inner band is cut into triangles with rings
 * along their sides. Two sides that run to one point from points a hair
 * apart lie on one another near it: a ring there is left out where the two
 * are closer than this share of their distance from the centre, which is
 * eight steps or more of the STL's single precision.
 */
const STRAIGHT_SPOKE_APART = 1e-6;

/**
 * Through sides on a form: the least border two neighbouring holes keep
 * between them on the outer skin, as a share of the plain border (and in
 * millimetres at least). The form brings the skin down toward where the
 * holes of two faces run into each other.
 */
const THROUGH_FORM_GAP = 0.25;
const THROUGH_FORM_GAP_MIN_MM = 0.4;

/**
 * Through sides on a form: how squarely a hole's wall must meet the outer
 * skin all round its rim (the cosine of the angle between the skin's normal
 * and the face's). Flatter than this the rim is a long sliver, or the hole
 * leaves the form by its side.
 */
const THROUGH_FORM_RIM_COS = 0.2;

/** Normal openings tilting less than this count as straight in reports. */
const AXIS_TILT_REPORT_DEG = 1;

/**
 * Rim-roundover and dihedral-strip arc segments from edgeDiv and optional
 * subtended arc length (mm). Draft 2 / Normal 3 / Fine 6 at small radii,
 * scaling up to 12 on wide fillets so large roundovers stay smooth under
 * flat shading.
 * @param {number} edgeDiv
 * @param {number} [arcMm]
 */
export function roundingSegmentsFor(edgeDiv, arcMm = 0) {
  const base = Math.max(2, Math.round(edgeDiv * 0.3));
  if (!(arcMm > 0)) return base;
  return Math.min(12, Math.max(base, Math.round((arcMm * edgeDiv) / 8)));
}

/**
 * Circular fillet of radius r between two rays from p (unit directions a
 * and b at angle ω): centre p + (r/sin ω)(a + b), tangent points at
 * w = r·cot(ω/2) along each ray, sampled by slerp from the a-side tangent
 * (index 0) to the b-side tangent (index `segments`). For ω = 90° this is
 * the quarter circle p + r(1−sinθ)a + r(1−cosθ)b.
 *
 * @param {number[]} p
 * @param {number[]} a
 * @param {number[]} b
 * @param {number} r
 * @param {number} segments
 * @returns {number[][]} segments + 1 points
 */
export function lipArc(p, a, b, r, segments) {
  const cosw = Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));
  const sinw = Math.sqrt(Math.max(1 - cosw * cosw, 1e-12));
  const w = (r * (1 + cosw)) / sinw;
  const c = [
    p[0] + (r / sinw) * (a[0] + b[0]),
    p[1] + (r / sinw) * (a[1] + b[1]),
    p[2] + (r / sinw) * (a[2] + b[2]),
  ];
  const u0 = [
    (p[0] + w * a[0] - c[0]) / r,
    (p[1] + w * a[1] - c[1]) / r,
    (p[2] + w * a[2] - c[2]) / r,
  ];
  const u1 = [
    (p[0] + w * b[0] - c[0]) / r,
    (p[1] + w * b[1] - c[1]) / r,
    (p[2] + w * b[2] - c[2]) / r,
  ];
  const A = Math.acos(
    Math.max(-1, Math.min(1, u0[0] * u1[0] + u0[1] * u1[1] + u0[2] * u1[2])),
  );
  const sinA = Math.max(Math.sin(A), 1e-9);
  const out = [];
  for (let j = 0; j <= segments; j++) {
    const phi = (A * j) / segments;
    const ka = Math.sin(A - phi) / sinA, kb = Math.sin(phi) / sinA;
    out.push([
      c[0] + r * (ka * u0[0] + kb * u1[0]),
      c[1] + r * (ka * u0[1] + kb * u1[1]),
      c[2] + r * (ka * u0[2] + kb * u1[2]),
    ]);
  }
  return out;
}

/** @type {OpeningGenerator} */
export const insetFillet = {
  cornered: true,
  generate(faceCorners2d, borderFraction, filletMm, filletSegments = 64) {
    const inset = insetScale(faceCorners2d, borderFraction);
    const pairs = [];
    for (let i = 0; i < inset.length; i += 2) pairs.push([inset[i], inset[i + 1]]);
    const { polyline, radius } = filletPolygon(pairs, filletMm, filletSegments);
    return { opening: polyline, radiusUsed: radius };
  },
};

/**
 * Ellipse openings — the ring-ball form. The opening is the face's largest
 * inscribed moment ellipse (geom/ellipse.js) under the same centroid scale
 * as the polygon inset, so Border keeps its meaning: the narrowest strut
 * is still border × the binding centroid-to-edge distance. The ellipse lies
 * inside the polygon inset, so every limit sized for the polygon (border
 * ceiling, Stage-2 band allowance, rim clamp) holds here unchanged.
 * Fillet does not apply; a degenerate face falls back to the bare inset.
 * @type {OpeningGenerator}
 */
export const insetEllipse = {
  generate(faceCorners2d, borderFraction, _filletMm, filletSegments = 64) {
    const e = inscribedMomentEllipse(faceCorners2d);
    if (!e) return { opening: insetScale(faceCorners2d, borderFraction), radiusUsed: 0 };
    return {
      opening: ellipsePolyline(e, 1 - borderFraction, Math.max(64, filletSegments * 2)),
      radiusUsed: 0,
      // The ellipse lies inside the inset polygon, so it can be narrower
      // than the polygon's width where that one passes the opening floor.
      minWidth: ellipseMinorAxis(e, 1 - borderFraction),
    };
  },
};

/** Canonical `openingStyle` values → generators. */
export const OPENING_GENERATORS = Object.freeze({
  polygon: insetFillet,
  ellipse: insetEllipse,
});

/**
 * What builds of one shape remember about its Through holes on Smooth's
 * form, for the next build that differs from them only in Smooth
 * (`opts.throughMemory`). Whoever builds keeps one for each shape and set
 * of options, Smooth aside. Nothing in it changes what a build returns,
 * only how soon: a Smooth past the last one whose form takes the holes is
 * answered from here, with the shell that was built for the first such.
 * Made `from` another, it starts with what that one knows and keeps what
 * it learns to itself.
 */
export function createThroughMemory(from = null) {
  return {
    /** Smooth → whether the holes fit the form at that setting. */
    fits: new Map(from?.fits),
    /** Smooth asked for → the setting it is held at (0: no form takes the holes). */
    holds: new Map(from?.holds),
    /** The faces whose openings stood in the way of the last form that failed. */
    blocked: from ? from.blocked.slice() : [],
    /** The shell built at a held setting: every Smooth held there has it. */
    held: from?.held ?? null,
  };
}

/**
 * The refusal of every Even wall, where the corner offsets leave some corner
 * under half of it (`cause: "corner"` from `evenWallFit`), with Scaled walls
 * on offer. Exported for tests: no shape in the sweeps reaches it, since
 * every corner of them has a move that clears its own faces.
 * @returns {Error}
 */
export function evenWallsRefused() {
  return validationError(
    "solid",
    "wallMode",
    "Even walls don't fit this shape — some corners would keep less than half the wall. Use Scaled walls",
    { clampTo: "scaled" },
  );
}

/**
 * Build a hollow (or solid) shell mesh from a convex skeleton.
 *
 * @param {{ positions: Float64Array, faces: number[][] }} skeleton
 * @param {{
 *   wallMm: number,
 *   borderMm?: number|null,
 *   borderFraction?: number|null,
 *   filletMm: number,
 *   roundingMm?: number,
 *   edgeDiv?: number,
 *   openings?: boolean,
 *   depth?: 'hollow'|'solid',
 *   openingGenerator?: OpeningGenerator,
 *   openingAxis?: 'center'|'normal'|'through',
 *   breakOut?: boolean,
 *   wallMode?: 'even'|'scaled',
 *   form?: boolean,  // false: never move the shell onto Smooth's form (the fillet path)
 *   formSkeleton?: object,  // for a subdivided skeleton laid out flat: the solid it was cut from, whose form Smooth is
 *   formHold?: { asked: number },  // set by buildShell itself: `soften` is held under the Smooth asked for
 *   formShareUnder?: number,  // set by buildShell itself: the share of Smooth's radius at which a dimpled form stood proud of the solid (the form is made under it)
 *   formProudAt?: number[][],  // set by buildShell itself: the plain points over which that form and the ones before it stood proud
 *   throughMemory?: ReturnType<typeof createThroughMemory>,  // what earlier builds found, Smooth aside
 *   straightTurn?: Map<number, Set<number>|true>,  // set by buildShell itself: Straight faces that crossed on the form as built, and what each does about it
 *   valleyBlends?: boolean,  // false, set by buildShell itself: the form without the blends of the valleys inside its clusters of spikes (it did not hold with them)
 *   blendClusters?: boolean,  // false, set by buildShell itself: the form with clusters of spikes that do not blend (it did not hold with ones that do)
 *   smoothEngine?: 'form'|'field',  // 'field': Smooth is the radius field (fieldshaper.js, a prototype); every side is Tapered and the wall has one rule under it
 *   fieldBorderRule?: 'measure'|'widen',  // under the field: only measure the borders (the default), or widen one that comes out too thin
 *   fieldLayout?: 'samples'|'rings',  // under the field: lay the shell out on the field's samples (the default, fieldshell.js), or as rings round each face moved onto it
 * }} opts
 */
export function buildShell(skeleton, opts) {
  const {
    wallMm,
    borderMm = null,
    borderFraction = null,
    filletMm = 4.5,
    roundingMm = 0,
    soften = 0,
    edgeDiv = 10,
    openings = true,
    depth = "hollow",
    openingGenerator = insetFillet,
    openingAxis: askedAxis = "center",
    breakOut = false,
    wallMode: askedWallMode = "scaled",
  } = opts;
  // The radius field turns every side Tapered and the wall Scaled (`shellSides`).
  const fieldEngine = opts.smoothEngine === "field" && (soften ?? 0) > 1e-4;
  const { openingAxis, wallMode } = shellSides({ ...opts, soften, openingAxis: askedAxis, wallMode: askedWallMode });

  if (openings && depth !== "hollow") {
    throw validationError("solid", "openings", "Openings require a hollow shell", {
      clampTo: false,
    });
  }
  if (openings && borderMm == null && borderFraction == null) {
    throw validationError("solid", "borderMm", "Openings need a border width");
  }

  // Through: build the closed shell, then subtract one straight cutter per
  // opening, so holes may run into neighbouring inner faces and each other.
  const through = openings && openingAxis === "through";
  const normalAxis = openings && openingAxis === "normal";

  const corners = skeleton.positions;
  const faces = skeleton.faces;
  const nCorners = corners.length / 3;

  const frames = faceFrames(skeleton);
  const inradius = inradiusRange(frames);
  const cutterNudgeMm = CUTTER_NUDGE * inradius.max;
  /** Border that fits every face (the narrowest binds), as `borderMmMax`. */
  const borderFitMm = 0.95 * Math.min(...frames.map((f) => f.edgeDistMin));
  /**
   * Refuse a border that leaves face `fi` no opening at all, with the
   * border that fits every face on offer: on every layout, before any of
   * it is built.
   */
  const assertBorderFits = (fi) => {
    const frame = frames[fi];
    const frac = borderMm != null ? borderMm / frame.edgeDistMin : borderFraction;
    if (openings && frac >= 1.0 - 1e-12) {
      throw validationError(
        "solid",
        borderMm != null ? "borderMm" : "borderFraction",
        `Border ${(frac * frame.edgeDistMin).toFixed(2)} mm is too wide: this ` +
        `${faces[fi].length}-sided face allows at most ` +
        `${frame.edgeDistMin.toFixed(2)} mm before the opening closes`,
        { clampTo: borderMm != null ? borderFitMm : 0.9, faceIds: [fi] },
      );
    }
  };

  // Scaled: the inner surface is a uniform scale about the origin, so the
  // thinnest wall lands on the face nearest the centre; wallMm sizes that
  // one. Even: every face plane moves in by wallMm, which is valid until
  // an inner edge folds over.
  const even = depth === "hollow" && wallMode === "even";
  let dHat = null;
  if (even) {
    const plain = cornerOffsets(skeleton, frames);
    const fit = evenWallFit(skeleton, frames, wallMm, plain);
    if (fit.cause === "corner") throw evenWallsRefused();
    if (!fit.ok) {
      // Offer the wall the Wall slider stops at, and name the wall from
      // which walls are refused, with its cause. The limit this wall ran
      // into is neither: sliver faces move as one from some wall on, so
      // the limits at 20 mm say little about where a wall first fails.
      let limits = evenWallLimits(skeleton, frames, plain);
      if (!(limits.ceiling < wallMm)) limits = evenWallLimits(skeleton, frames, plain, wallMm);
      let first = evenWallFit(skeleton, frames, limits.refusedFrom, plain);
      if (first.ok) first = evenWallFit(skeleton, frames, limits.refusedFrom * 1.002, plain);
      if (first.ok) first = fit;
      const beyond = `beyond ${limits.refusedFrom.toFixed(2)} mm on this shape`;
      throw validationError(
        "solid",
        "wallMm",
        first.cause === "face"
          ? `Wall ${wallMm} mm is too thick — a face turns inside out ${beyond}`
          : `Wall ${wallMm} mm is too thick — inner edges fold over ${beyond}`,
        first.cause === "face"
          ? { clampTo: limits.ceiling, faceIds: [first.face] }
          : { clampTo: limits.ceiling },
      );
    }
    dHat = fit.dHat;
  } else if (depth === "hollow" && wallMm >= inradius.min) {
    throw validationError(
      "solid",
      "wallMm",
      `Wall ${wallMm} mm is too thick — the closest face is only ` +
      `${inradius.min.toFixed(2)} mm from the centre`,
      { clampTo: inradius.min * 0.9 },
    );
  }
  const s = depth === "hollow" && !even ? 1.0 - wallMm / inradius.min : null;
  /** Inner displacement of a point blended from skeleton corners. */
  const offsetOf = (host) => {
    let x = 0, y = 0, z = 0;
    for (const [v, w] of host) {
      x += w * dHat[v * 3]; y += w * dHat[v * 3 + 1]; z += w * dHat[v * 3 + 2];
    }
    return [x * wallMm, y * wallMm, z * wallMm];
  };
  /** Skeleton-corner weights of a face-local point (face corners in 2D). */
  const faceHost = (ring, corner2d, x, y) => {
    const w = meanValueWeights(corner2d, x, y);
    return ring.map((v, k) => [v, w[k]]);
  };

  // Scale-aware floor: values below this cannot form a representable strip
  // (the old 1e-4 mm clamp could both overshoot a tiny request and mint
  // degenerate triangles just above the activation epsilon).
  const rEps = Math.max(1e-7, 1e-6 * inradius.min);
  const roundingActive = roundingMm > rEps;
  const smoothFrac = Math.min(1, Math.max(0, (soften ?? 0) / 100));
  // A subdivided shape's faces lie in the faces of the solid it was cut
  // from (`opts.formSkeleton`), and Smooth's form is that solid's: the
  // seams between sub-faces are no edges of it. Without that solid a
  // subdivided shape has no Smooth here (whoever calls smooths its
  // skeleton instead, subdivide.js).
  const formSkeleton = skeleton.macroFaceId ? opts.formSkeleton ?? null : null;
  const smoothActive = smoothFrac > 1e-6 && (!skeleton.macroFaceId || formSkeleton !== null);
  // The fillet path cannot smooth sub-faces (their borders are too thin
  // for its strips). Where a subdivided shape gets no form, the caller
  // hears of it and builds it from a smoothed skeleton. Through sides get
  // none yet: a cutter runs down its face's plane normal, and a sub-face's
  // plane is its parent's, which the form's skin can lie far off.
  const noForm = () => {
    const err = new Error("form: this subdivided shape gets none");
    err.formUnavailable = true;
    throw err;
  };
  if (smoothActive && formSkeleton && (opts.form === false || through)) noForm();
  const formFrames = formSkeleton ? faceFrames(formSkeleton) : frames;
  /** Smooth's form for this shape (null: it has none). */
  const makeShaper = (o) => fieldEngine
    ? fieldShaper(formSkeleton ?? skeleton, formFrames, o)
    : smoothShaper(formSkeleton ?? skeleton, formFrames, o);
  // Smooth on a convex, spiked or dimpled shape is a form: the shell is
  // laid out below on the plain faces and every vertex then moves onto the
  // form (solid/form.js). A shape the form does not hold on keeps the
  // fillet path. Through sides are cut from the closed shell once it is on
  // the form (`throughPlan` below).
  const shaperOpts = {
    smoothFrac,
    roundingMm: roundingActive ? roundingMm : 0,
    edgeDiv,
    hollow: depth === "hollow",
    even,
    wallMm,
    scale: s,
    valleyBlends: opts.valleyBlends !== false,
    blendClusters: opts.blendClusters !== false,
    shareUnder: opts.formShareUnder ?? Infinity,
    proudAt: opts.formProudAt ?? [],
  };
  const formWanted = opts.form !== false && smoothActive && (!through || depth === "hollow");
  const memory = opts.throughMemory ?? createThroughMemory();
  /** For a build that starts from a setting's whole radius again. */
  const noShare = { formShareUnder: undefined, formProudAt: undefined };
  /**
   * The shell for a Smooth whose form does not take the Through holes:
   * the one built at the setting it is held at, or the fillet path's at
   * the Smooth asked for where no setting does (`held` 0).
   */
  const throughHeld = (held, asked) => {
    if (!(held > 0)) {
      return buildShell(skeleton, {
        ...opts, soften: asked, formHold: undefined, ...noShare, form: false, formFallback: "through",
      });
    }
    if (memory.held?.setting === held) return memory.held.solid;
    // (At another setting the form starts from that setting's whole radius.)
    return buildShell(skeleton, { ...opts, soften: held, formHold: { asked }, ...noShare });
  };
  /** The fillet path for a shape whose form does not hold (at the Smooth asked for, where this one was held under it). */
  const filletInstead = () => buildShell(skeleton, opts.formHold
    ? { ...opts, soften: opts.formHold.asked, formHold: undefined, ...noShare, form: false, formFallback: "through" }
    : { ...opts, ...noShare, form: false });
  // A Smooth an earlier build found the holes not to fit: straight to what
  // that build ended on, with nothing laid out here.
  if (formWanted && through && !opts.formHold && memory.holds.has(soften)) {
    return throughHeld(memory.holds.get(soften), soften);
  }
  const shaper = formWanted ? makeShaper(shaperOpts) : null;
  if (formWanted && formSkeleton && !shaper) noForm();
  // No share of the radius under the one that stood proud gives a form.
  if (formWanted && !shaper && opts.formShareUnder != null) return filletInstead();
  const stage2Active = !shaper && (roundingActive || smoothActive);
  /**
   * Under the field engine, borders are measured on it (`layoutFace`), and
   * widened where too thin only when asked: the owner chose to let them
   * warp (section 11.5 of docs/research/surface-controls-review.md).
   */
  const fieldBorders = Boolean(fieldEngine && shaper && openings && !through);
  const widenBorders = opts.fieldBorderRule === "widen";
  /** Faces given a wider border so, and faces closed because none was wide enough. */
  let widenedFaces = 0, narrowClosedFaces = 0;
  // Under the field, the shell is laid out on its samples (fieldshell.js),
  // but for what that layout does not do yet: rim roundovers (Rounding)
  // and widening borders, which keep the ring layout below.
  if (fieldEngine && shaper && !roundingActive && !widenBorders && opts.fieldLayout !== "rings") {
    // A border too wide for a face is refused here as on the ring layout,
    // not laid out with that face closed.
    for (let fi = 0; fi < faces.length; fi++) assertBorderFits(fi);
    const built = fieldShell(skeleton, frames, shaper, {
      openings, hollow: depth === "hollow", borderMm, borderFraction, filletMm,
      filletSegments: filletSegmentsFor(edgeDiv), openingGenerator, openingMinMm: OPENING_MIN_MM, edgeDiv, wallMm,
    });
    // Which skin each point is on (the outer skin's points first, the
    // inner skin's after them), so placing the shape for its STL
    // (placeForStl) and Split keep the skins apart, as on the ring layout.
    const surface = new Uint8Array(built.positions.length / 3);
    if (depth === "hollow") surface.fill(1, built.pointCount);
    const mesh = { ...toMesh(built.positions, built.indices, built.faceIds), surface };
    const inv = assertMeshInvariants(mesh);
    const open = built.faceMetrics.filter((f) => !f.closed);
    return {
      mesh,
      info: {
        inradiusMm: inradius,
        scale: s,
        faceMetrics: built.faceMetrics,
        borderMm: range(open, (f) => [f.borderMinMm, f.borderMaxMm]),
        filletMm: range(open, (f) => [f.filletUsedMm, f.filletUsedMm]),
        roundingMm: { min: 0, max: 0 },
        // 0 when every opening asked for stays closed, as the ring layout
        // reports it (compile then gives no border advice); null without
        // openings.
        openingMinDiameterMm: !openings ? null : open.length ? Math.min(...open.map((f) => f.openingMinDiameterMm)) : 0,
        axisLeanFaces: null, axisCentreFaces: null, axisFlatFaces: null, axisTiltMaxDeg: null, normalStraightWallMm: null,
        throughSpillFaces: null, throughClosedFaces: null,
        closedFaces: openings ? built.closedFaces : null,
        // Closed for what only the build tells (under the floor where the
        // field puts the rim): no say in the Fillet slider's ceiling.
        closedAtInnerEnd: openings ? built.faceMetrics.filter((f) => f.closed).map((f) => f.faceIndex) : [],
        throughBreakOutFaces: null, looseDropped: null, looseVolumeMm3: null,
        // As built: the thinnest is measured on the finished skins
        // (`holdWall`), after the mends and the scale back (decision 3);
        // the thickest is the samples', scaled back with the shell.
        wall: depth === "hollow"
          ? { min: built.wall.min, max: Math.max(built.wall.min, shaper.wallMaxMm * built.rescale) }
          : { min: null, max: null },
        formRadiusMm: shaper.radiusMm,
        formShare: shaper.share,
        formSmooth: 100 * shaper.smoothFrac,
        formHeldProud: false,
        formHoldSmooth: null,
        formFallback: null,
        formCorners: cornersOnto(skeleton.positions, shaper, built.rescale),
        formEdges: edgesOnto(skeleton, shaper, built.rescale),
        field: {
          ...shaper.fieldInfo, widenedFaces: 0, narrowClosedFaces: 0, layout: "samples", wallHeld: built.wall,
          rescale: built.rescale,
          // The wall at the field's samples, before the shell's mends and
          // scale back (`info.wall` is the finished shell's).
          sampleWall: depth === "hollow" ? { min: shaper.wallMinMm, max: shaper.wallMaxMm } : null,
          // Per point of the mesh: 0 on the outer skin, 1 on the inner, 2
          // on neither (inside the wall), for a measure of the wall.
          skinOf: surface,
        },
        volume: inv.volume,
        triangleCount: inv.triangleCount,
        watertight: inv.ok,
      },
    };
  }
  // Even walls under an inner form: the inner skin is laid out on the outer
  // skin's own rays (each face a copy drawn in toward the centre), not by
  // the corner offsets. The form decides where each ray ends, so only the
  // rays matter, and they cannot fold where a small face's offset copy does.
  const radialInner = Boolean(shaper && shaper.inner);
  const offsetLayout = even && !radialInner;
  /** Scale of the inner copies that faces share (their rays are what counts). */
  const sShared = radialInner ? 1.0 - wallMm / inradius.min : s;

  const verts = [];
  /** Per vertex, for the shaper: 0 outer skin, 1 inner skin, 2 inside the wall. */
  const kinds = [];
  /** Per vertex inside the wall: its face, and the plain wall's depth under it. */
  const kindFace = [];
  const kindWall = [];
  /** Classify the vertex about to be pushed. */
  const tag = (kind, fi = 0, wall = 0) => {
    if (!shaper) return;
    kinds[verts.length] = kind;
    kindFace[verts.length] = fi;
    kindWall[verts.length] = wall;
  };
  /** Form-first quads (a, b, c, d, face): split once their corners have moved. */
  const formQuads = [];
  /**
   * Straight faces on the form whose walls lean, to be looked at once the
   * shell stands: each with where its triangles are. `band`: its inner
   * band's, in `faceIds`. `quads`: its quads in `formQuads`, the outer
   * band's first (`outerQuads` of them), then the rim's and the wall's.
   * `whole`: the two bands are looked at against each other as well (a
   * face beside a valley with a blend of its own).
   * @type {{ fi: number, m: number, band: [number, number], quads: [number, number], outerQuads: number, whole: boolean }[]}
   */
  const straightChecks = [];
  /** What an earlier build of this shell found (a face → the rim points whose walls crossed, or true: all of it). */
  const straightTurn = opts.straightTurn ?? null;
  /** Skeleton-corner weights per outer vertex (Even walls only). */
  const hosts = [];
  for (let i = 0; i < nCorners; i++) {
    tag(0);
    verts.push([corners[i * 3], corners[i * 3 + 1], corners[i * 3 + 2]]);
    if (even) hosts.push([[i, 1]]);
  }

  // One shared subdivision per polyhedron edge: both faces index the same
  // points, so neighbours meet exactly — no cracks, no T-junctions.
  // (With Stage-2 rounding the strips own the per-edge sampling instead.
  // Through faces are plain polygons: the cutter carries its own sampling.
  // A form adds samples where it bends, so each edge has its own count.)
  const edgeExtra = new Map();
  const ts = edgeInteriorFractions(edgeDiv);
  if (!stage2Active && (!through || shaper)) {
    for (const [a, b] of edgeList(faces)) {
      const A = verts[a], B = verts[b];
      const idx = [];
      const us = shaper ? shaper.edgeFractions(A, B) : ts;
      for (let t = 0; t < us.length; t++) {
        const u = us[t];
        idx.push(verts.length);
        tag(0);
        verts.push([
          A[0] + (B[0] - A[0]) * u,
          A[1] + (B[1] - A[1]) * u,
          A[2] + (B[2] - A[2]) * u,
        ]);
        if (even) hosts.push([[a, 1 - u], [b, u]]);
      }
      edgeExtra.set(edgeKey(a, b), idx);
    }
  }

  // Stage-2 dihedral rounding: per-edge proportional radii — each edge is
  // clamped by ITS OWN faces' flat allowances, so one small feature never
  // caps the whole model. Built before the inner-shell copy so hollow
  // depths mirror the rounding for free.
  let stage2 = null;
  if (stage2Active) {
    /** allowance per (face, edgeKey): share of the flat this face can give */
    const allow = new Map();
    const smoothAllow = new Map();
    for (let fi = 0; fi < faces.length; fi++) {
      const ring = faces[fi];
      const frame = frames[fi];
      const frac = openings
        ? (borderMm != null ? borderMm / frame.edgeDistMin : borderFraction)
        : null;
      assertBorderFits(fi);
      // On hollow Even walls, inner corners shift inward by wallMm·dHat,
      // narrowing the inner face near convex ridges; bound Smooth's form
      // fillet by the smaller of outer and inner edge distances so the
      // inner face ring never collapses.
      let innerDists = null;
      if (smoothActive && depth === "hollow" && even) {
        const [cx, cy, cz] = frame.origin;
        const [ux, uy, uz] = frame.u;
        const [wx, wy, wz] = frame.w;
        const pts2 = ring.map((v) => {
          const px = corners[v * 3] + wallMm * dHat[v * 3] - cx;
          const py = corners[v * 3 + 1] + wallMm * dHat[v * 3 + 1] - cy;
          const pz = corners[v * 3 + 2] + wallMm * dHat[v * 3 + 2] - cz;
          return [px * ux + py * uy + pz * uz, px * wx + py * wy + pz * wz];
        });
        innerDists = pts2.map((pa, k) => {
          const pb = pts2[(k + 1) % pts2.length];
          const len = Math.hypot(pb[0] - pa[0], pb[1] - pa[1]) || 1;
          return Math.max(0, (pa[0] * pb[1] - pa[1] * pb[0]) / len);
        });
      }
      for (let k = 0; k < ring.length; k++) {
        const key = edgeKey(ring[k], ring[(k + 1) % ring.length]);
        const width = frame.edgeDist[k];
        const boundW = innerDists
          ? Math.min(width, innerDists[k])
          : depth === "hollow" && !even
            ? Math.min(width, s * width)
            : width;
        const aRound = roundingActive
          ? (openings ? 0.6 * frac * width : 0.80 * width)
          : 0;
        const aSmooth = smoothActive
          ? smoothFrac * (openings ? 0.88 * frac : 0.80) * boundW
          : 0;
        const prevR = allow.get(key);
        allow.set(key, prevR == null ? aRound : Math.min(prevR, aRound));
        const prevS = smoothAllow.get(key);
        smoothAllow.set(key, prevS == null ? aSmooth : Math.min(prevS, aSmooth));
      }
    }
    const baseSegs = smoothActive
      ? Math.max(roundingSegmentsFor(edgeDiv), Math.round(4 + 8 * smoothFrac))
      : roundingSegmentsFor(edgeDiv);
    stage2 = buildEdgeRounding(skeleton, frames, {
      radiusForEdge: () => (roundingActive ? roundingMm : 0),
      // Band-width budget: in-plane tangency width w = r·cot(ω/2) must fit
      // both adjacent faces' allowances.
      allowForEdge: (key) => allow.get(key) ?? 0,
      smoothAllowForEdge: smoothActive
        ? (key) => smoothAllow.get(key) ?? 0
        : undefined,
      roundValleys: smoothActive,
      segments: baseSegs,
      lengthwise: ts,
      pushVert: (x, y, z, host) => {
        verts.push([x, y, z]);
        if (even) hosts.push(host);
        return verts.length - 1;
      },
      getVert: (i) => verts[i],
      getHost: (i) => hosts[i],
    });
  }

  // Through builds the inner surface on its own: a copy of the rounded outer
  // surface would round the cavity's ridges with the full radius, leaving
  // material along them that is thicker than the wall and that the cutters
  // trim into loose slivers. The surface a wall's thickness inside a ridge
  // rounded by r ≤ wall is the sharp ridge of the inner planes.
  const sharpInner = through && stage2 !== null && depth === "hollow" && stage2.radiusMax <= wallMm;

  // Even walls copy the rounding to the inner shell with each corner's
  // strip ends, inset corners and cap moving as one with the corner.
  // `innerFit` draws a corner's inner copy in towards the corner where the
  // inner faces are too small for it (1 = full size; set by the inner-fit
  // pass below).
  /** @type {Float64Array|null} */
  let innerFit = null;
  const innerCopy = (i) => {
    const host = hosts[i];
    const d = offsetOf(host);
    const p = [verts[i][0] + d[0], verts[i][1] + d[1], verts[i][2] + d[2]];
    if (innerFit) {
      for (const [v, wgt, rx, ry, rz] of host) {
        const k = innerFit[v];
        if (k === 1 || wgt === 0) continue;
        // A blended point carries the place of each end's own point; one
        // that moves with a single corner sits where it is relative to it.
        let x, y, z;
        if (rx !== undefined) {
          x = rx; y = ry; z = rz;
        } else if (host.length === 1) {
          x = verts[i][0] - corners[v * 3];
          y = verts[i][1] - corners[v * 3 + 1];
          z = verts[i][2] - corners[v * 3 + 2];
        } else {
          continue;
        }
        const pull = wgt * (k - 1);
        p[0] += pull * x; p[1] += pull * y; p[2] += pull * z;
      }
    }
    return p;
  };

  const nOuter = verts.length;
  const baseO = 0;
  let baseI = -1;
  if (depth === "hollow") {
    baseI = verts.length;
    for (let i = 0; i < nOuter; i++) {
      tag(1);
      if (offsetLayout) {
        verts.push(innerCopy(i));
      } else {
        verts.push([verts[i][0] * sShared, verts[i][1] * sShared, verts[i][2] * sShared]);
      }
    }
  }

  /** Skeleton corners of a face in its own frame (flat xy). */
  const skelFlat = (fi) => {
    const ring = faces[fi];
    const [cx, cy, cz] = frames[fi].origin;
    const [ux, uy, uz] = frames[fi].u;
    const [wx, wy, wz] = frames[fi].w;
    const out = new Float64Array(ring.length * 2);
    for (let k = 0; k < ring.length; k++) {
      const v = ring[k];
      const dx = corners[v * 3] - cx, dy = corners[v * 3 + 1] - cy, dz = corners[v * 3 + 2] - cz;
      out[k * 2] = dx * ux + dy * uy + dz * uz;
      out[k * 2 + 1] = dx * wx + dy * wy + dz * wz;
    }
    return out;
  };

  /**
   * A face's opening laid out on the outer surface: the boundary ring in
   * the face frame, its rays from the centroid, and the opening sampled
   * along them. Nothing here depends on the inner shell. A face that
   * stays closed says why in `closed`: "narrow" (the opening would be
   * under the floor) or "rounding" (the rounded outline leaves it no room).
   * @param {number} fi
   * @param {number[]} BOr  boundary ring (outer vert indices)
   * @param {number[]|null} [cornerAt]  where each face corner sits in BOr
   *   (without Stage 2; edges may differ in samples)
   */
  const layoutFace = (fi, BOr, cornerAt = null) => {
    const ring = faces[fi];
    const frame = frames[fi];
    const [cx, cy, cz] = frame.origin;
    const [ux, uy, uz] = frame.u;
    const [wx, wy, wz] = frame.w;
    const frac0 = borderMm != null ? borderMm / frame.edgeDistMin : borderFraction;
    const m = BOr.length;

    const B2x = new Float64Array(m);
    const B2y = new Float64Array(m);
    for (let k = 0; k < m; k++) {
      const p = verts[BOr[k]];
      const dx = p[0] - cx, dy = p[1] - cy, dz = p[2] - cz;
      B2x[k] = dx * ux + dy * uy + dz * uz;
      B2y[k] = dx * wx + dy * wy + dz * wz;
    }

    const ang = new Float64Array(m);
    for (let k = 0; k < m; k++) ang[k] = Math.atan2(B2y[k], B2x[k]);

    // A face with no room for its opening stays closed. On a needle face
    // (Subdivide or Truncate on a distorted shape leaves triangles tens of
    // millimetres long and a fraction wide) the corner rounding can move
    // the outline off the centroid the opening is laid out around, or dent
    // it so that the centroid no longer sees all of it; and an opening can
    // be too narrow to be one.
    let area2 = 0;
    for (let k = 0; k < m; k++) {
      const k2 = (k + 1) % m;
      area2 += B2x[k] * B2y[k2] - B2x[k2] * B2y[k];
    }
    /** Which way the outer ring winds in the face frame. */
    const turn = area2 < 0 ? -1 : 1;
    // Too narrow comes first: such a face stays closed whatever its
    // rounding does. Through sides too: the cutter's own check further
    // down samples the opening at a few angles and can read a narrow one
    // a few percent wide.
    if (2 * (1 - frac0) * frame.edgeDistMin < OPENING_MIN_MM) {
      return { B2x, B2y, ang, turn, closed: "narrow" };
    }

    // The authored opening derives from the ORIGINAL face corners — Smooth and
    // Rounding fillet the outer form and border without contracting the opening.
    const corner2d = new Float64Array(ring.length * 2);
    for (let k = 0; k < ring.length; k++) {
      if (stage2) {
        const p = verts[ring[k]];
        const dx = p[0] - cx, dy = p[1] - cy, dz = p[2] - cz;
        corner2d[k * 2] = dx * ux + dy * uy + dz * uz;
        corner2d[k * 2 + 1] = dx * wx + dy * wy + dz * wz;
      } else {
        const idx = cornerAt[k];
        corner2d[k * 2] = B2x[idx];
        corner2d[k * 2 + 1] = B2y[idx];
      }
    }

    /**
     * The opening at a border fraction, or `{ closed }` with why the face
     * takes none at that fraction.
     */
    const openAt = (frac) => {
      let { opening, radiusUsed, minWidth } = openingGenerator.generate(
        corner2d,
        frac,
        filletMm,
        filletSegmentsFor(edgeDiv),
      );
      // The floor above measures the inset polygon. An opening that says it
      // is narrower than that (an ellipse on a long face) is held to it too,
      // and before the outline is looked at: less rounding cannot open it.
      if (minWidth < OPENING_MIN_MM) return { closed: "narrow" };
      // The opening and its band are laid out along rays from the centroid,
      // so it must see every edge of the outline, not merely lie inside it:
      // an edge that runs backwards seen from there folds the band.
      if (stage2 && !fansFrom(Array.from(B2x, (x, k) => [x, B2y[k]]), FRAME_ORIGIN, turn)) {
        return { closed: "rounding" };
      }

      // Sample the opening along the same rays as the boundary points: both
      // rings are convex and contain the centroid, so the rays are in strict
      // angular order and consecutive rays bound exactly one quad.
      /** The inset polygon itself, whatever the opening style. */
      const bareInset = () => insetFillet.generate(corner2d, frac, 0, 1).opening;
      /** The same opening without its fillet, sampled. */
      const unfilleted = () => {
        ({ opening, radiusUsed } = openingGenerator.generate(corner2d, frac, 0, 1));
        return radialSample(opening, ang);
      };
      let rad;
      try {
        rad = radialSample(opening, ang);
      } catch {
        // Sliver faces (perturbed subdivision can produce them): a near-max
        // fillet approaches a circle about the incenter, which can exclude
        // the area centroid. The unfilleted inset ring is star-shaped about
        // the centroid by construction — drop the fillet on this face only.
        // If the retry still throws, the face is truly degenerate: that is an
        // internal invariant, so let it propagate.
        rad = unfilleted();
      }
      // Short of excluding the centroid, such a fillet draws the opening's
      // rim up to it: the opening is then off the point it is laid out
      // around, and can be narrower than the floor its unfilleted outline
      // passed. Within half the floor of the centroid, the fillet goes too.
      // (Through sides emit another rim, the cutter, and check that one.)
      if (!through && radiusUsed > 0 && 2 * rimClearance(rad, ang) < OPENING_MIN_MM) {
        rad = unfilleted();
      }
      // An ellipse is built from its samples too, joined by straight
      // segments. Where the rays are few across a sliver (a long edge with
      // points at its ends only), a segment cuts straight across the ellipse
      // and the opening comes out a fraction of its width. Such a face takes
      // the bare inset instead, whose straight edges are built exactly.
      if (!through && 2 * rimClearance(rad, ang) < OPENING_MIN_MM) {
        opening = bareInset();
        radiusUsed = 0;
        rad = radialSample(opening, ang);
      }
      // ... or reach past the outline the rounding leaves it.
      if (stage2 && !through) {
        for (let k = 0; k < m; k++) {
          if (!(rad[k] < Math.hypot(B2x[k], B2y[k]))) return { closed: "rounding" };
        }
      }
      // The floor, last, on the rim that is built: the measures further up
      // are of the exact outline, and even the bare inset's samples can cut
      // across a corner the rays miss. The smallest opening is read off the
      // same rim: its nearest sample overstates it wherever the rim's nearest
      // point lies between two.
      const minR = rimClearance(rad, ang);
      if (!through && 2 * minR < OPENING_MIN_MM) return { closed: "narrow" };
      /** @type {number[][]} virtual outer-lip corners (not always pushed) */
      const ooPts = [];
      for (let k = 0; k < m; k++) {
        const ox = rad[k] * Math.cos(ang[k]);
        const oy = rad[k] * Math.sin(ang[k]);
        ooPts.push([
          cx + ox * ux + oy * wx,
          cy + ox * uy + oy * wy,
          cz + ox * uz + oy * wz,
        ]);
      }
      return { opening, radiusUsed, rad, minR, ooPts, bareInset };
    };

    let frac = frac0;
    let at = openAt(frac);
    if (at.closed) return { B2x, B2y, ang, turn, closed: at.closed };
    if (!fieldBorders) return { B2x, B2y, ang, turn, ...at, frac };
    // The field (section 11 of docs/research/surface-controls-review.md):
    // the border is measured as the field puts it, from each outline point
    // to the face's outline, and the shell reports that. Only when asked
    // (`fieldBorderRule: "widen"`), a face whose border would come out
    // thinner than both its unsmoothed width and the printable floor gets a
    // wider border, up to that, or stays closed where no opening is left.
    const target = Math.min(frac0 * frame.edgeDistMin, PRINTABLE_BORDER_MM);
    const fracMost = 1 - OPENING_MIN_MM / (2 * frame.edgeDistMin);
    const edge = BOr.map((v) => shaper.outerPoint(verts[v]));
    const measure = (ooPts) => {
      let lo = Infinity, hi = 0;
      for (const p of ooPts) {
        const q = shaper.outerPoint(p);
        let near = Infinity;
        for (let k = 0; k < m; k++) {
          const a = edge[k], b = edge[(k + 1) % m];
          const abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2];
          const apx = q[0] - a[0], apy = q[1] - a[1], apz = q[2] - a[2];
          const ll = abx * abx + aby * aby + abz * abz;
          const u = ll > 0 ? Math.max(0, Math.min(1, (abx * apx + aby * apy + abz * apz) / ll)) : 0;
          near = Math.min(near, Math.hypot(apx - u * abx, apy - u * aby, apz - u * abz));
        }
        lo = Math.min(lo, near);
        hi = Math.max(hi, near);
      }
      return { min: lo, max: hi };
    };
    let border = measure(at.ooPts);
    for (let it = 0; it < 4 && widenBorders && border.min < 0.98 * target; it++) {
      const next = Math.min(fracMost, frac * (target / Math.max(border.min, 1e-6 * target)));
      if (!(next > frac + 1e-9)) break;
      const wider = openAt(next);
      // No opening is left at the border it needs (an ellipse at its
      // least width, or a rounded outline): the face stays closed, not
      // open with the thin border that could not be mended.
      if (wider.closed) return { B2x, B2y, ang, turn, closed: wider.closed, narrow: true };
      frac = next;
      at = wider;
      border = measure(at.ooPts);
    }
    if (widenBorders && border.min < 0.98 * target && frac >= fracMost - 1e-9) {
      return { B2x, B2y, ang, turn, closed: "narrow", narrow: true };
    }
    // An opening too small to print as the field puts it stays closed too
    // (its width across the line through the centre and the face's middle,
    // along the rim's sides as well as at its points).
    const cl = Math.hypot(cx, cy, cz);
    const across = 2 * rimFromAxis(at.ooPts.map((p) => shaper.outerPoint(p)), [cx / cl, cy / cl, cz / cl]);
    if (across < OPENING_MIN_MM) return { B2x, B2y, ang, turn, closed: "narrow", narrow: true };
    return { B2x, B2y, ang, turn, ...at, frac, borderMapped: border, widened: frac > frac0 + 1e-9 };
  };
  /** Layouts the inner-fit pass already made, for the face loop to reuse. */
  const layouts = new Array(faces.length);

  /** A point in a face's frame: x, y in its plane, z along its normal. */
  const flatOf = (fi) => {
    const [cx, cy, cz] = frames[fi].origin;
    const [ux, uy, uz] = frames[fi].u;
    const [wx, wy, wz] = frames[fi].w;
    const [nx, ny, nz] = frames[fi].normal;
    return (p) => {
      const dx = p[0] - cx, dy = p[1] - cy, dz = p[2] - cz;
      return [
        dx * ux + dy * uy + dz * uz,
        dx * wx + dy * wy + dz * wz,
        dx * nx + dy * ny + dz * nz,
      ];
    };
  };

  /**
   * Whether the fan from point `c` to the ring of vertices `ring` (offset
   * by `base` for the inner surface) keeps its area in the mesh: none of
   * its triangles is one the mesh check refuses.
   */
  const fanHasArea = (c, ring, base) => {
    for (let k = 0, m = ring.length; k < m; k++) {
      if (storedArea2(c, verts[ring[k] + base], verts[ring[(k + 1) % m] + base]) < DEGENERATE_AREA2) return false;
    }
    return true;
  };

  /**
   * A closed face's outer fan, for the ring `BOr` the rounding left the
   * face. It starts at the centroid, or at the outline's own mean point
   * where the centroid cannot see all of the outline (the corner rounding
   * can move a needle face's outline off it). Where neither sees all of
   * it, it starts at the middle of the part of the outline's inside that
   * does, if there is one and the fan from it keeps its area in the mesh.
   * That middle can lie close to the ring, so it is put at the ring's own
   * depth there: Smooth can stand a ring off its face's plane, and a fan
   * point in the plane beside it would stand the fan on edge.
   * `mid` is the point in the face's frame, null where none of the three
   * serves: the fan then starts at the centroid all the same. `at` is the
   * point in space, `turn` the way the ring winds.
   */
  const outerFan = (fi, BOr) => {
    const flat = flatOf(fi);
    const Bo = BOr.map((v) => flat(verts[v]));
    const turn = ringArea2(Bo) < 0 ? -1 : 1;
    const [cx, cy, cz] = frames[fi].origin;
    const [ux, uy, uz] = frames[fi].u;
    const [wx, wy, wz] = frames[fi].w;
    const inSpace = ([mx, my]) => (mx !== 0 || my !== 0
      ? [cx + mx * ux + my * wx, cy + mx * uy + my * wy, cz + mx * uz + my * wz]
      : [cx, cy, cz]);
    let mid = fanPoint(Bo, turn);
    let at = inSpace(mid ?? FRAME_ORIGIN);
    if (!mid) {
      const middle = kernelPoint(Bo, turn);
      if (middle) {
        const z = depthAt(Bo, middle);
        const [nx, ny, nz] = frames[fi].normal;
        const p = inSpace(middle);
        const c = [p[0] + z * nx, p[1] + z * ny, p[2] + z * nz];
        if (fanHasArea(c, BOr, 0)) {
          mid = middle;
          at = c;
        }
      }
    }
    return { turn, mid, at };
  };

  /**
   * Faces a repair could not fit: an inner band that still folds or stands
   * off its face after the last halving, an inner opening neither layout
   * holds, or a closed face no point can be fanned from. They are built as
   * they are, counted and reported: they may pass through their neighbours.
   */
  const unfit = new Set();
  /**
   * Those of them whose outer outline no point can be fanned from. The
   * wall does not change that outline: a thinner one cannot help them.
   */
  const unfitOuter = new Set();
  /**
   * Open faces whose inner band still folds against the Centre opening
   * after the last halving, but sits on its face. The face loop lays their
   * inner opening out along the inner ring's own rays, and reports them
   * only if that fails too.
   */
  const folded = new Set();

  /**
   * Even walls, Centre: the opening carried to the inner face by the
   * corner-weighted offset, as the face itself is.
   */
  const carryInner = (ring, skel2d, { ooPts, rad, ang }) =>
    ooPts.map((oo, k) => {
      const d = offsetOf(faceHost(
        ring, skel2d, rad[k] * Math.cos(ang[k]), rad[k] * Math.sin(ang[k]),
      ));
      return [oo[0] + d[0], oo[1] + d[1], oo[2] + d[2]];
    });

  /**
   * Even walls: the opening laid out along the inner ring's own rays, each
   * point as far from the inner face's centre towards its ring point as
   * the outer opening is along its ray. It follows the ring wherever the
   * inner face has moved, tilted or changed shape.
   */
  const alongInnerRays = (fi, BOr, skel2d, { rad, B2x, B2y }) => {
    const [cx, cy, cz] = frames[fi].origin;
    const d0 = offsetOf(faceHost(faces[fi], skel2d, 0, 0));
    const c = [cx + d0[0], cy + d0[1], cz + d0[2]];
    return BOr.map((v, k) => {
      const b = verts[v + baseI];
      const f = rad[k] / Math.hypot(B2x[k], B2y[k]);
      return [
        c[0] + f * (b[0] - c[0]),
        c[1] + f * (b[1] - c[1]),
        c[2] + f * (b[2] - c[2]),
      ];
    });
  };

  // Even walls: fit the inner copy of the rounding to the inner faces. They
  // are smaller than the outer ones, and under a thick wall a tiny face
  // (what Truncate leaves of a vertex) can be a third of its outer size or
  // badly out of shape. Strips trimmed for the outer edge then overlap on
  // the inner one, and strips sized for the outer border reach past the
  // inner opening. Each face's inner band is checked before it is built:
  // against the opening as Centre lays it out (for Straight sides too,
  // whose own layout comes later and differs a little), or against the
  // fan of a face that stays closed. Where the band folds, or its ring
  // stands off a tilted inner face, the inner rounding at the corners that
  // stretch moves with halves, towards the sharp inner corner a shape
  // without Rounding has. That is also towards the outer surface, so a
  // halving that leaves less than INNER_FIT_WALL_KEPT of the wall at one
  // of the corner's points, or takes one out through the outer surface,
  // is taken back and the corner is held where it was. A last check
  // follows the last halving; what still fails is reported. The outer
  // surface does not move, and shapes whose inner faces all hold are
  // untouched.
  /** Thinnest wall measured at the corners drawn in, mm. */
  let drawnInWallMm = Infinity;
  if (stage2 && even && !sharpInner) {
    const fit = new Float64Array(nCorners).fill(1);
    const floorMm = INNER_FIT_WALL_KEPT * wallMm;
    /** Corners a halving was taken back at: they stay as they are. */
    const held = new Set();
    // Built at the first halving: most shapes never need one.
    /** @type {ReturnType<typeof outerSurface>|null} the outer surface, which the wall is measured to */
    let outer = null;
    /** @type {number[][]} the rounding vertices that move with each corner */
    let moving = [];
    /** @type {Uint8Array} which of them the mesh uses: stage 2 leaves the sharp corners it replaced among the vertices */
    let inMesh = new Uint8Array(0);
    /** @type {Float64Array} the wall at each one's inner copy as the last halving left it, up to the floor; -1 until measured */
    let wallOf = new Float64Array(0);
    // The wall where each stands now, for the points measured in the
    // round of checks its stamp names.
    let wallNowOf = new Float64Array(0), stamp = new Uint32Array(0), round = 0;
    const wallNow = (i) => {
      if (stamp[i] !== round) {
        stamp[i] = round;
        wallNowOf[i] = outer.distance(verts[baseI + i], floorMm);
      }
      return wallNowOf[i];
    };
    /** @type {number[][]} where each inner copy stood before the halving under way */
    let before = [];
    // Whether each has come out through the outer surface since, for the
    // points checked in the round its stamp names.
    let outOf = new Uint8Array(0), outStamp = new Uint32Array(0);
    /**
     * Has the halving under way taken vertex i's inner copy out of the
     * shell? The distance to the outer surface does not tell: it is as
     * large outside. (A copy that stood outside before and stays there
     * is no worse, and one the halving brings in is better.) Call it after
     * wallNow(i), which gives the space around the point with no surface
     * in it: a shorter way there has met none.
     */
    const cameOut = (i) => {
      if (outStamp[i] !== round) {
        outStamp[i] = round;
        const a = before[i], b = verts[baseI + i];
        const moved = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
        outOf[i] = moved > wallNowOf[i] && outer.leftBy(a, b) ? 1 : 0;
      }
      return outOf[i] === 1;
    };
    /** @type {number[][]} the inner rounding's triangles at each corner, three vertices each, as the mesh has them */
    let innerTris = [];
    /**
     * Has the halving under way left one of the corner's inner triangles
     * without area? The mesh is stored in single precision: three points
     * of a rounding drawn in to a fraction of its size, a little off one
     * line, can come to lie on it there, and a mesh with such a triangle
     * is refused. (One that had no area before is no worse.)
     */
    const flattened = (corner) => {
      const T = innerTris[corner];
      for (let k = 0; k < T.length; k += 3) {
        const a = T[k], b = T[k + 1], c = T[k + 2];
        if (
          storedArea2(verts[baseI + a], verts[baseI + b], verts[baseI + c]) < DEGENERATE_AREA2 &&
          !(storedArea2(before[a], before[b], before[c]) < DEGENERATE_AREA2)
        ) return true;
      }
      return false;
    };
    /** The wall at vertex i's inner copy before the halving under way. */
    const wallBefore = (i) => {
      if (wallOf[i] < 0) {
        // Not moved yet: measured where the plain copy put it.
        const d = offsetOf(hosts[i]);
        wallOf[i] = outer.distance([verts[i][0] + d[0], verts[i][1] + d[1], verts[i][2] + d[2]], floorMm);
      }
      return wallOf[i];
    };
    for (let pass = 0; ; pass++) {
      const tight = new Set();
      const faulty = [];
      for (let fi = 0; fi < faces.length; fi++) {
        const ring = faces[fi];
        const BOr = stage2.faceRings.get(fi);
        const m = BOr.length;
        const [cx, cy, cz] = frames[fi].origin;
        const [ux, uy, uz] = frames[fi].u;
        const [wx, wy, wz] = frames[fi].w;
        const flat = flatOf(fi);
        const B = BOr.map((v) => flat(verts[v + baseI]));
        const lay = openings ? (layouts[fi] ??= layoutFace(fi, BOr)) : null;
        const open = lay && !lay.closed && !through;
        // The inner ring must wind as the outer one does: a ring the
        // strips have turned over would pass a test against itself.
        const fan = open ? null : outerFan(fi, BOr);
        const turn = lay ? lay.turn : fan.turn;
        const [mx, my] = fan?.mid ?? FRAME_ORIGIN;
        const d0 = offsetOf(faceHost(ring, skelFlat(fi), mx, my));
        const c = flat([
          cx + mx * ux + my * wx + d0[0],
          cy + mx * uy + my * wy + d0[1],
          cz + mx * uz + my * wz + d0[2],
        ]);
        let faults, leaning = false;
        if (open) {
          lay.oiCentre ??= carryInner(ring, skelFlat(fi), lay);
          const O = lay.oiCentre.map(flat);
          faults = bandFaults(B, O, false, turn);
          // The inner face's own slope along each ray is that of the
          // opening, which is carried by the corner weights; the band
          // should carry on at it.
          for (let k = 0; k < m; k++) {
            const run = Math.hypot(O[k][0] - c[0], O[k][1] - c[1]);
            const band = Math.hypot(B[k][0] - O[k][0], B[k][1] - O[k][1]);
            if (!(run > 0) || !(band > 0)) continue;
            const tilt = (O[k][2] - c[2]) / run;
            const rise = (B[k][2] - O[k][2]) / band;
            if (Math.abs(rise - tilt) > INNER_BAND_RISE) {
              faults.push(k);
              leaning = true;
            }
          }
        } else {
          // Closed (and Through, which cuts later): a fan from the middle.
          faults = bandFaults(B, c, true, turn);
        }
        if (faults.length) faulty.push({ fi, leaning });
        for (const k of faults) {
          for (const v of [BOr[k], BOr[(k + 1) % m]]) {
            for (const [corner, wgt] of hosts[v]) if (wgt > 0) tight.add(corner);
          }
        }
      }
      // What is left after the last halving is built as it is. A ring that
      // stands off its inner face is reported here: no layout of the
      // opening changes that. A band that only folds may yet be laid out
      // along the ring's own rays, and is reported if that fails. (A
      // closed face is reported by `closeFace`, which may yet fan it from
      // another point.)
      for (const corner of held) tight.delete(corner);
      if (tight.size === 0 || pass === INNER_FIT_HALVINGS) {
        for (const { fi, leaning } of faulty) {
          const lay = layouts[fi];
          if (!lay || lay.closed || through) continue;
          if (leaning) unfit.add(fi);
          else folded.add(fi);
        }
        break;
      }
      if (!outer) {
        // Each face as it will be built: a face with an opening as its
        // border, up to the edge its lip is rounded from, and a closed
        // one (every face under Through, which cuts later) as its fan.
        outer = outerSurface(verts, stage2, frames, (fi, BOr) => {
          const lay = through ? null : layouts[fi];
          return lay && !lay.closed
            ? { from: frames[fi].origin, rim: lay.ooPts }
            : { from: outerFan(fi, BOr).at };
        });
        inMesh = new Uint8Array(nOuter);
        for (const [a, b, c, d] of stage2.quads) inMesh[a] = inMesh[b] = inMesh[c] = inMesh[d] = 1;
        for (const [a, b, c] of stage2.tris) inMesh[a] = inMesh[b] = inMesh[c] = 1;
        for (const ring of stage2.faceRings.values()) for (const v of ring) inMesh[v] = 1;
        moving = Array.from({ length: nCorners }, () => []);
        for (let i = 0; i < nOuter; i++) {
          for (const [corner, wgt] of hosts[i]) if (wgt > 0) moving[corner].push(i);
        }
        // Each inner triangle goes to every corner one of its points
        // moves with, once.
        innerTris = Array.from({ length: nCorners }, () => []);
        const lastAt = new Int32Array(nCorners).fill(-1);
        let count = 0;
        const note = (a, b, c) => {
          for (const v of [a, b, c]) {
            for (const [corner, wgt] of hosts[v]) {
              if (!(wgt > 0) || lastAt[corner] === count) continue;
              lastAt[corner] = count;
              innerTris[corner].push(a, b, c);
            }
          }
          count++;
        };
        for (const [a, b, c, d] of stage2.quads) {
          const t = quadToTris(d, c, b, a);
          note(t[0], t[1], t[2]);
          note(t[3], t[4], t[5]);
        }
        for (const [a, b, c] of stage2.tris) note(c, b, a);
        wallOf = new Float64Array(nOuter).fill(-1);
        wallNowOf = new Float64Array(nOuter);
        stamp = new Uint32Array(nOuter);
        outOf = new Uint8Array(nOuter);
        outStamp = new Uint32Array(nOuter);
      }
      before = verts.slice(baseI, baseI + nOuter);
      for (const corner of tight) fit[corner] *= 0.5;
      innerFit = fit;
      for (let i = 0; i < nOuter; i++) verts[baseI + i] = innerCopy(i);
      // Take back the halvings that leave too little wall, that take a
      // point out through the outer surface, or that leave a triangle of
      // the inner rounding without area. A point that was already closer
      // than the floor may stay as close, not come closer. A point between
      // two corners moves with both, so taking one corner's halving back
      // moves the other's points: those are checked again.
      let halved = [...tight];
      for (;;) {
        round++;
        const thin = halved.filter((corner) => moving[corner].some((i) => {
          if (!inMesh[i]) return false;
          const wall = wallNow(i);
          return (wall < floorMm && wall < wallBefore(i) - 1e-9) || cameOut(i);
        }) || flattened(corner));
        if (thin.length === 0) break;
        for (const corner of thin) {
          fit[corner] *= 2;
          held.add(corner);
        }
        halved = halved.filter((corner) => !held.has(corner));
        for (const corner of thin) for (const i of moving[corner]) verts[baseI + i] = innerCopy(i);
      }
      // The last round measured every point that still moved.
      for (const corner of halved) for (const i of moving[corner]) if (inMesh[i]) wallOf[i] = wallNowOf[i];
    }
    // The thinnest wall the corners drawn in are left with. Their points
    // under the floor are known; failing any, the rest are measured, up
    // to the wall asked.
    const drawnIn = [];
    for (let corner = 0; corner < nCorners; corner++) if (fit[corner] < 1) drawnIn.push(corner);
    for (const corner of drawnIn) {
      for (const i of moving[corner]) {
        if (wallOf[i] >= 0 && wallOf[i] < floorMm) drawnInWallMm = Math.min(drawnInWallMm, wallOf[i]);
      }
    }
    if (drawnIn.length && !(drawnInWallMm < floorMm)) {
      round++;
      for (const corner of drawnIn) {
        for (const i of moving[corner]) {
          if (!inMesh[i] || stamp[i] === round) continue;
          stamp[i] = round;
          drawnInWallMm = outer.distance(verts[baseI + i], Math.min(drawnInWallMm, wallMm));
        }
      }
    }
  }

  const triIdx = [];
  /** Vertices the face loop adds on the inner surface (rims, closed faces). */
  const innerExtra = new Set();
  const faceIds = [];
  // Per-face, not keyed by side count: congruent faces only exist on regular
  // solids. On a jittered hull two triangles differ in size and clamp value,
  // and a side-count key would let the last one overwrite the rest.
  /** @type {{faceIndex:number, sides:number, borderMinMm:number, borderMaxMm:number, filletUsedMm:number, openingMinDiameterMm:number}[]} */
  const faceMetrics = [];
  /** Through cutters, one closed mesh per face. */
  const cutters = [];
  /** Thickest wall at which every Normal opening still goes straight. */
  let straightWallMm = Infinity;
  let throughSpillFaces = 0;
  let throughClosedFaces = 0;
  /** Those of them the rounded outline, not a small opening, keeps closed. */
  let throughClosedByRounding = 0;
  /** Faces with no room for their opening (Centre and Straight sides). */
  let closedFaces = 0;
  /** Those of them the rounded outline, not a narrow opening, keeps closed. */
  let closedByRounding = 0;
  /**
   * Those of them closed for an opening under the floor at its inner end,
   * or on the form it is moved onto, or (under the field) for a border the
   * field leaves too thin, by face index. No limit worked out before the
   * build knows of them.
   * @type {number[]}
   */
  const closedAtInnerEnd = [];
  let throughBreakOutFaces = 0;
  let innerPolys = null, outerPolys = null;
  /** Through openings on a form: their cutters wait for the shell to be on it. */
  const throughJobs = [];

  /** Where a Through opening is probed, in its face's frame: its middle, and points of its rim and halfway to them. */
  const throughSamples = (Px, Py) => {
    const M = Px.length;
    const out = [[0, 0]];
    const stride = Math.max(1, Math.floor(M / 32));
    for (let k = 0; k < M; k += stride) out.push([Px[k], Py[k]], [0.5 * Px[k], 0.5 * Py[k]]);
    return out;
  };
  // Each ray of a Through opening caps how deep the cutter may end without
  // coming out anywhere (`keep`):
  // - a ray across the cavity at its far side (tOut), so the end stays
  //   in free space;
  // - a ray that only grazes the cavity (the rim over an inner edge, a
  //   sliver of cavity inside a spike) can't hold the end, so the cutter
  //   may run on into the far wall while half a wall stays before the
  //   outside;
  // - a ray through wall only at the neighbour's outside (tExit).
  // Break out drops the last two (`brk`).
  const throughThin = 0.05 * wallMm;
  const throughTally = () => ({
    entries: [], deepest: -Infinity, tExit: Infinity,
    keep: { stop: Infinity, atExit: false, exitFace: -1 },
    brk: Infinity,
    /** @param {{ tIn: number, tOut: number, inFace: number, tExit: number, exitFace: number }} hit */
    take(hit, fi) {
      this.tExit = Math.min(this.tExit, hit.tExit);
      let cap = hit.tExit;
      if (hit.tIn < hit.tExit) {
        const grazes = hit.tOut - hit.tIn < throughThin;
        this.entries.push({ t: hit.tIn, own: hit.inFace === fi, grazes });
        this.deepest = Math.max(this.deepest, hit.tIn);
        cap = grazes ? hit.tExit - 0.5 * wallMm : hit.tOut;
        if (!grazes) this.brk = Math.min(this.brk, hit.tOut);
      }
      if (cap < this.keep.stop) {
        this.keep = { stop: cap, atExit: cap !== hit.tOut, exitFace: hit.exitFace };
      }
    },
  });
  /** A Through opening's rounded rim: at most the border and the wall leave room for. */
  const throughLip = (borderMinMm) => {
    if (!roundingActive) return 0;
    const lip = Math.min(roundingMm, 0.95 * (stage2 ? 0.4 : 1) * borderMinMm, 0.9 * wallMm);
    return lip > rEps ? lip : 0;
  };
  /**
   * Through sides on a form: one cutter per waiting opening, sized on the
   * skins as they are once the shell has moved. The rays that size it are
   * run against the form itself (`shaper.crossings`), from above the face
   * down its normal: where they enter the wall, reach the cavity, leave it
   * and leave the part. The rim's flare follows the outer skin point by
   * point.
   *
   * Returns the cut planned for each opening, or null where the form
   * cannot take them: an opening that cannot open without coming out
   * somewhere, a rim that leaves the form or meets it nearly edge on, the
   * form standing over the face's plane above an opening, or two holes
   * that would run together on the outer skin. Nothing here reads the
   * laid-out shell, so a form for another Smooth can be asked as well
   * (`throughHold`). The openings that stood in the way are remembered
   * (`memory.blocked`) and looked at first the next time: a form that
   * fails on them again is found out without the rest.
   */
  const throughPlan = (form) => {
    const fine = 0.25 * wallMm;
    let far = 0;
    for (let i = 0; i < nCorners; i++) {
      far = Math.max(far, Math.hypot(corners[i * 3], corners[i * 3 + 1], corners[i * 3 + 2]));
    }
    // (Through the whole solid and out the other side.)
    const span = 2.5 * far;
    /** A step past a crossing just found, to look for the next. */
    const eps = 1e-9 * far;
    const innerPlain = !form.inner && even;
    /** The face a direction from the centre belongs to (its plain face lies on that ray). */
    const faceToward = (x, y, z) => {
      const l = Math.hypot(x, y, z) || 1;
      return throughDepth([0, 0, 0], [-x / l, -y / l, -z / l], outerPolys, [], -1).inFace;
    };
    /** One opening's cut on this form, or null. */
    const planOf = (job) => {
      const { fi, frame, Px, Py, borderMinMm } = job;
      const [cx, cy, cz] = frame.origin;
      const [ux, uy, uz] = frame.u;
      const [wx, wy, wz] = frame.w;
      const [nx, ny, nz] = frame.normal;
      const M = Px.length;
      const down = [-nx, -ny, -nz];
      const lipMm = throughLip(borderMinMm);
      const jig = 0.5 + ((fi * 0.6180339887) % 1) * 0.5;
      // Above the plain cutter's top by the rim's radius: a flare on a
      // skin that slopes reaches a little over its rim point.
      const topMm = 0.1 * jig * borderMinMm + lipMm;
      const above = (x, y) => [
        cx + x * ux + y * wx + topMm * nx, cy + x * uy + y * wy + topMm * ny, cz + x * uz + y * wz + topMm * nz,
      ];

      /**
       * The line down from over (x, y) of the face: its crossings from t0
       * on (measured from the cutter's top) as far as tEnd, `most` at most.
       */
      const march = (x, y, t0, tEnd, most) => {
        const p = above(x, y);
        const from = [p[0] + t0 * down[0], p[1] + t0 * down[1], p[2] + t0 * down[2]];
        const found = form.crossings(from, down, tEnd - t0, fine, most);
        for (const c of found) c.t += t0;
        return found;
      };

      // The rim: where the hole's wall meets the outer skin under each
      // ring point, and how the skin slopes there.
      const miter = ringMiters(Px, Py);
      const h = new Float64Array(M), slope = new Float64Array(M);
      const rimPts = [], rimHits = [];
      for (let k = 0; k < M; k++) {
        const [hit] = march(Px[k], Py[k], 0, span, 1);
        // (No skin under the point, or the form stands over the face here.)
        if (!hit || hit.inner || !hit.down) return null;
        const along = hit.n[0] * nx + hit.n[1] * ny + hit.n[2] * nz;
        if (!(along > THROUGH_FORM_RIM_COS)) return null;
        h[k] = topMm - hit.t;
        const mx = miter[k][0] * ux + miter[k][1] * wx;
        const my = miter[k][0] * uy + miter[k][1] * wy;
        const mz = miter[k][0] * uz + miter[k][1] * wz;
        slope[k] = -(hit.n[0] * mx + hit.n[1] * my + hit.n[2] * mz) / along;
        // (The flare reaches up to half its radius over the rim point,
        // and must end under the cutter's top.)
        if (!(h[k] + 0.5 * lipMm < topMm)) return null;
        rimHits.push(hit);
        rimPts.push([
          cx + Px[k] * ux + Py[k] * wx + h[k] * nx,
          cy + Px[k] * uy + Py[k] * wy + h[k] * ny,
          cz + Px[k] * uz + Py[k] * wz + h[k] * nz,
        ]);
      }

      // How deep: as on plain faces, from rays down through the opening
      // (`throughSamples`: its middle, points of the rim, and halfway to
      // them). First each ray as far as the wall takes it: into the
      // cavity, or out of the part again.
      const rays = [];
      const stride = Math.max(1, Math.floor(M / 32));
      const cast = (x, y, first) => {
        // The form stands over the face's plane here, or is not under it.
        if (!first || first.inner || !first.down) return false;
        const [next] = march(x, y, first.t + eps, span, 1);
        rays.push({ x, y, next });
        return true;
      };
      if (!cast(0, 0, march(0, 0, 0, span, 1)[0])) return null;
      for (let k = 0; k < M; k += stride) {
        if (!cast(Px[k], Py[k], rimHits[k])) return null;
        if (!cast(0.5 * Px[k], 0.5 * Py[k], march(0.5 * Px[k], 0.5 * Py[k], 0, span, 1)[0])) return null;
      }
      // Then on, as far as a cutter can end: a wall (and rounding) past the
      // deepest way in, with as much room again. What lies beyond changes
      // nothing (`throughSettle`).
      let deepest = -Infinity;
      for (const ray of rays) if (ray.next?.inner) deepest = Math.max(deepest, ray.next.t - topMm);
      const tEnd = innerPlain ? span : topMm + deepest + 2 * (wallMm + roundingMm) + fine;
      const pr = throughTally();
      for (const { x, y, next } of rays) {
        let tExit = Infinity, tIn = Infinity, tOut = Infinity, inFace = -1;
        if (next && !next.inner) {
          // Out of the part with no cavity on the way (where the inner skin is a form).
          tExit = next.t - topMm;
        } else if (next) {
          tIn = next.t - topMm;
          const p0 = above(x, y);
          inFace = faceToward(p0[0] + next.t * down[0], p0[1] + next.t * down[1], p0[2] + next.t * down[2]);
          for (const c of march(x, y, next.t + eps, tEnd, Infinity)) {
            if (c.inner) {
              if (tOut === Infinity) tOut = c.t - topMm;
            } else if (!c.down && tExit === Infinity) {
              tExit = c.t - topMm;
            }
          }
        }
        if (innerPlain) {
          // An inner skin that stays plain: its own polygons.
          ({ tIn, tOut, inFace } = throughDepth(
            [cx + x * ux + y * wx, cy + x * uy + y * wy, cz + x * uz + y * wz], frame.normal, innerPolys, [], -1,
          ));
        }
        pr.take({ tIn, tOut, inFace, tExit, exitFace: -1 }, fi);
      }
      const cut = throughSettle(pr, fi);
      if (!cut.sel) return null;
      // A rounded rim's arc ends on the hole's wall, under its rim point.
      // Where the skin lies low under the rim the wall has to go on past
      // that: the cutter ends deeper, as far as the rule that sizes it
      // lets any cutter end (`deepestMm`). Past that the form cannot take
      // the hole: cutters that deep meet inside a spike and cut crumbs
      // loose. (A little deeper on each face, as their ends always are.)
      if (lipMm > 0) {
        let need = 0;
        for (let k = 0; k < M; k++) need = Math.max(need, rimDrop(lipMm, slope[k]) - h[k]);
        need += (1 + jig) * throughThin;
        if (need > cut.depthMm) {
          if (!(need <= cut.deepestMm)) return null;
          cut.depthMm = need;
        }
      }
      // Where a rounded rim's flare meets the skin, out from each rim point.
      let flarePts = null;
      if (lipMm > 0) {
        flarePts = [];
        for (let k = 0; k < M; k++) {
          const out = rimRadius(lipMm, slope[k]) * (1 - Math.sin(Math.atan(slope[k])));
          const x = Px[k] + out * miter[k][0], y = Py[k] + out * miter[k][1], z = h[k] + out * slope[k];
          flarePts.push([cx + x * ux + y * wx + z * nx, cy + x * uy + y * wy + z * ny, cz + x * uz + y * wz + z * nz]);
        }
      }
      return { job, rim: lipMm > 0 ? { h, slope } : null, rimPts, flarePts, lipMm, topMm, cut, tExit: pr.tExit };
    };
    // Two holes keep a border between them on the outer skin: no point of
    // one rim may lie in the other's cutter, or within the gap of it.
    //
    // A rounded rim flares out from the hole's wall by up to its radius.
    // So the points where one hole's flare meets the skin are looked at as
    // well, and the other's cutter counts as wider by its radius over the
    // foot of its own flare. Between two flares the gap is a quarter of
    // what the rims leave of the borders: on plain faces flares come that
    // close and closer.
    const clearOf = (a, b) => {
      const gap = Math.max(
        THROUGH_FORM_GAP_MIN_MM, THROUGH_FORM_GAP * Math.min(a.job.borderMinMm, b.job.borderMinMm),
      );
      const gapFlared = THROUGH_FORM_GAP * Math.min(a.job.borderMinMm - a.lipMm, b.job.borderMinMm - b.lipMm);
      const { origin: o, u, w, normal: n } = b.job.frame;
      const { Px, Py } = b.job;
      const M = Px.length;
      b.job.reach ??= Math.max(...Array.from(Px, (x, k) => Math.hypot(x, Py[k])));
      const turn0 = Math.atan2(Py[0], Px[0]);
      const rims = a.rimPts.length;
      for (let i = 0; i < rims + (a.flarePts?.length ?? 0); i++) {
        const q = i < rims ? a.rimPts[i] : a.flarePts[i - rims];
        const dx = q[0] - o[0], dy = q[1] - o[1], dz = q[2] - o[2];
        const height = dx * n[0] + dy * n[1] + dz * n[2];
        if (height >= b.topMm || height <= -b.cut.depthMm) continue;
        const x = dx * u[0] + dy * u[1] + dz * u[2], y = dx * w[0] + dy * w[1] + dz * w[2];
        const r = Math.hypot(x, y);
        if (r > b.job.reach + gap + b.lipMm) continue;
        const turn = Math.atan2(y, x);
        const wall = radialSample(b.job.opening, [turn])[0];
        // A rim point keeps the gap from the other hole's wall.
        if (i < rims && r < wall + gap) return false;
        if (i < rims && !b.rim) continue;
        // (The rim point this one is beside: they are evenly spread round the opening.)
        let flare = 0;
        if (b.rim) {
          const k = ((Math.round(((turn - turn0) * M) / (2 * Math.PI)) % M) + M) % M;
          if (height > b.rim.h[k] - rimDrop(b.lipMm, b.rim.slope[k])) flare = b.lipMm;
        }
        if (r < wall + flare + gapFlared) return false;
      }
      return true;
    };

    const made = new Map();
    const blockedBy = (...jobs) => {
      memory.blocked = jobs.map((job) => job.fi);
      return null;
    };
    const first = memory.blocked.map((fi) => throughJobs.find((job) => job.fi === fi)).filter(Boolean);
    for (const job of [...first, ...throughJobs]) {
      if (made.has(job)) continue;
      const plan = planOf(job);
      if (!plan) return blockedBy(job);
      made.set(job, plan);
      if (job === first[1]) {
        const a = made.get(first[0]);
        if (!clearOf(a, plan) || !clearOf(plan, a)) return blockedBy(first[0], job);
      }
    }
    const plans = throughJobs.map((job) => made.get(job));
    for (const a of plans) {
      for (const b of plans) {
        if (a !== b && !clearOf(a, b)) return blockedBy(a.job, b.job);
      }
    }
    return plans;
  };
  /** The cutters of a plan (`throughPlan`), and what its faces report. */
  const throughCut = (plans) => {
    for (const { job, rim, cut, lipMm, topMm, tExit } of plans) {
      const { fi, frame, Px, Py } = job;
      if (cut.depthMm > tExit) throughBreakOutFaces++;
      cutters.push(throughCutter(frame, Px, Py, {
        lipMm,
        segments: roundingSegmentsFor(edgeDiv),
        topMm,
        depthMm: cut.depthMm,
        faceId: fi,
        jitterMm: 1e-4 * inradius.max,
        rim,
      }));
      if (cut.spill) throughSpillFaces++;
      job.metrics.roundingUsedMm = lipMm;
    }
  };
  /**
   * The Smooth to hold a form at whose Through holes do not fit: a whole
   * number under the one asked for at which they do, or 0 for none.
   *
   * The search halves 0 to 100 the same way whatever was asked, passing
   * over the settings from that one up. So every setting past the last one
   * that fits ends on the same shape, and the shape stands still while
   * Smooth is raised further. (Holes can fit again a little past where
   * they first do not, since a cutter's depth goes in steps: the search
   * may end on such a setting, never over the one asked for.) What each
   * setting tried came to is remembered, for the next Smooth asked for.
   */
  const throughHold = () => {
    const fitsAt = (setting) => {
      if (!memory.fits.has(setting)) {
        // (A setting whose form cannot be built takes no holes either.)
        const form = makeShaper({ ...shaperOpts, smoothFrac: setting / 100, shareUnder: Infinity, proudAt: [] });
        memory.fits.set(setting, Boolean(form && throughPlan(form)));
      }
      return memory.fits.get(setting);
    };
    let lo = 0, hi = 100;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (mid < soften && fitsAt(mid)) lo = mid;
      else hi = mid;
    }
    return lo;
  };
  /**
   * How deep a Through cutter ends, from what its rays found. `sel` is null
   * where it cannot open without coming out somewhere.
   */
  const throughSettle = (pr, fi) => {
    // The cutter ends past every entry it opens. It opens as deep as the
    // cap leaves room for; rays that reach the cavity only deeper, through
    // a neighbour's wall, keep a floor, as parts over solid wall do. It
    // must at least open through the face's own wall.
    const own = pr.entries.filter((e) => e.own).map((e) => e.t);
    const lo = own.length ? Math.max(...own) : Math.min(...pr.entries.map((e) => e.t));
    const levels = [...new Set(pr.entries.map((e) => e.t))]
      .filter((t) => t >= lo)
      .sort((a, b) => b - a);
    /** Deepest level (or shallowest, with `shallow`) that has room before `stop`. */
    const choose = (stop, shallow = false) => {
      for (let j = 0; j < levels.length; j++) {
        const i = shallow ? levels.length - 1 - j : j;
        const room = Math.min(stop, i > 0 ? levels[i - 1] : Infinity) - levels[i];
        if (room > throughThin) return { level: levels[i], room };
      }
      return null;
    };
    let sel = choose(pr.keep.stop);
    // Even its own wall can't open without coming out somewhere: break
    // out, as shallow as opens the hole, past the cavity's far side if
    // need be. Deeper cuts only notch more of the neighbours.
    let forced = false;
    if (!sel && breakOut && levels.length) {
      sel = choose(pr.brk, true) ?? { level: lo, room: 0 };
      forced = true;
    }
    if (!sel) return { sel: null, levels };
    const opened = pr.entries.filter((e) => e.t <= sel.level);
    const grazed = opened.some((e) => e.grazes);
    const spill = opened.some((e) => !e.own);
    // Cutter ends sit in free space, so each face gets a slightly
    // different top and depth: coplanar caps on coplanar neighbours
    // (subdivided faces, symmetric solids) leave slivers in the boolean.
    const jig = 0.5 + ((fi * 0.6180339887) % 1) * 0.5;
    // Halfway into the room before the next cap, at most a wall (and
    // rounding) past the entry. Past a grazed ray, or breaking out, the
    // end sits in a wall: keep that notch to a quarter wall.
    const depthMm = sel.level + jig * (sel.room > throughThin
      ? Math.min(0.5 * sel.room, wallMm + roundingMm, grazed || forced ? 0.25 * wallMm : Infinity)
      : 0.25 * wallMm);
    // The deepest that rule ends a cutter whose end is in free space.
    const deepestMm = sel.room > throughThin && !grazed && !forced
      ? sel.level + Math.min(0.5 * sel.room, wallMm + roundingMm)
      : depthMm;
    return { sel, levels, spill, jig, depthMm, deepestMm };
  };

  for (let fi = 0; fi < faces.length; fi++) {
    const ring = faces[fi];
    const frame = frames[fi];
    // Scaled: one scale for the whole inner skin. On the outer skin's rays
    // under an inner form: this face's own, so its plain wall is the wall.
    const sFace = radialInner ? 1.0 - wallMm / frame.inradius : s;
    const [cx, cy, cz] = frame.origin;
    const [ux, uy, uz] = frame.u;
    const [wx, wy, wz] = frame.w;

    // The inset is a centroid scale, so the narrowest edge binds: sizing the
    // scale from edgeDistMin makes borderMm the *minimum* frame width on the
    // face, never an average that could go thinner somewhere.
    const frac = borderMm != null ? borderMm / frame.edgeDistMin : borderFraction;
    let borderMinMm = frac * frame.edgeDistMin;
    let borderMaxMm = frac * frame.edgeDistMax;

    assertBorderFits(fi);

    // Ordered outer boundary ring (absolute vert indices). Stage-2 uses the
    // inset ring (strip boundaries + inset corners); otherwise corner + that
    // edge's shared interior points, corner, …
    /** @type {number[]} */
    let BOr;
    /** Where each face corner sits in BOr (edges may differ in samples). */
    const cornerAt = [];
    if (stage2) {
      BOr = stage2.faceRings.get(fi);
    } else {
      BOr = [];
      for (let k = 0; k < ring.length; k++) {
        const i = ring[k], j = ring[(k + 1) % ring.length];
        cornerAt.push(BOr.length);
        BOr.push(baseO + i);
        const extra = edgeExtra.get(edgeKey(i, j)) ?? [];
        if (i < j) BOr.push(...extra.map((x) => baseO + x));
        else BOr.push(...[...extra].reverse().map((x) => baseO + x));
      }
    }

    const m = BOr.length;

    /** Skeleton corners in this face's frame, for Even-wall weights. */
    const skel2d = even ? skelFlat(fi) : null;

    /**
     * Form-first: the rings a band needs between ring `from` and the
     * points `to` (one per ray), laid out on the plain face. In order from
     * `from` toward `to`, without either end.
     */
    const midRings = (from, to, innerSkin) => {
      const p0 = from.map((v) => verts[v]);
      const { n, frac } = shaper.rings(p0, to, innerSkin);
      const out = [];
      for (let j = 1; j < n; j++) {
        const r = [];
        for (let k = 0; k < m; k++) {
          const u = frac[k * (n - 1) + j - 1];
          // Two rings at one place on a ray share the vertex there.
          if (j > 1 && u === frac[k * (n - 1) + j - 2]) {
            r.push(out[j - 2][k]);
            continue;
          }
          const a = p0[k], b = to[k];
          r.push(verts.length);
          tag(innerSkin ? 1 : 0);
          verts.push([
            a[0] + (b[0] - a[0]) * u,
            a[1] + (b[1] - a[1]) * u,
            a[2] + (b[2] - a[2]) * u,
          ]);
        }
        out.push(r);
      }
      return out;
    };
    /**
     * Quads between each pair of consecutive rings (same count, same rays).
     * `flips`: the first band's quads that take their other diagonal (same
     * quad, same winding), off the form; a form picks its own diagonals.
     */
    const stitch = (chain, flips = null) => {
      for (let b = 0; b < chain.length - 1; b++) {
        const R0 = chain[b], R1 = chain[b + 1];
        for (let k = 0; k < m; k++) {
          const k2 = (k + 1) % m;
          if (shaper) formQuads.push(R0[k], R0[k2], R1[k2], R1[k], fi);
          else if (b === 0 && flips?.[k]) pushQuad(triIdx, faceIds, R0[k2], R1[k2], R1[k], R0[k], fi);
          else pushQuad(triIdx, faceIds, R0[k], R0[k2], R1[k2], R1[k], fi);
        }
      }
    };

    const closeFace = () => {
      // Fan from a dedicated face-centre vertex, never from a corner: two
      // faces sharing a corner would emit the same directed diagonal from it,
      // which is a manifold violation (caught by assertMeshInvariants).
      const flat = flatOf(fi);
      const { turn, mid, at } = outerFan(fi, BOr);
      if (!mid) {
        unfit.add(fi);
        unfitOuter.add(fi);
      }
      const [mx, my] = mid ?? [0, 0];
      const cOuter = verts.length;
      tag(0);
      verts.push(at);
      let last = BOr;
      if (shaper) {
        const chain = [BOr, ...midRings(BOr, BOr.map(() => verts[cOuter]), false)];
        stitch(chain);
        last = chain[chain.length - 1];
      }
      for (let k = 0; k < m; k++) {
        triIdx.push(cOuter, last[k], last[(k + 1) % m]);
        faceIds.push(fi);
      }
      if (depth === "hollow") {
        // The inner vertex is the outer one carried in with the face. On a
        // needle face the inner outline can have moved off that point too;
        // then its own mean point is used, if that one sees all of it.
        const innerRing = sharpInner ? ring : BOr;
        const Bi = innerRing.map((v) => flat(verts[v + baseI]));
        let ci;
        if (offsetLayout) {
          const d = offsetOf(faceHost(ring, skel2d, mx, my));
          ci = [at[0] + d[0], at[1] + d[1], at[2] + d[2]];
        } else {
          ci = [at[0] * sFace, at[1] * sFace, at[2] * sFace];
        }
        if (bandFaults(Bi, flat(ci), true, turn).length) {
          const mean = [0, 0, 0];
          for (const v of innerRing) {
            const p = verts[v + baseI];
            mean[0] += p[0]; mean[1] += p[1]; mean[2] += p[2];
          }
          for (let a = 0; a < 3; a++) mean[a] /= innerRing.length;
          if (bandFaults(Bi, flat(mean), true, turn).length === 0) {
            ci = mean;
          } else {
            // Neither sees all of the inner outline: the middle of the part
            // of its inside that does, at the outline's own depth there.
            // (An inner outline is tilted in its face's frame, and that
            // middle can lie far from the mean point and close to the
            // outline: at the mean point's depth the fan stood on edge.)
            const middle = kernelPoint(Bi, turn);
            const z = middle ? depthAt(Bi, middle) : 0;
            const [nx, ny, nz] = frame.normal;
            const cm = middle && [
              cx + middle[0] * ux + middle[1] * wx + z * nx,
              cy + middle[0] * uy + middle[1] * wy + z * ny,
              cz + middle[0] * uz + middle[1] * wz + z * nz,
            ];
            if (cm && fanHasArea(cm, innerRing, baseI)) ci = cm;
            else unfit.add(fi);
          }
        }
        const cInner = verts.length;
        tag(1);
        verts.push(ci);
        innerExtra.add(cInner);
        let inner = innerRing.map((v) => v + baseI);
        if (shaper) {
          const chain = [...midRings(inner, inner.map(() => verts[cInner]), true).reverse(), inner];
          stitch(chain);
          inner = chain[0];
        }
        for (let k = 0; k < inner.length; k++) {
          triIdx.push(cInner, inner[(k + 1) % inner.length], inner[k]);
          faceIds.push(fi);
        }
      }
    };
    if (!openings) {
      closeFace();
      continue;
    }
    /** What is reported of a face that stays closed. */
    const closedMetrics = () => ({
      faceIndex: fi,
      sides: ring.length,
      borderMinMm,
      borderMaxMm,
      filletUsedMm: 0,
      roundingUsedMm: 0,
      openingMinDiameterMm: 0,
      axisTiltDeg: 0,
      axisCentre: false,
    });

    const lay = layouts[fi] ?? layoutFace(fi, BOr, cornerAt);
    layouts[fi] = undefined;
    if (lay.borderMapped) {
      borderMinMm = lay.borderMapped.min;
      borderMaxMm = lay.borderMapped.max;
      if (lay.widened) widenedFaces++;
    }
    if (lay.narrow) {
      narrowClosedFaces++;
      // Closed for how the field puts it, which only the build tells: no
      // say in the Fillet slider's ceiling.
      closedAtInnerEnd.push(fi);
    }
    if (lay.closed) {
      closeFace();
      if (through) {
        throughClosedFaces++;
        if (lay.closed === "rounding") throughClosedByRounding++;
      } else {
        closedFaces++;
        if (lay.closed === "rounding") closedByRounding++;
      }
      faceMetrics.push(closedMetrics());
      continue;
    }
    const { B2x, B2y, ang, rad, ooPts } = lay;
    let { minR, opening, radiusUsed } = lay;

    // On a form the rim has moved with the surface: measure it there, from
    // the line through the centre and the face centroid, along the rim's
    // straight sides between its points as well as at them.
    let openingMinMm = 2 * minR;
    if (shaper) {
      const cl = Math.hypot(cx, cy, cz);
      openingMinMm = 2 * rimFromAxis(ooPts.map((p) => shaper.outerPoint(p)), [cx / cl, cy / cl, cz / cl]);
      // The floor holds there too: an opening laid out just over it on the
      // flat face can come out under it on a tightly curved form (a 4 mm
      // cube at Smooth 100: 0.22 mm flat, 0.17 mm on the form). Such a face
      // stays closed, like one under the floor on the flat face, and has
      // no say in the Fillet slider's ceiling (`closedAtInnerEnd`: closed
      // for what only the build tells). (Through sizes its cutter on the
      // form below.)
      if (!through && openingMinMm < OPENING_MIN_MM) {
        closeFace();
        closedFaces++;
        closedAtInnerEnd.push(fi);
        faceMetrics.push(closedMetrics());
        continue;
      }
    }

    if (through) {
      closeFace();
      innerPolys ??= surfacePolys(faces, (v) => verts[baseI + v]);
      outerPolys ??= surfacePolys(faces, (v) => verts[v]);
      // Same sample count as the Centre/Normal walls, at angles halfway
      // between the corner spokes: a cutter edge crossing a fan spoke
      // exactly leaves zero-area triangles in the boolean.
      const M = ring.length * edgeDiv;
      const a0 = Math.atan2(B2y[0], B2x[0]);
      const angT = new Float64Array(M);
      for (let k = 0; k < M; k++) angT[k] = a0 + ((k + 0.5) * 2 * Math.PI) / M;
      let radT = radialSample(opening, angT);
      // The cutter is the rim Through emits, its points nudged: each moves
      // at most √2 nudges across the face, and so does every edge between
      // two of them. Where a fillet or a thinly sampled ellipse brings that
      // within half the floor of the centroid, the face takes the bare
      // inset, as in `layoutFace`.
      const cutterClearance = (r) => rimClearance(r, angT) - Math.SQRT2 * cutterNudgeMm;
      if (2 * cutterClearance(radT) < OPENING_MIN_MM) {
        opening = lay.bareInset();
        radiusUsed = 0;
        radT = radialSample(opening, angT);
      }
      const Px = new Float64Array(M), Py = new Float64Array(M);
      for (let k = 0; k < M; k++) {
        Px[k] = radT[k] * Math.cos(angT[k]);
        Py[k] = radT[k] * Math.sin(angT[k]);
      }
      // The cutter's edges are the rim here, and the smallest opening is
      // measured on them, as the other Sides settings measure theirs.
      minR = cutterClearance(radT);
      // Microscopic faces (heavy Truncate leaves ~0.1 mm squares) stay
      // closed: a cutter that small cannot print and only leaves contacts
      // the boolean resolves into zero-area triangles.
      if (2 * minR < OPENING_MIN_MM) {
        throughClosedFaces++;
        faceMetrics.push({
          faceIndex: fi,
          sides: ring.length,
          borderMinMm,
          borderMaxMm,
          filletUsedMm: radiusUsed,
          roundingUsedMm: 0,
          openingMinDiameterMm: 0,
          axisTiltDeg: 0,
          axisCentre: false,
        });
        continue;
      }
      const job = { fi, frame, sides: ring.length, Px, Py, minR, radiusUsed, borderMinMm, borderMaxMm, opening };
      if (shaper) {
        // On a form the cutter is sized once the shell is on it.
        job.metrics = {
          faceIndex: fi,
          sides: ring.length,
          borderMinMm,
          borderMaxMm,
          filletUsedMm: radiusUsed,
          roundingUsedMm: 0,
          openingMinDiameterMm: 2 * minR,
          axisTiltDeg: 0,
          axisCentre: false,
        };
        faceMetrics.push(job.metrics);
        throughJobs.push(job);
        continue;
      }
      // The cutter must clear the inner surface wherever the opening reaches
      // the cavity, and stop before the cavity's far side or any other
      // face's outside. Parts of the opening over solid wall leave a ledge.
      const onFace = (x, y) => [
        cx + x * ux + y * wx, cy + x * uy + y * wy, cz + x * uz + y * wz,
      ];
      const samples = throughSamples(Px, Py).map(([x, y]) => onFace(x, y));
      const probe = (only) => {
        const r = throughTally();
        for (const p of samples) {
          r.take(throughDepth(p, frame.normal, innerPolys, outerPolys, fi, only), fi);
        }
        return r;
      };
      // Nearby faces first; a cutter reaching past them retests against all.
      const reach = 4 * (wallMm + roundingMm);
      let pr = probe(polysNear(outerPolys, outerPolys[fi].c, outerPolys[fi].r, reach));
      if (!(pr.deepest + wallMm + roundingMm < reach)) pr = probe();
      const cut = throughSettle(pr, fi);
      if (!cut.sel) {
        const pierces = !breakOut && cut.levels.length > 0 && pr.keep.atExit && pr.keep.exitFace >= 0;
        throw validationError(
          "solid",
          pierces ? "openingAxis" : "wallMm",
          pierces
            ? "Through sides would come out through a neighbouring face — " +
              "turn on Break out (Advanced), or set Sides to Straight, a thinner Wall or a wider Border"
            : `Wall ${wallMm} mm is too thick for Through sides — a hole ` +
              "would not open into the inside",
          pierces
            ? { clampTo: "normal", faceIds: [fi, pr.keep.exitFace] }
            : { faceIds: [fi] },
        );
      }
      // Rounded rim: the Stage-2 strips keep up to 60% of the border band.
      const lipMm = throughLip(borderMinMm);
      if (cut.depthMm > pr.tExit) throughBreakOutFaces++;
      cutters.push(throughCutter(frame, Px, Py, {
        lipMm,
        segments: roundingSegmentsFor(edgeDiv),
        topMm: 0.1 * cut.jig * borderMinMm,
        depthMm: cut.depthMm,
        faceId: fi,
        jitterMm: cutterNudgeMm,
      }));
      if (cut.spill) throughSpillFaces++;
      faceMetrics.push({
        faceIndex: fi,
        sides: ring.length,
        borderMinMm,
        borderMaxMm,
        filletUsedMm: radiusUsed,
        roundingUsedMm: lipMm,
        openingMinDiameterMm: 2 * minR,
        axisTiltDeg: 0,
        axisCentre: false,
      });
      continue;
    }

    // Inner opening ring. Centre: the opening carried to the inner face the
    // same way as the face itself — the origin ray under Scaled walls (the
    // inner shell is s × outer), the corner-weighted offset under Even, so
    // it follows the inner face wherever it shrinks (on a regular solid
    // that is exactly the origin ray again).
    const oiCentre = offsetLayout ? (lay.oiCentre ?? carryInner(ring, skel2d, lay)) : null;
    let oiPts = offsetLayout
      ? oiCentre
      : ooPts.map((oo) => [oo[0] * sFace, oo[1] * sFace, oo[2] * sFace]);

    // Normal: straight down the face normal, point by point. A point that
    // would leave less than `floor` of inner flat moves back toward the
    // middle of the inner face (straightRing), so only the stretch of wall
    // beside a tight edge tilts. Its points then no longer share rays with
    // the inner boundary samples, so that band is zipped by angle instead
    // of paired by index. A face where no straight hole fits keeps Centre.
    /** @type {null | { Bx: Float64Array, By: Float64Array, Px: Float64Array, Py: Float64Array, Qx: Float64Array, Qy: Float64Array, ox: number, oy: number, tris: number[] }} */
    let straight = null;
    let axisTiltDeg = 0;
    let axisCentre = false;
    /** Keeps Centre because a wall would lie too flat along a form (not because no straight hole fits). */
    let axisFlat = false;
    if (openingAxis === "normal") {
      const [nx, ny, nz] = frame.normal;
      const Px = new Float64Array(m), Py = new Float64Array(m);
      for (let k = 0; k < m; k++) {
        Px[k] = rad[k] * Math.cos(ang[k]);
        Py[k] = rad[k] * Math.sin(ang[k]);
      }
      // On a form whose inner skin moves too (Scaled walls, or an inner
      // form), only the rays count on that skin: every point of it is
      // taken along its ray onto this face's plain inner plane.
      const rayed = Boolean(shaper) && !offsetLayout;
      const innerD = sFace * frame.inradius;
      const onInner = (p) => {
        const f = innerD / (nx * p[0] + ny * p[1] + nz * p[2]);
        return [p[0] * f, p[1] * f, p[2] * f];
      };
      // Inner face boundary seen straight down the normal.
      const Bx = new Float64Array(m), By = new Float64Array(m);
      for (let k = 0; k < m; k++) {
        const p = rayed ? onInner(verts[BOr[k] + baseI]) : verts[BOr[k] + baseI];
        const dx = p[0] - cx, dy = p[1] - cy, dz = p[2] - cz;
        Bx[k] = dx * ux + dy * uy + dz * uz;
        By[k] = dx * wx + dy * wy + dz * wz;
      }
      // Where each point of the inner rim has to be laid out for its wall
      // to run straight down the normal. On plain faces, under its outer
      // point. On a form the outer point moves first: straight down from
      // where it lands, to the plain inner face (an inner skin that stays
      // plain) or to the inner skin's form, and from there back along the
      // ray to the plain inner plane, so that it lands there again.
      let Tx = Px, Ty = Py, reaches = true;
      /** On a form: where each outer rim point lands. */
      let landed = null;
      // The way the walls run: down the face's normal. A sub-face on a form
      // is no longer flat where the form bends under it, and its plane is
      // its parent's, which the skin there can lie far off: its walls run
      // down the form's own normal at the middle of the face.
      let ax = nx, ay = ny, az = nz;
      if (shaper && formSkeleton) {
        const a = shaper.outerNormal(frame.origin);
        if (a[0] * nx + a[1] * ny + a[2] * nz < 1 - 1e-12) [ax, ay, az] = a;
      }
      const axis = [ax, ay, az];
      if (shaper) {
        Tx = new Float64Array(m);
        Ty = new Float64Array(m);
        landed = ooPts.map((p) => shaper.outerPoint(p));
        // How far down each wall runs, or −1 where its line misses the
        // inner skin under this face: beside a tight edge it runs on into
        // the neighbour's wall.
        const down = new Float64Array(m);
        const wall = (1 - sFace) * frame.inradius;
        if (rayed) {
          for (let k = 0; k < m; k++) {
            const q = landed[k];
            const at = shaper.below(q, axis, STRAIGHT_REACH * wall);
            down[k] = at ? (q[0] - at[0]) * ax + (q[1] - at[1]) * ay + (q[2] - at[2]) * az : -1;
          }
          // A wall that misses goes as deep as the nearest one round the
          // rim that does not (the plain wall if none does). That puts its
          // foot outside the inner face, as on plain faces, and in step
          // with its neighbours; it is drawn back in below.
          const found = [];
          for (let k = 0; k < m; k++) if (down[k] >= 0) found.push(k);
          for (let k = 0; k < m && found.length < m; k++) {
            if (down[k] >= 0) continue;
            let best = wall, gap = Infinity;
            for (const j of found) {
              const g = Math.min(Math.abs(j - k), m - Math.abs(j - k));
              if (g < gap) {
                gap = g;
                best = down[j];
              }
            }
            down[k] = -1 - best;
          }
        }
        for (let k = 0; k < m && reaches; k++) {
          let q = landed[k];
          if (rayed) {
            const t = down[k] >= 0 ? down[k] : -1 - down[k];
            const at = [q[0] - t * ax, q[1] - t * ay, q[2] - t * az];
            // (Above the centre, or its ray turns over.)
            if (nx * at[0] + ny * at[1] + nz * at[2] > 0.25 * innerD) q = onInner(at);
            else reaches = false;
          } else if (ax !== nx || ay !== ny || az !== nz) {
            // Down the axis to the plain inner face.
            const slope = ax * nx + ay * ny + az * nz;
            const t = (q[0] * nx + q[1] * ny + q[2] * nz - innerD) / slope;
            if (slope > 0.2 && t > 0) q = [q[0] - t * ax, q[1] - t * ay, q[2] - t * az];
            else reaches = false;
          }
          const dx = q[0] - cx, dy = q[1] - cy, dz = q[2] - cz;
          Tx[k] = dx * ux + dy * uy + dz * uz;
          Ty[k] = dx * wx + dy * wy + dz * wz;
        }
      }
      const outerClear = edgeClearances(B2x, B2y, Px, Py);
      const innerClear = edgeClearances(Bx, By, Tx, Ty);
      const floor = Math.min(NORMAL_MIN_FLAT_MM, 0.5 * Math.min(...outerClear));
      // Inner edges move in linearly with the wall, so each edge stays
      // clear of the opening up to where its clearance reaches the floor.
      // (Not on a form, where the surface moves as well.)
      for (let k = 0; k < m && !shaper; k++) {
        const shrink = outerClear[k] - innerClear[k];
        if (shrink > 1e-9 && Number.isFinite(shrink)) {
          straightWallMm = Math.min(straightWallMm, (wallMm * (outerClear[k] - floor)) / shrink);
        }
      }
      const r = reaches && floor > 0 ? straightRing(Bx, By, Tx, Ty, floor) : null;
      let tris = r && zipperBand(Bx, By, r.Qx, r.Qy, r.ox, r.oy);
      if (tris) {
        const centreSides = oiPts;
        /**
         * The inner rim point at (qx, qy) of the face frame, and how deep
         * it lies. Even walls laid out by the corner offsets: the depth
         * the inner face has under this point (the wall, or a little more
         * beside a corner where four or more faces meet). Otherwise the
         * inner plane's depth.
         */
        const place = (qx, qy) => {
          let depth = (1 - sFace) * frame.inradius;
          if (offsetLayout) {
            const d = offsetOf(faceHost(ring, skel2d, qx, qy));
            depth = -(d[0] * nx + d[1] * ny + d[2] * nz);
          }
          return {
            oi: [
              cx + qx * ux + qy * wx - depth * nx,
              cy + qx * uy + qy * wy - depth * ny,
              cz + qx * uz + qy * wz - depth * nz,
            ],
            depth,
          };
        };
        let { Qx, Qy } = r;
        /** On a form: no wall of the face can stay straight. */
        let flat = false;
        if (landed) {
          // A wall drawn back from a tight edge leans, and where the skins
          // bend a leaning wall can lie too flat along one of them, or
          // leave the wall's thickness on its way down. Such a wall turns
          // toward the centre, as far as it has to: its inner rim point
          // moves toward where Tapered sides would put it, and the wall
          // there, along a ray, always stands. Its neighbours turn part of
          // the way, and the rest of the face stays straight.
          const riseMin = roundingActive ? STRAIGHT_RISE_MIN_ROUNDED : STRAIGHT_RISE_MIN;
          const stands = (k, qx, qy) => {
            const { oi } = place(qx, qy);
            const o = landed[k], i = rayed ? shaper.innerPoint(oi) : oi;
            if (shaper.wallRise(o, i) < riseMin) return false;
            if (Math.hypot(qx - Tx[k], qy - Ty[k]) > 1e-9 * frame.inradius) {
              for (const u of STRAIGHT_WALL_CHECKS) {
                if (!shaper.inWall([
                  o[0] + u * (i[0] - o[0]), o[1] + u * (i[1] - o[1]), o[2] + u * (i[2] - o[2]),
                ])) return false;
              }
            }
            return true;
          };
          // The Tapered rim in the face frame.
          const Cx = new Float64Array(m), Cy = new Float64Array(m);
          for (let k = 0; k < m; k++) {
            const p = centreSides[k];
            const dx = p[0] - cx, dy = p[1] - cy, dz = p[2] - cz;
            Cx[k] = dx * ux + dy * uy + dz * uz;
            Cy[k] = dx * wx + dy * wy + dz * wz;
          }
          /** How far each wall turns: 0 straight (or drawn back), 1 Tapered. */
          const turn = new Float64Array(m);
          const qxAt = (k) => r.Qx[k] + turn[k] * (Cx[k] - r.Qx[k]);
          const qyAt = (k) => r.Qy[k] + turn[k] * (Cy[k] - r.Qy[k]);
          let turned = false;
          for (let k = 0; k < m; k++) {
            while (turn[k] < 1 && !stands(k, qxAt(k), qyAt(k))) {
              turn[k] = Math.min(1, turn[k] + STRAIGHT_TURN_STEP);
            }
            if (turn[k] > 0) turned = true;
          }
          // What an earlier build of this face found once it stood on the
          // form: walls that passed through a skin beside them turn all the
          // way, and a face that crossed again keeps Tapered sides.
          const crossed = straightTurn?.get(fi);
          if (crossed === true) {
            turned = false;
            flat = true;
          } else if (crossed) {
            for (const k of crossed) turn[k] = 1;
            turned = true;
          }
          // A rounded rim is laid out on the plain faces, where a wall that
          // will stand straight can lie nearly flat (the move turns it
          // up). Its roundover is a hairpin there, and the roundover of a
          // neighbour that turns a little differently passes through it.
          // A face with such a wall turns none: it keeps Tapered sides as
          // a whole.
          let hairpin = false;
          if (turned && roundingActive) {
            const laid = (1 - sFace) * frame.inradius * Math.tan((STRAIGHT_TURN_LAID_LEAN_MAX_DEG * Math.PI) / 180);
            for (let k = 0; k < m && !hairpin; k++) {
              hairpin = Math.hypot(r.Qx[k] - Px[k], r.Qy[k] - Py[k]) > laid;
            }
          }
          if (hairpin) flat = true;
          if (turned && !hairpin) {
            /** What each wall needs for itself. */
            const need = Float64Array.from(turn);
            // No wall turns more than `step` further than the next, and
            // less than that where the rim's points are crowded (round a
            // corner of the opening): a wall that turns much further than
            // its neighbour carries its foot past the neighbour's, and the
            // inner rim folds.
            const gap = new Float64Array(m);
            let mean = 0;
            for (let k = 0; k < m; k++) {
              const k2 = (k + 1) % m;
              gap[k] = Math.hypot(r.Qx[k2] - r.Qx[k], r.Qy[k2] - r.Qy[k]);
              mean += gap[k] / m;
            }
            const ramp = (step) => {
              for (let k = 0; k < 2 * m; k++) {
                const a = k % m, b = (k + 1) % m;
                turn[b] = Math.max(turn[b], turn[a] - step * Math.min(1, gap[a] / mean));
              }
              for (let k = 2 * m; k > 0; k--) {
                const a = k % m, b = (k - 1) % m;
                turn[b] = Math.max(turn[b], turn[a] - step * Math.min(1, gap[b] / mean));
              }
            };
            // Where the turned rim still folds (its band cannot be
            // walked) the ramp is made gentler, which turns more of the
            // rim a little.
            flat = true;
            for (let step = STRAIGHT_TURN_STEP; flat && step >= STRAIGHT_TURN_RAMP_MIN; step *= 0.5) {
              turn.set(need);
              ramp(step);
              // (A wall the ramp turned further has to stand where it is now.)
              let settled = false;
              for (let round = 0; round < 4 && !settled; round++) {
                settled = true;
                for (let k = 0; k < m; k++) {
                  if (turn[k] > need[k] && turn[k] < 1 && !stands(k, qxAt(k), qyAt(k))) {
                    turn[k] = Math.min(1, turn[k] + STRAIGHT_TURN_STEP);
                    settled = false;
                  }
                }
                if (!settled) ramp(step);
              }
              let least = 1;
              for (let k = 0; k < m; k++) least = Math.min(least, turn[k]);
              // (Every wall turned all the way is a Tapered face.)
              if (least >= 1) break;
              if (!settled) continue;
              const Fx = Float64Array.from(turn, (_, k) => qxAt(k));
              const Fy = Float64Array.from(turn, (_, k) => qyAt(k));
              const walk = zipperBand(Bx, By, Fx, Fy, r.ox, r.oy);
              if (walk) {
                Qx = Fx;
                Qy = Fy;
                tris = walk;
                flat = false;
              }
            }
          }
        }
        if (flat) {
          // The face keeps Tapered sides.
          axisCentre = true;
          axisFlat = true;
        } else {
          straight = { Bx, By, Px, Py, ...r, Qx, Qy, tris, rayed };
          oiPts = [];
          for (let k = 0; k < m; k++) {
            const { oi, depth } = place(Qx[k], Qy[k]);
            oiPts.push(oi);
            if (landed) {
              // On a form: the lean of the wall as it will stand, from
              // where its two ends land.
              const o = landed[k], i = rayed ? shaper.innerPoint(oi) : oi;
              const wx2 = o[0] - i[0], wy2 = o[1] - i[1], wz2 = o[2] - i[2];
              const along = (wx2 * ax + wy2 * ay + wz2 * az) / (Math.hypot(wx2, wy2, wz2) || 1);
              axisTiltDeg = Math.max(axisTiltDeg, (Math.acos(Math.max(-1, Math.min(1, along))) * 180) / Math.PI);
              continue;
            }
            const move = Math.hypot(Qx[k] - Tx[k], Qy[k] - Ty[k]);
            axisTiltDeg = Math.max(axisTiltDeg, (Math.atan2(move, depth) * 180) / Math.PI);
          }
        }
      } else {
        axisCentre = true;
      }
    }

    // Even walls carry the boundary ring and the opening to the inner face
    // by different blends of the corner offsets. On a sliver face, or a
    // small one whose inner face has shrunk under the Stage-2 strips, the
    // two fall out of step: the inner opening reaches past the inner ring,
    // or a band triangle from the ring lies across the opening. The inner
    // band must keep its winding in the face plane. Where it does not, the
    // inner opening follows the inner ring's own rays instead: each point
    // as far along the line from the inner face's centre to its ring point
    // as the outer opening is along its ray.
    if (offsetLayout && !straight) {
      const proj = (p) => {
        const dx = p[0] - cx, dy = p[1] - cy, dz = p[2] - cz;
        return [dx * ux + dy * uy + dz * uz, dx * wx + dy * wy + dz * wz];
      };
      const B = BOr.map((v) => proj(verts[v + baseI]));
      let held = true;
      if (bandFaults(B, oiPts.map(proj), false, lay.turn).length) {
        const radial = alongInnerRays(fi, BOr, skel2d, lay);
        if (bandFaults(B, radial.map(proj), false, lay.turn).length === 0) oiPts = radial;
        else held = false;
      }
      // The floor again, on the rim built at the inner end. Each point of
      // the opening is carried in by its own blend of the corner offsets,
      // so under a thick wall the two sides of a small opening lean
      // towards each other: one that passed the floor on the outer face
      // can end a few hundredths of a millimetre wide, and its walls then
      // cross. It is measured across the rim's own centroid, since the
      // inner face has moved off the point the outer rim is laid out
      // around. Such a face stays closed, like one under the floor on the
      // outer face. The rim is known only here, with the inner faces
      // fitted: the fit took the face as open, and what it reported of
      // the band is dropped with the band (`closeFace` reports its own
      // fans). Straight sides and Scaled walls are not held to it, nor any
      // wall on a form (Even included: its inner skin lies on the outer
      // skin's rays, `radialInner`). A straight rim is clipped to an inset
      // of the inner face, and Scaled sides and a form's follow rays from
      // the origin, which do not meet: in the sweeps no shell crosses on
      // such a face. Those rays draw the rim in by the wall's share of the
      // radius (a 4 mm cube at Smooth 100 and Wall 0.1 mm: 0.220 mm across
      // outside, 0.201 mm inside, Even or Scaled alike); the floor is on
      // the outer face, as on a flat Scaled wall.
      if (ringWidth(oiPts) < OPENING_MIN_MM) {
        unfit.delete(fi);
        closeFace();
        closedFaces++;
        closedAtInnerEnd.push(fi);
        faceMetrics.push(closedMetrics());
        continue;
      }
      if (!held) unfit.add(fi);
    } else if (folded.has(fi)) {
      // Straight sides have their own layout, which is not checked again:
      // a band that folded against the Centre opening stays reported.
      unfit.add(fi);
    }

    // Per-face rounding clamp from exact per-ray flat widths + wall lengths.
    // Rim lips are rolling-ball fillets between the face plane and the
    // opening wall. Under Centre the wall follows the origin ray, so on an
    // off-axis face it is NOT perpendicular to the face: the lip angle ω
    // varies per ray and the tangent length is w = r·cot(ω/2) (outer) /
    // r·tan(ω/2) (inner), exactly as Stage 2's dihedral strips. On-axis
    // rays, and straight Normal walls, reduce to the quarter circle.
    /** @type {{ t: number[], d: number[], sin: number, cotO: number, cotI: number, ca: number, sa: number }[]} */
    const lips = [];

    let rFace = 0;
    if (roundingMm > rEps && depth === "hollow") {
      let rMax = roundingMm;
      for (let k = 0; k < m; k++) {
        const oo = ooPts[k];
        const ooLen = Math.hypot(oo[0], oo[1], oo[2]);
        let d, wallLen;
        if (!straight && !offsetLayout) {
          d = [-oo[0] / ooLen, -oo[1] / ooLen, -oo[2] / ooLen];
          wallLen = ooLen * (1 - sFace);
        } else {
          const oi = oiPts[k];
          const wv = [oi[0] - oo[0], oi[1] - oo[1], oi[2] - oo[2]];
          wallLen = Math.hypot(wv[0], wv[1], wv[2]);
          d = [wv[0] / wallLen, wv[1] / wallLen, wv[2] / wallLen];
        }
        // Lips run out along the ray from the centre the opening points
        // share: the face centroid, or a straight face's zip centre, so a
        // tilted stretch of wall keeps its lips on the same rays as its
        // opening points and neighbouring lips cannot cross.
        let ca = Math.cos(ang[k]), sa = Math.sin(ang[k]);
        if (straight && (straight.ox !== 0 || straight.oy !== 0)) {
          const rx = straight.Px[k] - straight.ox, ry = straight.Py[k] - straight.oy;
          const rl = Math.hypot(rx, ry);
          ca = rx / rl;
          sa = ry / rl;
        }
        const t = [ca * ux + sa * wx, ca * uy + sa * wy, ca * uz + sa * wz];
        const cosw = Math.max(-1, Math.min(1, t[0] * d[0] + t[1] * d[1] + t[2] * d[2]));
        const sinw = Math.sqrt(Math.max(1 - cosw * cosw, 1e-12));
        const cotO = (1 + cosw) / sinw; // outer lip: face (+t) meets wall (+d)
        const cotI = (1 - cosw) / sinw; // inner lip: face (+t) meets wall (−d)
        lips.push({ t, d, sin: sinw, cotO, cotI, ca, sa });
        const flat = straight
          ? rayToRing(B2x, B2y, straight.Px[k], straight.Py[k], ca, sa)
          : Math.hypot(B2x[k], B2y[k]) - rad[k];
        // Inner flat: s·outer on the origin ray; otherwise measured from the
        // inner opening point to the inner boundary along the same ray (on a
        // straight face, to wherever that ray leaves the inner face).
        let innerBand;
        if (straight) {
          innerBand = 0.95 *
            rayToRing(straight.Bx, straight.By, straight.Qx[k], straight.Qy[k], ca, sa);
        } else if (!offsetLayout) {
          innerBand = 0.95 * sFace * flat;
        } else {
          const bi = verts[BOr[k] + baseI], oi = oiPts[k];
          innerBand = 0.95 *
            ((bi[0] - oi[0]) * t[0] + (bi[1] - oi[1]) * t[1] + (bi[2] - oi[2]) * t[2]);
        }
        // Both tangent bands must fit their flats, and the two wall bands
        // together must fit the wall.
        rMax = Math.min(
          rMax,
          (0.95 * flat) / cotO,
          innerBand / cotI,
          0.499 * wallLen * sinw,
        );
      }
      rFace = rMax;
      if (!(rFace > rEps)) rFace = 0;

      // A straight face zips its inner band from the rim's last ring, the
      // opening pushed out along each ray by the inner tangent length. Where
      // that ring would cut a corner of the inner face between samples, the
      // rim radius halves until it fits, or the rim stays sharp.
      // The outer band, from the boundary ring to the lip's first ring, is
      // paired index for index, but off the centroid the lip rays are not
      // the boundary's rays: on a needle face a lip point can come so close
      // to the boundary edge that one of the quad's triangles turns over.
      // That quad takes its other diagonal (`bandSplits`); only where
      // neither holds does the radius halve with the inner band's.
      if (straight && rFace > 0) {
        const { Qx, Qy, Bx, By, Px, Py, ox, oy } = straight;
        const Bo = Array.from(B2x, (x, k) => [x, B2y[k]]);
        const Fx = new Float64Array(m), Fy = new Float64Array(m);
        let tris = null, flips = null;
        for (let tries = 0; tries < 4; tries++, rFace *= 0.5) {
          for (let k = 0; k < m; k++) {
            const w = rFace * lips[k].cotI;
            Fx[k] = Qx[k] + w * lips[k].ca;
            Fy[k] = Qy[k] + w * lips[k].sa;
          }
          tris = zipperBand(Bx, By, Fx, Fy, ox, oy);
          const Fo = tris && lips.map((l, k) => {
            const w = rFace * l.cotO;
            return [Px[k] + w * l.ca, Py[k] + w * l.sa];
          });
          flips = Fo && bandSplits(Bo, Fo, lay.turn);
          if (flips) break;
        }
        if (flips && rFace > rEps) {
          straight.tris = tris;
          straight.flips = flips;
        } else rFace = 0;
      }
      // Even walls move the inner boundary and the inner opening by
      // different blends, so on a tiny face the lip's last ring can fit
      // along every ray yet cut the inner edge between samples. The band
      // from that ring to the boundary must keep its winding in the face
      // plane; the radius halves until it does, or the rim stays sharp.
      if (offsetLayout && !straight && rFace > 0) {
        const proj = (p) => {
          const dx = p[0] - cx, dy = p[1] - cy, dz = p[2] - cz;
          return [dx * ux + dy * uy + dz * uz, dx * wx + dy * wy + dz * wz];
        };
        const B = BOr.map((v) => proj(verts[v + baseI]));
        const O = oiPts.map(proj);
        let tries = 0;
        for (; tries < 4; tries++, rFace *= 0.5) {
          const F = O.map((o, k) => {
            const w = rFace * lips[k].cotI;
            return [o[0] + w * lips[k].ca, o[1] + w * lips[k].sa];
          });
          if (bandFaults(B, F, false, lay.turn).length === 0) break;
        }
        if (tries === 4 || !(rFace > rEps)) rFace = 0;
      }
    }

    /**
     * A Straight face on the form with a leaning wall: looked at again once
     * the shell stands (not one an earlier build already found sound). So
     * is one beside a valley with a blend of its own, which bends the skins
     * tightly where it fades in (on a subdivided layout, any face of a form
     * that has such a valley): there every triangle of the face against
     * every other, since the two bands have come through each other too.
     */
    const besideBlend = Boolean(shaper && shaper.valleyBlends && (formSkeleton || shaper.blendFaces.has(fi)));
    const straightLeans = Boolean(straight && shaper) && depth === "hollow" &&
      (axisTiltDeg > AXIS_TILT_REPORT_DEG || besideBlend) && (!straightTurn || straightTurn.has(fi));

    /** Inner band of a straight face: boundary A to opening ring B. */
    const zipInner = (A, B) => {
      const nA = A.length;
      const { tris } = straight;
      if (!straight.rayed) {
        for (let i = 0; i < tris.length; i += 3) {
          for (let q = 0; q < 3; q++) {
            const v = tris[i + q];
            triIdx.push(v < nA ? A[v] : B[v - nA]);
          }
          faceIds.push(fi);
        }
        return;
      }
      // On an inner skin that moves onto a form the band needs the rings
      // its bend asks for. The zip's triangles each lie between two of its
      // spokes (the edges that join the two rings), and neighbours share
      // one: every spoke gets its own rings, and each triangle is filled
      // between the two chains its spokes have become.
      /**
       * Spoke (boundary point a, opening point b) → its vertices, a first,
       * and how far along it each lies as it is laid out.
       * @type {Map<number, { chain: number[], us: number[] }>}
       */
      const spokes = new Map();
      // How far a point of a ring is from the nearer of its two neighbours.
      // The outline's samples can lie micrometres apart (where the form
      // turns sharply in passing), and the opening's with them.
      const gapOn = (ring, i) => {
        const p = verts[ring[i]];
        let gap = Infinity;
        for (const j of [(i + 1) % ring.length, (i + ring.length - 1) % ring.length]) {
          const q = verts[ring[j]];
          gap = Math.min(gap, Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]));
        }
        return gap;
      };
      const spoke = (a, b) => {
        const key = a * nA + b;
        const made = spokes.get(key);
        if (made) return made;
        const chain = [A[a]], us = [0];
        const pa = verts[A[a]], pb = verts[B[b]];
        const { n, frac } = shaper.rings([pa], [pb], true, true);
        // The spokes to the neighbouring points spread from this one's ends
        // in proportion: a ring stays where they have spread far enough to
        // be two points in the STL.
        const gapA = n > 1 ? gapOn(A, a) : 0, gapB = n > 1 ? gapOn(B, b) : 0;
        const apart = STRAIGHT_SPOKE_APART * Math.hypot(pa[0], pa[1], pa[2]);
        for (let j = 1; j < n; j++) {
          const u = frac[j - 1];
          if (j > 1 && u === frac[j - 2]) continue;
          if (u * gapB < apart || (1 - u) * gapA < apart) continue;
          chain.push(verts.length);
          us.push(u);
          tag(1);
          verts.push([pa[0] + (pb[0] - pa[0]) * u, pa[1] + (pb[1] - pa[1]) * u, pa[2] + (pb[2] - pa[2]) * u]);
        }
        chain.push(B[b]);
        us.push(1);
        const spokeMade = { chain, us };
        spokes.set(key, spokeMade);
        return spokeMade;
      };
      for (let i = 0; i < tris.length; i += 3) {
        // The corner that is alone on its ring, and the other two in the
        // triangle's own order after it.
        const t = [tris[i], tris[i + 1], tris[i + 2]];
        const onA = t.map((v) => v < nA);
        const lone = onA.filter(Boolean).length === 1 ? onA.indexOf(true) : onA.indexOf(false);
        const apex = t[lone], b1 = t[(lone + 1) % 3], b2 = t[(lone + 2) % 3];
        // Chains from each of those two to the lone corner, and how far
        // along its own each vertex lies.
        const chainTo = (from) => {
          if (apex >= nA) return spoke(from, apex - nA);
          const { chain, us } = spoke(apex, from - nA);
          return { chain: [...chain].reverse(), us: us.map((u) => 1 - u).reverse() };
        };
        const { chain: c1, us: u1 } = chainTo(b1), { chain: c2, us: u2 } = chainTo(b2);
        let p = 0, q = 0;
        while (p < c1.length - 1 || q < c2.length - 1) {
          // Step along the chain whose next ring comes first on the way.
          // Two spokes of a fan cross what lies along their shared end
          // (a valley's fill beside the face's edge) at the same share of
          // their lengths, whatever rings each has there: a triangle joins
          // rings that lie level, and none is laid across a groove.
          const stepQ = q < c2.length - 1 && (p >= c1.length - 1 || u2[q + 1] <= u1[p + 1]);
          const a = c1[p], b = c2[q], c = stepQ ? c2[++q] : c1[++p];
          if (a === b || b === c || a === c) continue;
          triIdx.push(a, b, c);
          faceIds.push(fi);
        }
      }
    };

    const BO = BOr;
    const BI = depth === "hollow" ? BOr.map((v) => v + baseI) : null;

    /** @type {number[]} */
    let OO = [];
    /** @type {number[]} */
    let OI = [];

    if (rFace > rEps) {
      // Stage-1 rim roundovers: OO/OI are virtual; emit arc rings instead.
      const J = roundingSegmentsFor(edgeDiv, rFace * (Math.PI / 2));

      // Outer arc rings F_out … W_top (j = 0..J); inner W_bot … F_in.
      /** @type {number[][]} */
      const outerRings = Array.from({ length: J + 1 }, () => []);
      /** @type {number[][]} */
      const innerRings = Array.from({ length: J + 1 }, () => []);
      for (let k = 0; k < m; k++) {
        const oo = ooPts[k];
        const { t, d } = lips[k];
        // Outer lip: from the face (along +t) round to the wall (along +d).
        const outer = lipArc(oo, t, d, rFace, J);
        // Inner lip at OI: from the wall (along −d) round to the inner
        // face (along +t), so j = 0 is W_bot and j = J is F_in.
        const inner = lipArc(oiPts[k], [-d[0], -d[1], -d[2]], t, rFace, J);
        // Depth of the plain inner face under this ray (Even walls sit a
        // little deeper beside a corner of four or more faces).
        const oi = oiPts[k];
        const wallK = frame.normal[0] * (oo[0] - oi[0]) + frame.normal[1] * (oo[1] - oi[1]) +
          frame.normal[2] * (oo[2] - oi[2]);
        for (let j = 0; j <= J; j++) {
          // The arcs' ends lie on the skins; the rest is inside the wall.
          outerRings[j].push(verts.length);
          tag(j === 0 ? 0 : 2, fi, wallK);
          verts.push(outer[j]);
          innerRings[j].push(verts.length);
          tag(j === J ? 1 : 2, fi, wallK);
          innerExtra.add(verts.length);
          verts.push(inner[j]);
        }
      }

      // Chain: BO → F_out → arcs → W_top → W_bot → arcs → F_in → BI.
      // Outer j=0 is F_out, j=J is W_top; inner j=0 is W_bot, j=J is F_in
      // (same θ formula — do not reverse inner rings). A form adds the
      // rings its bend needs across both flats.
      // (A straight face's inner band is zipped separately.)
      const outerMid = shaper ? midRings(BO, outerRings[0].map((v) => verts[v]), false) : [];
      /** @type {number[][]} */
      const chain = !shaper
        ? straight ? [BO, ...outerRings, ...innerRings] : [BO, ...outerRings, ...innerRings, BI]
        : [
            BO,
            ...outerMid,
            ...outerRings,
            ...innerRings,
            ...(straight ? [] : [...midRings(BI, innerRings[J].map((v) => verts[v]), true).reverse(), BI]),
          ];

      const quads0 = formQuads.length / 5, band0 = faceIds.length;
      stitch(chain, straight?.flips);
      if (straight) zipInner(BI, innerRings[J]);
      if (straightLeans) {
        straightChecks.push({
          fi, m, band: [band0, faceIds.length], quads: [quads0, formQuads.length / 5], outerQuads: (1 + outerMid.length) * m,
          whole: besideBlend,
        });
      }
    } else {
      // Byte-identity path: push OO/OI and the original three bands verbatim.
      for (let k = 0; k < m; k++) {
        OO.push(verts.length);
        tag(0);
        verts.push(ooPts[k]);
      }
      if (depth === "hollow") {
        for (let k = 0; k < m; k++) {
          OI.push(verts.length);
          tag(1);
          innerExtra.add(verts.length);
          verts.push(oiPts[k]);
        }
      }
      if (shaper) {
        // The same three bands, with the rings the form's bend needs. (A
        // straight face's inner band is zipped below.)
        const outerMid = midRings(BO, ooPts, false);
        const chain = [BO, ...outerMid, OO];
        if (depth === "hollow") {
          if (straight) chain.push(OI);
          else chain.push(OI, ...midRings(BI, oiPts, true).reverse(), BI);
        }
        const quads0 = formQuads.length / 5;
        stitch(chain);
        if (straightLeans) {
          // (The inner band is zipped just below: its triangles start here.)
          straightChecks.push({
            fi, m, band: [faceIds.length, -1], quads: [quads0, formQuads.length / 5], outerQuads: (1 + outerMid.length) * m,
            whole: besideBlend,
          });
        }
      } else {
        for (let k = 0; k < m; k++) {
          const k2 = (k + 1) % m;
          pushQuad(triIdx, faceIds, BO[k], BO[k2], OO[k2], OO[k], fi);
          if (depth === "hollow") {
            if (!straight) pushQuad(triIdx, faceIds, BI[k2], BI[k], OI[k], OI[k2], fi);
            pushQuad(triIdx, faceIds, OO[k], OO[k2], OI[k2], OI[k], fi);
          }
        }
      }
      if (straight) zipInner(BI, OI);
      if (straightLeans) straightChecks[straightChecks.length - 1].band[1] = faceIds.length;
    }

    faceMetrics.push({
      faceIndex: fi,
      sides: ring.length,
      borderMinMm,
      borderMaxMm,
      filletUsedMm: radiusUsed,
      roundingUsedMm: rFace,
      openingMinDiameterMm: openingMinMm,
      axisTiltDeg,
      axisCentre,
      axisFlat,
    });
  }

  if (stage2) {
    for (const [a, b, c, d, fid] of stage2.quads) {
      pushQuad(triIdx, faceIds, a, b, c, d, fid);
      if (depth === "hollow" && !sharpInner) {
        pushQuad(triIdx, faceIds, d + baseI, c + baseI, b + baseI, a + baseI, fid);
      }
    }
    for (const [a, b, c, fid] of stage2.tris) {
      triIdx.push(a, b, c);
      faceIds.push(fid);
      if (depth === "hollow" && !sharpInner) {
        triIdx.push(c + baseI, b + baseI, a + baseI);
        faceIds.push(fid);
      }
    }
  }

  if (shaper) {
    for (let i = 0; i < verts.length; i++) {
      if (kinds[i] === undefined) throw new Error(`form: vertex ${i} was never classified`);
    }
    try {
      shaper.apply(verts, kinds, kindFace, kindWall, frames);
    } catch (err) {
      // A spiked or dimpled shape whose form does not hold: the fillet path
      // instead (at the Smooth asked for, where this one was held under it).
      // First, though, the form whose clusters of spikes do not blend, and
      // then the one without the blends of the valleys inside them.
      // A dimpled form's pieces reach further the larger its radius, and
      // one that stands proud at this radius may not at a smaller one: this
      // shell again, on the form at the largest share of the radius under
      // this one's that does not stand proud where this one did.
      // (`smoothShaper` has the shares. With none left, or where the form
      // stands proud there at any radius, the build ends on the fillet
      // path, above.)
      if (err?.formRefused && shaper.blendClusters) return buildShell(skeleton, { ...opts, blendClusters: false });
      if (err?.formRefused && shaper.valleyBlends) return buildShell(skeleton, { ...opts, valleyBlends: false });
      if (err?.formRefused && err.proudAt && shaper.dimpled) {
        return buildShell(skeleton, {
          ...opts, formShareUnder: shaper.share, formProudAt: [...(opts.formProudAt ?? []), err.proudAt],
        });
      }
      if (err?.formRefused) return filletInstead();
      throw err;
    }
    // A quad on a curved skin is not flat. Of its two diagonals, one folds
    // toward the centre (a dent in a convex form) and one away: take the
    // one that folds away. Flat quads and the rim keep the usual diagonal.
    const flatTol = 1e-9 * inradius.max;
    /** Where each quad's triangles start in `faceIds` (kept only for the Straight faces to look at). */
    const quadTris = straightChecks.length ? new Uint32Array(formQuads.length / 5 + 1) : null;
    for (let q = 0; q < formQuads.length; q += 5) {
      const a = formQuads[q], b = formQuads[q + 1], c = formQuads[q + 2], d = formQuads[q + 3];
      const fid = formQuads[q + 4];
      if (quadTris) quadTris[q / 5] = faceIds.length;
      // Rings that share a vertex on one ray leave a triangle; on both, nothing.
      if (a === d || b === c) {
        if (a !== d) {
          triIdx.push(a, b, d);
          faceIds.push(fid);
        } else if (b !== c) {
          triIdx.push(a, b, c);
          faceIds.push(fid);
        }
        continue;
      }
      let swap = false;
      if (kinds[a] !== 2 && kinds[a] === kinds[b] && kinds[a] === kinds[c] && kinds[a] === kinds[d]) {
        const A = verts[a], B = verts[b], C = verts[c], D = verts[d];
        const ux = B[0] - A[0], uy = B[1] - A[1], uz = B[2] - A[2];
        const vx = C[0] - A[0], vy = C[1] - A[1], vz = C[2] - A[2];
        const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        const nl = Math.hypot(nx, ny, nz);
        const sideD = (nx * (D[0] - A[0]) + ny * (D[1] - A[1]) + nz * (D[2] - A[2])) / (nl || 1);
        const sideO = -(nx * A[0] + ny * A[1] + nz * A[2]);
        if (shaper.spiked) {
          // A spiked or dimpled form also bends inward, in its valleys:
          // take the diagonal that stays closer to the form.
          swap = Math.abs(sideD) > flatTol && shaper.chordGap(verts, b, d) < shaper.chordGap(verts, a, c);
        } else {
          swap = Math.abs(sideD) > flatTol && sideD * sideO < 0;
        }
      }
      if (swap) triIdx.push(a, b, d, b, c, d);
      else triIdx.push(a, b, c, a, c, d);
      faceIds.push(fid, fid);
    }
    if (quadTris) {
      quadTris[formQuads.length / 5] = faceIds.length;
      // Straight faces whose leaning walls pass through a skin beside them
      // as the mesh has them: this shell again, with those walls turned.
      const again = straightCrossings(verts, triIdx, frames, straightChecks, quadTris, straightTurn);
      if (again) return buildShell(skeleton, { ...opts, straightTurn: again });
    }
  }

  // Through sides on a form are cut from the shell as it now stands. Where
  // the form cannot take them, Smooth is held at a setting whose form can
  // (`throughHold`): the shape stops changing there. Only where none can
  // does the fillet path build it, at the Smooth asked for.
  if (shaper && throughJobs.length) {
    const plans = throughPlan(shaper);
    memory.fits.set(soften, Boolean(plans));
    if (!plans) {
      const held = throughHold();
      if (!opts.formHold) memory.holds.set(soften, held);
      return throughHeld(held, opts.formHold?.asked ?? soften);
    }
    throughCut(plans);
  }

  // Stage-2 rounding orphans the raw corner verts (rings own the surface);
  // compact so the buffers only carry referenced vertices. The r=0 path
  // stays untouched for byte identity.
  let outVerts = verts;
  let outTris = triIdx;
  /**
   * Which vertices of `outVerts` lie on the inner surface. A form tags its
   * own (the rings its bend adds, a straight face's spokes) as it makes them.
   */
  const onInner = (v) => depth === "hollow" &&
    ((v >= baseI && v < baseI + nOuter) || innerExtra.has(v) || kinds[v] === 1);
  let innerOut = null;
  if (stage2) {
    const remap = new Map();
    outVerts = [];
    outTris = new Array(triIdx.length);
    const inner = [];
    for (let i = 0; i < triIdx.length; i++) {
      const v = triIdx[i];
      let m = remap.get(v);
      if (m === undefined) {
        m = outVerts.length;
        outVerts.push(verts[v]);
        inner.push(onInner(v) ? 1 : 0);
        remap.set(v, m);
      }
      outTris[i] = m;
    }
    innerOut = Uint8Array.from(inner);
  }

  let positions = new Float64Array(outVerts.length * 3);
  for (let i = 0; i < outVerts.length; i++) {
    positions[i * 3] = outVerts[i][0];
    positions[i * 3 + 1] = outVerts[i][1];
    positions[i * 3 + 2] = outVerts[i][2];
  }
  let indices = new Uint32Array(outTris);
  let triFaces = new Uint32Array(faceIds);
  let looseDropped = 0, looseVolume = 0;
  if (through) {
    ({ positions, indices, faceIds: triFaces, dropped: looseDropped, droppedVolume: looseVolume } =
      subtractAll({ positions, indices, faceIds: triFaces }, cutters, { keepLargest: breakOut }));
    // On a form the plan above looks at rims and rays, not at everything
    // two cutters can do to each other under the skin. So the cut shell is
    // counted: one body, with a hole per opening. Anything else (a border
    // cut loose, two holes joined inside the wall) and the form cannot
    // take these holes: the fillet path builds the shape. Where it cannot
    // either, the shape is refused as the fillet path refuses a hole that
    // would come out through a neighbour, with the same ways out. (Break
    // out cuts through neighbours on purpose.)
    if (shaper && throughJobs.length && !breakOut) {
      const { bodies, genus } = meshTopology(indices, positions.length / 3);
      if (bodies !== 1 || genus !== throughJobs.length - 1) {
        try {
          return buildShell(skeleton, {
            ...opts, soften: opts.formHold?.asked ?? soften, formHold: undefined, form: false, formFallback: "through",
          });
        } catch {
          const loose = bodies - 1;
          throw validationError(
            "solid",
            "openingAxis",
            (loose > 0
              ? `Through sides would cut ${loose} piece${loose === 1 ? "" : "s"} loose from this shape`
              : "Through holes would run into each other inside the wall") +
              " — turn on Break out (Advanced), or set Sides to Straight, a thinner Wall or a wider Border",
            { clampTo: "normal" },
          );
        }
      }
    }
  }
  // A feature finer than float32 holds (two strip ends microns apart, on
  // nearly one ray of an opening sampled along both) leaves an edge of no
  // length in the STL: it becomes one point. Only along a surface: an edge
  // through the wall with no length means a wall that is not there, and
  // that mesh is still refused. (Through's boolean makes its own mesh.)
  let surface = null;
  /** Under the field: which skin each point of the mesh is on (0 outer, 1 inner, 2 neither), and the wall between them as built. */
  let skinOf = null, wallBuilt = null;
  if (!through) {
    innerOut ??= Uint8Array.from(verts, (_, v) => (onInner(v) ? 1 : 0));
    const before = positions;
    let collapsed;
    ({ positions, indices, faceIds: triFaces, group: surface, collapsed } =
      collapseFloat32Edges(positions, indices, triFaces, innerOut));
    if (fieldEngine && shaper) {
      // Each point's kind (a point of a rim or its rounding is inside the
      // wall). A collapse keeps the point it keeps where it was: the kinds
      // follow the points by where they are.
      skinOf = Uint8Array.from(kinds);
      if (collapsed) {
        const at = new Map();
        for (let v = 0; v < kinds.length; v++) at.set(`${before[v * 3]},${before[v * 3 + 1]},${before[v * 3 + 2]}`, kinds[v]);
        skinOf = Uint8Array.from({ length: positions.length / 3 }, (_, v) => at.get(`${positions[v * 3]},${positions[v * 3 + 1]},${positions[v * 3 + 2]}`) ?? 2);
      }
      // The thinnest wall of the finished skins, from every point of each
      // to the other's triangles (the samples' is `field.sampleWall`):
      // looked for within twice the wall, then further until found.
      if (depth === "hollow") {
        for (let reach = 2 * wallMm; ; reach *= 2) {
          wallBuilt = leastWall(positions, indices, skinOf, reach);
          if (wallBuilt < reach || reach > 2 * shaper.outer.rMax) break;
        }
      }
    }
  }
  // Which surface each point is on, so placing the shape for its STL
  // (placeForStl) collapses the same way and keeps the surfaces apart.
  const mesh = { ...toMesh(positions, indices, triFaces), ...(surface ? { surface } : {}) };
  const inv = assertMeshInvariants(mesh);
  // A face that stays closed keeps its own entry, but its border and fillet
  // were not built: the ranges cover the faces that have an opening.
  const opened = faceMetrics.filter((f) => f.openingMinDiameterMm > 0);
  // Which of Rounding and Smooth set the radius of the strips along the
  // faces no repair fitted: on the whole shape, where none runs along them.
  const unfitRoundedBy = { rounding: false, smooth: false };
  if (stage2 && unfit.size > 0) {
    const along = (verts) => [...unfit].some((fi) => faces[fi].some((v) => verts.has(v)));
    const { rounding, smooth } = stage2.roundedBy;
    const there = along(rounding) || along(smooth);
    unfitRoundedBy.rounding = there ? along(rounding) : rounding.size > 0;
    unfitRoundedBy.smooth = there ? along(smooth) : smooth.size > 0;
  }

  const solid = {
    mesh,
    info: {
      inradiusMm: inradius,
      scale: s,
      faceMetrics,
      // Aggregates across every face — meaningful on irregular hulls, where a
      // single representative value would be a lie.
      borderMm: range(opened, (f) => [f.borderMinMm, f.borderMaxMm]),
      filletMm: range(opened, (f) => [f.filletUsedMm, f.filletUsedMm]),
      roundingMm: roundingActive && stage2
        ? {
            min: Math.min(
              stage2.radiusMin,
              ...faceMetrics.map((f) => f.roundingUsedMm || Infinity),
            ),
            max: Math.max(
              stage2.radiusMax,
              ...faceMetrics.map((f) => f.roundingUsedMm || 0),
            ),
          }
        : roundingActive && shaper
          // On a form the outer edges carry Rounding as part of its radius.
          ? {
              min: Math.min(
                shaper.roundingMm,
                ...faceMetrics.map((f) => f.roundingUsedMm || Infinity),
              ),
              max: Math.max(
                shaper.roundingMm,
                ...faceMetrics.map((f) => f.roundingUsedMm || 0),
              ),
            }
        : range(faceMetrics, (f) => [
            f.roundingUsedMm ?? 0,
            f.roundingUsedMm ?? 0,
          ]),
      openingMinDiameterMm: faceMetrics.length ? smallestOpening(faceMetrics) : null,
      // Normal openings whose wall tilts somewhere (beside a tight inner
      // edge) or that keep Centre because no straight hole fits their inner
      // face; the worst tilt; and the thickest wall at which every opening
      // goes straight. All null unless the axis is Normal.
      axisLeanFaces: normalAxis
        ? faceMetrics.filter((f) => f.axisCentre || f.axisTiltDeg > AXIS_TILT_REPORT_DEG).length
        : null,
      axisCentreFaces: normalAxis ? faceMetrics.filter((f) => f.axisCentre).length : null,
      // Of those, the ones on a form whose walls would lie too flat along
      // a skin, or leave the wall's thickness.
      axisFlatFaces: normalAxis ? faceMetrics.filter((f) => f.axisFlat).length : null,
      axisTiltMaxDeg: normalAxis
        ? faceMetrics.reduce((a, f) => Math.max(a, f.axisTiltDeg), 0)
        : null,
      normalStraightWallMm: normalAxis && Number.isFinite(straightWallMm) ? straightWallMm : null,
      // Through openings whose hole reaches past their own inner face.
      throughSpillFaces: through ? throughSpillFaces : null,
      // Through faces too small to open (kept closed).
      throughClosedFaces: through ? throughClosedFaces : null,
      throughClosedByRoundingFaces: through ? throughClosedByRounding : null,
      // Faces with no room for their opening (kept closed).
      closedFaces: openings && !through ? closedFaces : null,
      // Those of them closed by their rounded outline, not a narrow opening.
      closedByRoundingFaces: openings && !through ? closedByRounding : null,
      // Those of them closed for what only the build tells (an opening
      // under the floor at its inner end or on the form, a border the field
      // leaves too thin), by face index: the Fillet ceiling leaves them out.
      closedAtInnerEnd,
      // Faces a repair could not fit; they may pass through their neighbours.
      unfitFaces: unfit.size,
      // Those of them that failed on their outer outline, and which of
      // Rounding and Smooth set the strips along them.
      unfitOuterFaces: unfitOuter.size,
      unfitRoundedBy,
      // Break out: holes that cut through a neighbour's outside, and loose
      // pieces those cuts freed (dropped from the mesh).
      throughBreakOutFaces: through ? throughBreakOutFaces : null,
      looseDropped: through ? looseDropped : null,
      looseVolumeMm3: through ? looseVolume : null,
      // Even: the range the corner moves give, and under it what a
      // corner's inner rounding left of the wall when it was drawn in.
      wall: !(depth === "hollow")
        ? { min: null, max: null }
        : fieldEngine && shaper
          // As built (the samples' is `field.sampleWall`).
          ? { min: wallBuilt, max: Math.max(wallBuilt, shaper.wallMaxMm) }
        : even
          // Inside a form deeper than the wall, the inner skin is the form
          // moved in by exactly the wall. A spiked form's is no thinner,
          // and thicker in its valleys: the shaper measures how much.
          ? shaper?.inner
            ? { min: wallMm, max: Math.max(wallMm, shaper.wallMaxMm ?? wallMm) }
            : thinnedTo(scaleRange(offsetWallRange(skeleton, frames, dHat), wallMm), drawnInWallMm)
          : { min: inradius.min * (1 - s), max: inradius.max * (1 - s) },
      // Radius of the form Smooth moved the shell onto (null on the
      // fillet path and when Smooth is off).
      formRadiusMm: shaper ? shaper.radiusMm : null,
      // A shell moved onto a form: where the corners of the faces it was
      // laid out on landed on it, in their order (null off the form). The
      // print is measured and marked by these.
      formCorners: shaper ? cornersOnto(skeleton.positions, shaper) : null,
      // And each of their edges, as the curve it follows there.
      formEdges: shaper ? edgesOnto(skeleton, shaper) : null,
      // The share of the radius Smooth asked for that the form has: under
      // 0.99 where a dimpled form was held back (null off the form path).
      formShare: shaper ? shaper.share : null,
      // The Smooth (%) that gives the form's radius with the Rounding asked
      // for: what a held form is held at (null off the form path).
      formSmooth: shaper ? 100 * shaper.smoothFrac : null,
      // True where it was held back because the form at a larger share
      // stood proud of the solid (false: it cost too much there, or was
      // not held back at all).
      formHeldProud: shaper ? shaper.heldProud : null,
      // The Smooth the form was built at where its Through holes do not
      // fit the one asked for (null where Smooth is as asked).
      formHoldSmooth: shaper && opts.formHold ? soften : null,
      // Why a shape Smooth would have given a form has the fillet instead
      // ("through": its Through holes fit no form), or null.
      formFallback: opts.formFallback ?? null,
      // Under the field engine: its samples, refinement, scale and timings,
      // and the faces whose border was widened (or that were closed) to
      // keep it printable as the field puts it.
      field: fieldEngine && shaper
        ? {
            ...shaper.fieldInfo, widenedFaces, narrowClosedFaces,
            sampleWall: depth === "hollow" ? { min: shaper.wallMinMm, max: shaper.wallMaxMm } : null,
            skinOf,
          }
        : null,
      volume: inv.volume,
      triangleCount: inv.triangleCount,
      watertight: inv.ok,
    },
  };
  // Held under the Smooth asked for, and nothing in it came of that Smooth:
  // every Smooth held at this setting has this shell.
  if (shaper && opts.formHold) memory.held = { setting: soften, solid };
  return solid;
}

/** Each of `positions` (xyz triples) where it lands on the shaper's outer form, then scaled as the shell was. */
function cornersOnto(positions, shaper, scale = 1) {
  const out = new Float64Array(positions.length);
  for (let i = 0; i < positions.length; i += 3) {
    const q = shaper.outerPoint([positions[i], positions[i + 1], positions[i + 2]]);
    out[i] = q[0] * scale;
    out[i + 1] = q[1] * scale;
    out[i + 2] = q[2] * scale;
  }
  return out;
}

/** How far a drawn piece of an edge on a form may run off the curve it stands for (mm). */
const FORM_EDGE_TOL_MM = 0.05;
/** Pieces each edge starts as, and how many times one may be halved. */
const FORM_EDGE_START = 4;
const FORM_EDGE_HALVINGS = 4;

/**
 * Each edge of `skeleton` as the curve it follows on the shaper's outer
 * form, as points along it, each where it lands on the form (scaled as the
 * shell was). A straight line between the corners would run inside a
 * curved form, by 5 mm on a 100 mm cube at Smooth 100. Each edge starts in
 * FORM_EDGE_START pieces, and a piece whose middle lands further than
 * FORM_EDGE_TOL_MM off it is halved, up to FORM_EDGE_HALVINGS times.
 * @returns {{ offsets: Uint32Array, points: Float64Array }}  edge e's points are offsets[e] … offsets[e+1] − 1
 */
function edgesOnto(skeleton, shaper, scale = 1) {
  const P = skeleton.positions;
  const edges = skeleton.edges ?? edgeList(skeleton.faces);
  const out = [];
  const offsets = new Uint32Array(edges.length + 1);
  let a = 0, b = 0;
  /** The point at `t` along the current edge, on the form (exactly its corners at 0 and 1). */
  const land = (t) => {
    const q = shaper.outerPoint([0, 1, 2].map((c) => (1 - t) * P[a * 3 + c] + t * P[b * 3 + c]));
    return [q[0] * scale, q[1] * scale, q[2] * scale];
  };
  /** The points strictly between t0 and t1 that keep each piece within the tolerance. */
  const between = (t0, p0, t1, p1, halvings) => {
    if (halvings >= FORM_EDGE_HALVINGS) return;
    const tm = (t0 + t1) / 2;
    const pm = land(tm);
    const off = Math.hypot(pm[0] - (p0[0] + p1[0]) / 2, pm[1] - (p0[1] + p1[1]) / 2, pm[2] - (p0[2] + p1[2]) / 2);
    if (off <= FORM_EDGE_TOL_MM) return;
    between(t0, p0, tm, pm, halvings + 1);
    out.push(...pm);
    between(tm, pm, t1, p1, halvings + 1);
  };
  for (let e = 0; e < edges.length; e++) {
    [a, b] = edges[e];
    offsets[e] = out.length / 3;
    let p0 = land(0);
    out.push(...p0);
    for (let k = 1; k <= FORM_EDGE_START; k++) {
      const p1 = land(k / FORM_EDGE_START);
      between((k - 1) / FORM_EDGE_START, p0, k / FORM_EDGE_START, p1, 0);
      out.push(...p1);
      p0 = p1;
    }
  }
  offsets[edges.length] = out.length / 3;
  return { offsets, points: Float64Array.from(out) };
}

/**
 * Straight faces on a form whose wall or rim passes through one of the two
 * skins beside it, or through itself, as the mesh has them, and what each
 * is to do about it when the shell is built again.
 *
 * A face's wall and rim are scanned against each other and against the
 * triangles of its two bands that reach into the box round them, seen in
 * the face's own frame: the rest of a band lies outside the opening, where
 * no wall is. The bands are not scanned against each other, which would
 * take every triangle of both: where one came through the other, the cause
 * lay in how the inner band is cut (`zipInner`). But for a face marked
 * `whole`, which is scanned whole.
 * @param {number[][]} verts  as they stand on the form
 * @param {number[]} triIdx
 * @param {{ u: number[], w: number[], normal: number[] }[]} frames
 * @param {{ fi: number, m: number, band: [number, number], quads: [number, number], outerQuads: number, whole: boolean }[]} checks
 * @param {Uint32Array} quadTris  where each quad's triangles start
 * @param {Map<number, Set<number>|true>|null} before  what an earlier build found
 * @returns {Map<number, Set<number>|true>|null} per face, the rim points
 *   whose walls crossed (they turn all the way to the centre), or true: the
 *   face keeps Tapered sides (it crossed with those walls turned, or its
 *   skins cross and no wall does). With what `before` held. Null: none
 *   crosses.
 */
function straightCrossings(verts, triIdx, frames, checks, quadTris, before) {
  let again = null;
  /** Each vertex's place in the face being scanned (−1: not in it). */
  const slot = new Int32Array(verts.length).fill(-1);
  for (const { fi, m, band, quads, outerQuads, whole } of checks) {
    const { u, w, normal: n } = frames[fi];
    const used = [];
    const pos = [];
    const at = (v) => {
      let i = slot[v];
      if (i < 0) {
        i = slot[v] = used.length;
        used.push(v);
        const p = verts[v];
        pos.push(
          p[0] * u[0] + p[1] * u[1] + p[2] * u[2],
          p[0] * w[0] + p[1] * w[1] + p[2] * w[2],
          p[0] * n[0] + p[1] * n[1] + p[2] * n[2],
        );
      }
      return i;
    };
    const idx = [];
    /** Per triangle of the rim and the wall: the rim point its quad starts at. */
    const rim = [];
    // The rim and the wall, and the box round them.
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let q = quads[0] + outerQuads; q < quads[1]; q++) {
      for (let t = quadTris[q]; t < quadTris[q + 1]; t++) {
        for (let c = 0; c < 3; c++) {
          const i = at(triIdx[t * 3 + c]);
          idx.push(i);
          for (let x = 0; x < 3; x++) {
            const value = pos[i * 3 + x];
            if (value < lo[x]) lo[x] = value;
            if (value > hi[x]) hi[x] = value;
          }
        }
        // (The quad between rim points k and k + 1.)
        rim.push((q - quads[0]) % m);
      }
    }
    // After them, the triangles of the two bands that reach into that box.
    const take = (t0, t1) => {
      for (let t = t0; t < t1; t++) {
        const a = at(triIdx[t * 3]) * 3, b = at(triIdx[t * 3 + 1]) * 3, c = at(triIdx[t * 3 + 2]) * 3;
        let apart = false;
        for (let x = 0; x < 3 && !apart && !whole; x++) {
          apart = Math.min(pos[a + x], pos[b + x], pos[c + x]) > hi[x] ||
            Math.max(pos[a + x], pos[b + x], pos[c + x]) < lo[x];
        }
        if (!apart) idx.push(a / 3, b / 3, c / 3);
      }
    };
    take(quadTris[quads[0]], quadTris[quads[0] + outerQuads]);
    take(band[0], band[1]);
    const hits = selfIntersections({ positions: pos, indices: idx }, Infinity, whole ? Infinity : rim.length);
    for (const v of used) slot[v] = -1;
    if (!hits.length) continue;
    again ??= new Map(before ?? []);
    /** @type {Set<number>|true} */
    let turn = true;
    if (!before?.has(fi)) {
      turn = new Set();
      for (const pair of hits) {
        for (const t of pair) {
          if (t < rim.length) turn.add(rim[t]).add((rim[t] + 1) % m);
        }
      }
      // (Two skins through each other, and no wall to turn.)
      if (turn.size === 0) turn = true;
    }
    again.set(fi, turn);
  }
  return again;
}

/** {min,max} over per-face values, or nulls when there are no openings. */
function range(items, pick) {
  if (!items.length) return { min: null, max: null };
  let min = Infinity, max = -Infinity;
  for (const it of items) {
    const [lo, hi] = pick(it);
    if (lo < min) min = lo;
    if (hi > max) max = hi;
  }
  return { min, max };
}

/** The smallest opening among the faces that have one; 0 if none has. */
function smallestOpening(faceMetrics) {
  let least = Infinity;
  for (const f of faceMetrics) {
    if (f.openingMinDiameterMm > 0 && f.openingMinDiameterMm < least) least = f.openingMinDiameterMm;
  }
  return least === Infinity ? 0 : least;
}

function scaleRange({ min, max }, k) {
  return { min: min * k, max: max * k };
}

/** A wall range whose thinnest is no thicker than `wallMm` (Infinity: as it is). */
function thinnedTo({ min, max }, wallMm) {
  return { min: Math.min(min, wallMm), max };
}

/**
 * Where a flat ring of [x, y] points in its face frame can be fanned from:
 * the face's centroid (the frame origin) if every ring edge, seen from it,
 * runs the way the ring does; else the ring's own mean point, by the same
 * test; else null. Being inside the ring is not enough: a point inside can
 * still sit behind a dent. Exported for tests.
 * @param {number[][]} B
 * @param {number} [turn]  which way the ring should wind (see `bandFaults`)
 * @returns {number[]|null}
 */
export function fanPoint(B, turn = 0) {
  if (fansFrom(B, FRAME_ORIGIN, turn)) return FRAME_ORIGIN;
  let mx = 0, my = 0;
  for (let k = 0; k < B.length; k++) { mx += B[k][0]; my += B[k][1]; }
  const mean = [mx / B.length, my / B.length];
  return fansFrom(B, mean, turn) ? mean : null;
}
const FRAME_ORIGIN = Object.freeze([0, 0]);

/**
 * A fan point is not taken closer than this to the line of an edge of its
 * ring (mm). The mesh is stored in single precision, a few millionths of a
 * millimetre at this size, and a fan triangle no higher than that above
 * its edge comes out tilted or turned over.
 */
const FAN_ROOM = 1e-3;

/**
 * The middle of the part of a flat ring's inside that sees the whole ring
 * (its kernel: what is left of the ring's box once every edge has cut away
 * the side it faces away from), or null where no point does, where that
 * middle has less than `FAN_ROOM` to an edge, or where the fan from it
 * fails `fanPoint`'s test all the same. A ring can have such a part with
 * neither its centroid nor its mean point in it: an L, whose arms both see
 * only the corner. Exported for tests.
 * @param {number[][]} B  [x, y] points in mm
 * @param {number} [turn]  which way the ring should wind (see `bandFaults`)
 * @returns {number[]|null}
 */
export function kernelPoint(B, turn = 0) {
  const area2 = ringArea2(B);
  if (area2 === 0 || (turn !== 0 && !(area2 * turn > 0))) return null;
  const sign = area2 > 0 ? 1 : -1;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of B) {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  let part = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  for (let k = 0, m = B.length; k < m && part.length >= 3; k++) {
    const a = B[k], b = B[(k + 1) % m];
    const ex = b[0] - a[0], ey = b[1] - a[1];
    if (ex === 0 && ey === 0) continue;
    // Over 0 on the side the edge faces towards the ring's inside.
    const side = (p) => sign * (ex * (p[1] - a[1]) - ey * (p[0] - a[0]));
    const kept = [];
    for (let i = 0; i < part.length; i++) {
      const p = part[i], q = part[(i + 1) % part.length];
      const sp = side(p), sq = side(q);
      if (sp >= 0) kept.push(p);
      if ((sp > 0 && sq < 0) || (sp < 0 && sq > 0)) {
        const t = sp / (sp - sq);
        kept.push([p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])]);
      }
    }
    part = kept;
  }
  if (part.length < 3) return null;
  let partArea2 = 0, mx = 0, my = 0;
  for (let i = 0; i < part.length; i++) {
    const p = part[i], q = part[(i + 1) % part.length];
    const cross = p[0] * q[1] - q[0] * p[1];
    partArea2 += cross;
    mx += (p[0] + q[0]) * cross;
    my += (p[1] + q[1]) * cross;
  }
  if (!(partArea2 > 0)) return null;
  const middle = [mx / (3 * partArea2), my / (3 * partArea2)];
  for (let k = 0, m = B.length; k < m; k++) {
    const a = B[k], b = B[(k + 1) % m];
    const ex = b[0] - a[0], ey = b[1] - a[1];
    const height = sign * (ex * (middle[1] - a[1]) - ey * (middle[0] - a[0]));
    if (height < FAN_ROOM * Math.hypot(ex, ey)) return null;
  }
  return fansFrom(B, middle, turn) ? middle : null;
}

/**
 * The depth of a flat ring's surface at a point [x, y] that sees the whole
 * ring: the depths of the ring's points (their third coordinate), by mean
 * value weights, which are all positive from such a point. For a ring in
 * one plane that is the plane's depth there, however it is tilted; close
 * to the ring it is the ring's own.
 * @param {number[][]} B  [x, y, depth] points
 * @param {number[]} at
 * @returns {number}
 */
function depthAt(B, [x, y]) {
  const m = B.length;
  const xy = new Float64Array(m * 2);
  for (let k = 0; k < m; k++) {
    xy[k * 2] = B[k][0];
    xy[k * 2 + 1] = B[k][1];
  }
  const w = meanValueWeights(xy, x, y);
  let z = 0;
  for (let k = 0; k < m; k++) z += w[k] * B[k][2];
  return z;
}

/**
 * Twice the area of a triangle as the mesh stores it, in single precision:
 * what `assertMeshInvariants` measures.
 */
function storedArea2(a, b, c) {
  const f = Math.fround;
  const ax = f(a[0]), ay = f(a[1]), az = f(a[2]);
  const e1x = f(b[0]) - ax, e1y = f(b[1]) - ay, e1z = f(b[2]) - az;
  const e2x = f(c[0]) - ax, e2y = f(c[1]) - ay, e2z = f(c[2]) - az;
  return Math.hypot(e1y * e2z - e1z * e2y, e1z * e2x - e1x * e2z, e1x * e2y - e1y * e2x);
}

/** Whether every edge of ring B, seen from point c, runs the way B does. */
function fansFrom(B, c, turn = 0) {
  return bandFaults(B, c, true, turn).length === 0;
}

/**
 * How near the rim of an opening comes to the centroid it is laid out
 * around, as that rim is emitted: straight segments between its samples
 * (radius `rad[k]` along angle `ang[k]`). The nearest sample alone is not
 * it. On a sliver the samples can all lie far out along the face while
 * the segment between two of them passes close by the centroid.
 * Exported for tests.
 * @param {Float64Array|number[]} rad
 * @param {Float64Array|number[]} ang
 * @returns {number}
 */
export function rimClearance(rad, ang) {
  const m = rad.length;
  let least = Infinity;
  let ax = rad[m - 1] * Math.cos(ang[m - 1]), ay = rad[m - 1] * Math.sin(ang[m - 1]);
  for (let k = 0; k < m; k++) {
    const bx = rad[k] * Math.cos(ang[k]), by = rad[k] * Math.sin(ang[k]);
    const ex = bx - ax, ey = by - ay;
    const len2 = ex * ex + ey * ey;
    const t = len2 > 0 ? Math.max(0, Math.min(1, -(ax * ex + ay * ey) / len2)) : 0;
    least = Math.min(least, Math.hypot(ax + t * ex, ay + t * ey));
    ax = bx;
    ay = by;
  }
  return least;
}

/**
 * How wide a ring of points in space is across its own centroid: twice the
 * least distance from there to the ring as it is emitted, straight
 * segments between its points. The centroid is that of the fan from the
 * ring's mean point, each triangle weighed by its area whichever way it
 * winds. 0 for a ring with no area. Exported for tests.
 * @param {number[][]} P
 * @returns {number}
 */
export function ringWidth(P) {
  const n = P.length;
  const mean = [0, 0, 0];
  for (const p of P) for (let a = 0; a < 3; a++) mean[a] += p[a] / n;
  let area2 = 0;
  const c = [0, 0, 0];
  for (let k = 0; k < n; k++) {
    const p = P[k], q = P[(k + 1) % n];
    const ux = p[0] - mean[0], uy = p[1] - mean[1], uz = p[2] - mean[2];
    const vx = q[0] - mean[0], vy = q[1] - mean[1], vz = q[2] - mean[2];
    const w = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
    area2 += w;
    for (let a = 0; a < 3; a++) c[a] += (w * (mean[a] + p[a] + q[a])) / 3;
  }
  if (!(area2 > 0)) return 0;
  for (let a = 0; a < 3; a++) c[a] /= area2;
  let least = Infinity;
  for (let k = 0; k < n; k++) {
    const p = P[k], q = P[(k + 1) % n];
    const ex = q[0] - p[0], ey = q[1] - p[1], ez = q[2] - p[2];
    const rx = c[0] - p[0], ry = c[1] - p[1], rz = c[2] - p[2];
    const len2 = ex * ex + ey * ey + ez * ez;
    const t = len2 > 0 ? Math.max(0, Math.min(1, (rx * ex + ry * ey + rz * ez) / len2)) : 0;
    least = Math.min(least, Math.hypot(rx - t * ex, ry - t * ey, rz - t * ez));
  }
  return 2 * least;
}

/** Twice the signed area of a flat ring of [x, y] points. */
function ringArea2(B) {
  let area2 = 0;
  for (let k = 0, m = B.length; k < m; k++) {
    const k2 = (k + 1) % m;
    area2 += B[k][0] * B[k2][1] - B[k2][0] * B[k][1];
  }
  return area2;
}

/**
 * Where the band between a face ring B and an opening ring F inside it
 * (flat [x, y] points, paired index for index) loses its winding: the
 * quads k → k + 1 with a triangle, split as the band is emitted, that does
 * not turn the way the ring does. With `fan`, F is one point and only the
 * triangle from it to the ring edge counts. `turn` says which way the ring
 * should wind (the sign of its area; 0 takes it from B itself): an inner
 * ring is held to its outer ring's winding, and one that has turned over
 * is a fault all the way round. Exported for tests.
 * @param {number[][]} B
 * @param {number[][]|number[]} F
 * @param {boolean} [fan]
 * @param {number} [turn]
 * @returns {number[]}
 */
export function bandFaults(B, F, fan = false, turn = 0) {
  const m = B.length;
  const area2 = ringArea2(B);
  if (turn !== 0 && !(area2 * turn > 0)) return B.map((_, k) => k);
  const want = area2 > 0 ? -1 : 1;
  const tol = 1e-12 * Math.abs(area2);
  const turns = (p, q, r) =>
    want * ((q[0] - p[0]) * (r[1] - p[1]) - (r[0] - p[0]) * (q[1] - p[1])) > tol;
  const faults = [];
  for (let k = 0; k < m; k++) {
    const k2 = (k + 1) % m;
    const f = fan ? F : F[k];
    if ((fan || turns(f, F[k2], B[k2])) && turns(f, B[k2], B[k])) continue;
    faults.push(k);
  }
  return faults;
}

/**
 * How to split each quad k → k + 1 of the band from a face ring B to a ring
 * F inside it (flat [x, y] points, paired index for index) so that both its
 * triangles turn the way the ring does. The band is emitted as
 * (B[k], B[k+1], F[k+1]) and (B[k], F[k+1], F[k]); where one of those turns
 * over, the quad takes its other diagonal, (B[k+1], F[k+1], F[k]) and
 * (B[k+1], F[k], B[k]). Both rings lie in the face plane, so this changes
 * how the band is cut, not its shape. One exception: where Smooth leaves a
 * subdivided face a little out of flat, the boundary ring (the rounding
 * strips' inner edge) is off the plane the lip is built in by as much, and
 * the two cuts differ by no more than that (4.4 µm at most in a sweep of
 * 1,200 Subdivide and Smooth states with Straight sides; most under 1 µm).
 * The test here is in the face plane either way. `turn` is the ring's
 * winding (the sign of its area). Unlike `bandFaults`, which tests the band split on the
 * other diagonal first, this is for the band from the outer boundary to the
 * rim lip. Exported for tests.
 * @param {number[][]} B
 * @param {number[][]} F
 * @param {number} turn
 * @returns {boolean[] | null} per quad, whether it takes the other
 *   diagonal; null when some quad turns over on either
 */
export function bandSplits(B, F, turn) {
  const m = B.length;
  const tol = 1e-12 * Math.abs(ringArea2(B));
  const turns = (p, q, r) =>
    turn * ((q[0] - p[0]) * (r[1] - p[1]) - (r[0] - p[0]) * (q[1] - p[1])) > tol;
  const flips = new Array(m).fill(false);
  for (let k = 0; k < m; k++) {
    const k2 = (k + 1) % m;
    if (turns(B[k], B[k2], F[k2]) && turns(B[k], F[k2], F[k])) continue;
    if (!(turns(B[k2], F[k2], F[k]) && turns(B[k2], F[k], B[k]))) return null;
    flips[k] = true;
  }
  return flips;
}

function pushQuad(triIdx, faceIds, p0, p1, p2, p3, fi) {
  triIdx.push(...quadToTris(p0, p1, p2, p3));
  faceIds.push(fi, fi);
}
