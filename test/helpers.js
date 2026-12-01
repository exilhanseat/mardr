/**
 * Records calls and answers them from a table keyed by "command arg1 arg2".
 * @param {Record<string, Partial<import("../src/run.js").RunResult>>} answers Prefix → result.
 */
export function fakeRunner(answers = {}) {
  /** @type {string[][]} */
  const calls = [];
  /** @type {import("../src/run.js").Runner} */
  const run = async (command, args) => {
    const line = [command, ...args].join(" ");
    calls.push([command, ...args]);
    const key = Object.keys(answers).find((prefix) => line.startsWith(prefix));
    const answer = key ? answers[key] : { ok: false, code: null, stderr: "not found" };
    return { ok: false, code: 1, stdout: "", stderr: "", ...answer };
  };
  return { run, calls };
}
