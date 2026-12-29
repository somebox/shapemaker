/**
 * Adapter only: events → state → compile → viewer / export.
 * Must not branch on pipeline stages.
 */

import { compile, compileShapeView, faceSkeletons, limitsForState, restOnFace } from "./compile.js";
import { shapeMeasures } from "./metrics.js";
import { createViewer } from "./viewer.js";
import { produce, pinnedArtifacts } from "./production/index.js";
import { createPanel, normalizePatch } from "./ui.js";
import { serializeProjectV1, parseProject } from "./project-format.js";
import { acceptDrops } from "./drop.js";
import { normalizeState, statesEqual } from "./schema.js";
import { encodeHash, decodeHash, withJob } from "./hashcodec.js";
import { nextHistoryAction } from "./history.js";
import {
  canSaveProject,
  classifyOpen,
  shouldEstablishCleanBaseline,
  sessionHistoryPayload,
  restoreSessionFromPopstate,
  depthAfterPopstate,
} from "./session.js";
import { adaptStateForBase } from "./adapt-base.js";
import { isKnownBase } from "./bases.js";
import { shellSkeletonForBase, scaleSkeleton } from "./pipeline.js";
import { computeLimits } from "./limits.js";
import { parsePresetsEnvelope } from "./presets.js";
import { startFromRecipe, startStatuses } from "./starts.js";
import { computeOrientation, followFace } from "./orient.js";
import { HEAVY_COMPILE_MS, createBadgeQueue, measuredCompileMs, predictedCompileMs, runsBehindBadge } from "./perf.js";
import { computePrintRisk } from "./metrics.js";
import { VERSION } from "./version.js";
import { csgReady, loadCsg, needsCsg } from "./solid/csg.js";
import {
  placeMesh,
  rankSplitOrientations,
  splitMeshAtPlane,
  splitAtOrientation,
  chooseSplit,
  halfExportMatrices,
  overhangProjection,
} from "./split.js";
import {
  createChrome,
  maybeShowFirstVisit,
} from "./onboarding.js";

const appEl = document.getElementById("app");
const canvasHost = document.getElementById("canvas-host");
const panelEl = document.getElementById("panel");

const chrome = createChrome({
  version: VERSION,
  onHelp() {
    chrome.openOnboarding();
  },
});
appEl?.prepend(chrome.header);
document.body.appendChild(chrome.dialog);

/** @type {ReturnType<typeof compile> | null} */
let last = null;
/** @type {object} */
let draft = normalizeState({});
let projectName = "Untitled";
/** @type {object} */
let cleanState = normalizeState({});
let cleanName = "Untitled";
/** @type {object|null} */
let lastLimits = null;
/** Ignore popstate we ourselves caused via replace/push. */
let applyingHistory = false;
/** Whether the current history entry is the live preview for an edit. */
let liveHistoryEdit = false;
/** Whether the draft, rather than merely the last preview, compiles. */
let draftValid = false;
/** Last hash we wrote — canonical-equality gate. */
let lastWrittenHash = "";
/** @type {{ id: string, name: string, state: object, resolved: object }[]} */
let presets = [];
/** Same-document push depth — Undo must not leave the app. */
let sessionPushDepth = 0;
/** Session-only split preview (never in STATE_KEYS / URL). */
let splitActive = false;
/** A project's production block, kept so saving it again doesn't lose it. */
let openedProduction = null;
/** The Cut and Fold modes in the Build and Files tabs. */
let sheetMode = null;
/** The job as last saved or opened, so a job edit marks the project modified. */
let cleanJob = null;
/** Set while Open or Undo swaps the job: no entry takes it in passing. */
let swappingJob = false;
/** Counts Opens, so history knows which entries one separates. */
// Seeded by the clock: entries from before a reload are another Open.
let openCount = Date.now();
let openId = openCount;

/**
 * A clicked or stepped face: Print turns the model to rest on it, Fold
 * centres the first net on it and leaves the model where it is, and Cut,
 * which has no face to choose, ignores it.
 */
function pickFace(faceIndex) {
  // A Fold pick lays out the model on screen: not while the draft fails.
  if (sheetMode?.takesFace()) {
    if (draftValid) sheetMode.pickFace(faceIndex);
  }
  else if (!sheetMode?.job()) applyPatch({ faceIndex }, true);
}
/** @type {{ a: object, b: object, planeZ: number, gapMm: number } | null} */
let splitData = null;
/** @type {{ list: object[], index: number } | null} session reorient cycle */
let splitOrients = null;

const fileInput = document.createElement("input");
fileInput.type = "file";
fileInput.accept = ".json,.shapemaker.json,application/json";
fileInput.hidden = true;
document.body.appendChild(fileInput);

/** @type {ReturnType<typeof createPanel>} */
let ui;
/** @type {number|null} */
let pinnedEdgeMm = null;

