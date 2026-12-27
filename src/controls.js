/**
 * Schema-driven control builders and pure display helpers.
 * DOM builders live here so ui.js stays a session/wiring shell; pure helpers
 * are unit-tested without a browser.
 */

/**
 * @param {number} n
 * @returns {string}
 */
export function fmt(n) {
  return Number.isFinite(n)
    ? (Math.round(n * 10) / 10).toFixed(1).replace(/\.0$/, "")
    : "—";
}

/** Like fmt but keeps two decimals alive for sub-0.1 limit values. */
export function fmt2(n) {
  if (!Number.isFinite(n)) return "—";
  return n < 1 ? String(Math.round(n * 100) / 100) : fmt(n);
}

export function fmtInput(n) {
  return Number.isFinite(n) ? String(Math.round(n * 100) / 100) : "";
}

export function round1(n) {
  return Math.round(n * 10) / 10;
}

/**
 * Clamp a UI value into [lo, hi] when all are finite.
 * @param {number} value
 * @param {number} lo
 * @param {number} hi
 */
export function clampUi(value, lo, hi) {
  if (!Number.isFinite(value)) return value;
  let out = value;
  if (Number.isFinite(lo)) out = Math.max(lo, out);
  if (Number.isFinite(hi)) out = Math.min(hi, out);
  return out;
}

/**
 * Parse a typed value against the field's live bounds. Typing never
 * patches the model; this only decides whether the text is committable
 * and, if not, why — the field highlights the reason until it is fixed.
 * @param {string} text
 * @param {{ min?: number|null, max?: number|null, integer?: boolean }} [opts]
 * @returns {{ ok: true, value: number } | { ok: false, reason: "empty"|"nan"|"integer"|"range" }}
 */
export function parseTyped(text, { min = null, max = null, integer = false } = {}) {
  const t = String(text ?? "").trim();
  if (t === "") return { ok: false, reason: "empty" };
  const n = Number(t);
  if (!Number.isFinite(n)) return { ok: false, reason: "nan" };
  if (integer && !Number.isInteger(n)) return { ok: false, reason: "integer" };
  if (min != null && Number.isFinite(min) && n < min) return { ok: false, reason: "range" };
  if (max != null && Number.isFinite(max) && n > max) return { ok: false, reason: "range" };
  return { ok: true, value: n };
}

/** Human hint for an invalid typed value (shown as the field's tooltip). */
export function typedHint(reason, { min = null, max = null, unit = "", integer = false } = {}) {
  const u = unit ? ` ${unit}` : "";
  const lo = min != null && Number.isFinite(min) ? fmt2(min) : null;
  const hi = max != null && Number.isFinite(max) ? fmt2(max) : null;
  const span =
    lo != null && hi != null ? `${lo}–${hi}${u}`
    : lo != null ? `at least ${lo}${u}`
    : hi != null ? `at most ${hi}${u}`
    : "";
  if (reason === "integer") return `Enter a whole number${span ? ` (${span})` : ""}`;
  if (reason === "range") return `Enter a value between ${span}`.replace("between at", "at");
  return span ? `Enter a number (${span})` : "Enter a number";
}

/**
 * Live-drag scheduler: the model recompiles on a slider drag at most once
 * per interval (scaled from the last compile time), and always once more
 * when the pointer pauses, so the preview catches up the moment the user
 * hesitates instead of stuttering behind every tick. In heavy mode only
 * the pause compiles; release always commits. Timers are injectable so the
 * policy is testable without a browser.
 *
 * @param {{
 *   live: (patch: object) => void,
 *   commit: (patch: object) => void,
 *   now?: () => number,
 *   setTimer?: (fn: () => void, ms: number) => unknown,
 *   clearTimer?: (id: unknown) => void,
 *   minIntervalMs?: number,
 *   maxIntervalMs?: number,
 *   settleMs?: number,
 * }} opts
 */
