/** Terminal label joining a Herdr terminal to its mate session. */
export const SESSION_LABEL = "mate.session";
/** Set to the session id only when this plugin registered that session, so SessionEnd removes only its own. */
export const OWNER_LABEL = "mate.session.owner";
/** Change the terminal's agent works on; `mate cap herdr open` finds the change's tab by it. */
export const CHANGE_LABEL = "mate.change";

/**
 * @typedef {object} HookDeps
 * @property {import("../mate.js").Mate} mate
 * @property {import("../hc.js").Hc} hc
 * @property {(message: string) => void} [log]
 */

/**
 * @typedef {object} HookEvent
 * @property {string} sessionId
 * @property {string} cwd
 * @property {string | undefined} terminal Value of HC_TERMINAL_ID.
 * @property {"editor" | "managed" | "unmanaged"} origin Who started it: MATE_SESSION_ORIGIN, else unmanaged.
 */

const ORIGINS = ["editor", "managed", "unmanaged"];

/**
 * Reads the Claude hook payload. Returns null without a session id.
 * @param {unknown} input
 * @param {NodeJS.ProcessEnv} env
 * @param {string} fallbackCwd
 * @returns {HookEvent | null}
 */
export function readEvent(input, env, fallbackCwd) {
  const payload = /** @type {{ session_id?: unknown, cwd?: unknown }} */ (input ?? {});
  const sessionId = typeof payload.session_id === "string" && payload.session_id ? payload.session_id : null;
  if (!sessionId) return null;
  const cwd = typeof payload.cwd === "string" && payload.cwd ? payload.cwd : fallbackCwd;
  const terminal = env.HC_TERMINAL_ID || undefined;
  const declared = env.MATE_SESSION_ORIGIN ?? "";
  const origin = /** @type {HookEvent["origin"]} */ (ORIGINS.includes(declared) ? declared : "unmanaged");
  return { sessionId, cwd, terminal, origin };
}

/**
 * SessionStart: registers the session in mate unless already listed, then
 * labels its Herdr terminal, with its change when mate knows it. Outside Herdr it does nothing. Never throws.
 * @param {HookEvent} event
 * @param {HookDeps} deps
 * @returns {Promise<{ registered: boolean, labelled: boolean } | null>} null outside Herdr.
 */
export async function onSessionStart(event, deps) {
  if (!event.terminal) return null;
  const log = deps.log ?? (() => {});
  let registered = false;
  try {
    const sessions = await deps.mate.listSessions();
    const listed = sessions?.find((session) => session.id === event.sessionId);
    if (sessions === null) {
      log("mate session list failed; not registering");
    } else if (!listed) {
      registered = await deps.mate.addSession({ id: event.sessionId, cwd: event.cwd, origin: event.origin });
      if (!registered) log("mate session add failed");
    }
    /** @type {Record<string, string>} */
    const labels = { [SESSION_LABEL]: event.sessionId };
    // Already registered by someone else: leave any owner label as it is.
    if (registered) labels[OWNER_LABEL] = event.sessionId;
    if (listed?.change) labels[CHANGE_LABEL] = listed.change;
    const labelled = await deps.hc.label(event.terminal, labels);
    if (!labelled) log("hc label failed");
    return { registered, labelled };
  } catch (error) {
    log(`session start hook failed: ${String(error)}`);
    return { registered, labelled: false };
  }
}

/**
 * SessionEnd: removes the session from mate only when this plugin registered
 * it, and clears the terminal's labels when they still name it. Never throws.
 * @param {HookEvent} event
 * @param {HookDeps} deps
 * @returns {Promise<{ removed: boolean, cleared: boolean } | null>} null outside Herdr.
 */
export async function onSessionEnd(event, deps) {
  if (!event.terminal) return null;
  const log = deps.log ?? (() => {});
  try {
    const labels = await deps.hc.labels(event.terminal);
    if (!labels) {
      log("hc get failed; leaving the session registered");
      return { removed: false, cleared: false };
    }
    const owned = labels[OWNER_LABEL] === event.sessionId;
    const removed = owned ? await deps.mate.removeSession(event.sessionId) : false;
    if (owned && !removed) log("mate session remove failed");
    /** @type {Record<string, string>} */
    const clear = {};
    if (labels[SESSION_LABEL] === event.sessionId) clear[SESSION_LABEL] = "";
    if (owned) clear[OWNER_LABEL] = "";
    const cleared = Object.keys(clear).length > 0 ? await deps.hc.label(event.terminal, clear) : false;
    return { removed, cleared };
  } catch (error) {
    log(`session end hook failed: ${String(error)}`);
    return { removed: false, cleared: false };
  }
}

/**
 * Stop (once per turn): sets `mate.change` when mate attributed the session to a
 * change the terminal's label does not name yet. Never clears it. Never throws.
 * @param {HookEvent} event
 * @param {HookDeps} deps
 * @returns {Promise<{ labelled: boolean } | null>} null outside Herdr.
 */
export async function onStop(event, deps) {
  if (!event.terminal) return null;
  const log = deps.log ?? (() => {});
  try {
    const sessions = await deps.mate.listSessions();
    const change = sessions?.find((session) => session.id === event.sessionId)?.change;
    if (!change) return { labelled: false };
    const labels = await deps.hc.labels(event.terminal);
    if (labels?.[CHANGE_LABEL] === change) return { labelled: false };
    const labelled = await deps.hc.label(event.terminal, { [CHANGE_LABEL]: change });
    if (!labelled) log("hc label failed");
    return { labelled };
  } catch (error) {
    log(`stop hook failed: ${String(error)}`);
    return { labelled: false };
  }
}
