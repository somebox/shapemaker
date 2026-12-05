/**
 * Interactive-performance policy. When a compile is known to take a while,
 * sliders stop recompiling per drag tick (commit lands on release) and the
 * app shows a busy badge before the blocking work starts, so the UI never
 * looks locked.
 */

/**
 * Threshold in milliseconds. At or below it, live-drag recompiles stay
 * comfortably interactive; above it, sliders switch to commit-on-release
 * and heavy runs are deferred behind a paint so the busy badge is visible.
 */
export const HEAVY_COMPILE_MS = 100;

/**
 * The compile duration the policy goes by, after a compile that took `ms`.
 * A build sets it outright. A refusal usually stops before the shell and
 * costs little, which says nothing about a build of this shape, so it never
 * lowers the measurement or clears heavy mode. It can still be slow: the
 * skeleton alone on a dense shape, or the trial build behind a thin Wall on
 * offer (`checkedWallOffer` in compile.js). Later edits then have to wait
 * as they do after any slow build, so a refusal can raise the measurement.
 *
 * @param {number} ms  how long this compile took
 * @param {boolean} built  whether it produced a model
 * @param {number} lastMs  the measurement so far (0 = no data)
 * @returns {number}
 */
export function measuredCompileMs(ms, built, lastMs) {
  return built ? ms : Math.max(ms, lastMs);
}

/**
 * Whether an edit runs behind the busy badge: when it is predicted heavy,
 * and also whenever the draft is refused and the measurement is heavy. The
 * measurement may then be this draft's own slow refusal, while the
 * prediction scales it from the last model that built, which can be
 * several edits back: Subdivide Twice there and None in the draft divides
 * 296 ms to 18.5. A refused draft does not get that discount.
 *
 * @param {number} estMs  predicted duration of the edit
 * @param {number} lastMs  the measurement it was predicted from
 * @param {boolean} draftValid  whether the draft built at its last compile
 * @returns {boolean}
 */
export function runsBehindBadge(estMs, lastMs, draftValid) {
  return estMs > HEAVY_COMPILE_MS || (!draftValid && lastMs > HEAVY_COMPILE_MS);
}

/**
 * Edits that wait behind the busy badge. The first one shows the badge,
 * lets it paint, then runs; edits that arrive while it waits run in order
 * in the same batch. The frame callback lands before the paint and the
 * timer inside launch() lands behind one, so the badge is visible before
 * the blocking work; a frame never comes in a hidden tab, so a plain timer
 * backstops it. Frames and timers are passed in, so the queue is testable
 * without a browser.
 *
 * @param {{
 *   setBusy: (on: boolean) => void,
 *   requestFrame: (fn: () => void) => unknown,
 *   setTimer: (fn: () => void, ms: number) => unknown,
 * }} opts
 */
export function createBadgeQueue({ setBusy, requestFrame, setTimer }) {
  /** @type {Array<() => void>|null} */
  let waiting = null;
  return {
    /** Run `run` behind the badge. */
    defer(run) {
      if (waiting) {
        waiting.push(run);
        return;
      }
      waiting = [run];
      setBusy(true);
      let launched = false;
      const launch = () => {
        if (launched) return;
        launched = true;
        setTimer(() => {
          const queue = waiting;
          waiting = null;
          try {
            for (const fn of queue) fn();
          } finally {
            setBusy(false);
          }
        }, 0);
      };
      requestFrame(launch);
      setTimer(launch, 150);
    },
    /**
     * Drop the edits that wait. They were made on a design that an Open, a
     * start or a step in history has since replaced, and would otherwise
     * land on the new one. The badge still clears when its turn comes, and
     * an edit made after this runs then.
     */
    drop() {
      if (waiting) waiting.length = 0;
    },
  };
}

/**
 * Marginal shell cost per skeleton face. A light solid's measured time is
 * dominated by fixed overhead, so scaling it alone under-predicts the first
 * subdivision click (5 ms × 4² = 80 ms for a real ~500 ms compile); the
 * per-face floor catches that from the projected face count.
 */
const FLOOR_MS_PER_FACE = 0.6;

/**
 * Spike replaces each n-gon with n triangles (typical 3–5× faces). Use 4
 * so a first-spike click from a light compile trips heavy mode the way
 * subdiv does. Changing t on an already-spiked mesh is topology-neutral.
 */
const SPIKE_FACE_SCALE = 4;

/**
 * Predict the next compile duration from the last measured one.
 * Subdivision multiplies faces ~4× per level; turning Spike on multiplies
 * ~4× (n-gons → n triangles). Scales compose when both change. Shrinking
 * promptly leaves heavy mode when the user backs off. The per-face floor
 * catches overhead-dominated measurements on the first heavy click.
 *
 * @param {number} lastMs  last measured compile duration (0 = no data)
 * @param {{ subdiv?: number, spike?: number } | null | undefined} prevState
 * @param {{ subdiv?: number, spike?: number } | null | undefined} nextState
 * @param {number} [prevFaces]  face count of the last compiled skeleton
 * @returns {number} estimated milliseconds
 */
export function predictedCompileMs(lastMs, prevState, nextState, prevFaces = 0) {
  const est = lastMs > 0 ? lastMs : 0;
  const dSub = (nextState?.subdiv ?? 0) - (prevState?.subdiv ?? 0);
  const prevSpike = (prevState?.spike ?? 0) > 0;
  const nextSpike = (nextState?.spike ?? 0) > 0;
  const spikeScale = !prevSpike && nextSpike
    ? SPIKE_FACE_SCALE
    : prevSpike && !nextSpike
      ? 1 / SPIKE_FACE_SCALE
      : 1;
  const subdivScale = dSub === 0 ? 1 : Math.pow(4, dSub);
  const scale = spikeScale * subdivScale;
  if (scale === 1) return est;
  const scaled = est * scale;
  if (scale > 1 && prevFaces > 0) {
    return Math.max(scaled, FLOOR_MS_PER_FACE * prevFaces * scale);
  }
  return scaled;
}
