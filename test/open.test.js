import assert from "node:assert/strict";
import { test } from "node:test";

import { openChange, parseOpenArgs, runOpen } from "../src/commands/open.js";
import { createHc } from "../src/hc.js";
import { createHerdrApp } from "../src/herdr-app.js";
import { createMate } from "../src/mate.js";
import { STATIC_STAGES, invocation, stageSkill } from "../src/stages.js";
import { fakeRunner } from "./helpers.js";

const ok = (/** @type {unknown} */ stdout) => ({ ok: true, code: 0, stdout: typeof stdout === "string" ? stdout : JSON.stringify(stdout) });
const lines = (/** @type {string[][]} */ calls) => calls.map((c) => c.join(" "));

const APPLY_STEPS = ok({ ok: true, stage: "apply", entry: "mate-apply-change" });
const SUBMIT_STEPS = ok({ ok: true, stage: "submit", entry: "mate-submit-change" });
const UNKNOWN_STEPS = {
  ok: false,
  code: 1,
  stdout: JSON.stringify({ ok: false, problems: [{ message: "a stage is required; the skill stages are apply, submit." }] }),
};
const NO_TERMINALS = ok({ terminals: [] });
const SPACE = "spc1";
const TAB = "tbnew";

/**
 * @param {Record<string, Partial<import("../src/run.js").RunResult>>} answers
 * @param {NodeJS.ProcessEnv} [env]
 */
function setup(answers, env = { HC_TERMINAL_ID: "t1" }) {
  const fake = fakeRunner({ [`hc get t1`]: ok({ labels: { "herdr.space": SPACE } }), ...answers });
  /** @type {import("../src/commands/open.js").OpenDeps} */
  const deps = {
    mate: createMate(fake.run),
    hc: createHc(fake.run),
    herdrApp: createHerdrApp(fake.run),
    env,
    cwd: "/repo",
    newTabId: () => TAB,
    sleep: async () => {},
  };
  return { fake, deps };
}

test("stageSkill takes the entry from mate workflow steps", () => {
  assert.deepEqual(stageSkill("apply", { ok: true, entry: "mate-apply-change" }), { ok: true, stage: "apply", skill: "mate-apply-change" });
});

test("stageSkill falls back to the static table when mate does not answer", () => {
  for (const [stage, skill] of Object.entries(STATIC_STAGES)) assert.deepEqual(stageSkill(stage, null), { ok: true, stage, skill });
});

test("stageSkill rejects an unknown stage and lists the valid ones", () => {
  const fromMate = stageSkill("nope", { ok: false, problems: [{ message: "the skill stages are apply, submit." }] });
  assert.equal(fromMate.ok, false);
  assert.equal(!fromMate.ok && fromMate.error, "the skill stages are apply, submit.");
  const fallback = stageSkill("nope", null);
  assert.match(!fallback.ok ? fallback.error : "", /clarify-intent, explore, propose, apply, inspect-outcome, refine-code, submit, publish/);
});

test("invocation uses the agent's skill prefix", () => {
  assert.equal(invocation("mate-apply-change", "add-x", "claude-code"), "/mate-apply-change add-x");
  assert.equal(invocation("mate-apply-change", "add-x", undefined), "/mate-apply-change add-x");
  assert.equal(invocation("mate-apply-change", "add-x", "opencode"), "@mate-apply-change add-x");
  assert.equal(invocation("mate-apply-change", "add-x", "codex"), "$mate-apply-change add-x");
});

test("parseOpenArgs reads change, stage and json", () => {
  assert.deepEqual(parseOpenArgs(["add-x", "--stage", "apply", "--json"]), { ok: true, change: "add-x", stage: "apply", json: true });
  assert.deepEqual(parseOpenArgs(["--stage=submit", "add-x"]), { ok: true, change: "add-x", stage: "submit", json: false });
  assert.equal(parseOpenArgs([]).ok, false);
  assert.equal(parseOpenArgs(["add-x", "--stage"]).ok, false);
  assert.equal(parseOpenArgs(["add-x", "--bogus"]).ok, false);
  assert.equal(parseOpenArgs(["add-x", "add-y"]).ok, false);
});

