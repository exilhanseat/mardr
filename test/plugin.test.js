import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import createPlugin, { HOOK_MARKER, hookCommand } from "../src/plugin.js";
import { MATE_PROGRAMS, MOD_NAME, MOD_SOURCE, installMod, runInstallMod } from "../src/commands/install-mod.js";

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
  assert.deepEqual(result, {
    ok: true,
    path: path.join(appHome, "mods", MOD_NAME),
    programs: { path: path.join(appHome, "programs.json"), entries: ["mate-claude", "mate-opencode"] },
  });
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

test("install-mod --json prints the mod path and programs", async () => {
  const appHome = await tmp();
  let out = "";
  await runInstallMod(["--json"], { env: { HERDR_APP_HOME: appHome }, out: (t) => (out += t), err: () => {} });
  assert.deepEqual(JSON.parse(out), {
    ok: true,
    path: path.join(appHome, "mods", MOD_NAME),
    programs: { path: path.join(appHome, "programs.json"), entries: ["mate-claude", "mate-opencode"] },
  });
});

test("install-mod text output names programs.json", async () => {
  const appHome = await tmp();
  let out = "";
  await runInstallMod([], { env: { HERDR_APP_HOME: appHome }, out: (t) => (out += t), err: () => {} });
  assert.match(out, /Installed Herdr mod mate-agents/);
  assert.ok(out.includes(`Added mate-claude, mate-opencode to ${path.join(appHome, "programs.json")}`));
});

/** @param {string} appHome */
const readPrograms = async (appHome) => JSON.parse(await fs.readFile(path.join(appHome, "programs.json"), "utf8"));

test("installMod creates a missing programs.json with the mate entries", async () => {
  const appHome = await tmp();
  await installMod({ env: { HERDR_APP_HOME: appHome } });
  const data = await readPrograms(appHome);
  assert.deepEqual(data, { programs: MATE_PROGRAMS });
  assert.deepEqual(data.programs["mate-claude"].run, ["mate", "claude"]);
  assert.deepEqual(data.programs["mate-opencode"].run, ["mate", "opencode"]);
  assert.deepEqual((await fs.readdir(appHome)).filter((f) => f.endsWith(".tmp")), []);
});

test("installMod keeps other programs and top-level keys", async () => {
  const appHome = await tmp();
  const lazygit = { name: "Git", tile: "#f05032" };
  await fs.writeFile(path.join(appHome, "programs.json"), JSON.stringify({ programs: { lazygit }, shells: ["xonsh"] }));
  await installMod({ env: { HERDR_APP_HOME: appHome } });
  assert.deepEqual(await readPrograms(appHome), { programs: { lazygit, ...MATE_PROGRAMS }, shells: ["xonsh"] });
});

test("installMod reinstall replaces only the mate entries", async () => {
  const appHome = await tmp();
  const other = { name: "Other", run: ["other"] };
  await fs.writeFile(
    path.join(appHome, "programs.json"),
    JSON.stringify({ programs: { "mate-claude": { name: "Mine", match: ["x"] }, other } }),
  );
  await installMod({ env: { HERDR_APP_HOME: appHome } });
  const data = await readPrograms(appHome);
  assert.deepEqual(data.programs["mate-claude"], MATE_PROGRAMS["mate-claude"]);
  assert.deepEqual(data.programs.other, other);
});

for (const [label, text] of [
  ["invalid JSON", "{ not json"],
  ["a non-object", "[1, 2]"],
  ["a non-object programs", JSON.stringify({ programs: ["claude"] })],
]) {
  test(`install-mod leaves programs.json holding ${label} unchanged and fails naming it`, async () => {
    const appHome = await tmp();
    const file = path.join(appHome, "programs.json");
    await fs.writeFile(file, text);
    let out = "";
    let err = "";
    process.exitCode = 0;
    await runInstallMod(["--json"], { env: { HERDR_APP_HOME: appHome }, out: (t) => (out += t), err: (t) => (err += t) });
    assert.equal(process.exitCode, 1);
    process.exitCode = 0;
    assert.equal(await fs.readFile(file, "utf8"), text);
    const result = JSON.parse(out);
    assert.equal(result.ok, false);
    assert.ok(result.error.includes(file));
    assert.ok(err.includes(file));
    // The mod copy stays.
    assert.ok((await fs.stat(path.join(appHome, "mods", MOD_NAME))).isDirectory());
  });
}