export function createDragScheduler({
  live,
  commit,
  now = () => performance.now(),
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id),
  minIntervalMs = 50,
  maxIntervalMs = 350,
  settleMs = 120,
}) {
  let intervalMs = minIntervalMs;
  let heavy = false;
  /** @type {object|null} */
  let pending = null;
  let lastLiveAt = -Infinity;
  let throttleTimer = null;
  let settleTimer = null;

  const clearThrottle = () => {
    if (throttleTimer != null) {
      clearTimer(throttleTimer);
      throttleTimer = null;
    }
  };
  const clearSettle = () => {
    if (settleTimer != null) {
      clearTimer(settleTimer);
      settleTimer = null;
    }
  };
  const fireLive = () => {
    if (!pending) return;
    const p = pending;
    pending = null;
    lastLiveAt = now();
    live(p);
  };

  return {
    /** Adapt the throttle to the measured compile cost. */
    setCompileMs(ms) {
      const target = Number.isFinite(ms) ? ms * 1.5 : minIntervalMs;
      intervalMs = clampUi(target, minIntervalMs, maxIntervalMs);
    },
    setHeavy(on) {
      heavy = !!on;
    },
    get intervalMs() {
      return intervalMs;
    },
    get heavy() {
      return heavy;
    },
    /** A drag tick: merge, throttle, and re-arm the pause detector. */
    move(patch) {
      pending = { ...(pending || {}), ...patch };
      clearSettle();
      settleTimer = setTimer(() => {
        settleTimer = null;
        clearThrottle();
        fireLive();
      }, settleMs);
      if (heavy) return;
      const wait = lastLiveAt + intervalMs - now();
      if (wait <= 0) {
        clearThrottle();
        fireLive();
      } else if (throttleTimer == null) {
        throttleTimer = setTimer(() => {
          throttleTimer = null;
          fireLive();
        }, wait);
      }
    },
    /** Drag end: drop pending live work and commit the final value. */
    release(patch) {
      clearThrottle();
      clearSettle();
      const p = { ...(pending || {}), ...(patch || {}) };
      pending = null;
      lastLiveAt = now();
      commit(p);
    },
    /** Drop pending live work and commit nothing: its design was replaced. */
    cancel() {
      clearThrottle();
      clearSettle();
      pending = null;
    },
  };
}

/**
 * Dynamic wall/border/fillet ceiling → slider floor/ceil pair.
 * Tiny-face ceilings can drop below the control default minimum.
 * @param {number} max
 * @param {number} [defMin=0]
 * @returns {{ floor: number, ceil: number }}
 */
export function limitRangeBounds(max, defMin = 0) {
  const ceil = max >= 1 ? round1(max) : Math.max(0.01, Math.floor(max * 100) / 100);
  const floor =
    ceil > defMin ? defMin : Math.max(0.01, Math.floor((ceil / 2) * 100) / 100);
  return { floor, ceil };
}

/** Title/tooltip text for a range control's live limits. */
export function limitTitle(label, floor, ceil, unit = "") {
  const u = unit ? ` ${unit}` : "";
  return `${label}: ${fmt2(floor)}–${fmt2(ceil)}${u}`;
}

/**
 * One-click fix for a validation error that names a value that fits
 * (`clampTo`, in state units). Ranges round down to the control's step so
 * the fix never lands back above the limit.
 * @param {{ key?: string, clampTo?: unknown }} err
 * @param {object[]} defs
 * @returns {{ patch: Record<string, unknown>, label: string } | null}
 */
export function fixPatch(err, defs) {
  // Legacy constant-mm border has no control of its own (it shows under Border).
  const def = err?.key === "borderMm"
    ? { key: "borderMm", type: "range", step: 0.1, unit: "mm" }
    : defs.find((d) => d.key === err?.key);
  if (!def || err.clampTo == null) return null;
  if (def.type === "segments") {
    const opt = def.options?.find((o) => o.value === String(err.clampTo));
    if (!opt) return null;
    const value = def.boolean ? opt.value === "true" : opt.value;
    return { patch: { [def.key]: value }, label: opt.label };
  }
  if (typeof err.clampTo !== "number" || !Number.isFinite(err.clampTo)) return null;
  const unit = def.unit ? ` ${def.unit}` : "";
  // Zero is a deliberate fix ("turn Spike off"), not a rounding casualty.
  if (err.clampTo === 0) return { patch: { [def.key]: 0 }, label: `0${unit}` };
  const ui = stateToUi(def, err.clampTo);
  const step = def.step > 0 ? def.step : 0.01;
  let v = Math.floor(ui / step + 1e-9) * step;
  if (!(v > 0)) v = Math.floor(ui * 100) / 100;
  if (!(v > 0)) return null;
  v = Number(v.toFixed(6));
  return { patch: { [def.key]: uiToState(def, v) }, label: `${fmtInput(v)}${unit}` };
}

export function uiToState(def, uiVal) {
  if (def?.toState) return def.toState(uiVal);
  return uiVal;
}

export function stateToUi(def, stateVal) {
  if (def?.fromState) return def.fromState(stateVal);
  return stateVal;
}

