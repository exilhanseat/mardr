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

    /**
     * `mate workflow steps <stage> --json`, parsed also on a non-zero exit (unknown stage).
     * @param {string} stage
     * @returns {Promise<unknown>} null when mate did not answer with JSON.
     */
    async workflowSteps(stage) {
      const result = await run(MATE, ["workflow", "steps", stage, "--json"], { timeoutMs: 10000 });
      return parseJson(result.stdout);
    },

    /**
     * `mate workflow next <change> --json`.
     * @param {string} change
     * @returns {Promise<{ ok?: boolean, stage?: string, problems?: { message?: string }[] } | null>}
     */
    async workflowNext(change) {
      const result = await run(MATE, ["workflow", "next", change, "--json"], { timeoutMs: 10000 });
      const parsed = parseJson(result.stdout);
      return parsed && typeof parsed === "object" ? parsed : null;
    },

    /**
     * Creates or reuses the change's Workset worktree (`mate working worktree --change <c> --json`).
     * @param {string} change
     * @param {{ onStderr?: (chunk: string) => void }} [options]
     * @returns {Promise<{ ok: true, repositories: WorktreeRepository[], warnings: string[] } | { ok: false, error: string }>}
     */
    async worktree(change, options = {}) {
      const result = await run(MATE, ["working", "worktree", "--change", change, "--json"], {
        timeoutMs: 10 * 60 * 1000,
        onStderr: options.onStderr,
      });
      const parsed = /** @type {{ ok?: unknown, repositories?: unknown, diagnostics?: unknown, warnings?: unknown } | null} */ (
        parseJson(result.stdout)
      );
      const strings = (/** @type {unknown} */ list) =>
        Array.isArray(list) ? list.filter((item) => typeof item === "string") : [];
      if (result.ok && parsed?.ok === true && Array.isArray(parsed.repositories)) {
        return { ok: true, repositories: /** @type {WorktreeRepository[]} */ (parsed.repositories), warnings: strings(parsed.warnings) };
      }
      const reason = strings(parsed?.diagnostics).join("; ") || result.stderr.trim().split("\n").at(-1) || "mate working worktree failed";
      return { ok: false, error: reason };
    },

    /**
     * Working Repository root for a directory, from `mate session context`.
     * @param {string} dir
     * @returns {Promise<string | null>}
     */
    async repositoryPath(dir) {
      const result = await run(MATE, ["session", "context", "--repo", dir, "--json"], { timeoutMs: 10000 });
      if (!result.ok) return null;
      const parsed = /** @type {{ repositoryPath?: unknown } | null} */ (parseJson(result.stdout));
      return typeof parsed?.repositoryPath === "string" && parsed.repositoryPath ? parsed.repositoryPath : null;
    },
  };
}

/**
 * Fields of a `mate working worktree --json` repository entry this plugin reads.
 * @typedef {object} WorktreeRepository
 * @property {string} repository
 * @property {string} checkout The main checkout the worktree belongs to.
 * @property {string} path
 */

/** @typedef {ReturnType<typeof createMate>} Mate */