test("first open with an explicit stage starts the agent in a new tab named after the change", async () => {
  const { fake, deps } = setup({
    "hc ls": NO_TERMINALS,
    "mate workflow steps apply": APPLY_STEPS,
    "mate session context": ok({ repositoryPath: "/work/repo" }),
    "hc run": ok({ address: "t9" }),
    "herdr-app do tab.rename": ok({ ok: true }),
  });
  const result = await openChange({ change: "add-x", stage: "apply" }, deps);
  assert.deepEqual(result, { ok: true, change: "add-x", stage: "apply", terminal: "t9", action: "opened", warnings: [] });
  assert.deepEqual(lines(fake.calls), [
    "hc ls --json --label mate.change=add-x",
    "mate workflow steps apply --json",
    "hc get t1 --json",
    "mate session context --repo /repo --json",
    `hc run --bg --json --no-parent --cwd /work/repo --label mate.change=add-x --label herdr.space=${SPACE} --label herdr.tab=${TAB} -- claude /mate-apply-change add-x`,
    `herdr-app do tab.rename --id ${TAB} --name add-x`,
  ]);
});

test("stage comes from mate workflow next without --stage", async () => {
  const { fake, deps } = setup({
    "hc ls": NO_TERMINALS,
    "mate workflow next add-x": ok({ ok: true, change: "add-x", stage: "submit" }),
    "mate workflow steps submit": SUBMIT_STEPS,
    "hc run": ok({ address: "t9" }),
    "herdr-app do tab.rename": ok({ ok: true }),
  });
  const result = await openChange({ change: "add-x" }, deps);
  assert.equal(result.ok && result.stage, "submit");
  assert.ok(lines(fake.calls).some((l) => l.endsWith("-- claude /mate-submit-change add-x")));
});

test("a workflow stage no skill runs asks for --stage", async () => {
  const { fake, deps } = setup({
    "hc ls": NO_TERMINALS,
    "mate workflow next add-x": ok({ ok: true, change: "add-x", stage: "review" }),
    "mate workflow steps review": UNKNOWN_STEPS,
  });
  const result = await openChange({ change: "add-x" }, deps);
  assert.equal(result.ok, false);
  assert.match(!result.ok ? result.error : "", /at stage review.*--stage/);
  assert.ok(!lines(fake.calls).some((l) => l.startsWith("hc run") || l.startsWith("hc send")));
});

test("an unknown stage lists valid stages and starts nothing", async () => {
  const { fake, deps } = setup({ "hc ls": NO_TERMINALS, "mate workflow steps": UNKNOWN_STEPS });
  const result = await openChange({ change: "add-x", stage: "nope" }, deps);
  assert.equal(result.ok, false);
  assert.match(!result.ok ? result.error : "", /apply, submit/);
  assert.ok(!lines(fake.calls).some((l) => l.startsWith("hc run") || l.startsWith("hc send")));
});

test("an idle agent with the change label gets the invocation; no new terminal", async () => {
  const { fake, deps } = setup({
    "hc ls": ok({ terminals: [{ address: "t7", state: "live", agent: "claude-code", status: "idle" }] }),
    "mate workflow steps apply": APPLY_STEPS,
    "hc send": ok({ turn: 3 }),
  });
  const result = await openChange({ change: "add-x", stage: "apply" }, deps);
  assert.deepEqual(result, { ok: true, change: "add-x", stage: "apply", terminal: "t7", action: "reused", warnings: [] });
  assert.equal(lines(fake.calls).at(-1), "hc send t7 /mate-apply-change add-x --json");
  assert.ok(!lines(fake.calls).some((l) => l.startsWith("hc run")));
});