/**
 * @param {string} tag
 * @param {Record<string, unknown>} [props]
 */
export function el(tag, props = {}) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "className") node.className = /** @type {string} */ (v);
    else if (k === "textContent") node.textContent = /** @type {string} */ (v);
    else if (k === "dataset") {
      for (const [dk, dv] of Object.entries(/** @type {object} */ (v))) {
        node.dataset[dk] = String(dv);
      }
    } else if (k === "hidden") node.hidden = !!v;
    else if (v != null) node.setAttribute(k === "htmlFor" ? "for" : k, String(v));
  }
  if (props.htmlFor) node.htmlFor = /** @type {string} */ (props.htmlFor);
  return node;
}

/** The longest run of option labels that still reads at half the panel's width. */
const HALF_FIELD_CHARS = 14;

/**
 * Whether a field takes the panel's full width. Two fit side by side, except
 * a choice with too many or too long options to read at half width, and one
 * that asks for it (`wide`).
 * @param {{ type?: string, kind?: string, wide?: boolean, options?: unknown[] }} def
 *   a ControlDef, or a JOB_DEFS row (whose options are [value, label] pairs)
 */
export function isWideField(def) {
  if (def.wide || def.kind === "board" || def.kind === "bed") return true;
  const options = def.options;
  if (!options) return false;
  const labels = options.map((o) => (Array.isArray(o) ? o[1] : o.label));
  return options.length > 3 || labels.join("").length > HALF_FIELD_CHARS;
}

/**
 * Build one schema-driven control. A range field stacks label and value over
 * its slider; a choice stacks its label over its buttons, or beside them when
 * wide. Limits live in title/aria, not another row.
 *
 * @param {object} def ControlDef
 * @param {Map<string, HTMLInputElement|HTMLSelectElement>} inputs
 * @param {Map<string, HTMLInputElement>} ranges
 * @param {Map<string, HTMLElement>} errNodes
 * @param {Map<string, {min: HTMLElement, max: HTMLElement, titleHost: HTMLElement}>} limitLabels
 */
