/**
 * The Panels, Cut and Fold modes in the panel. It adds the Print / Panels /
 * Cut / Fold switch to the Build tab, swaps the rows each mode doesn't use for
 * its own, shows the parts put together in the viewer, adds a Flat view of the
 * boards and plates, and lists each mode's files in the Files tab.
 *
 * This file is only the panel. The rows come from JOB_DEFS and everything
 * they make comes from src/production/, the same path the CLI runs. It
 * touches only the DOM the app already built, and keeps its settings in
 * localStorage. A visit starts in Print, unless its link has a job, as after a
 * reload; a project with a job opens into it. Design and
 * what ships: docs/PRODUCTION.md.
 */

import {
  produce, finishProduction, assemblyOf, listArtifacts, summarize, headline, normalizeJob, mergeJob, serializeJob,
  settingsOf, settingApplies, settingNote, boardOf, printsClips, usesConnectors, waitsFor, panelTint, fmt, JOB_DEFS, PROCESSES, PROCESS_STOCK, BOARD_PROFILES, PRINT_BEDS,
} from "./production/index.js";
import { createFlatView } from "./flat-view.js";
import { PRINT_KEYS } from "./schema.js";
import { followFace } from "./orient.js";
import { el, isWideField } from "./controls.js";

const STORE_KEY = "shapemaker.sheetMockup"; // old name kept: settings survive

const COLORS = {
  panel: 0xcfa874,
  clip: 0x9a7448,
  pclip: 0xe08040,
  tie: 0x2a2a2e,
  paper: 0xf0ece4,
  flap: 0xe2d8c6,
  tape: 0x8fb6c9,
  thread: 0xc0503c,
  felt: 0x688c9e,
  feltB: 0x4e7082,
  seam: 0x96b8c6,
  seamB: 0x80a4b4,
  pick: 0xffcc44,
};

/** The job, plus which view of it the panel shows. */
function loadSettings() {
  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem(STORE_KEY) ?? "null");
  } catch {
    /* private window, blocked storage or bad JSON: defaults */
  }
  // Settings are remembered here; the process isn't (the link has it), so a
  // new visit starts in Print, and nor is Fold's net centre, a face of
  // whatever shape was last open.
  const job = normalizeJob({ ...saved?.job, process: "print" });
  job.fold.rootFace = -1;
  return { job, flat: false };
}

function saveSettings(s) {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify({ job: serializeJob(s.job), flat: s.flat }));
  } catch {
    /* ignore */
  }
}

/**
 * @param {{
 *   viewer: ReturnType<import("./viewer.js").createViewer>,
 *   ui: ReturnType<import("./ui.js").createPanel>,
 *   getLast: () => any,
 *   download: (data: BlobPart, filename: string, mime: string) => void,
 *   saveProject: (state: object, job: object | null, filename: string) => void,
 *   printFiles: () => object[],
 *   onProcessChange: () => void,
 *   onJobChange: () => void,
 *   isDraftValid: () => boolean,
 * }} app
 */
