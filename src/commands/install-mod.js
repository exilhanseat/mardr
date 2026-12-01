import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const MOD_NAME = "mate-agents";

/** The mod folder shipped with this package. */
export const MOD_SOURCE = fileURLToPath(new URL(`../../mod/${MOD_NAME}/`, import.meta.url));

/**
 * Herdr app folder: `$HERDR_APP_HOME`, else `~/.config/herdr-app`.
 * @param {NodeJS.ProcessEnv} env
 * @param {string} home
 */
export function herdrAppHome(env, home) {
  return env.HERDR_APP_HOME || path.join(home, ".config", "herdr-app");
}

/**
 * Copies the mod into Herdr's mods folder, replacing an earlier copy.
 * @param {{ env?: NodeJS.ProcessEnv, home?: string, source?: string }} [options]
 * @returns {Promise<{ ok: true, path: string } | { ok: false, error: string }>}
 */
export async function installMod(options = {}) {
  const appHome = herdrAppHome(options.env ?? process.env, options.home ?? os.homedir());
  const stat = await fs.stat(appHome).catch(() => null);
  if (!stat?.isDirectory()) {
    return { ok: false, error: `Herdr app folder not found: ${appHome}. Install and start Herdr first.` };
  }
  const target = path.join(appHome, "mods", MOD_NAME);
  await fs.rm(target, { recursive: true, force: true });
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.cp(options.source ?? MOD_SOURCE, target, { recursive: true });
  return { ok: true, path: target };
}

/**
 * `mate cap herdr install-mod [--json]`.
 * @param {string[]} argv
 * @param {{ env?: NodeJS.ProcessEnv, home?: string, source?: string, out?: (text: string) => void, err?: (text: string) => void }} [deps]
 */
export async function runInstallMod(argv, deps = {}) {
  const out = deps.out ?? ((text) => process.stdout.write(text));
  const err = deps.err ?? ((text) => process.stderr.write(text));
  const json = argv.includes("--json");
  const unknown = argv.filter((arg) => arg !== "--json");
  if (unknown.length > 0) {
    const error = `unknown argument: ${unknown[0]}; usage: mate cap herdr install-mod [--json]`;
    if (json) out(`${JSON.stringify({ ok: false, error })}\n`);
    err(`mate-herdr: ${error}\n`);
    process.exitCode = 1;
    return;
  }
  let result;
  try {
    result = await installMod(deps);
  } catch (error) {
    result = { ok: /** @type {const} */ (false), error: `could not install the mod: ${String(error)}` };
  }
  if (!result.ok) {
    if (json) out(`${JSON.stringify(result)}\n`);
    err(`mate-herdr: ${result.error}\n`);
    process.exitCode = 1;
    return;
  }
  out(json ? `${JSON.stringify(result)}\n` : `Installed Herdr mod ${MOD_NAME} at ${result.path}\n`);
}
