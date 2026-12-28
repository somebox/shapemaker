/**
 * Panel UI — owns DOM, emits patches. Never owns canonical state.
 * Control definitions live in schema.js; row builders in controls.js.
 */

import {
  CONTROL_DEFS,
  qualityLevelFor,
  separationForPoints,
  isEdgeInputReadOnly,
} from "./schema.js";
import { faceFamilies, locateFace } from "./face-families.js";
import {
  TABS,
  tabCaptions,
  validTab,
  markedTabs,
  statusHeadline,
  geometryLines,
  warningLine,
} from "./panel-model.js";
import { BASES, BASE_IDS } from "./bases.js";
import { recipeForBase } from "./starts.js";
import { startThumbSvg } from "./start-thumbs.js";
import {
  el,
  fmt,
  fmtInput,
  round1,
  buildControl,
  applyLimits,
  applyStateToControls,
  fixPatch,
  uiToState,
  clampUi,
  parseTyped,
  typedHint,
  createDragScheduler,
} from "./controls.js";

export const GROUPS_OPEN_KEY = "shapemaker.groups.open";
export const PANEL_TAB_KEY = "shapemaker.panel.tab";

/** Jitter is a sub-cluster of Shape; it starts folded. */
const DEFAULT_OPEN = { jitter: false };

/**
 * Apply coupled-control rules so routine interactions never emit invalid combos.
 * @param {object} patch
 */
export function normalizePatch(patch) {
  const next = { ...patch };
  if (next.depth === "solid") next.openings = false;
  if (next.openings === true) next.depth = "hollow";
  if (next.points != null && next.separation == null) {
    next.separation = separationForPoints(next.points);
  }
  // Border exclusivity: UI authors fraction; clearing the other spelling
  // keeps validateState happy when the draft still carries a legacy mm.
  if (next.borderFraction != null) next.borderMm = null;
  if (next.borderMm != null && next.borderFraction === undefined) {
    next.borderFraction = null;
  }
  return next;
}

/**
 * @param {Storage} [store]
 * @returns {Record<string, boolean>}
 */
export function loadGroupsOpen(store = localStorage) {
  try {
    const raw = store.getItem(GROUPS_OPEN_KEY);
    if (!raw) return { ...DEFAULT_OPEN };
    const parsed = JSON.parse(raw);
    return { ...DEFAULT_OPEN, ...parsed };
  } catch {
    return { ...DEFAULT_OPEN };
  }
}

/**
 * @param {Record<string, boolean>} open
 * @param {Storage} [store]
 */
export function saveGroupsOpen(open, store = localStorage) {
  try {
    store.setItem(GROUPS_OPEN_KEY, JSON.stringify(open));
  } catch {
    /* ignore */
  }
}

/** @param {Storage} [store] */
export function loadPanelTab(store = localStorage) {
  try {
    return validTab(store.getItem(PANEL_TAB_KEY));
  } catch {
    return validTab(null);
  }
}

/**
 * @param {string} id
 * @param {Storage} [store]
 */
export function savePanelTab(id, store = localStorage) {
  try {
    store.setItem(PANEL_TAB_KEY, id);
  } catch {
    /* ignore */
  }
}

/**
 * Whether a range/scrub drag should emit a live patch (false = readout only).
 * @param {{ heavyMode: boolean }} args
 */
export function shouldLivePatchDuringDrag({ heavyMode }) {
  return !heavyMode;
}

/**
 * @param {HTMLElement} panelEl
 * @param {object} handlers
 */