export function buildControl(def, inputs, ranges, errNodes, limitLabels) {
  const root = el("div", { className: "control", dataset: { key: def.key } });
  if (isWideField(def)) root.dataset.wide = "1";
  // What the control does, on hover anywhere over it.
  if (def.help) root.title = def.help;

  if (def.type === "segments") {
    const row = el("div", { className: "control-row control-row--seg" });
    const label = el("label", { textContent: def.label });
    // Help and option descriptions also sit behind a ? button, which keyboard
    // and touch reach, and describe the buttons to a screen reader.
    const helpId = `help-${def.key}`;
    const described = (def.options || []).filter((o) => o.title);
    const hasHelp = !!def.help || described.length > 0;
    /** @type {HTMLElement|null} */
    let help = null;
    if (def.note || hasHelp) {
      // A short caption on the label's line, so it costs no extra row.
      const head = el("div", { className: "control-head" });
      head.append(label);
      if (def.note) head.append(el("span", { className: "control-note", textContent: def.note }));
      if (hasHelp) {
        const toggle = el("button", { type: "button", className: "control-help-toggle", textContent: "?" });
        toggle.setAttribute("aria-label", `About ${def.label}`);
        toggle.setAttribute("aria-expanded", "false");
        toggle.setAttribute("aria-controls", helpId);
        toggle.addEventListener("click", () => {
          if (!help) return;
          help.hidden = !help.hidden;
          toggle.setAttribute("aria-expanded", String(!help.hidden));
          // Lets the field take the full row while its help is open.
          root.dataset.helpOpen = help.hidden ? "0" : "1";
        });
        head.append(toggle);
      }
      row.appendChild(head);
    } else {
      row.appendChild(label);
    }
    root.appendChild(row);
    const segs = el("div", { className: "segments", role: "group" });
    segs.setAttribute("aria-label", def.label);
    for (const opt of def.options || []) {
      const btn = el("button", {
        type: "button",
        textContent: opt.label,
      });
      if (opt.title) btn.title = opt.title;
      // A hidden element still describes a button that names it directly.
      const ids = [];
      if (def.help) ids.push(`${helpId}-text`);
      if (opt.title) ids.push(`${helpId}-${opt.value}`);
      if (ids.length) btn.setAttribute("aria-describedby", ids.join(" "));
      btn.setAttribute("data-seg-key", def.key);
      btn.setAttribute("data-seg-value", opt.value);
      btn.setAttribute("aria-pressed", "false");
      segs.appendChild(btn);
    }
    if (def.customTag) {
      const tag = el("span", { className: "seg-custom", hidden: true });
      tag.setAttribute("data-custom-key", def.key);
      segs.appendChild(tag);
    }
    row.appendChild(segs);
    if (hasHelp) {
      help = el("div", { className: "control-help hint", id: helpId, hidden: true });
      if (def.help) help.append(el("p", { id: `${helpId}-text`, textContent: def.help }));
      for (const opt of described) {
        help.append(el("p", { id: `${helpId}-${opt.value}`, textContent: `${opt.label}: ${opt.title}` }));
      }
      root.appendChild(help);
    }
  } else if (def.type === "seed") {
    const row = el("div", { className: "control-row control-row--seed" });
    const lab = el("label", { textContent: def.label });
    lab.htmlFor = `ctrl-${def.key}`;
    const num = el("input", {
      type: "number",
      id: `ctrl-${def.key}`,
      step: "1",
      min: "0",
      max: "4294967295",
    });
    const reroll = el("button", {
      type: "button",
      className: "reroll",
      textContent: "↻",
      title: "New seed",
    });
    reroll.setAttribute("aria-label", "New random seed");
    reroll.setAttribute("data-reroll", "");
    inputs.set(def.key, num);
    row.append(lab, num, reroll);
    root.appendChild(row);
  } else if (def.type === "range") {
    const row = el("div", { className: "control-row control-row--range" });
    const lab = el("label", {
      textContent: def.label,
      className: "scrub-label",
    });
    lab.htmlFor = `ctrl-${def.key}`;
    lab.setAttribute("data-scrub-key", def.key);
    lab.title = "Drag to adjust";

    const range = el("input", {
      type: "range",
      min: String(def.min ?? 0),
      max: String(def.max ?? 100),
      step: String(def.step ?? 0.1),
    });
    range.setAttribute("aria-label", def.label);
    ranges.set(def.key, range);

    const valueBox = el("div", { className: "value-box" });
    // Readout is the default; the number field appears only while editing.
    const readout = el("button", {
      type: "button",
      className: "value-readout",
      textContent: "",
    });
    readout.setAttribute("aria-label", `${def.label} value`);
    const num = el("input", {
      type: "number",
      id: `ctrl-${def.key}`,
      className: "value-input",
      step: String(def.step ?? 0.1),
      hidden: true,
    });
    if (def.min != null) num.min = String(def.min);
    if (def.max != null && def.key !== "circumdiameterMm") {
      num.max = String(def.max);
    }
    inputs.set(def.key, num);
    const unit = el("span", { className: "unit", textContent: def.unit || "" });
    valueBox.append(readout, num, unit);

    function showReadout() {
      num.hidden = true;
      readout.hidden = false;
      readout.textContent = num.value;
    }
    function showEditor() {
      readout.hidden = true;
      num.hidden = false;
      num.focus();
      num.select();
    }
    readout.addEventListener("click", (e) => {
      e.preventDefault();
      showEditor();
    });
    // Commit/revert (Enter, Escape, blur validation) is wired by ui.js; the
    // readout repaints from the field AFTER that wiring has settled the
    // value, so an invalid draft never leaks into the readout.
    num.addEventListener("blur", () => setTimeout(showReadout, 0));

    const minL = el("span", { hidden: true, textContent: String(def.min ?? "") });
    const maxL = el("span", { hidden: true, textContent: String(def.max ?? "") });
    limitLabels.set(def.key, { min: minL, max: maxL, titleHost: row });
    row.title = limitTitle(def.label, def.min ?? 0, def.max ?? 100, def.unit || "");

    row.append(lab, range, valueBox, minL, maxL);
    root.appendChild(row);
  } else if (def.type === "number") {
    const row = el("div", { className: "control-row control-row--number" });
    const lab = el("label", { textContent: def.label });
    lab.htmlFor = `ctrl-${def.key}`;
    const num = el("input", {
      type: "number",
      id: `ctrl-${def.key}`,
      step: String(def.step ?? 0.1),
    });
    if (def.min != null) num.min = String(def.min);
    if (def.max != null && def.key !== "circumdiameterMm") {
      num.max = String(def.max);
    }
    inputs.set(def.key, num);
    row.append(lab, num, el("span", { className: "unit", textContent: def.unit || "" }));
    root.appendChild(row);
  }

  const err = el("p", { className: "control-error", id: `err-${def.key}` });
  errNodes.set(def.key, err);
  const input = inputs.get(def.key);
  if (input) input.setAttribute("aria-describedby", err.id);
  root.appendChild(err);
  return root;
}

