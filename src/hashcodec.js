/**
 * Versioned URL hash codec: the canonical authoring state, then the job if
 * the shape isn't for Print: v1.<state>[.<job>]. Equal serializeState(state)
 * and equal job ⇒ equal hash.
 */

import { normalizeSavedState, serializeState } from "./schema.js";

const HASH_VERSION = 1;
const PREFIX = `v${HASH_VERSION}.`;

/**
 * @param {object} state
 * @param {object | null} [job]  as serializeJob() gives it; none for Print
 * @returns {string} hash body without leading '#'
 */
export function encodeHash(state, job = null) {
  const canonical = serializeState(state);
  const json = JSON.stringify(canonical);
  return withJob(PREFIX + base64UrlEncode(json), job);
}

/**
 * The same shape's hash with this job instead of its own. Only the process in
 * use goes in: its settings are complete, and the others are the reader's.
 * @param {string} hash  with or without leading '#'
 * @param {object | null} [job]
 * @returns {string} hash body without leading '#'
 */
export function withJob(hash, job = null) {
  const shape = hash.replace(/^#/, "").split(".").slice(0, 2).join(".");
  const settings = job?.[job.process];
  if (!settings) return shape;
  return `${shape}.${base64UrlEncode(JSON.stringify({ process: job.process, [job.process]: settings }))}`;
}

/**
 * @param {string} hash  with or without leading '#'
 * @returns {{ ok: true, state: object, job: object | null } | { ok: false, error: string }}
 *   job: unchecked, for mergeJob(); null when there is none or it can't be
 *   read, since the shape still opens
 */
export function decodeHash(hash) {
  let h = hash.startsWith("#") ? hash.slice(1) : hash;
  if (!h) return { ok: false, error: "empty hash" };
  if (!h.startsWith(PREFIX)) {
    return { ok: false, error: `unsupported hash version` };
  }
  const [payload, jobPart] = h.slice(PREFIX.length).split(".");
  let json;
  try {
    json = base64UrlDecode(payload);
  } catch {
    return { ok: false, error: "invalid hash encoding" };
  }
  let obj;
  try {
    obj = JSON.parse(json);
  } catch {
    return { ok: false, error: "invalid hash JSON" };
  }
  if (!obj || typeof obj !== "object") {
    return { ok: false, error: "hash payload must be an object" };
  }
  return { ok: true, state: normalizeSavedState(obj), job: decodeJob(jobPart) };
}

function decodeJob(part) {
  if (!part) return null;
  try {
    const job = JSON.parse(base64UrlDecode(part));
    return job && typeof job === "object" && !Array.isArray(job) ? job : null;
  } catch {
    return null;
  }
}

function base64UrlEncode(str) {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(str, "utf8").toString("base64url");
  }
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlDecode(str) {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(str, "base64url").toString("utf8");
  }
  const pad = str.length % 4 === 0 ? "" : "=".repeat(4 - (str.length % 4));
  const b64 = str.replace(/-/g, "+").replace(/_/g, "/") + pad;
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}
