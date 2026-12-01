import { parseJson, runProgram } from "./run.js";

/**
 * Fields of a `mate session list --json` entry this plugin reads.
 * @typedef {object} MateSession
 * @property {string} id
 * @property {string} runtime
 * @property {string} cwd
 * @property {string} [change]
 * @property {string} [branch]
 * @property {string} [label]
 * @property {"running" | "parked" | "done"} [state]
 * @property {string} [activity]
 */

/**
 * Sessions from `mate session list --json`: `{ version, sessions }`, or a bare array.
 * @param {unknown} parsed
 * @returns {MateSession[] | null}
 */
export function sessionsOf(parsed) {
  const list = Array.isArray(parsed) ? parsed : /** @type {{ sessions?: unknown } | null} */ (parsed)?.sessions;
  return Array.isArray(list) ? /** @type {MateSession[]} */ (list) : null;
}

const MATE = process.env.MATE_HERDR_MATE_BIN || "mate";

/**
 * Thin wrapper over the mate CLI. Every call resolves; failures come back as
 * null / false.
 * @param {import("./run.js").Runner} [run]
 */
export function createMate(run = runProgram) {
  return {
    /** @returns {Promise<MateSession[] | null>} null when mate failed. */
    async listSessions() {
      const result = await run(MATE, ["session", "list", "--json"], { timeoutMs: 10000 });
      if (!result.ok) return null;
      return sessionsOf(parseJson(result.stdout));
    },

    /**
     * @param {{ id: string, cwd: string, runtime?: string, origin?: string }} session
     * @returns {Promise<boolean>}
     */
    async addSession({ id, cwd, runtime = "claude", origin = "unmanaged" }) {
      const args = ["session", "add", "--runtime", runtime, "--id", id, "--cwd", cwd, "--origin", origin, "--json"];
      const result = await run(MATE, args);
      return result.ok;
    },

    /**
     * @param {string} id
     * @returns {Promise<boolean>}
     */
    async removeSession(id) {
      const result = await run(MATE, ["session", "remove", id, "--json"]);
      return result.ok;
    },
  };
}

/** @typedef {ReturnType<typeof createMate>} Mate */