export function createPanel(panelEl, handlers) {
  panelEl.innerHTML = "";
  const tabBar = el("div", { className: "panel-tabs", role: "tablist", "aria-label": "Panel" });
  const scroll = el("div", { id: "panel-scroll" });
  panelEl.append(tabBar, scroll);
  const lockNote = el("p", {
    className: "panel-lock-note",
    textContent: "Split preview — controls locked. Turn off Split in the viewer to edit.",
    hidden: true,
  });
  scroll.appendChild(lockNote);
  const exportBtn = el("button", {
    type: "button",
    className: "btn btn-accent",
    id: "btn-export",
    textContent: "Export",
  });
  exportBtn.addEventListener("click", () => {
    selectTab("files");
    tabs.get("files").button.focus();
  });

  /** @type {Map<string, { button: HTMLElement, caption: HTMLElement, note: HTMLElement, body: HTMLElement, scrollTop: number }>} */
  const tabs = new Map();
  let activeTab = loadPanelTab();
  /** The tab to go back to when Split lets go; null while unlocked. */
  let tabBeforeLock = null;

  function selectTab(id, { remember = true } = {}) {
    const from = tabs.get(activeTab);
    const moved = id !== activeTab;
    if (from && moved) from.scrollTop = scroll.scrollTop;
    activeTab = id;
    for (const [tabId, tab] of tabs) {
      const on = tabId === id;
      tab.body.hidden = !on;
      tab.button.setAttribute("aria-selected", String(on));
      tab.button.tabIndex = on ? 0 : -1;
    }
    // The tab already open keeps its place.
    if (moved) scroll.scrollTop = tabs.get(id).scrollTop;
    if (remember) savePanelTab(id);
    exportBtn.hidden = id === "files";
    lockNote.hidden = tabBeforeLock == null || id === "files";
  }

  for (const t of TABS) {
    const caption = el("span", { className: "panel-tab-caption" });
    // The mark's words, for screen readers; the ▲ itself is CSS.
    const note = el("span", { className: "panel-tab-note" });
    const button = el("button", {
      type: "button",
      className: "panel-tab",
      role: "tab",
      id: `tab-${t.id}`,
      "aria-controls": `tabpanel-${t.id}`,
    });
    button.append(el("span", { className: "panel-tab-title", textContent: t.title }), caption, note);
    button.addEventListener("click", () => selectTab(t.id));
    tabBar.appendChild(button);
    const body = el("section", {
      className: "tab-body",
      role: "tabpanel",
      id: `tabpanel-${t.id}`,
      "aria-labelledby": `tab-${t.id}`,
      dataset: { tab: t.id },
    });
    scroll.appendChild(body);
    tabs.set(t.id, { button, caption, note, body, scrollTop: 0 });
  }
  // Arrow keys move along the tabs, as a tablist does.
  tabBar.addEventListener("keydown", (e) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const at = TABS.findIndex((t) => t.id === activeTab);
    const next = TABS[(at + step + TABS.length) % TABS.length].id;
    selectTab(next);
    tabs.get(next).button.focus();
  });

  const identity = el("div", { className: "identity" });
  const nameInput = el("input", {
    className: "identity-name",
    type: "text",
    id: "project-name",
    value: "Untitled",
    spellcheck: "false",
  });
  nameInput.setAttribute("aria-label", "Project name");
  const dirtyDot = el("span", { className: "dirty-dot" });
  dirtyDot.setAttribute("data-on", "0");
  const dirtyLabel = el("span", { className: "dirty-label", textContent: "edited" });
  dirtyLabel.setAttribute("data-on", "0");
  identity.append(nameInput, dirtyDot, dirtyLabel);

  // Start-from — whole row toggles the chooser; re-click cancels (no change).
  const startSection = el("section", { className: "group start-group" });
  const startHeader = el("div", { className: "group-header start-header" });
  startHeader.appendChild(el("span", { textContent: "Start from" }));
  const sessionMode = el("span", {
    className: "session-mode",
    textContent: "Browse",
  });
  sessionMode.setAttribute("data-mode", "browse");
  sessionMode.setAttribute("aria-live", "polite");
  const undoBtn = el("button", {
    type: "button",
    className: "preset-chip undo-chip",
    textContent: "Undo",
    title: "Restore previous session snapshot",
  });
  undoBtn.addEventListener("click", () => handlers.onUndo?.());
  startSection.appendChild(startHeader);
  identity.append(sessionMode, undoBtn);
  document.getElementById("app-header")?.querySelector(".app-header-actions")?.before(identity);

  const currentStart = el("button", {
    type: "button",
    className: "start-current",
  });
  currentStart.setAttribute("aria-expanded", "false");
  currentStart.setAttribute("aria-controls", "start-chooser");
  const startChevron = el("span", {
    className: "start-chevron",
    textContent: "▸",
  });
  startChevron.setAttribute("aria-hidden", "true");
  const currentThumb = el("span", { className: "start-thumb" });
  currentThumb.setAttribute("aria-hidden", "true");
  const currentLabel = el("span", { className: "start-current-label", textContent: "—" });
  currentStart.append(startChevron, currentThumb, currentLabel);
  startSection.appendChild(currentStart);

  const chooser = el("div", { className: "start-chooser", id: "start-chooser", hidden: true });
  const baseCards = el("div", { className: "start-cards start-cards--grid" });
  baseCards.setAttribute("role", "group");
  baseCards.setAttribute("aria-label", "Built-in starting shapes");
  for (const id of BASE_IDS) {
    const def = BASES[id];
    baseCards.appendChild(
      startCard({
        id,
        label: def.shortLabel || def.label,
        title: `${def.label} — load as starting points`,
        svg: safeThumb(recipeForBase(id)),
        onStart: (sid) => {
          handlers.onStart?.(sid);
          closeStartChooser();
        },
      }),
    );
  }
  chooser.appendChild(baseCards);
  const presetSubhead = el("div", {
    className: "group-subheader",
    textContent: "Presets",
  });
  presetSubhead.hidden = true;
  const presetCards = el("div", { className: "start-cards start-cards--grid start-presets" });
  presetCards.setAttribute("role", "group");
  presetCards.setAttribute("aria-label", "Named presets");
  chooser.append(presetSubhead, presetCards);
  startSection.appendChild(chooser);
  tabs.get("shape").body.appendChild(startSection);

  /** @type {Map<string, { id: string, name: string, state: object, resolved: object }>} */
  const presetsById = new Map();

  function closeStartChooser() {
    chooser.hidden = true;
    currentStart.setAttribute("aria-expanded", "false");
    startChevron.textContent = "▸";
  }
  function openStartChooser() {
    chooser.hidden = false;
    currentStart.setAttribute("aria-expanded", "true");
    startChevron.textContent = "▾";
  }
  currentStart.addEventListener("click", () => {
    if (chooser.hidden) openStartChooser();
    else closeStartChooser(); // cancel — no recipe change
  });

  function refreshCurrentStart(statuses) {
    const list = statuses || [];
    // Clean-recipe match wins; an edited draft keeps its start chip
    // rather than resetting to the default start.
    const shown =
      list.find((s) => s.active) ||
      list.find((s) => s.edited);
    const id = shown?.id || "icosidodeca";
    const preset = presetsById.get(id);
    if (preset) {
      currentLabel.textContent = preset.name;
      currentThumb.innerHTML = safeThumb(preset.resolved || preset.state);
    } else {
      const def = BASES[id];
      currentLabel.textContent = def?.label || id;
      currentThumb.innerHTML = safeThumb(recipeForBase(def ? id : "icosidodeca"));
    }
    for (const btn of chooser.querySelectorAll("[data-start-id]")) {
      const sid = btn.getAttribute("data-start-id");
      btn.setAttribute("data-active", sid === id ? "1" : "0");
    }
  }

  nameInput.addEventListener("input", () => {
    handlers.onNameChange(nameInput.value.trim() || "Untitled");
  });

  /** @type {Map<string, HTMLElement>} */
  const controlRoots = new Map();
  /** @type {Map<string, HTMLInputElement|HTMLSelectElement>} */
  const inputs = new Map();
  /** @type {Map<string, HTMLInputElement>} */
  const ranges = new Map();
  /** @type {Map<string, HTMLElement>} */
  const errNodes = new Map();
  /** @type {Map<string, {min: HTMLElement, max: HTMLElement, titleHost?: HTMLElement}>} */
  const limitLabels = new Map();

  const groupsOpen = loadGroupsOpen();
  /** @type {HTMLElement|null} collapsed-state readout in the Jitter header */
  let jitterSummary = null;
  /** @type {HTMLElement|null} collapsed-state readout in the Advanced header */
  let advancedSummary = null;

  /**
   * Collapsible cluster inside a group. The header carries a summary so a
   * folded cluster still shows what it holds. Open state persists by id.
   */
  function makeCluster(id, label) {
    const cluster = el("div", { className: "control-cluster", dataset: { cluster: id } });
    const open = groupsOpen[id] === true;
    const toggle = el("button", { type: "button", className: "cluster-toggle" });
    toggle.setAttribute("aria-expanded", open ? "true" : "false");
    const chevron = el("span", { className: "group-chevron", textContent: open ? "▾" : "▸" });
    chevron.setAttribute("aria-hidden", "true");
    const summary = el("span", { className: "cluster-summary", textContent: "" });
    toggle.append(chevron, el("span", { className: "cluster-label", textContent: label }), summary);
    const body = el("div", { className: "cluster-body" });
    body.hidden = !open;
    toggle.addEventListener("click", () => {
      const next = body.hidden;
      body.hidden = !next;
      toggle.setAttribute("aria-expanded", next ? "true" : "false");
      chevron.textContent = next ? "▾" : "▸";
      groupsOpen[id] = next;
      saveGroupsOpen(groupsOpen);
    });
    cluster.append(toggle, body);
    return { cluster, body, summary };
  }

  for (const t of TABS) {
    const { body } = tabs.get(t.id);
    /** @type {ReturnType<typeof makeCluster> | null} */
    let jitter = null;
    /** @type {ReturnType<typeof makeCluster> | null} */
    let advanced = null;
    /** @type {HTMLElement | null} */
    let pendingSeed = null;
    for (const def of CONTROL_DEFS.filter((c) => c.group === t.id)) {
      const root = buildControl(def, inputs, ranges, errNodes, limitLabels);
      controlRoots.set(def.key, root);
      if (def.key === "seed") {
        // Park until the jitter cluster exists, then nest under it.
        pendingSeed = root;
        root.classList.add("control--clustered");
        continue;
      }
      if (def.key === "jitter") {
        jitter = makeCluster("jitter", "Jitter");
        jitterSummary = jitter.summary;
        root.classList.add("control--clustered");
        const lab = root.querySelector("label");
        if (lab) lab.textContent = "Amount";
        jitter.body.appendChild(root);
        if (pendingSeed) {
          jitter.body.appendChild(pendingSeed);
          pendingSeed = null;
        }
        body.appendChild(jitter.cluster);
        continue;
      }
      if (def.key === "jitterMode" && jitter) {
        root.classList.add("control--clustered");
        jitter.body.appendChild(root);
        continue;
      }
      if (def.advanced) {
        if (!advanced) {
          advanced = makeCluster(`${t.id}-advanced`, "Advanced");
          if (t.id === "build") advancedSummary = advanced.summary;
        }
        root.classList.add("control--clustered");
        advanced.body.appendChild(root);
        continue;
      }
      body.appendChild(root);
    }
    if (pendingSeed) (jitter?.body ?? body).appendChild(pendingSeed);
    if (t.id === "build") body.appendChild(buildPrintRows());
    if (advanced) body.appendChild(advanced.cluster);
  }

  // Files: what this design makes, then the geometry, then the project.
  const fileIntro = el("p", { className: "hint", hidden: true });
  const fileList = el("div", { className: "file-list" });
  const fileNote = el("p", { className: "hint", hidden: true });
  const geometry = el("div", { className: "file-geometry" });
  const project = buildProjectFile();
  tabs.get("files").body.append(fileIntro, fileList, fileNote, geometry, project);
  /** @type {{ run: () => void }[]} */
  let files = [];

  /** @param {{ group: string, name: string, detail: string, thumb?: () => string, run: () => void }} f */
  function fileRow(f) {
    const row = el("div", { className: "file-row" });
    const text = el("div", { className: "file-text" });
    text.append(el("div", { className: "file-name", textContent: f.name }), el("div", { className: "file-detail", textContent: f.detail }));
    const get = el("button", { type: "button", className: "btn", textContent: "↓", title: "Download", "aria-label": `Download ${f.name}` });
    get.addEventListener("click", () => f.run());
    if (f.thumb) {
      const thumb = el("div", { className: "file-thumb" });
      thumb.innerHTML = f.thumb();
      row.append(thumb);
    }
    row.append(text, get);
    return row;
  }

  const strip = document.getElementById("status-line");
  const stripHead = el("div", { className: "status-head", textContent: "compiling…" });
  const stripProblem = el("div", { className: "status-problem", hidden: true });
  strip?.replaceChildren(stripHead, stripProblem);
  // Viewport note for a design that has never built (a broken link or file):
  // without it the viewport is an empty grid.
  const emptyNote = el("div", { className: "empty-note", role: "status" });
  emptyNote.hidden = true;
  document.getElementById("canvas-host")?.appendChild(emptyNote);
  const shareBtn = el("button", {
    type: "button",
    className: "btn",
    id: "btn-share",
    textContent: "Share",
  });
  const sharePanel = el("div", { className: "share-panel", hidden: true });
  const shareUrl = el("code", { className: "share-url", textContent: "" });
  const shareCopy = el("button", {
    type: "button",
    className: "btn btn-accent",
    textContent: "Copy",
  });
  sharePanel.append(shareUrl, shareCopy);
  project.append(shareBtn, sharePanel);
  document.getElementById("bottombar")?.append(exportBtn);
  selectTab(activeTab);

  function truncateUrl(url, max = 42) {
    if (url.length <= max) return url;
    return `${url.slice(0, max - 1)}…`;
  }
  shareBtn.addEventListener("click", () => {
    const open = sharePanel.hidden;
    if (open) {
      handlers.onPrepareShare?.();
      shareUrl.textContent = truncateUrl(location.href);
      shareUrl.title = location.href;
    }
    sharePanel.hidden = !open;
    shareBtn.setAttribute("aria-expanded", open ? "true" : "false");
  });
  shareCopy.addEventListener("click", () => {
    handlers.onCopyLink?.();
  });

  let lastStripCore = "";
  let edgeMean = null;
  let circumdiameter = null;
  /** @type {ReturnType<typeof requestAnimationFrame>|null} */
  let raf = null;
  let pendingPatch = null;

  function flushPatch(commit) {
    if (raf != null) {
      cancelAnimationFrame(raf);
      raf = null;
    }
    if (pendingPatch) {
      const p = pendingPatch;
      pendingPatch = null;
      handlers.onPatch(p, { commit });
    } else if (commit) {
      handlers.onPatch({}, { commit: true });
    }
  }

  function queuePatch(patch, commit) {
    pendingPatch = normalizePatch({ ...(pendingPatch || {}), ...patch });
    if (commit) {
      flushPatch(true);
      return;
    }
    if (raf == null) {
      raf = requestAnimationFrame(() => {
        raf = null;
        flushPatch(false);
      });
    }
  }

  // Drag policy: live recompiles are throttled to the measured compile cost
  // and always catch up once the pointer pauses; release commits.
  const sched = createDragScheduler({
    live: (patch) => queuePatch(patch, false),
    commit: (patch) => queuePatch(patch, true),
  });

  /** State patch for a UI value on a control (null = not applicable yet). */
  const patchFor = (key, def, n) => {
    if (key === "edgeLengthMm") {
      if (edgeMean == null || circumdiameter == null || edgeMean <= 0) return null;
      return { circumdiameterMm: round1((n / edgeMean) * circumdiameter) };
    }
    if (key === "seed") return { seed: n };
    return { [key]: uiToState(def, n) };
  };

  /**
   * Typed editing. Every keystroke is validated and only highlighted when
   * wrong — the preview keeps its last committed value. Enter or leaving
   * the field with a valid value commits; Escape, or leaving it invalid,
   * reverts. Arrow keys step live through the drag scheduler.
   */
  function wireTyped(key, input, def, { integer = false } = {}) {
    const bound = (v) => (v === "" || v == null ? null : Number(v));
    const bounds = () => ({ min: bound(input.min), max: bound(input.max), integer });
    const parse = () => parseTyped(input.value, bounds());
    const readoutEl = () => input.parentElement?.querySelector(".value-readout");
    const setInvalid = (reason) => {
      input.classList.toggle("is-invalid", !!reason);
      input.setAttribute("aria-invalid", reason ? "true" : "false");
      input.title = reason
        ? typedHint(reason, { ...bounds(), unit: def?.unit || "" })
        : "";
    };
    const paintReadout = () => {
      const r = readoutEl();
      if (r) r.textContent = input.value;
    };
    const commit = () => {
      if (input.readOnly) return true;
      const r = parse();
      if (!r.ok) return false;
      setInvalid(null);
      const changed = input.value !== input.dataset.committed;
      input.dataset.committed = input.value;
      paintReadout();
      if (!changed) return true;
      const patch = patchFor(key, def, r.value);
      if (patch) queuePatch(patch, true);
      return true;
    };
    const revert = () => {
      input.value = input.dataset.committed ?? "";
      setInvalid(null);
      paintReadout();
    };
    input.addEventListener("focus", () => {
      if (input.dataset.committed == null) input.dataset.committed = input.value;
    });
    input.addEventListener("input", () => {
      const r = parse();
      setInvalid(r.ok ? null : r.reason);
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        if (commit()) input.blur();
      } else if (e.key === "Escape") {
        e.preventDefault();
        revert();
        input.blur();
      } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        if (input.readOnly) return;
        // Native stepping lands after keydown; read it back next tick.
        setTimeout(() => {
          const r = parse();
          setInvalid(r.ok ? null : r.reason);
          if (!r.ok) return;
          paintReadout();
          const patch = patchFor(key, def, r.value);
          if (patch) sched.move(patch);
        }, 0);
      }
    });
    input.addEventListener("keyup", (e) => {
      if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
      if (input.readOnly) return;
      const r = parse();
      if (!r.ok) return;
      input.dataset.committed = input.value;
      const patch = patchFor(key, def, r.value);
      if (patch) sched.release(patch);
    });
    input.addEventListener("blur", () => {
      if (!commit()) revert();
    });
  }

  for (const [key, input] of inputs) {
    const def = CONTROL_DEFS.find((c) => c.key === key);
    if (!def) continue;
    if (def.type === "range" || def.type === "number") wireTyped(key, input, def);
    else if (def.type === "seed") wireTyped(key, input, def, { integer: true });
  }

  /** Mirror a slider/scrub value into the field and readout (no patch). */
  const paintValue = (key, n) => {
    const num = inputs.get(key);
    if (!num) return;
    num.value = fmtInput(n);
    num.dataset.committed = num.value;
    const readout = num.parentElement?.querySelector(".value-readout");
    if (readout) readout.textContent = fmtInput(n);
  };

  for (const [key, range] of ranges) {
    const def = CONTROL_DEFS.find((c) => c.key === key);
    range.addEventListener("input", () => {
      const n = Number(range.value);
      paintValue(key, n);
      sched.move({ [key]: uiToState(def, n) });
    });
    range.addEventListener("change", () => {
      sched.release({ [key]: uiToState(def, Number(range.value)) });
    });
  }

  // Label scrubbing — same drag policy as the slider.
  panelEl.querySelectorAll("[data-scrub-key]").forEach((lab) => {
    const key = lab.getAttribute("data-scrub-key");
    const range = ranges.get(key);
    const def = CONTROL_DEFS.find((c) => c.key === key);
    if (!range || !def) return;
    let dragging = false;
    let lastX = 0;
    lab.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      dragging = true;
      lastX = e.clientX;
      lab.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    lab.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      const dx = e.clientX - lastX;
      lastX = e.clientX;
      const step = Number(range.step) || 0.1;
      const lo = Number(range.min);
      const hi = Number(range.max);
      const next = clampUi(Number(range.value) + dx * step, lo, hi);
      range.value = String(next);
      paintValue(key, next);
      sched.move({ [key]: uiToState(def, next) });
    });
    const end = (e) => {
      if (!dragging) return;
      dragging = false;
      try {
        lab.releasePointerCapture(e.pointerId);
      } catch {
        /* already released */
      }
      sched.release({ [key]: uiToState(def, Number(range.value)) });
    };
    lab.addEventListener("pointerup", end);
    lab.addEventListener("pointercancel", end);
  });

  panelEl.querySelectorAll("[data-seg-key]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.getAttribute("data-seg-key");
      const def = CONTROL_DEFS.find((c) => c.key === key);
      let value = btn.getAttribute("data-seg-value");
      if (def?.boolean) value = value === "true";
      else if (def?.numeric) value = Number(value);
      queuePatch({ [key]: value }, true);
    });
  });

  {
    panelEl.querySelector("[data-reroll]")?.addEventListener("click", () => {
      const s =
        typeof crypto !== "undefined" && crypto.getRandomValues
          ? crypto.getRandomValues(new Uint32Array(1))[0]
          : Math.floor(Math.random() * 4294967296);
      queuePatch({ seed: s >>> 0 }, true);
    });
  }

  const faceReadout = panelEl.querySelector("[data-face-readout]");
  const faceStepper = panelEl.querySelector("[data-face-stepper]");
  const saveBtn = panelEl.querySelector("#btn-save");
  const openBtn = panelEl.querySelector("#btn-open");
  const materialSel = panelEl.querySelector("[data-material]");
  const massReadout = panelEl.querySelector("[data-mass-readout]");

  /** @type {{ sides: number, label: string, indices: number[] }[]} */
  let families = [];
  let familyIndex = 0;
  /** @type {ReturnType<typeof setTimeout>|null} */
  let copyFeedbackTimer = null;
  let lastVolumeCm3 = null;
  let pinnedEdgeText = "";
  /** @type {object|null} last state shown, for the tab captions */
  let lastState = null;
  /** The job in use; null means Print. @type {object|null} */
  let job = null;
  /** What Print's status says, from the last result. */
  let printStatus = { headline: "", warnings: [], fixes: [], geometry: [] };
  /** The latest build's errors, which outrank everything else on the line. */
  let statusErrors = [];
  /** What a job's status says, in place of Print's; null in Print. @type {object|null} */
  let jobStatus = null;
  /** The face the stepper shows in place of the resting face (Fold's net centre); null for the resting face. */
  let faceShown = null;

  saveBtn?.addEventListener("click", () => handlers.onSave());
  openBtn?.addEventListener("click", () => handlers.onOpen?.());

  materialSel?.addEventListener("change", () => {
    handlers.onMaterial?.(materialSel.value);
    updateMassReadout();
  });

  function updateMassReadout() {
    if (!massReadout) return;
    if (lastVolumeCm3 == null || !materialSel) {
      massReadout.textContent = "—";
      return;
    }
    const density = Number(materialSel.selectedOptions[0]?.dataset.density);
    if (!Number.isFinite(density)) {
      massReadout.textContent = "—";
      return;
    }
    massReadout.textContent = `${fmt(lastVolumeCm3 * density)} g`;
  }

  faceStepper?.querySelector("[data-face-prev]")?.addEventListener("click", () => {
    stepFace(-1);
  });
  faceStepper?.querySelector("[data-face-next]")?.addEventListener("click", () => {
    stepFace(1);
  });
  faceStepper?.querySelector("[data-face-family]")?.addEventListener("click", () => {
    if (families.length < 2) return;
    familyIndex = (familyIndex + 1) % families.length;
    const faceIndex = families[familyIndex].indices[0];
    queuePatch({ faceIndex }, true);
  });

  function stepFace(delta) {
    if (!families.length) return;
    const loc = locateFace(families, Number(faceReadout?.dataset.faceIndex ?? 0));
    familyIndex = loc.familyIndex;
    const cur = families[familyIndex];
    const n = cur.indices.length;
    const nextK = (loc.indexInFamily + delta + n) % n;
    queuePatch({ faceIndex: cur.indices[nextK] }, true);
  }

  /** The fix buttons a problem offers, as `{ label, patch }`. */
  function fixButton({ label, patch }) {
    const btn = el("button", { type: "button", className: "control-fix", textContent: label });
    btn.addEventListener("click", () => handlers.onPatch(patch, { commit: true }));
    return btn;
  }

  function paintStatus() {
    if (!strip) return;
    const shown = jobStatus ?? printStatus;
    const failed = statusErrors.length > 0;
    stripHead.textContent = failed ? stripErrorText(statusErrors) : shown.error ?? shown.headline + (jobStatus ? "" : pinnedEdgeText);
    stripHead.classList.toggle("err", failed || !!shown.error);
    const warnings = failed ? [] : shown.warnings;
    const fixes = failed
      ? statusErrors.map((e) => fixPatch(e, CONTROL_DEFS)).filter(Boolean).slice(0, 1).map((f) => ({ ...f, label: `Use ${f.label}` }))
      : shown.fixes;
    stripProblem.replaceChildren();
    stripProblem.hidden = !warnings.length && !fixes.length;
    if (warnings.length) {
      stripProblem.append(el("span", { className: "status-warning", title: warnings.join("\n"), textContent: warningLine(warnings) }));
    }
    stripProblem.append(...fixes.map(fixButton));

    const marks = markedTabs(failed ? statusErrors : shown.problems, fixes);
    for (const [id, tab] of tabs) {
      if (marks.has(id)) tab.button.dataset.marked = "1";
      else tab.button.removeAttribute("data-marked");
      tab.note.textContent = marks.has(id) ? (failed ? ", has an error" : ", has a warning") : "";
    }

    geometry.replaceChildren();
    // A failed build's measurements would be the last good model's.
    const lines = failed ? [] : shown.geometry;
    if (lines.length) {
      geometry.append(el("div", { className: "group-subheader", textContent: "Geometry" }));
      for (const line of lines) geometry.append(el("div", { className: "file-geometry-line", textContent: line }));
    }
    if (warnings.length) {
      geometry.append(el("div", { className: "group-subheader", textContent: "Warnings" }));
      for (const w of warnings) geometry.append(el("p", { className: "hint status-warning", textContent: w }));
    }
  }

  function paintCaptions() {
    if (!lastState) return;
    const words = tabCaptions({ state: lastState, job, fileCount: files.length });
    for (const [id, tab] of tabs) tab.caption.textContent = words[id] ?? "";
  }

  function setSegment(key, value) {
    panelEl.querySelectorAll(`[data-seg-key="${key}"]`).forEach((btn) => {
      btn.setAttribute(
        "aria-pressed",
        btn.getAttribute("data-seg-value") === String(value) ? "true" : "false",
      );
    });
  }

  return {
    setResult(result, { limits, invalid, warnings, warningKeys } = {}) {
      const state = result?.state;
      const metrics = result?.metrics;
      const validation = result?.validation;
      const lim = limits || metrics?.limits;
      // Ranges first: the values below are placed against this shape's
      // limits, not the previous one's.
      if (lim) applyLimits(lim, ranges, limitLabels, CONTROL_DEFS);

      if (state) {
        lastState = state;
        paintCaptions();
        circumdiameter = state.circumdiameterMm;
        applyStateToControls(state, inputs, ranges, controlRoots, CONTROL_DEFS);
        setSegment("depth", state.depth);
        setSegment("openings", String(!!state.openings));
        setSegment("openingStyle", state.openingStyle);
        setSegment("openingAxis", state.openingAxis);
        setSegment("breakOut", String(!!state.breakOut));
        setSegment("wallMode", state.wallMode);
        setSegment("dual", String(!!state.dual));
        setSegment("edgeDiv", state.edgeDiv);
        setSegment("subdiv", state.subdiv);
        setSegment("subdivStyle", state.subdivStyle);
        setSegment("jitterMode", state.jitterMode);
        if (jitterSummary) {
          jitterSummary.textContent =
            state.jitter > 0 ? `${fmt(state.jitter)} % · ${state.jitterMode}` : "off";
        }
        if (advancedSummary) {
          const notes = [`${state.wallMode} wall`];
          if (state.openingAxis === "through" && state.breakOut) notes.push("break out");
          advancedSummary.textContent = notes.join(" · ");
        }
        const customTag = panelEl.querySelector('[data-custom-key="edgeDiv"]');
        if (customTag) {
          const custom = qualityLevelFor(state.edgeDiv) == null;
          customTag.hidden = !custom;
          customTag.textContent = custom ? `custom · ${state.edgeDiv}` : "";
        }
        const edgeInput = inputs.get("edgeLengthMm");
        if (edgeInput) {
          edgeInput.readOnly = isEdgeInputReadOnly(state);
          edgeInput.classList.toggle("is-readout", edgeInput.readOnly);
        }
      }

      if (result?.skeleton?.faces) {
        families = faceFamilies(result.skeleton.faces);
        const fi = faceShown ?? state?.faceIndex ?? 0;
        const loc = locateFace(families, fi);
        familyIndex = loc.familyIndex;
        updateFaceStepper(faceStepper, faceReadout, loc, families.length > 1);
      }

      // Cut and Fold build no shell: their edge lengths come with the shape.
      const edgeMm = metrics?.edgeMm ?? result?.edgeMm;
      if (edgeMm) {
        edgeMean = edgeMm.mean;
        const edgeInput = inputs.get("edgeLengthMm");
        if (edgeInput && document.activeElement !== edgeInput) {
          edgeInput.value = fmtInput(edgeMm.mean);
        }
      }
      if (metrics) {
        lastVolumeCm3 = metrics.volumeCm3;
        updateMassReadout();
        const problems = validation?.warnings ?? [];
        printStatus = {
          headline: statusHeadline(metrics),
          warnings: [...(warnings ?? []), ...problems.map((w) => w.message)],
          // The edit's own warnings mark the tabs of the settings they changed.
          problems: [...(warningKeys ?? []).map((key) => ({ key, message: warnings.join(" · ") })), ...problems],
          fixes: [],
          geometry: geometryLines(metrics),
        };
      }
      statusErrors = invalid && validation ? validation.errors : [];
      paintStatus();

      for (const [, node] of errNodes) node.textContent = "";
      for (const [, root] of controlRoots) root.classList.remove("has-error");
      if (validation && !validation.ok) {
        for (const err of validation.errors) {
          const at = err.key === "borderMm" ? "borderFraction" : err.key;
          const root = controlRoots.get(at);
          const msg = errNodes.get(at);
          if (root) root.classList.add("has-error");
          if (!msg) continue;
          msg.textContent = `▲ ${err.message}`;
          const fix = fixPatch(err, CONTROL_DEFS);
          if (fix) {
            const btn = el("button", {
              type: "button",
              className: "control-fix",
              textContent: `Use ${fix.label}`,
            });
            btn.addEventListener("click", () => handlers.onPatch(fix.patch, { commit: true }));
            msg.append(" ", btn);
          }
        }
      }
    },

    setHeavy(on) {
      sched.setHeavy(!!on);
    },

    /**
     * Drop the edits the panel still holds: a drag step waiting for its
     * throttle or its pause, and a patch waiting for its frame. They were
     * made on a design that has since been replaced. A release that follows
     * commits the control's value as it stands then.
     */
    dropPendingEdits() {
      sched.cancel();
      if (raf != null) {
        cancelAnimationFrame(raf);
        raf = null;
      }
      pendingPatch = null;
    },

    /**
     * Show this face in the face stepper in place of the resting face, as
     * Fold's net centre does; null goes back to the resting face.
     * @param {number|null} faceIndex
     */
    showFace(faceIndex) {
      faceShown = faceIndex;
      if (!families.length) return;
      const loc = locateFace(families, faceShown ?? lastState?.faceIndex ?? 0);
      familyIndex = loc.familyIndex;
      updateFaceStepper(faceStepper, faceReadout, loc, families.length > 1);
    },

    /** The job in use, for the Build caption; null means Print. */
    setJob(next) {
      job = next;
      paintCaptions();
    },

    /**
     * What a job's status says, in place of Print's; null goes back to it.
     * @param {{ headline: string, error?: string, warnings: string[], problems?: { key?: string, message: string }[], fixes: { label: string, patch: object }[], geometry: string[] } | null} status
     */
    setJobStatus(status) {
      jobStatus = status;
      paintStatus();
    },

    /**
     * What this design makes, for the Files tab: each group's rows, then a
     * button for all of them. The last group is the model.
     * @param {{ intro?: string, files: { group: string, name: string, detail: string, thumb?: () => string, run: () => void }[], note?: string }} view
     */
    setFiles({ intro = "", files: next, note = "" }) {
      files = next;
      fileIntro.textContent = intro;
      fileIntro.hidden = !intro;
      fileList.replaceChildren();
      if (!files.length) fileList.append(el("p", { className: "hint", textContent: "Nothing to export until the design builds." }));
      const groups = [...new Set(files.map((f) => f.group))];
      groups.forEach((group, k) => {
        const batch = files.filter((f) => f.group === group);
        fileList.append(el("div", { className: "group-subheader", textContent: group }), ...batch.map(fileRow));
        if (batch.length < 2) return;
        const all = el("button", { type: "button", className: `btn${k === groups.length - 1 ? " btn-accent" : ""}`, textContent: `Download ${group.toLowerCase()} (${batch.length})` });
        // Staggered: browsers coalesce or block clicks in the same tick.
        all.addEventListener("click", () => batch.forEach((f, i) => setTimeout(() => f.run(), i * 200)));
        fileList.append(all);
      });
      fileNote.textContent = note;
      fileNote.hidden = !note;
      paintCaptions();
    },

    selectTab,

    /**
     * With no model on screen, say in the viewport why nothing built and
     * offer the first fix the errors name. Null hides the note.
     * @param {{ errors: { key?: string, message: string, clampTo?: unknown }[] } | null} validation
     */
    setEmptyNote(validation) {
      emptyNote.replaceChildren();
      emptyNote.hidden = !validation?.errors?.length;
      if (emptyNote.hidden) return;
      emptyNote.append(
        el("p", { className: "empty-note-title", textContent: "This design doesn't build" }),
        el("p", { textContent: stripErrorText(validation.errors) }),
      );
      const fix = validation.errors.map((e) => fixPatch(e, CONTROL_DEFS)).find(Boolean);
      if (fix) {
        const btn = el("button", {
          type: "button",
          className: "control-fix",
          textContent: `Use ${fix.label}`,
        });
        btn.addEventListener("click", () => handlers.onPatch(fix.patch, { commit: true }));
        emptyNote.append(btn);
      }
    },

    /** Measured compile duration — scales the live-drag throttle. */
    setCompileMs(ms) {
      sched.setCompileMs(ms);
    },

    setProjectStatus({ name, dirty, canSave, canUndo }) {
      if (name != null && document.activeElement !== nameInput) {
        nameInput.value = name;
      }
      dirtyDot.setAttribute("data-on", dirty ? "1" : "0");
      dirtyLabel.setAttribute("data-on", dirty ? "1" : "0");
      sessionMode.textContent = dirty ? "Edit" : "Browse";
      sessionMode.setAttribute("data-mode", dirty ? "edit" : "browse");
      if (saveBtn) saveBtn.disabled = !canSave;
      undoBtn.disabled = !canUndo || tabBeforeLock != null;
    },

    setSelectedEdge(lengthMm) {
      pinnedEdgeText =
        lengthMm == null ? "" : ` · edge ${fmt(lengthMm)} mm`;
      paintStatus();
    },

    setActionsVisible({ open }) {
      if (openBtn) openBtn.hidden = !open;
    },

    /**
     * Lock the panel for a Split preview, all but Files, where the two
     * halves are. Native `inert` blocks pointer AND keyboard/focus.
     * @param {boolean} on
     */
    setLocked(on) {
      if (on === (tabBeforeLock != null)) return;
      panelEl.dataset.locked = on ? "1" : "0";
      for (const [id, tab] of tabs) if (id !== "files") tab.body.inert = on;
      nameInput.disabled = on;
      undoBtn.disabled = on;
      if (openBtn) openBtn.disabled = on;
      const back = tabBeforeLock;
      tabBeforeLock = on ? activeTab : null;
      selectTab(on ? "files" : back, { remember: false });
    },

    setCopyFeedback(ok) {
      if (copyFeedbackTimer != null) clearTimeout(copyFeedbackTimer);
      shareCopy.textContent = ok ? "Copied" : "Failed";
      shareCopy.setAttribute("data-copy", ok ? "ok" : "err");
      copyFeedbackTimer = setTimeout(() => {
        shareCopy.textContent = "Copy";
        shareCopy.removeAttribute("data-copy");
        copyFeedbackTimer = null;
      }, 1600);
    },

    setPresets(list) {
      presetsById.clear();
      presetCards.replaceChildren();
      const items = Array.isArray(list) ? list : [];
      presetSubhead.hidden = items.length === 0;
      for (const p of items) {
        presetsById.set(p.id, p);
        presetCards.appendChild(
          startCard({
            id: p.id,
            label: p.name,
            title: `${p.name} — load as starting points`,
            svg: safeThumb(p.resolved || p.state),
            onStart: (sid) => {
              handlers.onStart?.(sid);
              closeStartChooser();
            },
          }),
        );
      }
    },

    setStartStatus(statuses) {
      refreshCurrentStart(statuses);
      for (const s of statuses || []) {
        const btn = chooser.querySelector(`[data-start-id="${s.id}"]`);
        if (!btn) continue;
        btn.setAttribute("data-active", s.active ? "1" : "0");
        btn.setAttribute("data-edited", s.edited ? "1" : "0");
      }
    },
  };
}

