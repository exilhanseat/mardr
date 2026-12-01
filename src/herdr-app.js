import { parseJson, runProgram } from "./run.js";

const HERDR_APP = process.env.MATE_HERDR_APP_BIN || "herdr-app";

/**
 * Thin wrapper over the Herdr app CLI. Every call resolves; failures come back
 * as null / false.
 * @param {import("./run.js").Runner} [run]
 */
export function createHerdrApp(run = runProgram) {
  return {
    /**
     * Id of the shown local space (`herdr-app ls`).
     * @returns {Promise<string | null>}
     */
    async activeSpace() {
      const result = await run(HERDR_APP, ["ls"]);
      if (!result.ok) return null;
      const parsed = /** @type {{ spaces?: { id?: unknown, active?: unknown, machine?: unknown }[] } | null} */ (
        parseJson(result.stdout)
      );
      const space = parsed?.spaces?.find((s) => s?.active === true && s.machine == null && typeof s.id === "string");
      return space ? /** @type {string} */ (space.id) : null;
    },

    /**
     * @param {string} tab
     * @param {string} name
     * @returns {Promise<boolean>}
     */
    async renameTab(tab, name) {
      const result = await run(HERDR_APP, ["do", "tab.rename", "--id", tab, "--name", name]);
      return result.ok;
    },
  };
}

/** @typedef {ReturnType<typeof createHerdrApp>} HerdrApp */
