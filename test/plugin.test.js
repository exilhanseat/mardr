import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import createPlugin, { HOOK_MARKER, hookCommand } from "../src/plugin.js";
import { MOD_NAME, MOD_SOURCE, installMod, runInstallMod } from "../src/commands/install-mod.js";

const pkg = JSON.parse(await fs.readFile(new URL("../package.json", import.meta.url), "utf8"));

test("package declares plugin API version 1", () => {
  assert.equal(pkg.mate.pluginApiVersion, 1);
});

test("factory returns the herdr capability with hooks and install-mod", async () => {
  const plugin = createPlugin({}, {});
  assert.equal(plugin.id, "herdr");
  assert.equal(plugin.kind, "capability");
  assert.deepEqual(plugin.cliCommands.map((c) => c.name), ["install-mod", "open", "overview"]);
  const contributions = plugin.getRuntimeContributions();
  const groups = contributions.claude.hookGroups;
  assert.deepEqual(groups.map((g) => g.event), ["SessionStart", "SessionEnd", "Stop"]);
  for (const g of groups) assert.ok(g.group.hooks[0].command.includes(g.marker));
});

test("hook command quotes the entry path", () => {
  assert.equal(hookCommand("start", "/a b/it's.js"), `node '/a b/it'\\''s.js' start ${HOOK_MARKER}`);
});

/** @returns {Promise<string>} */
const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), "mate-herdr-"));

test("installMod copies the mod and replaces an earlier copy", async () => {
  const appHome = await tmp();
  const stale = path.join(appHome, "mods", MOD_NAME, "stale.js");
  await fs.mkdir(path.dirname(stale), { recursive: true });
  await fs.writeFile(stale, "");
  const result = await installMod({ env: { HERDR_APP_HOME: appHome } });
  assert.deepEqual(result, { ok: true, path: path.join(appHome, "mods", MOD_NAME) });
  const files = (await fs.readdir(path.join(appHome, "mods", MOD_NAME))).sort();
  assert.deepEqual(files, (await fs.readdir(MOD_SOURCE)).sort());
});

test("installMod defaults to ~/.config/herdr-app", async () => {
  const home = await tmp();
  await fs.mkdir(path.join(home, ".config", "herdr-app"), { recursive: true });
  const result = await installMod({ env: {}, home });
  assert.equal(result.ok && result.path, path.join(home, ".config", "herdr-app", "mods", MOD_NAME));
});

test("install-mod fails naming the missing Herdr folder", async () => {
  const missing = path.join(await tmp(), "nope");
  let out = "";
  let err = "";
  process.exitCode = 0;
  await runInstallMod(["--json"], { env: { HERDR_APP_HOME: missing }, out: (t) => (out += t), err: (t) => (err += t) });
  assert.equal(process.exitCode, 1);
  process.exitCode = 0;
  assert.equal(JSON.parse(out).ok, false);
  assert.match(err, new RegExp(missing.replaceAll("/", "\\/")));
});

test("install-mod --json prints the path", async () => {
  const appHome = await tmp();
  let out = "";
  await runInstallMod(["--json"], { env: { HERDR_APP_HOME: appHome }, out: (t) => (out += t), err: () => {} });
  assert.deepEqual(JSON.parse(out), { ok: true, path: path.join(appHome, "mods", MOD_NAME) });
});