function startCard({ id, label, title, svg, onStart }) {
  const btn = el("button", { type: "button", className: "start-card" });
  btn.setAttribute("data-start-id", id);
  btn.title = title;
  const thumb = el("span", { className: "start-thumb" });
  thumb.setAttribute("aria-hidden", "true");
  thumb.innerHTML = svg;
  btn.append(thumb, el("span", { className: "start-card-label", textContent: label }));
  btn.addEventListener("click", () => onStart?.(id));
  return btn;
}

function safeThumb(state) {
  try {
    return startThumbSvg(state);
  } catch {
    return "";
  }
}

/** Rows only Print has that aren't state: resting face, material, mass. */
function buildPrintRows() {
  const box = el("div", { className: "actions" });
  const faceRow = el("div", { className: "face-row" });
  faceRow.setAttribute("data-face-row", "");
  const faceLabel = el("div", { className: "face-label", textContent: "Rests on" });
  faceLabel.setAttribute("data-face-label", "");
  const stepper = el("div", { className: "face-stepper" });
  stepper.setAttribute("data-face-stepper", "");
  const familyBtn = el("button", {
    type: "button",
    className: "btn-quiet",
    textContent: "triangle",
  });
  familyBtn.setAttribute("data-face-family", "");
  familyBtn.setAttribute("aria-label", "Cycle face family");
  const prev = el("button", { type: "button", className: "btn-quiet", textContent: "←" });
  prev.setAttribute("data-face-prev", "");
  prev.setAttribute("aria-label", "Previous face in family");
  const next = el("button", { type: "button", className: "btn-quiet", textContent: "→" });
  next.setAttribute("data-face-next", "");
  next.setAttribute("aria-label", "Next face in family");
  const readout = el("span", { className: "face-readout", textContent: "—" });
  readout.setAttribute("data-face-readout", "");
  stepper.append(familyBtn, prev, readout, next);
  faceRow.append(faceLabel, stepper);
  faceRow.appendChild(
    el("p", {
      className: "hint",
      textContent: "Click a face on the model, or step within a family.",
    }),
  );
  box.appendChild(faceRow);

  const matRow = el("div", { className: "control-row control-row--material" });
  matRow.appendChild(el("label", { textContent: "Material" }));
  const mat = el("select", { className: "material-select" });
  mat.setAttribute("data-material", "");
  mat.setAttribute("aria-label", "Material density preset");
  for (const m of MATERIAL_PRESETS) {
    const opt = el("option", { value: m.id, textContent: m.label });
    opt.dataset.density = String(m.densityGPerCm3);
    if (m.id === "pla") opt.selected = true;
    mat.appendChild(opt);
  }
  matRow.appendChild(mat);
  box.appendChild(matRow);
  const massRow = el("div", { className: "control-row control-row--material" });
  massRow.appendChild(el("label", { textContent: "Mass (est.)" }));
  const mass = el("span", { className: "mass-readout", textContent: "—" });
  mass.setAttribute("data-mass-readout", "");
  massRow.appendChild(mass);
  box.appendChild(massRow);
  return box;
}

