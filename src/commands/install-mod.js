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
 * Entries for Herdr's `+` menu ("Start an agent"). Display fields copy Herdr's built-in
 * `claude` / `opencode` entries; keys differ from process names so Herdr's detection of a
 * running `claude` or `opencode` is untouched.
 */
export const MATE_PROGRAMS = Object.freeze({
  "mate-claude": {
    name: "Mate · Claude Code",
    icon: "icons/claude.svg",
    tint: false,
    tile: "#1c1d21",
    color: "#ffffff",
    run: ["mate", "claude"],
  },
  "mate-opencode": {
    name: "Mate · OpenCode",
    icon: "icons/opencode.svg",
    tint: true,
    tile: "#1c1d21",
    color: "#ffffff",
    run: ["mate", "opencode"],
  },
});

/** @param {unknown} value */
const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Merges {@link MATE_PROGRAMS} into `<appHome>/programs.json`: replaces only those keys,
 * keeps everything else, creates a missing file. An invalid file is left unchanged.
 * @param {{ appHome: string }} options
 * @returns {Promise<{ ok: true, path: string, entries: string[] } | { ok: false, error: string }>}
 */
export async function installPrograms({ appHome }) {
  const file = path.join(appHome, "programs.json");
  /** @type {string | null} */
  let text = null;
  try {
    text = await fs.readFile(file, "utf8");
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== "ENOENT") {
      return { ok: false, error: `could not read ${file}: ${String(error)}` };
    }
  }
  /** @type {unknown} */
  let data = {};
  if (text !== null) {
    try {
      data = JSON.parse(text);
    } catch (error) {
      return { ok: false, error: `${file} is not valid JSON (${String(error)}); left unchanged` };
    }
  }
  if (!isObject(data)) return { ok: false, error: `${file} is not a JSON object; left unchanged` };
  const config = /** @type {Record<string, unknown>} */ (data);
  if (config.programs !== undefined && !isObject(config.programs)) {
    return { ok: false, error: `${file}: "programs" is not an object; left unchanged` };
  }
  const programs = /** @type {Record<string, unknown>} */ (config.programs ?? {});
  config.programs = { ...programs, ...structuredClone(MATE_PROGRAMS) };
  // Temp file + rename: Herdr live-reloads the file and must never see a partial write.
  const temp = path.join(appHome, `.programs.json.${process.pid}.${Date.now()}.tmp`);
  try {
    await fs.writeFile(temp, `${JSON.stringify(config, null, 2)}\n`);
    await fs.rename(temp, file);
  } catch (error) {
    await fs.rm(temp, { force: true });
    return { ok: false, error: `could not write ${file}: ${String(error)}` };
  }
  return { ok: true, path: file, entries: Object.keys(MATE_PROGRAMS) };
}

/**
 * Copies the mod into Herdr's mods folder, replacing an earlier copy, then merges the mate
 * agents into `programs.json`. A `programs.json` failure keeps the copied mod.
 * @param {{ env?: NodeJS.ProcessEnv, home?: string, source?: string }} [options]
 * @returns {Promise<{ ok: true, path: string, programs: { path: string, entries: string[] } } | { ok: false, error: string }>}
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
  const programs = await installPrograms({ appHome });
  if (!programs.ok) return { ok: false, error: `installed the mod at ${target}, but ${programs.error}` };
  return { ok: true, path: target, programs: { path: programs.path, entries: programs.entries } };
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
  out(
    json
      ? `${JSON.stringify(result)}\n`
      : `Installed Herdr mod ${MOD_NAME} at ${result.path}\n` +
          `Added ${result.programs.entries.join(", ")} to ${result.programs.path}\n`,
  );
}
