/**
 * A production in words: the status lines the app shows and the CLI prints.
 */

import { settingsOf } from "./job.js";

export const fmt = (n, d = 1) => (Math.round(n * 10 ** d) / 10 ** d).toString();
export const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** [least, most] as "18" or "18–26.5". */
const span = ([a, b], d = 1) => (fmt(a, d) === fmt(b, d) ? fmt(a, d) : `${fmt(a, d)}–${fmt(b, d)}`);

/** The angle to sand edges to, from square, as a sander's table is set: "18°". */
export const sandAngle = ({ angles }) => `${span([angles[0], angles.at(-1)])}°`;

/**
 * What a setting comes to on this shape, to show beside it; "" when there's
 * nothing to say.
 * @param {ReturnType<import('./index.js').produce> | null} prod
 * @param {string} key  a setting's key in JOB_DEFS
 */
export function settingNote(prod, key) {
  if (!prod?.ok || !["cut", "panels"].includes(prod.process)) return "";
  if (key === "labels") return prod.process === "panels" && prod.sheet.stats.alike && prod.job.panels.labels ? "Not needed here: any panel fits any place for its shape." : "";
  if (key === "raisedHoles") {
    const { raisedMm, flatHoles } = prod.sheet.stats;
    if (!prod.job.panels.raisedHoles) return "";
    if (!raisedMm) return "No room for them on this shape: the holes stay flat.";
    return `Collars ${span(raisedMm)} mm high${raisedMm[0] < raisedMm[1] ? ", lower beside sharp edges" : ""}.${flatHoles ? ` ${plural(flatHoles, "hole")} had no room for one.` : ""}`;
  }
  if (key === "edges") {
    const { on, angles, addMm, gapMm, marked } = prod.sheet.stats.sanding;
    if (!gapMm) return "";
    const gap = `Seams open ${span(gapMm)} mm on the outside.`;
    if (!angles.length) return `${gap} They are too sharp to sand closed.`;
    if (!on) return `${gap} Sanded ${sandAngle({ angles })} from square, they close.`;
    return `Sand ${sandAngle({ angles })} from square${marked && prod.job.cut.labels ? ", as marked by each edge" : ""}. Panels are ${span(addMm)} mm larger on each side, which comes off the inside.`;
  }
  if (key === "sprues") {
    const on = prod.sheet.plates.filter((p) => "sprue" in p && p.items.length > 1), sum = (of) => on.reduce((n, p) => n + of(p), 0);
    if (!on.length) return "";
    const runners = sum((p) => p.sprue?.runners ?? 0), posts = sum((p) => p.sprue?.posts ?? 0), loose = prod.sheet.stats.looseParts;
    return [`${plural(runners, "runner")}${posts ? ` and ${plural(posts, "post")} under steep tabs` : ""}.`,
      loose && `${plural(loose, "part")} had no clear way to the rest.`].filter(Boolean).join(" ");
  }
  return "";
}

function cutLines(prod) {
  const m = prod.job.cut, st = prod.sheet.stats;
  const clips = Object.values(st.clips ?? {}).reduce((a, n) => a + n, 0);
  const size = m.clipSize === "auto" ? `${st.clipSize}, auto` : st.clipSize;
  const clipText = clips && (st.plates ? `${clips} printed clips (${size}, ${plural(st.plates, "plate")})` : `${plural(clips, "clip")} (${size})`);
  const kinds = prod.sheet.connectorKinds.length;
  const joinText = kinds && `${plural(st.connectors, "printed connector")} (${kinds > 1 ? `${kinds} kinds, ` : ""}${size})`;
  const joins = [joinText, clipText, st.ties && plural(st.ties, "tie"), st.fingers && plural(st.fingers, "finger joint"), st.glued && `${st.glued} glued`]
    .filter(Boolean)
    .join(" + ");
  const types = Object.keys(st.clips ?? {}).length;
  const c = prod.connectors;
  const what = kinds ? "connectors" : "sprues", making = c?.pending ? ` · making ${what}…` : c?.error ? ` · ${what} not made` : "";
  const { sanding } = st;
  return [
    `cut   ${plural(st.panels, "panel")} · ${joins} · ${boardsText(prod)} · sheet ${fmt(m.sheetMm)} mm`,
    `edges ${fmt(st.dihedralDeg[0], 0)}–${fmt(st.dihedralDeg[1], 0)}° · shortest side ${fmt(st.smallestSideMm)} mm${types ? ` · ${plural(types, "clip shape")}` : ""}${making}`,
    ...(sanding.on && sanding.angles.length ? [`sand  ${sandAngle(sanding)} from square · ${span(sanding.addMm)} mm off the inside of each edge`] : []),
  ];
}

