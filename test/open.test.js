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
/** @param {object[]} repositories */
const worktreeAnswer = (repositories, extra = {}) => ok({ workset: "add-x", ok: true, repositories, diagnostics: [], warnings: [], ...extra });
const WORKTREE = worktreeAnswer([{ repository: "org/repo", checkout: "/repo", path: "/wt/add-x", branch: "workset/add-x", action: "created" }]);
const TAB = "tbnew";

/**
 * @param {Record<string, Partial<import("../src/run.js").RunResult>>} answers
 * @param {NodeJS.ProcessEnv} [env]
 */
function setup(answers, env = { HC_TERMINAL_ID: "t1" }) {
  const fake = fakeRunner({
    "hc ls --json --label mate.show-me=1": NO_TERMINALS,
    [`hc get t1`]: ok({ labels: { "herdr.space": SPACE } }),
    "mate working worktree": WORKTREE,
    ...answers,
  });
  /** @type {import("../src/commands/open.js").OpenDeps} */
  const deps = {
    mate: createMate(fake.run),
    hc: createHc(fake.run),
    herdrApp: createHerdrApp(fake.run),
    run: fake.run,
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
  assert.deepEqual(parseOpenArgs(["add-x", "--stage", "apply", "--json"]), { ok: true, change: "add-x", stage: "apply", here: false, showMe: false, json: true });
  assert.deepEqual(parseOpenArgs(["--stage=submit", "add-x", "--here"]), { ok: true, change: "add-x", stage: "submit", here: true, showMe: false, json: false });
  assert.deepEqual(parseOpenArgs(["add-x", "--show-me", "--stage", "apply"]), { ok: true, change: "add-x", stage: undefined, here: false, showMe: true, json: false });
  assert.equal(parseOpenArgs([]).ok, false);
  assert.equal(parseOpenArgs(["add-x", "--stage"]).ok, false);
  assert.equal(parseOpenArgs(["add-x", "--bogus"]).ok, false);
  assert.equal(parseOpenArgs(["add-x", "add-y"]).ok, false);
});