const viewer = createViewer(canvasHost, {
  onFacePick(faceIndex) {
    if (splitActive) return;
    pickFace(faceIndex);
    viewer.setFocusFaces([faceIndex]);
  },
  onEdgeHover(info) {
    if (info) ui?.setSelectedEdge(info.lengthMm);
    else ui?.setSelectedEdge(pinnedEdgeMm);
  },
  onEdgeSelect(info) {
    pinnedEdgeMm = info?.lengthMm ?? null;
    ui?.setSelectedEdge(pinnedEdgeMm);
  },
  onSplitToggle(on) {
    if (on) enableSplit();
    else disableSplit();
  },
  onSplitReorient() {
    // Cycle session-only placements ranked by projected overhang.
    // Canonical faceIndex / hash / history stay put; the pose reverts
    // when Split turns off.
    if (!splitActive || !last?.skeleton || !last?.mesh) return;
    if (!splitOrients) {
      splitOrients = {
        list: rankSplitOrientations(last.skeleton, {
          mesh: last.mesh,
          canonicalMatrix: last.orientation.matrix,
        }),
        index: -1,
      };
    }
    const { list } = splitOrients;
    for (let tries = 0; tries < list.length; tries++) {
      const keep = splitOrients;
      keep.index = (keep.index + 1) % list.length;
      const data = splitAtOrientation(last.mesh, last.skeleton, list[keep.index].matrix);
      splitOrients = keep;
      if (data) {
        splitData = data;
        splitActive = true;
        viewer.setSplitPreview(splitData);
        refreshFiles();
        return;
      }
    }
  },
  onSplitPlane(index) {
    if (!splitActive || !splitData?.planes || !last?.mesh) return;
    const cand = splitData.planes[index];
    if (!cand) return;
    try {
      const placed = placeMesh(last.mesh, splitData.matrix);
      const { a, b, planeZ } = splitMeshAtPlane(placed, cand.planeZ);
      const { matrixA, matrixB } = halfExportMatrices(planeZ);
      splitData = {
        ...splitData,
        a,
        b,
        planeZ,
        planeIndex: index,
        overhang: {
          a: overhangProjection(a, matrixA),
          b: overhangProjection(b, matrixB),
        },
      };
      viewer.setSplitPreview(splitData);
      refreshFiles();
    } catch {
      // Keep the last sealed preview — never show an unprintable half.
    }
  },
});

ui = createPanel(panelEl, {
  onPatch(patch, { commit }) {
    if (splitActive) return;
    // The face stepper: in Fold it moves the net's centre, not the model.
    const keys = Object.keys(patch);
    if (keys.length === 1 && keys[0] === "faceIndex" && sheetMode?.takesFace()) {
      pickFace(patch.faceIndex);
      viewer.setFocusFaces([patch.faceIndex]);
      return;
    }
    applyPatch(patch, commit);
  },
  onNameChange(name) {
    if (splitActive) return;
    projectName = name;
    refreshHistoryPayload();
    updateProjectStatus();
  },
  onSave() {
    if (!canSaveProject({ draftValid, last })) return;
    saveProject(last.state, jobToSave(), `${safeName(projectName)}.shapemaker.json`);
  },
  onOpen() {
    if (splitActive) return;
    fileInput.value = "";
    fileInput.click();
  },
  onStart(id) {
    if (splitActive) return;
    applyStart(id);
  },
  onUndo() {
    if (splitActive) return;
    if (sessionPushDepth > 0) history.back();
  },
  onCopyLink() {
    // Ensure the URL reflects the current valid state without adding history.
    if (draftValid && last?.state) writeUrl(encodeHash(last.state), "replace");
    const url = location.href;
    const done = (ok) => ui.setCopyFeedback(ok);
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(url).then(() => done(true)).catch(() => {
        done(fallbackCopy(url));
      });
    } else {
      done(fallbackCopy(url));
    }
  },
  onPrepareShare() {
    if (draftValid && last?.state) writeUrl(encodeHash(last.state), "replace");
  },
  onMaterial() {
    /* mass readout updates inside the panel */
  },
});

/**
 * Shared blob → download path for Save / STL / SVG.
 * @param {BlobPart} data
 * @param {string} filename
 * @param {string} mime
 */