/**
 * @param {object} lim
 * @param {Map<string, HTMLInputElement>} ranges
 * @param {Map<string, {min: HTMLElement, max: HTMLElement, titleHost?: HTMLElement}>} limitLabels
 * @param {object[]} defs
 */
export function applyLimits(lim, ranges, limitLabels, defs) {
  const map = {
    wallMm: lim.wallMmMax,
    borderFraction: lim.borderFractionMax != null
      ? lim.borderFractionMax * 100
      : null,
    borderMm: lim.borderMmMax,
    filletMm: lim.filletMmMax,
    roundingMm: lim.roundingMmMax,
    spike: lim.spikeMax,
  };
  for (const [key, max] of Object.entries(map)) {
    if (max == null || !Number.isFinite(max)) continue;
    const range = ranges.get(key);
    const labels = limitLabels.get(key);
    const def = defs.find((d) => d.key === key);
    const { floor, ceil } = limitRangeBounds(max, def?.min ?? 0);
    if (range) {
      range.min = String(floor);
      range.max = String(ceil);
      const num = range.ownerDocument.getElementById(`ctrl-${key}`);
      if (num) {
        num.min = String(floor);
        num.max = String(ceil);
      }
    }
    if (labels) {
      labels.min.textContent = fmt2(floor);
      labels.max.textContent = fmt2(ceil);
      if (labels.titleHost) {
        labels.titleHost.title = limitTitle(def?.label || key, floor, ceil, def?.unit || "");
      }
    }
  }
}

/**
 * @param {object} state
 * @param {Map<string, HTMLInputElement|HTMLSelectElement>} inputs
 * @param {Map<string, HTMLInputElement>} ranges
 * @param {Map<string, HTMLElement>} controlRoots
 * @param {object[]} defs
 */
export function applyStateToControls(state, inputs, ranges, controlRoots, defs) {
  for (const def of defs) {
    const root = controlRoots.get(def.key);
    if (root && def.hideWhen) {
      root.setAttribute("data-hidden", def.hideWhen(state) ? "1" : "0");
    }
    // Per-state slider bounds (e.g. globe advertises Density 6–36): keep
    // the control honest so no slider positions are dead for this base.
    if (def.boundsForState) {
      const bounds = def.boundsForState(state);
      const lo = bounds?.min ?? def.min;
      const hi = bounds?.max ?? def.max;
      const range = ranges.get(def.key);
      const input = inputs.get(def.key);
      if (range && lo != null && hi != null) {
        range.min = String(lo);
        range.max = String(hi);
      }
      if (input && lo != null && hi != null) {
        input.min = String(lo);
        input.max = String(hi);
      }
    }
    if (root && def.inertWhen) {
      const inert = !!def.inertWhen(state);
      root.setAttribute("data-inert", inert ? "1" : "0");
      // The ? stays live: its help says what the control would do.
      root.querySelectorAll("input, select, button").forEach((node) => {
        if (node.classList.contains("control-help-toggle")) return;
        /** @type {HTMLInputElement} */ (node).disabled = inert;
      });
    }
    if (def.key === "edgeLengthMm") continue;
    const v = state[def.key];
    if (v === undefined) continue;
    const uiVal = stateToUi(def, v);
    const input = inputs.get(def.key);
    const range = ranges.get(def.key);
    // The thumb can only sit inside the live bounds (limits /
    // boundsForState); the number field shows the real value, so an
    // out-of-range setting reads as what it is next to its error.
    const lo = range != null && range.min !== "" ? Number(range.min) : def.min;
    const hi = range != null && range.max !== "" ? Number(range.max) : def.max;
    const display =
      lo != null &&
      hi != null &&
      Number.isFinite(lo) &&
      Number.isFinite(hi)
        ? clampUi(uiVal, lo, hi)
        : uiVal;
    if (input && document.activeElement !== input) {
      input.value = fmtInput(uiVal);
      // What Escape / an invalid blur revert to.
      input.dataset.committed = fmtInput(uiVal);
      const readout = input.parentElement?.querySelector(".value-readout");
      if (readout && !readout.hidden) readout.textContent = fmtInput(uiVal);
    }
    if (range && document.activeElement !== range) {
      range.value = String(display);
      const readout = range.parentElement?.querySelector(".value-readout");
      if (readout && !readout.hidden) {
        readout.textContent = fmtInput(uiVal);
      }
    }
  }
}