function buildProjectFile() {
  const box = el("div", { className: "actions" });
  box.appendChild(el("div", { className: "group-subheader", textContent: "Project" }));
  const save = el("button", {
    type: "button",
    className: "btn",
    id: "btn-save",
    textContent: "Save",
  });
  const open = el("button", {
    type: "button",
    className: "btn",
    id: "btn-open",
    title: "Open a project file, or drop one anywhere on the page",
    textContent: "Open",
    hidden: true,
  });
  const row = el("div", { className: "file-actions" });
  row.append(save, open);
  box.append(row);
  return box;
}

/** Density presets (g/cm³) for mass estimate — not part of canonical state. */
export const MATERIAL_PRESETS = Object.freeze([
  Object.freeze({ id: "pla", label: "PLA · 1.24", densityGPerCm3: 1.24 }),
  Object.freeze({ id: "petg", label: "PETG · 1.27", densityGPerCm3: 1.27 }),
  Object.freeze({ id: "abs", label: "ABS · 1.04", densityGPerCm3: 1.04 }),
  Object.freeze({ id: "tpu", label: "TPU · 1.21", densityGPerCm3: 1.21 }),
  Object.freeze({ id: "nylon", label: "Nylon · 1.14", densityGPerCm3: 1.14 }),
]);

/**
 * @param {number} volumeCm3
 * @param {number} densityGPerCm3
 */