test("a busy agent with the change label is named and nothing is sent", async () => {
  const { fake, deps } = setup({
    "hc ls": ok({ terminals: [{ address: "t7", state: "live", agent: "claude-code", status: "working" }] }),
    "mate workflow steps apply": APPLY_STEPS,
  });
  const result = await openChange({ change: "add-x", stage: "apply" }, deps);
  assert.equal(result.ok, false);
  assert.equal(!result.ok && result.terminal, "t7");
  assert.match(!result.ok ? result.error : "", /t7 is working/);
  assert.ok(!lines(fake.calls).some((l) => l.startsWith("hc send") || l.startsWith("hc run")));
});

test("a labelled shell without an agent is not reused", async () => {
  const { deps } = setup({
    "hc ls": ok({ terminals: [{ address: "t7", state: "live", agent: "zsh" }] }),
    "mate workflow steps apply": APPLY_STEPS,
    "hc run": ok({ address: "t9" }),
    "herdr-app do tab.rename": ok({ ok: true }),
  });
  const result = await openChange({ change: "add-x", stage: "apply" }, deps);
  assert.equal(result.ok && result.action, "opened");
});

test("outside a Herdr terminal the shown space is used", async () => {
  const { fake, deps } = setup(
    {
      "hc ls": NO_TERMINALS,
      "mate workflow steps apply": APPLY_STEPS,
      "herdr-app ls": ok({ spaces: [{ id: "spA", active: false, machine: null }, { id: "spB", active: true, machine: null }] }),
      "hc run": ok({ address: "t9" }),
      "herdr-app do tab.rename": ok({ ok: true }),
    },
    {},
  );
  await openChange({ change: "add-x", stage: "apply" }, deps);
  assert.ok(lines(fake.calls).some((l) => l.includes("--label herdr.space=spB")));
});

test("a failed tab rename is a warning, not a failure", async () => {
  const { deps } = setup({
    "hc ls": NO_TERMINALS,
    "mate workflow steps apply": APPLY_STEPS,
    "hc run": ok({ address: "t9" }),
  });
  const result = await openChange({ change: "add-x", stage: "apply" }, deps);
  assert.equal(result.ok && result.warnings.length, 1);
});

test("without Herdr the command fails naming Herdr", async () => {
  const { fake, deps } = setup({});
  const result = await openChange({ change: "add-x", stage: "apply" }, deps);
  assert.equal(result.ok, false);
  assert.match(!result.ok ? result.error : "", /Herdr/);
  assert.deepEqual(lines(fake.calls), ["hc ls --json --label mate.change=add-x"]);
});

/**
 * @param {string[]} argv
 * @param {Record<string, Partial<import("../src/run.js").RunResult>>} answers
 */
async function cli(argv, answers) {
  const { deps } = setup(answers);
  let out = "";
  let err = "";
  process.exitCode = 0;
  await runOpen(argv, { ...deps, out: (t) => (out += t), err: (t) => (err += t) });
  const code = process.exitCode;
  process.exitCode = 0;
  return { out, err, code };
}

test("--json prints change, stage, terminal and action", async () => {
  const { out, code } = await cli(["add-x", "--stage", "apply", "--json"], {
    "hc ls": NO_TERMINALS,
    "mate workflow steps apply": APPLY_STEPS,
    "hc run": ok({ address: "t9" }),
    "herdr-app do tab.rename": ok({ ok: true }),
  });
  assert.equal(code, 0);
  assert.equal(out, '{"change":"add-x","stage":"apply","terminal":"t9","action":"opened"}\n');
});

test("--json failure carries an error field and exits non-zero", async () => {
  const { out, err, code } = await cli(["add-x", "--stage", "apply", "--json"], {});
  assert.equal(code, 1);
  const parsed = JSON.parse(out);
  assert.equal(parsed.change, "add-x");
  assert.match(parsed.error, /Herdr/);
  assert.match(err, /Herdr/);
});
