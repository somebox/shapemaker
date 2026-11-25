#!/usr/bin/env bash
# Acceptance: headless STL export → prototype/meshcheck.py.
#
# Matrix: 15 bases × 4 entries (3 shell combos + stress) = 60, plus
# Draft/Fine on the default solid (2) + jittered random (1) + 3 random
# seeds × Draft/Fine (6) + M5 irregular extremes (8) = 77, plus rounding,
# truncate, split halves, subdiv+rounding, spike, the dual / ellipse
# ring-ball cases, normal-axis and through openings, Smooth as a form, and Scaled
# walls (every other case builds Even walls, the default). Count is EXPECTED below.
#
# Requires: node, and .venv with prototype/requirements.txt installed.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

PY="${ROOT}/.venv/bin/python"
if [[ ! -x "$PY" ]]; then
  echo "error: .venv missing — run: uv venv .venv && uv pip install --python .venv/bin/python -r prototype/requirements.txt" >&2
  exit 1
fi

OUT="${ROOT}/test/out/acceptance"
rm -rf "$OUT"
mkdir -p "$OUT"
EXPORT=(node scripts/export-stl.mjs)
EXPECTED=153

while IFS=$'\t' read -ra parts; do
  [[ ${#parts[@]} -gt 0 ]] || continue
  name="${parts[0]}"
  flags=("${parts[@]:1}")
  echo "== $name =="
  "${EXPORT[@]}" "$OUT/$name" "${flags[@]}"
done < <(node --input-type=module - <<'JS'
import { compile } from "./src/compile.js";
import { clearPipelineCache } from "./src/pipeline.js";
import { BASE_IDS, BASES } from "./src/bases.js";
import { loadCsg } from "./src/solid/csg.js";

await loadCsg();

const combos = [
  { tag: "solid_closed", depth: "solid", openings: false },
  { tag: "hollow_closed", depth: "hollow", openings: false },
  { tag: "hollow_open", depth: "hollow", openings: true },
];

/** The one border-fit formula: 85% of the probed ceiling, floor 0.8 mm. */
function fitBorder(borderMmMax) {
  return Math.max(0.8, Math.floor(borderMmMax * 0.85 * 10) / 10);
}

/** Probe hollow_open limits and return a fitted border. */
function probedBorder(opts) {
  clearPipelineCache();
  const probe = compile({
    depth: "hollow",
    openings: true,
    borderMm: 0.8,
    filletMm: 2,
    ...opts,
  });
  if (!probe.validation.ok) {
    console.error("probe failed", opts, probe.validation.errors);
    process.exit(1);
  }
  return fitBorder(probe.metrics.limits.borderMmMax);
}

/** Canonical state keys forward generically — kebab-cased to CLI flags. */
const kebab = (k) => k.replace(/([A-Z])/g, "-$1").toLowerCase();

function emitHollowOpen(name, opts) {
  const flags = Object.entries({ depth: "hollow", openings: true, ...opts })
    .map(([k, v]) => `--${kebab(k)}=${v}`);
  // An explicit relative border is kept; otherwise fit a mm border.
  const extra = opts.borderFraction != null ? [] : [`--border=${probedBorder(opts)}`];
  if (opts.filletMm == null) extra.push("--fillet=2");
  console.log([name, ...flags, ...extra].join("\t"));
}

for (const base of BASE_IDS) {
  // Parametric bases can have faces where the default 3.2 mm border does
  // not fit — probe limits first and fit every open combo.
  const parametric = Boolean(BASES[base].parametric);
  clearPipelineCache();
  const probe = compile({
    base,
    depth: "hollow",
    openings: true,
    ...(parametric ? { borderMm: 0.8, filletMm: 2 } : {}),
  });
  if (!probe.validation.ok) {
    console.error("probe failed", base, probe.validation.errors);
    process.exit(1);
  }
  const fitted = parametric ? fitBorder(probe.metrics.limits.borderMmMax) : null;

  for (const c of combos) {
    const name = `${base}__${c.tag}.stl`;
    const flags = [`--base=${base}`, `--depth=${c.depth}`, `--openings=${c.openings}`];
    if (c.openings && fitted != null) flags.push(`--border=${fitted}`, "--fillet=2");
    console.log([name, ...flags].join("\t"));
  }

  const stressBorder =
    Math.floor(probe.metrics.limits.borderMmMax * 0.92 * 10) / 10;
  console.log(
    [
      `${base}__stress_open.stl`,
      `--base=${base}`,
      `--depth=hollow`,
      `--openings=true`,
      `--border=${stressBorder}`,
      ...(parametric ? ["--fillet=2"] : []),
    ].join("\t"),
  );
}

// Quality levels (M4): Draft and Fine on the default solid. Normal is every
// other case in this matrix, so it needs no extra entry.
for (const [tag, edgeDiv] of [["draft", 4], ["fine", 20]]) {
  console.log(
    [
      `icosidodeca__quality_${tag}.stl`,
      "--base=icosidodeca",
      "--depth=hollow",
      "--openings=true",
      `--edge-div=${edgeDiv}`,
    ].join("\t"),
  );
}

// Jitter applies to any base (plane-perturb on regulars, point jitter on
// parametric). Keep one seeded random case as a stability anchor.
console.log(
  [
    "random_s1337_j10__hollow_open.stl",
    "--base=random",
    "--jitter=10",
    "--seed=1337",
    "--depth=hollow",
    "--openings=true",
    "--border=0.8",
    "--fillet=1.5",
  ].join("\t"),
);

// Random hulls: three fixed seeds, hollow-open, Draft + Fine each.
for (const seed of [1, 1337, 90210]) {
  const border = probedBorder({ base: "random", seed });
  for (const [tag, edgeDiv] of [["draft", 4], ["fine", 20]]) {
    console.log(
      [
        `random_s${seed}__${tag}.stl`,
        "--base=random",
        `--seed=${seed}`,
        "--depth=hollow",
        "--openings=true",
        `--border=${border}`,
        "--fillet=2",
        `--edge-div=${edgeDiv}`,
      ].join("\t"),
    );
  }
}

// M5 irregular extremes — all hollow_open with probed border.
emitHollowOpen("cube_s1337_j10__hollow_open.stl", {
  base: "cube", seed: 1337, jitter: 10,
});
emitHollowOpen("icosidodeca_s1337_j10__hollow_open.stl", {
  base: "icosidodeca", seed: 1337, jitter: 10,
});
emitHollowOpen("sphere_s1337_j10__hollow_open.stl", {
  base: "sphere", seed: 1337, jitter: 10,
});
emitHollowOpen("random_s1337_j10_radial__hollow_open.stl", {
  base: "random", seed: 1337, jitter: 10, jitterMode: "radial",
});
emitHollowOpen("random_s1337_j10_both__hollow_open.stl", {
  base: "random", seed: 1337, jitter: 10, jitterMode: "both",
});
emitHollowOpen("cube_subdiv1__hollow_open.stl", {
  base: "cube", subdiv: 1, soften: 0,
});
emitHollowOpen("cube_subdiv2_soften100__hollow_open.stl", {
  base: "cube", subdiv: 2, soften: 100,
});
emitHollowOpen("cube_s1337_j10_subdiv1__hollow_open.stl", {
  base: "cube", seed: 1337, jitter: 10, subdiv: 1, soften: 0,
});

// Rounding: rims (Stage 1) + dihedral edges/corners (Stage 2).
console.log(
  [
    "cube_rounding2__solid_closed.stl",
    "--base=cube",
    "--depth=solid",
    "--openings=false",
    "--rounding-mm=2",
  ].join("\t"),
);
emitHollowOpen("icosidodeca_rounding06__hollow_open.stl", {
  base: "icosidodeca", roundingMm: 0.6,
});
emitHollowOpen("sphere_rounding04__hollow_open.stl", {
  base: "sphere", roundingMm: 0.4, points: 24, borderMm: 1, filletMm: 1.5,
});
emitHollowOpen("icosahedron_subdiv1_rounding05__hollow_open.stl", {
  base: "icosahedron", subdiv: 1, roundingMm: 0.5,
});

// Truncation — the soccer ball (icosahedron at 33%).
emitHollowOpen("icosahedron_t33__hollow_open.stl", {
  base: "icosahedron", truncate: 33,
});

// Spike — origin-star-convex pyramids (named stellations + composition).
emitHollowOpen("octahedron_spike_stella__hollow_open.stl", {
  base: "octahedron", spike: Math.sqrt(3), filletMm: 1.5,
});
emitHollowOpen("octahedron_spike_stella_rounding15__hollow_open.stl", {
  base: "octahedron", spike: Math.sqrt(3), roundingMm: 1.5, filletMm: 1.5,
});
emitHollowOpen("dodecahedron_spike_ssd__hollow_open.stl", {
  base: "dodecahedron", spike: 1.776901418668612, filletMm: 1.5,
});
emitHollowOpen("icosahedron_spike_sti__hollow_open.stl", {
  base: "icosahedron", spike: 1.0661408512011672, filletMm: 1.5,
});
emitHollowOpen("icosahedron_spike_gsd__hollow_open.stl", {
  base: "icosahedron", spike: 2.383963416875298, filletMm: 1.5,
});
emitHollowOpen("icosahedron_spike_gd__hollow_open.stl", {
  base: "icosahedron", spike: 0.5627774222552397, filletMm: 1.5,
});
emitHollowOpen("icosahedron_t33_spike__hollow_open.stl", {
  base: "icosahedron", truncate: 33, spike: 1.4, filletMm: 1.5,
});
emitHollowOpen("octahedron_spike_subdiv1__hollow_open.stl", {
  base: "octahedron", spike: Math.sqrt(3), subdiv: 1, filletMm: 1.5,
});
emitHollowOpen("octahedron_spike_stella_soften80__hollow_open.stl", {
  base: "octahedron", spike: Math.sqrt(3), soften: 80, filletMm: 1,
});
emitHollowOpen("cube_soften50_rounding15__hollow_open.stl", {
  base: "cube", soften: 50, roundingMm: 1.5, filletMm: 1,
});
emitHollowOpen("sphere_spike__hollow_open.stl", {
  base: "sphere", spike: 1.4, filletMm: 1.5,
});

// Smooth as a form (convex shapes): a corner of four faces at full Smooth
// on a thick Even wall, Scaled walls with Rounding, and an irregular hull.
emitHollowOpen("cuboctahedron_soften100_wall63__hollow_open.stl", {
  base: "cuboctahedron", soften: 100, wallMm: 6.3, borderFraction: 0.36, filletMm: 4.5,
});
emitHollowOpen("icosidodeca_soften60_scaled_rounding1__hollow_open.stl", {
  base: "icosidodeca", soften: 60, wallMode: "scaled", roundingMm: 1, borderFraction: 0.36,
});
emitHollowOpen("random_soften40__hollow_open.stl", {
  base: "random", soften: 40,
});

// Smooth as a form (spiked shapes): long thin spikes on Even walls, low
// Smooth under the wall's own radius, Scaled walls with Rounding, and
// spikes on an irregular hull.
emitHollowOpen("icosahedron_spike2_soften40__hollow_open.stl", {
  base: "icosahedron", spike: 2, soften: 40,
});
emitHollowOpen("octahedron_spike_stella_soften5__hollow_open.stl", {
  base: "octahedron", spike: Math.sqrt(3), soften: 5, filletMm: 1,
});
emitHollowOpen("dodecahedron_spike22_soften35_scaled_rounding1__hollow_open.stl", {
  base: "dodecahedron", spike: 2.2, soften: 35, wallMode: "scaled", roundingMm: 1,
});
emitHollowOpen("random_spike15_soften30__hollow_open.stl", {
  base: "random", spike: 1.5, soften: 30,
});

// Smooth as a form (dimpled shapes): Even walls, low Smooth under the
// wall's own radius, Scaled walls with Rounding, and peaks no one ball fits.
emitHollowOpen("icosahedron_dimple05_soften40__hollow_open.stl", {
  base: "icosahedron", spike: 0.5, soften: 40,
});
emitHollowOpen("cube_dimple03_soften5__hollow_open.stl", {
  base: "cube", spike: 0.3, soften: 5, filletMm: 1,
});
emitHollowOpen("dodecahedron_dimple04_soften60_scaled_rounding1__hollow_open.stl", {
  base: "dodecahedron", spike: 0.4, soften: 60, wallMode: "scaled", roundingMm: 1,
});
emitHollowOpen("icosidodeca_dimple05_soften30__hollow_open.stl", {
  base: "icosidodeca", spike: 0.5, soften: 30,
});

// Smooth as a form with Straight sides: an inner skin that stays plain
// (form no deeper than the wall), Scaled walls with Rounding, a star whose
// walls lean beside tight edges, and an irregular hull.
emitHollowOpen("cuboctahedron_axisnormal_soften3__hollow_open.stl", {
  base: "cuboctahedron", openingAxis: "normal", soften: 3,
});
emitHollowOpen("dodecahedron_axisnormal_soften60_scaled_rounding1__hollow_open.stl", {
  base: "dodecahedron", openingAxis: "normal", soften: 60, wallMode: "scaled", roundingMm: 1,
});
emitHollowOpen("octahedron_spike_stella_axisnormal_soften40__hollow_open.stl", {
  base: "octahedron", spike: Math.sqrt(3), openingAxis: "normal", soften: 40, filletMm: 1,
});
emitHollowOpen("random_axisnormal_soften40__hollow_open.stl", {
  base: "random", openingAxis: "normal", soften: 40,
});
// ... and a dimpled shape where single walls turn toward the centre
// (they would lie along the smoothed surface) and the rest stay straight.
emitHollowOpen("cuboctahedron_dimple04_axisnormal_soften60__hollow_open.stl", {
  base: "cuboctahedron", spike: 0.4, openingAxis: "normal", soften: 60,
});
// A leaning wall that passed through the band's facets once the shape stood
// on the form: the face is built again with that wall turned.
emitHollowOpen("cuboctahedron_spike2_axisnormal_soften70_scaled_wall08__hollow_open.stl", {
  base: "cuboctahedron", spike: 2, openingAxis: "normal", soften: 70, wallMode: "scaled", wallMm: 0.8,
  borderFraction: 0.2, filletMm: 1.5,
});
// A distorted solid whose low spikes meet over ridges here and in valleys
// there: the spikes joined by ridges blend with the rest as one part, and
// the valleys between two of them have blends of their own.
emitHollowOpen("icosahedron_spike11_j15both_s3_soften40__hollow_open.stl", {
  base: "icosahedron", spike: 1.1, jitter: 15, jitterMode: "both", seed: 3, soften: 40, borderFraction: 0.36,
});
// Thin triangle spikes between octagon spikes that meet over ridges: at this
// radius the triangles are rounded away, and the octagons' faces carry on
// over them as one surface.
emitHollowOpen("cube_trunc20_spike13_soften40__hollow_open.stl", {
  base: "cube", truncate: 20, spike: 1.3, soften: 40,
});

// Dual + ellipse openings — the ring-ball family.
emitHollowOpen("icosidodeca_dual__hollow_open.stl", {
  base: "icosidodeca", dual: true,
});
emitHollowOpen("sphere_dual_ellipse__hollow_open.stl", {
  base: "sphere", points: 40, dual: true, openingStyle: "ellipse",
});
emitHollowOpen("icosahedron_t33_ellipse_rounding15__hollow_open.stl", {
  base: "icosahedron", truncate: 33, openingStyle: "ellipse", roundingMm: 1.5,
});
emitHollowOpen("random_s1337_j10_dual_ellipse__hollow_open.stl", {
  base: "random", seed: 1337, jitter: 10, dual: true, openingStyle: "ellipse",
});
emitHollowOpen("rhombicenneaconta_dual_ellipse_rounding05__hollow_open.stl", {
  base: "rhombicenneaconta", dual: true, openingStyle: "ellipse", roundingMm: 0.5,
});

// Normal-axis openings — straight walls, plus partial lean on spike flanks.
emitHollowOpen("icosidodeca_axisnormal__hollow_open.stl", {
  openingAxis: "normal",
});
emitHollowOpen("cube_axisnormal_rounding15__hollow_open.stl", {
  base: "cube", openingAxis: "normal", roundingMm: 1.5,
});
emitHollowOpen("icosidodeca_spike15_axisnormal__hollow_open.stl", {
  base: "icosidodeca", spike: 1.5, openingAxis: "normal", filletMm: 1.5,
});
emitHollowOpen("icosahedron_spike15_axisnormal_rounding1__hollow_open.stl", {
  base: "icosahedron", spike: 1.5, openingAxis: "normal", roundingMm: 1,
});
emitHollowOpen("random_s1337_axisnormal__hollow_open.stl", {
  base: "random", seed: 1337, openingAxis: "normal",
});
emitHollowOpen("tetrahedron_wall4_axisnormal__hollow_open.stl", {
  base: "tetrahedron", wallMm: 4, openingAxis: "normal",
});
// Straight sides that tilt only beside a tight inner edge: the stella stays
// straight; the great stellated dodecahedron and the jittered hull tilt part
// of some walls, zip their inner band off-centre, and round both rims.
emitHollowOpen("octahedron_spike_stella_axisnormal_rounding1__hollow_open.stl", {
  base: "octahedron", spike: Math.sqrt(3), filletMm: 1.5, borderFraction: 0.36,
  openingAxis: "normal", roundingMm: 1,
});
emitHollowOpen("icosahedron_spike_greatstellated_axisnormal_rounding15__hollow_open.stl", {
  base: "icosahedron", spike: 2.383963416875298, filletMm: 1.5, borderFraction: 0.36,
  openingAxis: "normal", roundingMm: 1.5,
});
emitHollowOpen("random_s7_j10_wall25_axisnormal_rounding15__hollow_open.stl", {
  base: "random", seed: 7, jitter: 10, wallMm: 2.5, borderFraction: 0.36,
  openingAxis: "normal", roundingMm: 1.5,
});
// Through openings — boolean cut; holes may run into neighbouring inner
// faces (random hull, thick wall) and each other.
emitHollowOpen("icosidodeca_axisthrough__hollow_open.stl", {
  openingAxis: "through",
});
emitHollowOpen("cube_wall10_axisthrough_rounding15__hollow_open.stl", {
  base: "cube", wallMm: 10, openingAxis: "through", roundingMm: 1.5,
});
emitHollowOpen("random_s1337_wall8_axisthrough__hollow_open.stl", {
  base: "random", seed: 1337, wallMm: 8, openingAxis: "through",
});
emitHollowOpen("icosahedron_spike08_axisthrough__hollow_open.stl", {
  base: "icosahedron", spike: 0.8, openingAxis: "through",
});
emitHollowOpen("cube_subdiv1_wall8_axisthrough__hollow_open.stl", {
  base: "cube", subdiv: 1, wallMm: 8, openingAxis: "through",
});
emitHollowOpen("globe_axisthrough_wallscaled__hollow_open.stl", {
  base: "globe", openingAxis: "through", wallMode: "scaled",
});
// Through sides cut from a Smooth form: a rim rounded along the bent skin,
// the highest Smooth a cube's holes fit, a ball with holes under Scaled
// walls, and a dimpled shape.
emitHollowOpen("dodecahedron_axisthrough_soften40_rounding1__hollow_open.stl", {
  base: "dodecahedron", openingAxis: "through", soften: 40, roundingMm: 1, wallMm: 2.4,
});
emitHollowOpen("cube_axisthrough_soften80__hollow_open.stl", {
  base: "cube", openingAxis: "through", soften: 80,
});
emitHollowOpen("icosahedron_axisthrough_soften100_scaled__hollow_open.stl", {
  base: "icosahedron", openingAxis: "through", soften: 100, wallMode: "scaled",
});
emitHollowOpen("cube_dimple06_axisthrough_soften20__hollow_open.stl", {
  base: "cube", spike: 0.6, openingAxis: "through", soften: 20,
});
// Smooth held where the holes fit the form no further: a cube asked for a
// ball (held at 87%), and a spiked shape whose rounded rims lie lower on
// the form than its holes may be cut (held at 34%).
emitHollowOpen("cube_axisthrough_soften100_held__hollow_open.stl", {
  base: "cube", openingAxis: "through", soften: 100, borderFraction: 0.36, filletMm: 4.5,
});
emitHollowOpen("tetrahedron_spike13_axisthrough_soften100_rounding05_held__hollow_open.stl", {
  base: "tetrahedron", spike: 1.3, openingAxis: "through", soften: 100, roundingMm: 0.5,
  borderFraction: 0.36, filletMm: 0,
});
// Break out — holes notch neighbouring faces (icosahedron: all 60), cut
// past thin cavity slivers (dodecahedron), and free loose pieces that are
// dropped (rhombic triacontahedron, 15% border: 30 pieces).
emitHollowOpen("icosahedron_spike06_wall8_breakout_rounding2__hollow_open.stl", {
  base: "icosahedron", spike: 0.6, wallMm: 8, roundingMm: 2,
  openingAxis: "through", breakOut: true,
});
emitHollowOpen("dodecahedron_spike04_wall4_breakout__hollow_open.stl", {
  base: "dodecahedron", spike: 0.4, wallMm: 4, openingAxis: "through", breakOut: true,
});
emitHollowOpen("rhombictriaconta_spike06_wall4_breakout_border15__hollow_open.stl", {
  base: "rhombictriaconta", spike: 0.6, wallMm: 4, borderFraction: 0.15, filletMm: 4.5,
  openingAxis: "through", breakOut: true,
});
// Scaled walls — the construction links saved before Even load with.
emitHollowOpen("random_s1337_wallscaled__hollow_open.stl", {
  base: "random", seed: 1337, wallMode: "scaled",
});
emitHollowOpen("icosidodeca_spike15_wallscaled__hollow_open.stl", {
  base: "icosidodeca", spike: 1.5, filletMm: 1.5, wallMode: "scaled",
});
emitHollowOpen("icosahedron_j125_rounding2_wallscaled__hollow_open.stl", {
  base: "icosahedron", jitter: 12.5, roundingMm: 2, wallMode: "scaled",
});
// Dual then truncate: every corner is three-valent, so the cut is exact and
// leaves one tiny triangle per corner. Relative border only — a constant-mm
// border cannot fit faces that small.
console.log(
  [
    "twistedglobe_dual_t24_ellipse__hollow_open.stl",
    "--base=twistedglobe",
    "--points=12",
    "--dual=true",
    "--truncate=24",
    "--opening-style=ellipse",
    "--depth=hollow",
    "--openings=true",
    "--border-fraction=0.14",
    "--wall=2.4",
  ].join("\t"),
);

// Model split — each --split run emits two half-STLs (counted by meshcheck).
function emitSplit(name, opts) {
  const flags = Object.entries(opts)
    .map(([k, v]) => `--${kebab(k)}=${v}`);
  console.log([name, ...flags, "--split"].join("\t"));
}
emitSplit("icosidodeca__split_solid.stl", {
  base: "icosidodeca", depth: "solid", openings: false,
});
emitSplit("cube__split_open.stl", {
  base: "cube", depth: "hollow", openings: true, borderMm: 3, filletMm: 2,
});
// Hollow closed shell — name must NOT contain "hollow_closed" (body-count rule).
emitSplit("icosidodeca__split_shell.stl", {
  base: "icosidodeca", depth: "hollow", openings: false, wallMm: 1.4,
});
emitSplit("octahedron_spike_stella__split_open.stl", {
  base: "octahedron", spike: Math.sqrt(3), depth: "hollow", openings: true,
  filletMm: 1.5,
});
JS
)

echo
echo "== meshcheck =="
fail=0
count=0
for stl in "$OUT"/*.stl; do
  name="$(basename "$stl")"
  count=$((count + 1))
  if [[ "$name" == *_half-* ]]; then expect_bodies=1
  elif [[ "$name" == *hollow_closed* ]]; then expect_bodies=2
  else expect_bodies=1; fi

  if ! STL="$stl" NAME="$name" EXPECT_BODIES="$expect_bodies" "$PY" - <<'PY'; then
import os, sys
sys.path.insert(0, 'prototype')
import meshcheck, trimesh

path, name = os.environ['STL'], os.environ['NAME']
expect_bodies = int(os.environ['EXPECT_BODIES'])
m = trimesh.load(path, process=True)

res = meshcheck.self_intersections(m)
nbad = 0 if res == [] else res[1]
degenerate = int((m.area_faces < 1e-9).sum())

checks = {
    'watertight':         bool(m.is_watertight),
    'winding consistent': bool(m.is_winding_consistent),
    f'bodies == {expect_bodies}': int(m.body_count) == expect_bodies,
    'no degenerate tris': degenerate == 0,
    'positive volume':    m.volume > 0,
    'no self-intersect':  nbad == 0,
}
bad = [k for k, ok in checks.items() if not ok]
status = 'FAIL' if bad else 'ok'
print(f"{name:40s} {status:4s}  {len(m.faces):6d} tris  {m.volume/1000:8.2f} cm^3  "
      f"bodies={m.body_count} degenerate={degenerate} self-int={nbad}")
if bad:
    print(f"  failed: {', '.join(bad)}", file=sys.stderr)
sys.exit(1 if bad else 0)
PY
    echo "FAIL: $name did not meet mesh requirements" >&2
    fail=1
  fi
done

if [[ "$count" -ne "$EXPECTED" ]]; then
  echo "acceptance FAILED — expected $EXPECTED STLs, got $count" >&2
  exit 1
fi

if [[ "$fail" -ne 0 ]]; then
  echo "acceptance FAILED" >&2
  exit 1
fi
echo "acceptance OK — all $EXPECTED STLs meet every mesh requirement"
