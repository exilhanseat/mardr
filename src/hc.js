import { parseJson, runProgram } from "./run.js";

const HC = process.env.MATE_HERDR_HC_BIN || "hc";

/**
 * Thin wrapper over herdr-core's `hc`. Every call resolves; failures come back
 * as null / false.
 * @param {import("./run.js").Runner} [run]
 */
export function createHc(run = runProgram) {
  return {
    /**
     * Labels of one terminal.
     * @param {string} terminal
     * @returns {Promise<Record<string, string> | null>}
     */
    async labels(terminal) {
      const result = await run(HC, ["get", terminal, "--json"]);
      if (!result.ok) return null;
      const parsed = /** @type {{ labels?: Record<string, string> } | null} */ (parseJson(result.stdout));
      return parsed && typeof parsed === "object" ? (parsed.labels ?? {}) : null;
    },

    /**
     * Sets labels; an empty value removes that label.
     * @param {string} terminal
     * @param {Record<string, string>} labels
     * @returns {Promise<boolean>}
     */
    async label(terminal, labels) {
      const pairs = Object.entries(labels).map(([key, value]) => `${key}=${value}`);
      if (pairs.length === 0) return true;
      const result = await run(HC, ["label", terminal, ...pairs]);
      return result.ok;
    },

    /**
     * Live terminals carrying all given labels (`hc ls --json --label k=v`).
     * @param {Record<string, string>} labels
     * @returns {Promise<HcTerminal[] | null>} null when hc is missing or herdr-core is not running.
     */
    async list(labels) {
      const filters = Object.entries(labels).flatMap(([key, value]) => ["--label", `${key}=${value}`]);
      const result = await run(HC, ["ls", "--json", ...filters]);
      if (!result.ok) return null;
      const parsed = /** @type {{ terminals?: unknown } | null} */ (parseJson(result.stdout));
      return Array.isArray(parsed?.terminals) ? /** @type {HcTerminal[]} */ (parsed.terminals) : null;
    },

    /**
     * Pastes text into a terminal and presses enter.
     * @param {string} terminal
     * @param {string} text
     * @returns {Promise<boolean>}
     */
    async send(terminal, text) {
      const result = await run(HC, ["send", terminal, text, "--json"], { timeoutMs: 15000 });
      return result.ok;
    },

    /**
     * Starts a program in the background, detached from the caller (`--no-parent`).
     * @param {{ argv: string[], cwd: string, labels: Record<string, string> }} options
     * @returns {Promise<{ ok: true, terminal: string } | { ok: false, error: string }>}
     */
    async run({ argv, cwd, labels }) {
      const flags = Object.entries(labels).flatMap(([key, value]) => ["--label", `${key}=${value}`]);
      const result = await run(HC, ["run", "--bg", "--json", "--no-parent", "--cwd", cwd, ...flags, "--", ...argv], {
        timeoutMs: 15000,
      });
      const parsed = /** @type {{ address?: unknown } | null} */ (parseJson(result.stdout));
      if (result.ok && typeof parsed?.address === "string") return { ok: true, terminal: parsed.address };
      return { ok: false, error: result.stderr.trim() || "hc run failed" };
    },
  };
}

/**
 * Fields of an `hc ls --json` terminal this plugin reads.
 * @typedef {object} HcTerminal
 * @property {string} address
 * @property {string} [state] `live` or `finished`.
 * @property {string} [cwd]
 * @property {string} [agent] Program name, e.g. `claude-code`.
 * @property {string} [status] Agent status word (`idle`, `working`, `blocked`, `done`); absent for non-agents.
 */

/** @typedef {ReturnType<typeof createHc>} Hc */
