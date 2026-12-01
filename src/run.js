import { spawn } from "node:child_process";

/**
 * @typedef {object} RunResult
 * @property {boolean} ok True when the program started and exited 0.
 * @property {number | null} code Exit code; null when it could not start or timed out.
 * @property {string} stdout
 * @property {string} stderr
 */

/**
 * @typedef {object} RunOptions
 * @property {number} [timeoutMs]
 * @property {string} [cwd]
 * @property {(chunk: string) => void} [onStderr] Called with each stderr chunk as it arrives.
 */

/**
 * @typedef {(command: string, args: string[], options?: RunOptions) => Promise<RunResult>} Runner
 */

/**
 * Runs a program and collects its output. Never throws or rejects.
 * @type {Runner}
 */
export function runProgram(command, args, options = {}) {
  const { timeoutMs = 5000, cwd, onStderr } = options;
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    /** @param {RunResult} result */
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    let child;
    try {
      child = spawn(command, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      resolve({ ok: false, code: null, stdout, stderr: String(error) });
      return;
    }
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish({ ok: false, code: null, stdout, stderr: `${command} timed out after ${timeoutMs} ms` });
    }, timeoutMs);
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
      onStderr?.(String(chunk));
    });
    child.on("error", (error) => finish({ ok: false, code: null, stdout, stderr: error.message }));
    child.on("close", (code) => finish({ ok: code === 0, code, stdout, stderr }));
  });
}

/**
 * Parses JSON, returning null instead of throwing.
 * @param {string} text
 * @returns {unknown}
 */
export function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
