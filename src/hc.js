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
  };
}

/** @typedef {ReturnType<typeof createHc>} Hc */