function downloadBlob(data, filename, mime) {
  const blob = data instanceof Blob ? data : new Blob([data], { type: mime });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

function downloadText(text, filename) {
  downloadBlob(text, filename, "application/json");
}

/** The view the line drawing is taken from. */
function viewCamera() {
  const cam = viewer.camera;
  const tgt = viewer.controls.target;
  return {
    position: { x: cam.position.x, y: cam.position.y, z: cam.position.z },
    target: { x: tgt.x, y: tgt.y, z: tgt.z },
    up: { x: cam.up.x, y: cam.up.y, z: cam.up.z },
    near: cam.near,
  };
}

function jobToSave() {
  return sheetMode ? sheetMode.savedJob() : openedProduction;
}

/** Download the project. What's in the file is what counts as saved. */
function saveProject(state, job, filename) {
  downloadText(serializeProjectV1({ name: projectName, state, production: job }), filename);
  cleanState = normalizeState(state);
  cleanJob = sheetMode ? job : null;
  cleanName = projectName;
  refreshHistoryPayload();
  updateProjectStatus();
}

/** Print's files, fixed to the model and cut on screen. */
function printFiles() {
  if (!draftValid || !last?.metrics) return [];
  const { state } = last, job = jobToSave();
  const prod = produce(last, { process: "print" });
  return pinnedArtifacts(prod, { split: splitActive ? splitData : null, view: viewCamera }).map((f) => ({
    ...f,
    run() {
      if (f.id === "project") return saveProject(state, job, f.name);
      const file = f.atDownload();
      downloadBlob(file.bytes(), file.name, file.mime);
    },
  }));
}

/** In Cut and Fold the sheet mode owns the list. */
function refreshFiles() {
  if (!sheetMode?.job()) ui.setFiles({ files: printFiles() });
}

/** A failed rebuild: no files are offered for the last good model. */
function dropFiles() {
  if (sheetMode?.job()) sheetMode.onInvalid();
  else refreshFiles();
}

/**
 * Overhang-ranked search. Canonical rest is a candidate, not the default.
 */
function enableSplit() {
  if (!draftValid || !last?.mesh) {
    console.warn("split: fix errors first");
    viewer.setSplitPreview(null);
    return;
  }
  const data = chooseSplit(last.mesh, last.skeleton, last.orientation.matrix);
  if (data) {
    splitData = data;
    splitOrients = { list: data.orients, index: data.orientIndex };
    splitActive = true;
    ui.setLocked(true);
    viewer.setSplitPreview(splitData);
    refreshFiles();
  } else {
    splitActive = false;
    splitData = null;
    splitOrients = null;
    ui.setLocked(false);
    viewer.setSplitPreview(null);
    viewer.setSplitNote("No clean cut found — adjust the shape and retry");
  }
}

function disableSplit() {
  splitActive = false;
  splitData = null;
  splitOrients = null;
  ui.setLocked(false);
  viewer.setSplitPreview(null);
  refreshFiles();
}


ui.setActionsVisible({ open: true });

fetch(new URL("../presets.json", import.meta.url))
  .then((r) => r.json())
  .then((raw) => {
    const parsed = parsePresetsEnvelope(raw);
    if (!parsed.ok) {
      console.warn("presets:", parsed.error);
      return;
    }
    presets = parsed.presets;
    ui.setPresets(presets);
    updateProjectStatus();
  })
  .catch((err) => console.warn("presets:", err));

fileInput.addEventListener("change", () => {
  const file = fileInput.files?.[0];
  if (file) openFile(file);
});
acceptDrops(window, document.getElementById("drop-cover"), {
  canOpen: () => !splitActive,
  onFile: openFile,
  onOther: () => rejectFile("Drop a .shapemaker.json project file to open it"),
});

/** @param {File} file */
async function openFile(file) {
  let text;
  try {
    text = await file.text();
  } catch (err) {
    console.warn("open project:", err);
    rejectFile("Could not read that file");
    return;
  }
  openProjectText(text);
}

/** Say why a file didn't open. The design on screen stays. */
function rejectFile(message) {
  if (!last) ui.setEmptyNote({ errors: [{ key: "project", message }] });
  ui.setResult(
    {
      validation: { ok: false, errors: [{ key: "project", message }], warnings: [] },
      state: draft,
      metrics: null,
    },
    { limits: null, invalid: true },
  );
  updateProjectStatus();
}

/**
 * Start strip (built-in point packs + named presets) — full recipe hard reset.
 * Same session path as Open; one history push via regenerate(commit).
 * @param {string} id  base id or preset id
 */
function applyStart(id) {
  const start = startFromRecipe(id, presets);
  if (!start) return;
  // A new shape keeps the job in hand: browsing starts doesn't leave Cut.
  const text = serializeProjectV1({
    name: start.name,
    state: start.state,
    // Fold's net centre was a face of the old shape.
    production: withoutNetCentre(sheetMode?.job()),
  });
  openProjectText(text);
}

function withoutNetCentre(job) {
  if (!job?.fold) return job;
  const { rootFace: _, ...fold } = job.fold;
  return { ...job, fold };
}

/**
 * Open / start apply — shared session mutation path.
 * @param {string} text
 */
function openProjectText(text) {
  const parsed = parseProject(text);
  // A later Open wins over one still waiting for the Through library.
  const request = ++openRequest;
  if (parsed.ok) {
    whenCsgReady(parsed.state, () => {
      if (request === openRequest) openParsed(parsed);
    }, parsed.project.production?.process ?? "print");
  }
  else openParsed(parsed);
}

/** @param {ReturnType<typeof parseProject>} parsed */
function openParsed(parsed) {
  // Check the shape the way its own process builds it: a Cut or Fold
  // project needs no printable shell.
  const process = parsed.ok ? parsed.project.production?.process : null;
  const check = parsed.ok ? (process === "cut" || process === "fold" ? compileShapeView : compile)(parsed.state) : null;
  const decision = classifyOpen({
    parseOk: parsed.ok,
    compileOk: Boolean(check?.validation?.ok),
  });

  if (decision !== "accept") {
    const message =
      decision === "reject-parse"
        ? parsed.error
        : check.validation.errors[0]?.message || "Project failed to compile";
    rejectFile(message);
    return;
  }

  const prevName = projectName;
  const prevDraft = draft;
  const prevClean = cleanState;
  const prevCleanName = cleanName;
  const prevProduction = openedProduction;
  const prevJob = sheetMode?.savedJob() ?? null;
  const prevCleanJob = cleanJob;
  // The entry being left keeps the job in hand, so Undo comes back to it.
  refreshHistoryPayload();

  const prevOpenId = openId;
  // An edit still waiting was the old design's.
  dropWaitingEdits();
  projectName = parsed.project.name || "Untitled";
  openId = ++openCount;
  openedProduction = parsed.project.production ?? null;
  swappingJob = true;
  sheetMode?.setJob(openedProduction);
  swappingJob = false;
  draft = normalizeState(parsed.state);
  const depthBefore = sessionPushDepth;
  regenerate({ forceFrame: true, commit: true });
  if (
    shouldEstablishCleanBaseline({
      openAccepted: true,
      regenerateOk: draftValid && !!last?.state,
    })
  ) {
    cleanState = normalizeState(last.state);
    cleanName = projectName;
    cleanJob = sheetMode?.savedJob() ?? null;
    // Same shape, another job: the URL didn't move, but Undo must still step back.
    const jobOnly = sessionPushDepth === depthBefore && JSON.stringify(sheetMode?.savedJob() ?? null) !== JSON.stringify(prevJob);
    if (jobOnly) writeUrl(encodeHash(last.state), "push");
    // regenerate pushed this entry before the baseline existed — rewrite it.
    else refreshHistoryPayload();
    updateProjectStatus();
    return;
  }
  projectName = prevName;
  draft = prevDraft;
  cleanState = prevClean;
  cleanName = prevCleanName;
  openedProduction = prevProduction;
  openId = prevOpenId;
  cleanJob = prevCleanJob;
  swappingJob = true;
  sheetMode?.setJob(prevJob);
  swappingJob = false;
  updateProjectStatus();
}

window.addEventListener("popstate", () => {
  if (applyingHistory) return;
  sessionPushDepth = depthAfterPopstate({
    historyState: history.state,
    previousDepth: sessionPushDepth,
  });
  const restored = restoreSessionFromPopstate({
    decoded: decodeHash(location.hash),
    historyState: history.state,
  });
  if (!restored.ok) return;
  // Across an Open the entry's own job decides what gets built, and so does a
  // new link's.
  const linked = restored.projectName == null && restored.job != null;
  const process = linked || (restored.openId !== undefined && restored.openId !== openId)
    ? restored.job?.process ?? "print"
    : currentProcess();
  // An edit still waiting belongs to the entry being left.
  dropWaitingEdits();
  whenCsgReady(restored.draft, () => {
    liveHistoryEdit = false;
    // The old draft stayed editable if this waited for the library, and an
    // edit made meanwhile may still be waiting too.
    dropWaitingEdits();
    draft = restored.draft;
    if (restored.projectName != null) {
      projectName = restored.projectName;
      cleanName = restored.cleanName;
      cleanState = normalizeState(restored.cleanState);
      const production = restored.production ?? null;
      // Only across an Open: other entries leave the job as it was set. The
      // entry brings back the job it was left with, and its saved baseline.
      const acrossOpen = restored.openId !== undefined
        ? restored.openId !== openId
        : JSON.stringify(production) !== JSON.stringify(openedProduction);
      if (acrossOpen) {
        swappingJob = true;
        sheetMode?.setJob(restored.job);
        swappingJob = false;
        cleanJob = restored.cleanJob !== undefined ? restored.cleanJob : sheetMode?.savedJob() ?? null;
      }
      openedProduction = production;
      if (restored.openId !== undefined) openId = restored.openId;
    } else if (linked) {
      // As with an Open, going back from here brings back the job before it.
      openId = ++openCount;
      swappingJob = true;
      sheetMode?.setJob(restored.job);
      swappingJob = false;
    }
    regenerate({ forceFrame: false, fromHistory: true });
    updateProjectStatus();
    // The job may have changed since this entry was left; its link has to say so.
    refreshHistoryPayload();
  }, process);
});

/**
 * Keys that change the skeleton or its millimetre limits — edits to them
 * re-run adaptation. Size (and Edge, which writes it) scales every wall and
 * border ceiling with the shape.
 */
const SKELETON_KEYS = [
  "base",
  "circumdiameterMm",
  "seed",
  "points",
  "separation",
  "jitter",
  "jitterMode",
  "dual",
  "truncate",
  "spike",
  "subdiv",
  "subdivStyle",
  "soften",
];

/** Edits that arrived while the mesh library loads, merged; null when none wait. */
let csgWaiting = null;
/** The latest Open; an older one still loading is dropped. */
let openRequest = 0;

/**
 * Drop every edit that has not run yet: one waiting for the library, the
 * ones behind the busy badge, and what the panel still holds of a drag. For
 * when an Open, a start or a step in history replaces the design they were
 * made on; they would otherwise land on the new one.
 */
function dropWaitingEdits() {
  csgWaiting = null;
  badgeQueue.drop();
  ui.dropPendingEdits();
}

/** Run edits that wait for the library now, and drop the wait: for leaving Print. */
function drainCsgWaiting() {
  if (!csgWaiting) return false;
  const { patch, commit } = csgWaiting;
  csgWaiting = null;
  schedulePatch(patch, commit);
  return true;
}

function applyPatch(patch, commit) {
  if (splitActive) return;
  const normalized = normalizePatch(patch);
  // While Through sides load, later edits merge into the waiting one, so a
  // slider dragged meanwhile builds once, not once per step.
  if (csgWaiting) {
    csgWaiting.patch = { ...csgWaiting.patch, ...normalized };
    csgWaiting.commit ||= commit;
    return;
  }
  const prospective = { ...draft, ...normalized };
  if (needsCsgFor(prospective) && !csgReady()) {
    const waiting = { patch: normalized, commit };
    csgWaiting = waiting;
    whenCsgReady(prospective, () => {
      // Drained already, when Cut or Fold took over meanwhile.
      if (csgWaiting !== waiting) return;
      const { patch: merged, commit: anyCommit } = csgWaiting;
      csgWaiting = null;
      schedulePatch(merged, anyCommit);
    });
    return;
  }
  schedulePatch(normalized, commit);
}

/**
 * Run the edit now, or behind the busy badge: when it is predicted heavy,
 * or the draft is refused after a slow compile (runsBehindBadge in perf.js).
 */
function schedulePatch(normalized, commit) {
  // Predict cost BEFORE the adaptation probe: the probe builds the real next
  // skeleton, which for heavy configs is most of the freeze — the busy badge
  // must cover it too, not appear after it. Reshape edits pay for both the
  // probe and the compile, so their estimate doubles.
  const prospective = { ...draft, ...normalized };
  const reshapes = SKELETON_KEYS.some(
    (k) => normalized[k] != null && normalized[k] !== draft[k],
  );
  const est =
    predictedCompileMs(
      lastCompileMs,
      last?.state,
      prospective,
      last?.skeleton?.faces?.length ?? 0,
    ) * (reshapes ? 2 : 1);
  const run = () => applyEdit(normalized, commit);
  if (runsBehindBadge(est, lastCompileMs, draftValid)) badgeQueue.defer(run);
  else run();
}

/** Probe limits, adapt, mutate the draft, and rebuild — the whole edit. */
function applyEdit(patchIn, commit) {
  let normalized = patchIn;
  let warnings = [];
  let reduced = [];

  // Any skeleton-shaping edit (base switch, seed reroll, density, jitter)
  // adapts wall/border to the NEW skeleton's limits — same policy as base
  // change: fix what would fail validation, never taste. Without this, a
  // reroll into a tighter hull lands on an error instead of a shape.
  const reshapes = SKELETON_KEYS.some(
    (k) => normalized[k] != null && normalized[k] !== draft[k],
  );
  // A draft carrying an invalid border (e.g. an old URL where a clamp
  // rounded to 0) heals on the next edit of any kind, not only reshapes.
  const brokenBorder =
    (normalized.openings ?? draft.openings) &&
    !(
      ((normalized.borderMm ?? draft.borderMm) > 0) ||
      ((normalized.borderFraction ?? draft.borderFraction) > 0 &&
        (normalized.borderFraction ?? draft.borderFraction) < 1)
    );
  if (reshapes || brokenBorder) {
    const nextBase = normalized.base ?? draft.base;
    // Guard against a draft carrying an unknown base (e.g. a corrupt URL
    // hash): shellSkeletonForBase would throw a validationError with no
    // catch here. Skip adaptation — the draft is already failing compile.
    if (isKnownBase(nextBase)) {
      const probe = { ...draft, ...normalized, faceIndex: -1 };
      // A skeleton operator can refuse the probe (spike fold, a parent with
      // no clean dual). That is a validation result, not a crash: skip the
      // adaptation and let compile() report it against the control.
      let unit = null;
      try {
        unit = shellSkeletonForBase(nextBase, probe);
      } catch (err) {
        if (!err?.validation) throw err;
      }
      if (unit) {
        const sk = scaleSkeleton(unit, probe.circumdiameterMm / 2);
        const limits = computeLimits(sk, probe);
        const adapted = adaptStateForBase({
          currentState: { ...draft, ...normalized },
          nextBase,
          nextLimits: limits,
        });
        normalized = normalizePatch({ ...normalized, ...adapted.patch });
        warnings = adapted.warnings;
        reduced = adapted.reduced;
      }
    }
  }

  draft = { ...draft, ...normalized };
  regenerate({ commit, warnings, reduced });
}
/**
 * Last measured compile duration; drives the heavy-config policy. A build
 * sets it; a refusal only raises it (measuredCompileMs in perf.js).
 */
let lastCompileMs = 0;

/** Feed a finished compile's duration to the heavy-config policy. */
function noteCompileMs(ms, built) {
  lastCompileMs = measuredCompileMs(ms, built, lastCompileMs);
  ui.setHeavy(lastCompileMs > HEAVY_COMPILE_MS);
  ui.setCompileMs?.(lastCompileMs);
}
const busyEl = document.getElementById("busy");

function setBusy(on) {
  if (busyEl) busyEl.hidden = !on;
}

/** Edits queued behind the busy badge (createBadgeQueue in perf.js). */
const badgeQueue = createBadgeQueue({
  setBusy,
  requestFrame: (fn) => requestAnimationFrame(fn),
  setTimer: (fn, ms) => setTimeout(fn, ms),
});

/**
 * Run `run` now, or once the mesh library has loaded when `state` cuts. The
 * library is fetched on first use; a failed load still runs `run`, so
 * compile() reports the failure against Sides.
 * @param {object} state
 * @param {() => void} run
 */
/** The process the app builds now: Cut and Fold need no shell. */
function currentProcess() {
  return sheetMode?.job()?.process ?? "print";
}

/** Only Print builds the shell, so only Print waits for Through's library. Anything not Cut or Fold is Print, as normalizeJob() reads it. */
function needsCsgFor(state, process = currentProcess()) {
  return process !== "cut" && process !== "fold" && needsCsg(state);
}

function whenCsgReady(state, run, process = currentProcess()) {
  if (!needsCsgFor(state, process) || csgReady()) {
    run();
    return;
  }
  setBusy(true);
  loadCsg()
    .catch((err) => console.error("csg:", err))
    .finally(() => {
      setBusy(false);
      run();
    });
}

/**
 * The control to highlight when the mesh builder hits an internal error:
 * the most failure-prone feature that is switched on.
 */
function internalFailureKey(state) {
  if (state.roundingMm > 0) {
    return { key: "roundingMm", message: "Rounding couldn't be built on this shape — try a smaller value" };
  }
  if (state.subdiv > 0) {
    return { key: "subdiv", message: "This subdivision couldn't be built — try fewer subdivisions" };
  }
  if (state.spike > 0) {
    return { key: "spike", message: "Spike couldn't be built on this shape — try a smaller value" };
  }
  return { key: "base", message: "This shape couldn't be built — try another seed or base" };
}

/** Synchronous rebuild — callers read `last`/`draftValid` right after. */
function regenerate({
  forceFrame = false,
  commit = true,
  fromHistory = false,
  warnings = [],
  reduced = [],
} = {}) {
  if (splitActive) disableSplit();
  const t0 = performance.now();
  let next;
  // Cut and Fold draw their own parts: the shape alone, no printed shell.
  const shapeOnly = !!sheetMode?.job();
  /** A build that threw: the last good model stays, and the panel says what to change. */
  const failed = (err) => {
    console.error("compile:", err);
    draftValid = false;
    viewer.setSplitEnabled(false);
    const suspect = internalFailureKey(draft);
    ui.setResult(
      {
        skeleton: last?.skeleton ?? null,
        mesh: null,
        metrics: last?.metrics ?? null,
        orientation: last?.orientation ?? null,
        validation: {
          ok: false,
          errors: [{
            key: suspect.key,
            stage: "compile",
            message: suspect.message,
          }],
          warnings,
        },
        state: draft,
      },
      { limits: limitsForState(draft) ?? lastLimits, invalid: true, warnings },
    );
    ui.setEmptyNote(last ? null : { errors: [suspect] });
    dropFiles();
    updateProjectStatus();
  };
  try {
    next = shapeOnly ? compileShapeView(draft) : compile(draft);
  } catch (err) {
    failed(err);
    return;
  }
  if (!next.validation.ok) {
    // Most refusals stop before the shell and cost little; one that was
    // slow all the same makes the next edits wait like a slow build.
    noteCompileMs(performance.now() - t0, false);
    draftValid = false;
    viewer.setSplitEnabled(false);
    ui.setResult(next, { limits: next.limits ?? limitsForState(draft) ?? lastLimits, invalid: true, warnings });
    // The last good model stays on screen; with none, the viewport says why.
    ui.setEmptyNote(last ? null : next.validation);
    dropFiles();
    updateProjectStatus();
    // Do not write an invalid hash.
    return;
  }
  noteCompileMs(performance.now() - t0, true);

  // Do not reframe on jitter/seed-only edits. Reframe on force, first mesh,
  // base change, or size change.
  const shouldFrame =
    forceFrame ||
    !last ||
    last.state.base !== next.state.base ||
    last.state.circumdiameterMm !== next.state.circumdiameterMm;

  // Keep the underside stable when distort rebuilds the face list (merge-skip
  // reindexes faces; keeping faceIndex by number rotates the model).
  let stable = next;
  if (
    !forceFrame &&
    last?.skeleton &&
    last.state.base === next.state.base &&
    // A deliberate faceIndex edit (face pick, family stepper) must win;
    // the stability remap is only for rebuilds that reindex faces.
    last.state.faceIndex === next.state.faceIndex &&
    Number.isInteger(last.state.faceIndex) &&
    last.state.faceIndex >= 0 &&
    last.state.faceIndex < last.skeleton.faces.length
  ) {
    // (Layouts with layouts, shapes with shapes: `faceSkeletons`.)
    const [from, to] = faceSkeletons(last, next);
    const mapped = followFace(from, last.state.faceIndex, to);
    if (mapped !== next.state.faceIndex) {
      // Limits and orientation-dependent metrics deliberately stay from
      // compile. A printed shell's STL is written in this pose, so it is
      // checked here as compile checked its own (and placed as compile
      // places it: a print on a form rests on its mesh).
      try {
        stable = shapeOnly
          ? { ...next, orientation: computeOrientation(next.skeleton, mapped), state: { ...next.state, faceIndex: mapped } }
          : restOnFace(next, mapped);
      } catch (err) {
        failed(err);
        return;
      }
      // The shape alone was measured in compile's pose; this is another.
      if (!next.metrics) stable.extentsMm = shapeMeasures(next.skeleton, stable.orientation.matrix).extentsMm;
    }
  }

  draftValid = true;
  viewer.setSplitEnabled(true);
  const prevFace = last?.state?.faceIndex;
  const prevJitter = last?.state?.jitter;
  const prevSeed = last?.state?.seed;
  last = stable;
  draft = { ...stable.state };
  lastLimits = stable.metrics?.limits ?? stable.limits ?? lastLimits;
  const [w, d, h] = stable.metrics?.extentsMm ?? stable.extentsMm;
  viewer.setDimensionCallout({ width: w, depth: d, height: h }, true);
  viewer.setMesh(stable.mesh, stable.orientation, {
    frame: shouldFrame,
    skeleton: stable.skeleton,
    // (Picked and lit where they run on the print: compile.js.)
    edgePaths: stable.printSkeleton?.edgePaths,
    depth: stable.state.depth,
    heightMm: h,
  });
  // Risk comes from compile; the face-remap path changed the orientation,
  // so only there is it re-derived (via the same metrics scan).
  // Print risk is a printed shell's; Cut and Fold have none.
  if (stable.metrics) {
    const printRisk =
      stable === next
        ? stable.metrics.printRisk
        : computePrintRisk(
          stable.printSkeleton ?? stable.skeleton,
          stable.orientation.matrix,
          // (A print on a form rests on its mesh: compile.js.)
          stable.printSkeleton && stable.printSkeleton !== stable.skeleton ? stable.mesh : null,
        );
    viewer.setPrintRisk({
      // (Marked where the print's corners are: compile.js.)
      skeleton: stable.printSkeleton ?? stable.skeleton,
      flatEdgeIndices: printRisk.flatEdgeIndices,
      flatPaths: printRisk.flatPaths ?? null,
      overhangFaceIndices: printRisk.overhangFaceIndices,
    });
  } else {
    viewer.setPrintRisk(null);
  }
  ui.setResult(stable, { limits: lastLimits, warnings, warningKeys: reduced });
  ui.setEmptyNote(null);
  sheetMode?.onResult();
  // Focus on frame or deliberate face pick — not on distort remaps.
  const facePick =
    prevFace != null &&
    stable.state.faceIndex !== prevFace &&
    stable.state.jitter === prevJitter &&
    stable.state.seed === prevSeed;
  if (stable.state.faceIndex >= 0 && (shouldFrame || facePick)) {
    viewer.setFocusFaces([stable.state.faceIndex]);
  }

  if (fromHistory) lastWrittenHash = encodeHash(draft);
  else syncHistory(commit);
  // After the push, so Undo enables on the first edit.
  updateProjectStatus();
}

function syncHistory(commit) {
  if (!last?.state) return;
  const hash = encodeHash(last.state);
  const step = nextHistoryAction({
    commit,
    liveEdit: liveHistoryEdit,
    hash,
    lastWrittenHash,
  });
  liveHistoryEdit = step.liveEdit;
  if (step.action !== "none") writeUrl(hash, step.action);
  else lastWrittenHash = hash;
}

/** The address of a shape with the job in hand. @param {string} hash */
function urlFor(hash) {
  return `${location.pathname}${location.search}#${withJob(hash, sheetMode?.job())}`;
}

/**
 * @param {string} hash  the shape's, without a job: job edits are no steps
 *   for Undo, so they don't count as a change of address
 * @param {'push'|'replace'} action
 */
function writeUrl(hash, action) {
  const url = urlFor(hash);
  if (action === "push") sessionPushDepth += 1;
  const payload = sessionHistoryPayload({
    projectName,
    cleanName,
    cleanState,
    depth: sessionPushDepth,
    production: openedProduction,
    job: sheetMode ? sheetMode.savedJob() : openedProduction,
    cleanJob,
    openId,
  });
  applyingHistory = true;
  if (action === "push") history.pushState(payload, "", url);
  else history.replaceState(payload, "", url);
  lastWrittenHash = hash;
  applyingHistory = false;
}

/**
 * Rewrite the current entry's payload after name, baseline or job changes
 * (Save, rename, Open) — otherwise Undo/Redo re-entering this entry
 * restores the stale values captured when it was pushed. The job goes into
 * its address too, so a reload comes back to it.
 */
function refreshHistoryPayload() {
  applyingHistory = true;
  history.replaceState(
    sessionHistoryPayload({
      projectName,
      cleanName,
      cleanState,
      depth: sessionPushDepth,
      production: openedProduction,
      job: sheetMode ? sheetMode.savedJob() : openedProduction,
      cleanJob,
      openId,
    }),
    "",
    decodeHash(location.hash).ok ? urlFor(location.hash) : location.href,
  );
  applyingHistory = false;
}

function updateProjectStatus() {
  const dirty =
    projectName !== cleanName ||
    !statesEqual(draft, cleanState) ||
    JSON.stringify(sheetMode?.savedJob() ?? null) !== JSON.stringify(cleanJob);
  ui.setProjectStatus({
    name: projectName,
    dirty,
    canSave: canSaveProject({ draftValid, last }),
    canUndo: sessionPushDepth > 0,
  });
  refreshFiles();
  ui.setStartStatus(
    startStatuses({ draft, projectName, presets }),
  );
}

function safeName(name) {
  return name.replace(/[^\w\-]+/g, "_") || "shapemaker";
}

/** @returns {boolean} whether the copy appears to have succeeded */
function fallbackCopy(url) {
  const ta = document.createElement("textarea");
  ta.value = url;
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  ta.remove();
  return ok;
}

// Cut and Fold in the Build and Files tabs (docs/PRODUCTION.md).
{
  const { mountSheetMode } = await import("./sheet-mode.js");
  sheetMode = mountSheetMode({
    viewer,
    ui,
    getLast: () => last,
    download: downloadBlob,
    saveProject,
    printFiles,
    // Print builds the shell and Cut and Fold the shape alone: a switch rebuilds.
    // Even after a failed build: the other process may build this draft, and
    // the URL takes it then. Print may need the Through library first.
    onProcessChange: () => {
      // Edits waiting on Print's library build now, the Cut or Fold way.
      if (currentProcess() !== "print" && drainCsgWaiting()) return;
      whenCsgReady(draft, () => regenerate({ forceFrame: false, commit: true }));
    },
    isDraftValid: () => draftValid,
    onJobChange: () => {
      if (!swappingJob) refreshHistoryPayload();
      updateProjectStatus();
    },
  });
  cleanJob = sheetMode.savedJob();
}

// Boot: prefer URL hash, else defaults. Seed the URL without a live-edit entry.
// Guarded: a non-validation throw out of the boot compile (an internal
// invariant bug) must degrade to a readable error, not a dead interface.
const boot = decodeHash(location.hash);
// The link's own process decides what gets built. Without one it's Print.
if (boot.ok && boot.job) {
  swappingJob = true;
  sheetMode.setJob(boot.job);
  swappingJob = false;
  cleanJob = sheetMode.savedJob();
}
// A link to a Through design waits for the mesh library; a failed load falls
// through to compile(), which reports it against Sides.
if (boot.ok && needsCsgFor(boot.state)) {
  setBusy(true);
  await loadCsg().catch((err) => console.error("csg:", err));
  setBusy(false);
}
try {
  if (boot.ok) {
    draft = boot.state;
    regenerate({ forceFrame: true, fromHistory: true });
    cleanState = normalizeState(draft);
    cleanName = projectName;
  } else {
    regenerate({ forceFrame: true, fromHistory: true });
    if (last?.state) {
      cleanState = normalizeState(last.state);
      draft = { ...last.state };
      writeUrl(encodeHash(last.state), "replace");
    }
  }
} catch (err) {
  console.error("boot:", err);
  ui.setResult(
    {
      validation: {
        ok: false,
        errors: [{
          key: "boot",
          stage: "boot",
          message: "Failed to build the model at startup — clear the URL hash or reload",
        }],
        warnings: [],
      },
      state: draft,
      metrics: null,
    },
    { limits: null, invalid: true },
  );
  ui.setEmptyNote({
    errors: [{ key: "boot", message: "Failed to build the model at startup — clear the URL hash or reload" }],
  });
}
updateProjectStatus();
// The entry this visit landed on takes its job and baseline, not the last visit's.
refreshHistoryPayload();
// A shared link means the visitor came to see a specific shape — never
// interpose the tutorial over it. The header "?" still offers it.
if (!boot.ok) maybeShowFirstVisit(() => chrome.openOnboarding());