export function estimateMassG(volumeCm3, densityGPerCm3) {
  if (!Number.isFinite(volumeCm3) || !Number.isFinite(densityGPerCm3)) return null;
  return volumeCm3 * densityGPerCm3;
}

function updateFaceStepper(stepper, readout, loc, multiFamily) {
  if (!stepper || !readout || !loc?.family) return;
  const { family, indexInFamily } = loc;
  readout.textContent = `${indexInFamily + 1} of ${family.indices.length}`;
  readout.dataset.faceIndex = String(family.indices[indexInFamily]);
  const famBtn = stepper.querySelector("[data-face-family]");
  if (famBtn) {
    famBtn.textContent = family.label;
    famBtn.disabled = !multiFamily;
  }
}


/** Error keys that no control carries, named after the control they belong to. */
const ERROR_LABELS = new Map([
  ...CONTROL_DEFS.map((d) => [d.key, d.label]),
  ["borderMm", "Border"],
  ["base", "Shape"],
  ["faceIndex", "Face"],
]);

/**
 * Status-strip text for failed builds: each message under the panel label
 * of the control it concerns, unless the message already starts with it.
 * @param {{ key?: string, message: string }[]} errors
 */
export function stripErrorText(errors) {
  return errors
    .map((e) => {
      const label = ERROR_LABELS.get(e.key);
      return label && !e.message.startsWith(label) ? `${label}: ${e.message}` : e.message;
    })
    .join("\n");
}