export function mountSheetMode({ viewer, ui, getLast, download, saveProject, printFiles, onProcessChange, onJobChange, isDraftValid }) {
  const S = loadSettings();
  /** The latest production; null in Print. @type {any} */
  let prod = null;
  let buildTimer = null;

  const panelEl = document.getElementById("panel");
  const canvasHost = document.getElementById("canvas-host");
  const buildBody = panelEl.querySelector('section[data-tab="build"]');
  const hud = canvasHost.querySelector(".section-hud");

  // The app's own rows each mode hides.
  const byKey = (k) => panelEl.querySelector(`.control[data-key="${k}"]`);
  const printRows = [
    ...PRINT_KEYS.map(byKey),
    buildBody.querySelector('[data-cluster="build-advanced"]'),
    ...buildBody.querySelectorAll(".control-row--material"),
  ].filter(Boolean);
  const faceRow = buildBody.querySelector("[data-face-row]");
  const faceLabel = buildBody.querySelector("[data-face-label]");
  const faceHint = faceRow.querySelector("p.hint");
  const faceHintPrint = faceHint.textContent;
  // Print's viewport overlays don't apply to sheet parts: switched off on
  // the way out of Print (through their own checkboxes, so the app keeps
  // its state) and Print risk and Section switched back on the way in.
  const overlayInputs = ["[data-print-risk]", "[data-section-on]", "[data-split-on]"].map((q) => hud?.querySelector(q)).filter(Boolean);
  let printOverlays = [];

  // ── Build: the switch and each mode's rows ──
  const buildRow = segControl("Build", PROCESSES.map((p) => [p, p[0].toUpperCase() + p.slice(1)]), () => S.job.process, (v) => {
    if (v === S.job.process) return;
    switchOverlays(S.job.process, v);
    S.job.process = v;
    // The last layout was another process's: no build of it may land, and
    // none of its files may be offered meanwhile. A failed Print build must
    // not leave the parts on screen either.
    clearTimeout(buildTimer);
    prod = null;
    if (v === "print") viewer.setAltModel(null);
    changed(false);
    // Print builds the shell, the others the shape alone; the rebuild lays
    // the parts out again through onResult.
    onProcessChange();
  });
  buildRow.root.classList.add("sheet-build");
  buildRow.root.dataset.wide = "1";
  const materialNote = el("p", { className: "hint sheet-material" });
  buildRow.root.append(materialNote);
  buildBody.prepend(buildRow.root);

  // One row per job setting, sorted into its place in the panel.
  const rows = [];
  for (const process of PROCESSES) {
    for (const def of JOB_DEFS[process]) {
      if (!def.group || def.kind === "size") continue;
      rows.push({ process, def, control: settingControl(process, def) });
    }
  }
  const rowsIn = (process, group) => rows.filter((r) => r.process === process && r.def.group === group).map((r) => r.control.root);
  const clipCluster = cluster("Clips", rowsIn("cut", "clips"), () => {
    const m = S.job.cut;
    return [
      m.clipSize === "auto" && prod?.sheet?.stats?.clipSize ? `auto (${prod.sheet.stats.clipSize})` : m.clipSize,
      m.join === "clips" ? m.clipPlace : "middle",
      // Connectors are always printed, and the line has no room to say so.
      !usesConnectors(m) && (m.clipsBy === "print" ? `printed ${fmt(Math.max(m.clipWidthMm, m.sheetMm))} mm` : "laser"),
    ].filter(Boolean).join(" · ");
  });
  const defOf = (process, key) => JOB_DEFS[process].find((d) => d.key === key);
  /** What the chosen option of a setting is called. */
  const nameOf = (process, key) => defOf(process, key).options.find(([v]) => v === S.job[process][key])[1];
  const fitOf = (process) => nameOf(process, "clearanceMm");
  const joinCluster = cluster("Connectors", rowsIn("panels", "clips"), () => {
    // The line is full with all of these on, so Width and an Auto size are left out.
    const m = S.job.panels, play = m.tabPlayMm !== defOf("panels", "tabPlayMm").default && nameOf("panels", "tabPlayMm").toLowerCase();
    return [m.clipSize !== "auto" && nameOf("panels", "clipSize"), ["fit", fitOf("panels"), play].filter(Boolean).join(" "), m.gripMm && "ridge"].filter(Boolean).join(" · ");
  });
  const cutAdvanced = cluster("Advanced", rowsIn("cut", "advanced"), () => {
    const m = S.job.cut;
    return `kerf ${fmt(m.kerfMm, 2)} · fit ${fitOf("cut")}${printsClips(m) ? ` · ${PRINT_BEDS[m.printBed].label.split(" /")[0]}` : ""}`;
  });
  // Sheet and Labels are half-width, so they share a row.
  const [cutSheet, ...cutMain] = rowsIn("cut", "main");
  const [cutBoard, cutLabels] = rowsIn("cut", "stock");
  const [thick, ...panelMain] = rowsIn("panels", "main"), [bed, panelLabels] = rowsIn("panels", "stock");
  buildRow.root.after(
    thick, panelLabels, ...panelMain, joinCluster.root, bed,
    cutSheet, cutLabels, ...cutMain, clipCluster.root, cutBoard,
    ...rowsIn("fold", "main"), ...rowsIn("fold", "stock"),
  );
  buildBody.append(cutAdvanced.root);

  // ── Viewport: Flat toggle, board tabs ──
  const flatToggle = el("label", { className: "section-hud-toggle sheet-flat-toggle", title: "Show the boards and plates laid out flat" });
  const flatInput = el("input", { type: "checkbox" });
  flatToggle.append(flatInput, el("span", { textContent: "Flat" }));
  flatInput.addEventListener("change", () => {
    S.flat = flatInput.checked;
    changed(false);
  });
  hud?.append(flatToggle);
  const flatView = createFlatView(canvasHost, { onPick: showPart });

  // ── Wiring ──
  function switchOverlays(from, to) {
    if (from === "print" && to !== "print") {
      printOverlays = overlayInputs.filter((i) => i.checked);
      for (const i of printOverlays) i.click();
    } else if (from !== "print" && to === "print") {
      for (const i of printOverlays) if (!i.checked && !i.matches("[data-split-on]")) i.click();
      printOverlays = [];
      S.flat = false;
    }
  }

  function changed(rebuild = true) {
    saveSettings(S);
    ui.setJob(S.job);
    syncPanel();
    if (rebuild) scheduleBuild();
    else render();
    onJobChange();
  }

  /** The face Fold's first net centres on: its own pick, else the resting face. */
  function rootFace() {
    const pick = S.job.fold.rootFace;
    return pick >= 0 ? pick : getLast()?.state?.faceIndex ?? null;
  }

  function syncPanel() {
    const process = S.job.process, sheetMode = process !== "print";
    for (const n of printRows) n.hidden = sheetMode;
    for (const { process: p, def, control } of rows) {
      control.root.hidden = p !== process || !settingApplies(def, S.job[p]);
      control.sync();
      control.note.textContent = p === process ? settingNote(prod, def.key) : "";
      control.note.hidden = !control.note.textContent;
    }
    clipCluster.root.hidden = process !== "cut" || S.job.cut.join === "ties";
    cutAdvanced.root.hidden = process !== "cut";
    joinCluster.root.hidden = process !== "panels";
    materialNote.textContent = PROCESS_STOCK[process] ?? "";
    materialNote.hidden = !sheetMode;
    // Only Print and Fold have a face to choose; a click elsewhere still finds the panel.
    faceRow.hidden = process === "cut" || process === "panels";
    faceLabel.textContent = process === "fold" ? "Net centres on" : "Rests on";
    faceHint.textContent = process === "fold" ? "Click a face on the model to centre the first net on it." : faceHintPrint;
    ui.showFace(process === "fold" ? rootFace() : null);
    hud?.classList.toggle("sheet-mode", sheetMode);
    flatInput.checked = S.flat;
    buildRow.sync();
    cutAdvanced.sync();
    clipCluster.sync();
    joinCluster.sync();
  }

  function scheduleBuild() {
    clearTimeout(buildTimer);
    if (S.job.process === "print") {
      prod = null;
      viewer.setAltModel(null);
      render();
      return;
    }
    // The last good shape is still on screen, but its files aren't this draft's.
    if (!isDraftValid()) {
      prod = { ok: false, error: "Fix the shape to lay it out" };
      render();
      return;
    }
    ui.setJobStatus({ headline: "laying out…", warnings: [], fixes: [], geometry: [] });
    buildTimer = setTimeout(build, 60);
  }

  function showAssembly() {
    try {
      viewer.setAltModel(prod.ok ? assemblyModel(prod) : null);
    } catch (err) {
      console.error("sheet:", err);
      prod = { ...prod, ok: false, error: `Couldn't put this shape together: ${err.message}` };
      viewer.setAltModel(null);
    }
  }

  function build() {
    const last = getLast();
    prod = produce(last ?? {}, S.job);
    showAssembly();
    if (prod.connectors?.pending) {
      // The mesh library loads on demand; a newer build wins.
      const pending = prod;
      finishProduction(pending, { stale: () => prod !== pending }).then((done) => {
        if (prod !== pending) return;
        prod = done;
        showAssembly();
        render();
      });
    }
    render();
  }

  function render() {
    syncPanel();
    paintStatus();
    paintFiles();
    flatView.show(S.job.process !== "print" && S.flat && prod?.ok ? prod : null);
  }

  // ── Status line ──
  function paintStatus() {
    if (S.job.process === "print") ui.setJobStatus(null);
    else if (!prod?.ok) ui.setJobStatus({ headline: "", error: prod?.error, warnings: [], fixes: [], geometry: [] });
    else ui.setJobStatus({ headline: headline(prod), warnings: prod.warnings, problems: prod.problems, fixes: prod.fixes, geometry: summarize(prod) });
  }

  /** Leave Flat and light the part up on the model. */
  function showPart(part) {
    const keys =
      part.kind === "panel" || part.kind === "corner" ? [`p${part.panel}`]
      : part.kind === "clip" ? [`j${part.joint}`]
      : part.kind === "net" ? part.panels.map((p) => `p${p}`)
      : part.kind === "connector" ? [`v${part.vertex}`]
      : [];
    if (!keys.length) return;
    S.flat = false;
    changed(false);
    flatInput.focus();
    viewer.highlightAlt(keys, COLORS.pick, 2400);
  }

  // ── 3D: the parts put together, as plain data the viewer draws ──
  function assemblyModel(production) {
    const { solids } = assemblyOf(production);
    const linePts = [];
    // A panel's part answers a face click with a face of that panel, so a
    // click through an opening finds the panel behind it.
    const panels = production.sheet?.extracted?.panels ?? [];
    const parts = solids.map((s) => {
      const positions = new Float32Array(s.tris.length * 9);
      let o = 0;
      for (const tri of s.tris) for (const p of tri) {
        positions[o++] = p[0];
        positions[o++] = p[1];
        positions[o++] = p[2];
      }
      // Segments [a, b, tag?]: outlines and engraved marks.
      for (const [a, b] of s.lines ?? []) linePts.push(...a, ...b);
      return {
        positions,
        color: s.tag === "ppanel" ? parseInt(panelTint(s.group).slice(1), 16) : COLORS[s.tag] ?? COLORS.panel,
        opacity: s.tag === "tape" ? 0.8 : 1,
        key: s.panel != null ? `p${s.panel}` : s.joint != null ? `j${s.joint}` : s.vertex != null ? `v${s.vertex}` : null,
        faceId: s.panel != null ? panels.find((p) => p.id === s.panel)?.faces?.[0] ?? null : null,
      };
    });
    return { parts, lines: new Float32Array(linePts), lineColor: 0x3a2a1a };
  }

  // ── Files tab ──
  function fileIntro() {
    const { process } = S.job;
    const m = settingsOf(S.job), board = boardOf(m).label;
    if (process === "fold") return `Thin stock on ${board}.`;
    if (process === "panels") return `${fmt(m.sheetMm)} mm panels and their connectors, on ${board}.`;
    return `${fmt(m.sheetMm)} mm sheet on ${board}.${prod?.sheet?.plates?.length ? ` Clips print on ${PRINT_BEDS[m.printBed].label}.` : ""}`;
  }

  function paintFiles() {
    if (S.job.process === "print") {
      ui.setFiles({ files: printFiles() });
      return;
    }
    const { state } = prod ?? {}, job = serializeJob(S.job);
    const files = prod?.ok
      ? listArtifacts(prod).map((f) => ({ ...f, run: () => (f.id === "project" ? saveProject(state, job, f.name) : download(f.bytes(), f.name, f.mime)) }))
      : [];
    const note = prod?.connectors?.pending ? `Making the ${waitsFor(prod)}… the print files and instructions follow in a moment.` : "";
    ui.setFiles({ intro: fileIntro(), files, note });
  }

  // ── Controls in the app's markup ──
  function segControl(label, options, get, set, titles = {}) {
    const root = el("div", { className: "control sheet-control" });
    const row = el("div", { className: "control-row control-row--seg" });
    const segs = el("div", { className: "segments", role: "group", "aria-label": label });
    const buttons = options.map(([value, text]) => {
      const b = el("button", { type: "button", "aria-pressed": "false", title: titles[value] ?? null, textContent: text });
      b.addEventListener("click", () => set(value));
      segs.append(b);
      return [value, b];
    });
    row.append(el("label", { textContent: label }), segs);
    root.append(row);
    return {
      root,
      sync() {
        const v = get();
        for (const [value, b] of buttons) b.setAttribute("aria-pressed", String(value === v));
      },
    };
  }

  function selectControl(label, options, get, set) {
    const root = el("div", { className: "control sheet-control" });
    const row = el("div", { className: "control-row control-row--material" });
    const select = el("select", { className: "material-select", "aria-label": label });
    for (const [value, text] of options) select.append(el("option", { value, textContent: text }));
    select.addEventListener("change", () => set(select.value));
    row.append(el("label", { textContent: label }), select);
    root.append(row);
    return {
      root,
      sync() {
        select.value = get();
      },
    };
  }

  function rangeControl(label, min, max, step, unit, get, set) {
    const root = el("div", { className: "control sheet-control" });
    const row = el("div", { className: "control-row control-row--range" });
    const input = el("input", { type: "range", min, max, step, "aria-label": label });
    const readout = el("span", { className: "value-readout" });
    const box = el("div", { className: "value-box" });
    box.append(readout, el("span", { className: "unit", textContent: unit }));
    row.append(el("label", { textContent: label }), input, box);
    root.append(row);
    input.addEventListener("input", () => {
      readout.textContent = input.value;
    });
    input.addEventListener("change", () => set(Number(input.value)));
    return {
      root,
      sync() {
        input.value = String(get());
        readout.textContent = String(get());
      },
    };
  }

  function cluster(label, children, summary) {
    const root = el("div", { className: "control-cluster sheet-control" });
    const toggle = el("button", { type: "button", className: "cluster-toggle", "aria-expanded": "false" });
    const chev = el("span", { className: "group-chevron", "aria-hidden": "true", textContent: "▸" });
    const sum = el("span", { className: "cluster-summary" });
    toggle.append(chev, el("span", { className: "cluster-label", textContent: label }), sum);
    const body = el("div", { className: "cluster-body", hidden: true });
    for (const c of children) {
      c.classList.add("control--clustered");
      body.append(c);
    }
    toggle.addEventListener("click", () => {
      body.hidden = !body.hidden;
      toggle.setAttribute("aria-expanded", String(!body.hidden));
      chev.textContent = body.hidden ? "▸" : "▾";
    });
    root.append(toggle, body);
    return {
      root,
      sync() {
        sum.textContent = summary();
      },
    };
  }

  /** A job setting's row, from its definition. */
  function settingControl(process, def) {
    const m = () => S.job[process];
    const set = (v) => {
      m()[def.key] = v;
      changed();
    };
    const control = rowFor(def, m, set);
    if (isWideField(def)) control.root.dataset.wide = "1";
    // What the setting comes to on this shape.
    const note = el("p", { className: "hint sheet-note", hidden: true });
    control.root.append(note);
    return { ...control, note };
  }

  function rowFor(def, m, set) {
    if (def.kind === "board") return boardControl(m);
    if (def.kind === "bed") {
      return selectControl(def.label, Object.entries(PRINT_BEDS).map(([id, b]) => [id, `${b.label} · ${b.w}×${b.h}`]), () => m()[def.key], set);
    }
    if (def.kind === "range") {
      return rangeControl(def.label, def.min, def.max, def.step, def.unit, () => Math.max(m()[def.key], def.floor?.(m()) ?? -Infinity), set);
    }
    const titles = Object.fromEntries(def.options.filter((o) => o[2]).map(([v, , hint]) => [v, hint]));
    return segControl(def.label, def.options.map(([v, text]) => [v, text]), () => m()[def.key], set, titles);
  }

  function boardControl(m) {
    const root = el("div", { className: "control sheet-control" });
    const row = el("div", { className: "control-row control-row--material" });
    const select = el("select", { className: "material-select", "aria-label": "Board" });
    for (const [id, p] of Object.entries(BOARD_PROFILES)) {
      select.append(el("option", { value: id, textContent: `${p.label} · ${fmt(p.w)}×${fmt(p.h)}` }));
    }
    select.append(el("option", { value: "custom", textContent: "Custom…" }));
    row.append(el("label", { textContent: "Board" }), select);
    const customRow = el("div", { className: "control-row sheet-custom" });
    const w = el("input", { type: "number", min: 50, max: 2000, step: 1, className: "sheet-num", "aria-label": "Board width" });
    const h = el("input", { type: "number", min: 50, max: 2000, step: 1, className: "sheet-num", "aria-label": "Board height" });
    customRow.append(el("label", { textContent: "Size" }), w, el("span", { className: "unit", textContent: "×" }), h, el("span", { className: "unit", textContent: "mm" }));
    root.append(row, customRow);
    select.addEventListener("change", () => {
      m().board = select.value;
      changed();
    });
    // Out-of-range or empty sizes snap back into 50–2000 mm.
    const clampSize = (input, was) => {
      const v = Number(input.value);
      return Number.isFinite(v) && input.value !== "" ? Math.min(2000, Math.max(50, Math.round(v))) : was;
    };
    const onSize = () => {
      const { boardSize: was } = m();
      m().boardSize = { w: clampSize(w, was.w), h: clampSize(h, was.h) };
      changed();
    };
    w.addEventListener("change", onSize);
    h.addEventListener("change", onSize);
    return {
      root,
      sync() {
        select.value = m().board;
        customRow.hidden = m().board !== "custom";
        w.value = String(m().boardSize.w);
        h.value = String(m().boardSize.h);
      },
    };
  }

  /** The shape the net centre was picked on, to follow it through rebuilds. */
  let shownSkel = null, shownBase = null;

  syncPanel();
  ui.setJob(S.job);
  return {
    /** Called after every rebuild of the model. */
    onResult() {
      // Fold's net centre follows its face: by its normal when the faces are
      // renumbered (jitter, a finer split), and back to the resting face on a
      // new base or when the face is gone.
      const last = getLast(), skel = last?.skeleton;
      const root = S.job.fold.rootFace;
      if (root >= 0 && skel && shownSkel && skel !== shownSkel) {
        let next = -1;
        if (last.state.base === shownBase && root < shownSkel.faces.length) {
          next = followFace(shownSkel, root, skel);
        }
        if (!(next >= 0 && next < skel.faces.length)) next = -1;
        if (next !== root) {
          S.job.fold.rootFace = next;
          saveSettings(S);
        }
      }
      shownSkel = skel ?? null;
      shownBase = last?.state?.base ?? null;
      if (S.job.process !== "print") scheduleBuild();
      syncPanel();
    },
    /** Whether a face click belongs to the job: Fold's net centre. */
    takesFace: () => S.job.process === "fold",
    /** Centre Fold's first net on this face; the model stays as it rests. */
    pickFace(faceIndex) {
      if (S.job.process !== "fold" || !Number.isInteger(faceIndex)) return;
      S.job.fold.rootFace = faceIndex;
      changed();
    },
    /** Called when a rebuild fails: the last layout's files go, and so does any build or connectors still on its way. */
    onInvalid() {
      clearTimeout(buildTimer);
      prod = { ok: false, error: "Fix the shape to lay it out" };
      render();
    },
    /** The job in use; null means Print. */
    job: () => (S.job.process === "print" ? null : serializeJob(S.job)),
    /** The job for a saved project, unused settings too; none when it's all defaults. */
    savedJob() {
      const saved = serializeJob(S.job);
      return Object.keys(saved).length > 1 || saved.process !== "print" ? saved : null;
    },
    /** A project's job, over the settings the browser keeps. */
    setJob(job) {
      const next = mergeJob(job, S.job);
      switchOverlays(S.job.process, next.process);
      S.job = next;
      // Another design: its net centre is a face of its own shape.
      shownSkel = null;
      shownBase = null;
      changed();
    },
  };
}