/** What holds a Panels job together, for its lines. */
const panelJoins = ({ connectors, clips = {}, glued }, size = "") => {
  const loose = Object.values(clips).reduce((a, n) => a + n, 0);
  return [connectors && `${plural(connectors, "connector")}${size}`, loose && plural(loose, "clip"), glued && `${glued} glued`].filter(Boolean);
};

function panelLines(prod) {
  const m = prod.job.panels, st = prod.sheet.stats, kinds = prod.sheet.connectorKinds.length, c = prod.connectors;
  const size = ` (${kinds > 1 ? `${kinds} kinds, ` : ""}${m.clipSize === "auto" ? `${st.clipSize}, auto` : st.clipSize})`;
  return [
    `panels ${plural(st.panels, "face")} · ${panelJoins(st, size).join(" + ")} · ${plural(st.plates, "plate")} · ${fmt(m.sheetMm)} mm thick`,
    `edges ${fmt(st.dihedralDeg[0], 0)}–${fmt(st.dihedralDeg[1], 0)}° · shortest side ${fmt(st.smallestSideMm)} mm · tabs ${m.tabs === "hidden" ? "hidden" : "right through"}${st.raisedMm ? `, holes raised ${span(st.raisedMm)} mm` : ""}${c?.pending ? " · making the parts…" : c?.error ? " · parts not made" : ""}`,
  ];
}

const panelHeadline = ({ sheet: { stats } }) => [plural(stats.panels, "panel"), ...panelJoins(stats), plural(stats.plates, "plate")].join(" · ");

function foldLines(prod) {
  const m = prod.job.fold, st = prod.sheet.stats, sew = m.join === "sew";
  const sewn = [st.seams && plural(st.seams, "seam"), st.darts && plural(st.darts, "dart"), st.whipStitched && `${st.whipStitched} whip-stitched`].filter(Boolean).join(" + ");
  const edges = sew ? sewn || "no seams" : plural(st.openEdges, m.join === "tape" ? "taped edge" : "flap");
  return [
    `fold  ${plural(st.nets, "net")} · ${plural(st.panels, "face")} · ${plural(st.folds, "fold")} · ${edges} · ${boardsText(prod)}`,
    `largest net ${plural(st.largestNet, "face")} · ${sew ? `allowance ${fmt(m.seamMm)} mm, sewn face to face` : `fold lines ${m.foldStyle}`}`,
  ];
}

const boardsText = (prod) => `${plural(prod.sheet.stats.boards, "board")} ${fmt(prod.board.w)}×${fmt(prod.board.h)}`;

function printLines(prod) {
  const { metrics, state } = prod.compiled;
  return [`print ${metrics.triangleCount} triangles · ${metrics.volumeCm3.toFixed(2)} cm³ · ⌀ ${state.circumdiameterMm} mm`];
}

function cutHeadline(prod) {
  const st = prod.sheet.stats;
  const clips = Object.values(st.clips ?? {}).reduce((a, n) => a + n, 0);
  const joins = [
    st.connectors && plural(st.connectors, "connector"),
    clips && plural(clips, st.plates ? "printed clip" : "clip"),
    st.ties && plural(st.ties, "tie"),
    st.fingers && plural(st.fingers, "finger joint"),
  ].filter(Boolean);
  return [plural(st.panels, "panel"), ...joins, plural(st.boards, "board")].join(" · ");
}

function foldHeadline(prod) {
  const st = prod.sheet.stats;
  return [plural(st.nets, "net"), plural(st.folds, "fold"), plural(st.boards, "board")].join(" · ");
}

/**
 * A production in one short line, for a status bar; `summarize` has the rest.
 * @param {ReturnType<import('./index.js').produce>} prod
 */
export function headline(prod) {
  if (!prod.ok) return prod.error;
  if (!settingsOf(prod.job)) return printLines(prod)[0];
  return { panels: panelHeadline, cut: cutHeadline, fold: foldHeadline }[prod.process](prod);
}

/**
 * @param {ReturnType<import('./index.js').produce>} prod
 * @returns {string[]} status lines; warnings and fixes are on the production
 */
export function summarize(prod) {
  if (!prod.ok) return [prod.error];
  if (!settingsOf(prod.job)) return printLines(prod);
  return { panels: panelLines, cut: cutLines, fold: foldLines }[prod.process](prod);
}