test("first open with an explicit stage starts the agent in the change's worktree, in a new tab named after the change", async () => {
  const { fake, deps } = setup({
    "hc ls": NO_TERMINALS,
    "mate workflow steps apply": APPLY_STEPS,
    "mate session context": ok({ repositoryPath: "/work/repo" }),
    "mate working worktree": worktreeAnswer([
      { repository: "org/other", checkout: "/work/other", path: "/wt/other-add-x" },
      { repository: "org/repo", checkout: "/work/repo", path: "/wt/add-x" },
    ]),
    "hc run": ok({ address: "t9" }),
    "herdr-app do tab.rename": ok({ ok: true }),
  });
  const result = await openChange({ change: "add-x", stage: "apply" }, deps);
  assert.deepEqual(result, { ok: true, change: "add-x", stage: "apply", terminal: "t9", action: "opened", path: "/wt/add-x", warnings: [] });
  assert.deepEqual(lines(fake.calls), [
    "hc ls --json --label mate.change=add-x",
    "mate workflow steps apply --json",
    "hc get t1 --json",
    "mate session context --repo /repo --json",
    "mate artifact link add-x --json",
      "mate working worktree --change add-x --json",
    `hc run --bg --json --no-parent --cwd /wt/add-x --label mate.change=add-x --label mate.opened=1 --label herdr.space=${SPACE} --label herdr.tab=${TAB} -- claude /mate-apply-change add-x`,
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

test("a new agent gets the caller's PATH so its hooks find mate", async () => {
  const { fake, deps } = setup(
    {
      "hc ls": NO_TERMINALS,
      "mate workflow steps apply": APPLY_STEPS,
      "hc run": ok({ address: "t9" }),
      "herdr-app do tab.rename": ok({ ok: true }),
    },
    { HC_TERMINAL_ID: "t1", PATH: "/nvm/bin:/usr/bin" },
  );
  await openChange({ change: "add-x", stage: "apply" }, deps);
  assert.ok(lines(fake.calls).some((l) => l.endsWith("-- env PATH=/nvm/bin:/usr/bin claude /mate-apply-change add-x")));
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
  assert.ok(!lines(fake.calls).some((l) => l.startsWith("hc run") || l.includes("mate.opened")));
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

test("a show-me tab is not reused for a stage; a new tab opens", async () => {
  const idle = ok({ terminals: [{ address: "t9", state: "live", agent: "claude-code", status: "idle" }] });
  const { fake, deps } = setup({
    "hc ls --json --label mate.show-me=1": idle,
    "hc ls": idle,
    "mate workflow steps apply": APPLY_STEPS,
    "mate session context": ok({ repositoryPath: "/repo" }),
    "hc run": ok({ address: "t10" }),
    "herdr-app do tab.rename": ok(""),
  });
  const result = await openChange({ change: "add-x", stage: "apply" }, deps);
  assert.equal(result.ok && result.action, "opened");
  assert.ok(!lines(fake.calls).some((l) => l.startsWith("hc send")));
});

test("--show-me opens a new tab with /mate-show-me, labelled show-me and not opened", async () => {
  const { fake, deps } = setup({
    "hc ls": ok({ terminals: [{ address: "t7", state: "live", agent: "claude-code", status: "idle" }] }),
    "mate session context": ok({ repositoryPath: "/repo" }),
    "hc run": ok({ address: "t10" }),
    "herdr-app do tab.rename": ok(""),
  });
  const result = await openChange({ change: "add-x", stage: "apply", showMe: true }, deps);
  assert.deepEqual(result, { ok: true, change: "add-x", terminal: "t10", action: "opened", path: "/wt/add-x", warnings: [] });
  const calls = lines(fake.calls);
  const run = calls.find((l) => l.startsWith("hc run")) ?? "";
  assert.match(run, /--label mate\.change=add-x --label mate\.show-me=1 /);
  assert.doesNotMatch(run, /mate\.opened/);
  assert.match(run, /-- claude \/mate-show-me add-x$/);
  assert.ok(calls.includes(`herdr-app do tab.rename --id ${TAB} --name add-x · show me`));
  assert.ok(!calls.some((l) => l.startsWith("hc send") || l.startsWith("mate workflow")));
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
  assert.equal(out, '{"change":"add-x","stage":"apply","terminal":"t9","action":"opened","path":"/wt/add-x"}\n');
});

test("--json failure carries an error field and exits non-zero", async () => {
  const { out, err, code } = await cli(["add-x", "--stage", "apply", "--json"], {});
  assert.equal(code, 1);
  const parsed = JSON.parse(out);
  assert.equal(parsed.change, "add-x");
  assert.match(parsed.error, /Herdr/);
  assert.match(err, /Herdr/);
});

const OPEN_ANSWERS = {
  "hc ls": NO_TERMINALS,
  "mate workflow steps apply": APPLY_STEPS,
  "hc run": ok({ address: "t9" }),
  "herdr-app do tab.rename": ok({ ok: true }),
};

test("a reused worktree is used like a new one", async () => {
  const { deps } = setup({
    ...OPEN_ANSWERS,
    "mate working worktree": worktreeAnswer([{ repository: "org/repo", checkout: "/repo", path: "/wt/add-x", action: "reused" }]),
  });
  const result = await openChange({ change: "add-x", stage: "apply" }, deps);
  assert.equal(result.ok && result.path, "/wt/add-x");
});

test("--here starts in the shared checkout and runs no worktree", async () => {
  const { fake, deps } = setup(OPEN_ANSWERS);
  const result = await openChange({ change: "add-x", stage: "apply", here: true }, deps);
  assert.equal(result.ok && result.path, "/repo");
  assert.ok(!lines(fake.calls).some((l) => l.startsWith("mate working worktree")));
  assert.ok(lines(fake.calls).some((l) => l.includes("--cwd /repo ")));
});

test("a failed worktree starts nothing and suggests --here", async () => {
  const { fake, deps } = setup({
    ...OPEN_ANSWERS,
    "mate working worktree": { ok: false, code: 1, stdout: JSON.stringify({ ok: false, repositories: [], diagnostics: ["no workset for add-x"] }) },
  });
  const result = await openChange({ change: "add-x", stage: "apply" }, deps);
  assert.equal(result.ok, false);
  assert.match(!result.ok ? result.error : "", /no workset for add-x; pass --here/);
  assert.ok(!lines(fake.calls).some((l) => l.startsWith("hc run")));
});

test("a worktree without an entry for this checkout starts nothing", async () => {
  const { fake, deps } = setup({
    ...OPEN_ANSWERS,
    "mate working worktree": worktreeAnswer([
      { repository: "org/a", checkout: "/a", path: "/wt/a" },
      { repository: "org/b", checkout: "/b", path: "/wt/b" },
    ]),
  });
  const result = await openChange({ change: "add-x", stage: "apply" }, deps);
  assert.match(!result.ok ? result.error : "", /no worktree for \/repo; pass --here/);
  assert.ok(!lines(fake.calls).some((l) => l.startsWith("hc run")));
});

test("mate's worktree warnings pass through", async () => {
  const { deps } = setup({
    ...OPEN_ANSWERS,
    "mate working worktree": worktreeAnswer([{ repository: "org/repo", checkout: "/repo", path: "/wt/add-x" }], { warnings: ["install skipped"] }),
  });
  const result = await openChange({ change: "add-x", stage: "apply" }, deps);
  assert.deepEqual(result.ok && result.warnings, ["install skipped"]);
});

test("reuse with --here runs no worktree and prints no path", async () => {
  const { out, code } = await cli(["add-x", "--stage", "apply", "--here", "--json"], {
    "hc ls": ok({ terminals: [{ address: "t7", state: "live", agent: "claude-code", status: "idle" }] }),
    "mate workflow steps apply": APPLY_STEPS,
    "hc send": ok({ turn: 3 }),
  });
  assert.equal(code, 0);
  assert.equal(out, '{"change":"add-x","stage":"apply","terminal":"t7","action":"reused"}\n');
});

test("without --json the worktree setup is announced", async () => {
  const { err, out } = await cli(["add-x", "--stage", "apply"], OPEN_ANSWERS);
  assert.match(err, /Setting up worktree for add-x/);
  assert.equal(out, "Opened add-x at apply in t9 (/wt/add-x)\n");
});

test("a recorded branch checked out in a checkout is used; no worktree is created", async () => {
  const { fake, deps } = setup({
    "hc ls": NO_TERMINALS,
    "mate workflow steps apply": APPLY_STEPS,
    "mate session context": ok({ repositoryPath: "/repo" }),
    "mate artifact link add-x": ok([{ record: { deliveries: [{ repository: "org/repo", branch: "workset/add-x" }] } }]),
    "git -C /repo worktree list": ok("worktree /repo\nHEAD abc\nbranch refs/heads/main\n\nworktree /wt/other\nHEAD def\nbranch refs/heads/workset/add-x\n"),
    "hc run": ok({ address: "t9" }),
    "herdr-app do tab.rename": ok(""),
  });
  const result = await openChange({ change: "add-x", showMe: true }, deps);
  assert.equal(result.ok && result.path, "/wt/other");
  assert.ok(!lines(fake.calls).some((l) => l.startsWith("mate working worktree")));
});

test("--show-me starts a pane in the tab of the change's agent, in its folder", async () => {
  const { fake, deps } = setup({
    "hc ls --json --label mate.change=add-x": ok({ terminals: [{ address: "t7", state: "live", agent: "claude-code", status: "idle", cwd: "/wt/add-x" }] }),
    "hc get t7": ok({ labels: { "herdr.space": "spc2", "herdr.tab": "tb1" } }),
    "hc run": ok({ address: "t9" }),
  });
  const result = await openChange({ change: "add-x", showMe: true }, deps);
  assert.deepEqual(result, { ok: true, change: "add-x", terminal: "t9", action: "opened", path: "/wt/add-x", warnings: [] });
  const calls = lines(fake.calls);
  assert.ok(calls.some((l) => l === "hc run --bg --json --no-parent --cwd /wt/add-x --label mate.change=add-x --label mate.show-me=1 --label herdr.space=spc2 --label herdr.tab=tb1 -- claude /mate-show-me add-x"));
  assert.ok(!calls.some((l) => l.startsWith("herdr-app do tab.rename") || l.startsWith("hc send") || l.startsWith("mate working worktree")));
});
