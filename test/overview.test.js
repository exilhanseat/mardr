import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import { buildOverview, overlap, parseDelta, parseOverviewArgs, runOverview, unpublishedChanges } from "../src/commands/overview.js";
import { createMate } from "../src/mate.js";
import { fakeRunner } from "./helpers.js";

const ok = (/** @type {unknown} */ stdout) => ({ ok: true, code: 0, stdout: typeof stdout === "string" ? stdout : JSON.stringify(stdout) });
const REF = "refs/remotes/origin/mate/inbox";

/** @param {string} capability @param {{ repository: string, area: string }[]} scopes @param {string} body */
const delta = (capability, scopes, body) =>
  [
    "<!-- mate:delta",
    "change: x",
    `capability: ${capability}`,
    "scopes:",
    ...scopes.flatMap((s) => [`  - repository: ${s.repository}`, `    area: ${s.area}`]),
    "-->",
    "",
    body,
  ].join("\n");

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "mate-herdr-overview-"));
after(() => fs.rm(tmp, { recursive: true, force: true }));

/** @param {Record<string, string>} files Relative path → content. */
async function companion(files) {
  const root = await fs.mkdtemp(path.join(tmp, "c-"));
  for (const [rel, text] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true });
    await fs.writeFile(path.join(root, rel), text);
  }
  return root;
}

const UI = { repository: "org/app", area: "packages/ui" };
const API = { repository: "org/app", area: "packages/api" };

async function fixture() {
  return companion({
    "openspec/changes/add-x/proposal.md": "# add-x",
    "openspec/changes/add-x/specs/auth/spec.md": delta("auth", [UI], "## MODIFIED Requirements\n\n### Requirement: Login\n\ntext\n"),
    "openspec/changes/old-y/proposal.md": "# old-y",
    "openspec/changes/archive/2026-12-01-old-y/proposal.md": "# old-y",
    "openspec/changes/no-spec/proposal.md": "# no-spec",
  });
}

/**
 * @param {string} comp
 * @param {object[]} groups
 * @param {Record<string, Partial<import("../src/run.js").RunResult>>} [extra]
 */
function deps(comp, groups, extra = {}) {
  const pending = ok({ companionPath: comp, submitted: { pendingBranch: "mate/inbox", ref: REF, fetchedAt: "2026-12-01T14:41:00.000Z", stale: true, groups } });
  const fake = fakeRunner({
    "mate artifact pending": pending,
    "mate workflow next add-x": ok({ ok: true, stage: "apply", actions: [{ kind: "skill", skill: "mate-apply-change", change: "add-x" }] }),
    "mate workflow next": ok({ ok: true, stage: "review", actions: [] }),
    "mate session context --repo /repo": ok({ repositoryId: "app", companionPath: comp }),
    [`git -C ${comp} symbolic-ref`]: ok("origin/main\n"),
    [`git -C ${comp} fetch`]: ok(""),
    [`git -C ${comp} ls-tree --name-only ${REF}:openspec/changes/fix-z/specs`]: ok("auth\n"),
    [`git -C ${comp} show ${REF}:openspec/changes/fix-z/specs/auth/spec.md`]: ok(delta("auth", [UI], "## MODIFIED Requirements\n### Requirement: Logout\n")),
    ...extra,
  });
  return { fake, deps: { run: fake.run, mate: createMate(fake.run), cwd: "/repo" } };
}

/** @param {object} [fields] */
const inboxChange = (fields = {}) => ({ name: "fix-z", author: "ana", origin: "others", path: "openspec/changes/fix-z", touches: [{ capability: "auth", requirement: "Logout" }], ...fields });

test("args: --json and --fetch, others refused", () => {
  assert.deepEqual(parseOverviewArgs(["--fetch", "--json"]), { ok: true, json: true, fetch: true });
  assert.equal(parseOverviewArgs(["x"]).ok, false);
});

test("delta parser reads ADDED/MODIFIED/REMOVED names, RENAMED FROM and scopes", () => {
  const text = delta("auth", [UI, API, UI], [
    "## ADDED Requirements",
    "### Requirement: New one",
    "#### Scenario: s",
    "```",
    "### Requirement: In a fence",
    "```",
    "## MODIFIED Requirements",
    "### Requirement: Login",
    "## REMOVED Requirements",
    "### Requirement: Gone",
    "## RENAMED Requirements",
    "- FROM: `### Requirement: Old name`",
    "- TO: `### Requirement: New name`",
    "## Other",
    "### Requirement: Not a delta",
  ].join("\n"));
  assert.deepEqual(parseDelta(text), { requirements: ["New one", "Login", "Gone", "Old name"], scopes: [UI, API] });
});

test("unpublished changes leave out dated archives and the archive folder", async () => {
  assert.deepEqual(await unpublishedChanges(await fixture()), ["add-x", "no-spec"]);
});

test("overview lists changes with stage, actions and touches", async () => {
  const comp = await fixture();
  const result = await buildOverview({ fetch: false }, deps(comp, []).deps);
  assert.ok(result.ok);
  assert.equal(result.companion, comp);
  assert.equal(result.project, "app");
  assert.deepEqual(result.changes.map((c) => [c.name, c.stage]), [["add-x", "apply"], ["no-spec", "review"]]);
  assert.deepEqual(result.changes[0].actions, [{ kind: "skill", skill: "mate-apply-change", change: "add-x" }]);
  assert.deepEqual(result.changes[0].touches, [{ capability: "auth", requirement: "Login" }]);
  assert.deepEqual(result.changes[0].areas, [UI]);
  assert.deepEqual(result.changes[1].touches, []);
});

test("project falls back to the companion folder name", async () => {
  const comp = await fixture();
  const result = await buildOverview({ fetch: false }, deps(comp, [], { "mate session context --repo /repo": { ok: false, code: 1 } }).deps);
  assert.ok(result.ok);
  assert.equal(result.project, path.basename(comp));
});

test("teammate's submission: author, origin, state and shared Area only", async () => {
  const comp = await fixture();
  const group = { group: "g1", publishable: true, blocked: false, heldBy: [], changes: [inboxChange()] };
  const result = await buildOverview({ fetch: false }, deps(comp, [group]).deps);
  assert.ok(result.ok);
  const [g] = result.inbox.groups;
  assert.deepEqual([g.group, g.publishable, g.blocked, g.needsRefresh], ["g1", true, false, false]);
  const [c] = g.changes;
  assert.deepEqual([c.name, c.author, c.origin], ["fix-z", "ana", "others"]);
  assert.equal(c.blocked, null);
  assert.deepEqual(c.conflicts, []);
  assert.deepEqual(c.sharedAreas, [{ ...UI, change: "add-x" }]);
  assert.equal(result.inbox.stale, true);
});

test("requirement conflict suppresses the shared Area for that change", async () => {
  const comp = await fixture();
  const group = { group: "g1", changes: [inboxChange({ touches: [{ capability: "auth", requirement: "Login" }] })] };
  const result = await buildOverview({ fetch: false }, deps(comp, [group]).deps);
  assert.ok(result.ok);
  const [c] = result.inbox.groups[0].changes;
  assert.deepEqual(c.conflicts, [{ capability: "auth", requirement: "Login", change: "add-x" }]);
  assert.deepEqual(c.sharedAreas, []);
});

test("own submission is not compared with the local change of the same name", () => {
  const local = { name: "add-x", touches: [{ capability: "auth", requirement: "Login" }], areas: [UI] };
  assert.deepEqual(overlap({ ...local }, [local]), { conflicts: [], sharedAreas: [] });
});

test("--fetch fetches the inbox and default branches and reports fresh", async () => {
  const comp = await fixture();
  const { fake, deps: d } = deps(comp, []);
  const result = await buildOverview({ fetch: true }, d);
  assert.ok(result.ok);
  assert.equal(result.inbox.stale, false);
  const fetch = fake.calls.find((c) => c.includes("fetch"));
  assert.deepEqual(fetch, ["git", "-C", comp, "fetch", "--prune", "origin", "+refs/heads/mate/inbox*:refs/remotes/origin/mate/inbox*", "+refs/heads/main:refs/remotes/origin/main"]);
  assert.equal(fake.calls.filter((c) => c.join(" ").startsWith("mate artifact pending")).length, 2);
});

test("a failed fetch passes the last groups through as stale", async () => {
  const comp = await fixture();
  const group = { group: "g1", changes: [inboxChange()] };
  const { deps: d } = deps(comp, [group], { [`git -C ${comp} fetch`]: { ok: false, code: 128, stderr: "fatal: unable to access remote\n" } });
  const result = await buildOverview({ fetch: true }, d);
  assert.ok(result.ok);
  assert.deepEqual([result.inbox.stale, result.inbox.error, result.inbox.fetchedAt], [true, "fatal: unable to access remote", "2026-12-01T14:41:00.000Z"]);
  assert.equal(result.inbox.groups[0].changes[0].name, "fix-z");
});

test("mate failing prints ok:false JSON and exits non-zero", async () => {
  const fake = fakeRunner({ "mate artifact pending": { ok: false, code: 1, stderr: "no companion found\n" } });
  /** @type {string[]} */
  const out = [];
  const before = process.exitCode;
  await runOverview(["--json"], { run: fake.run, cwd: "/repo", out: (t) => out.push(t), err: () => {} });
  assert.equal(process.exitCode, 1);
  process.exitCode = before;
  assert.deepEqual(JSON.parse(out.join("")), { ok: false, error: "no companion found" });
});

test("runOverview --json prints the overview", async () => {
  const comp = await fixture();
  const { fake } = deps(comp, []);
  /** @type {string[]} */
  const out = [];
  await runOverview(["--json"], { run: fake.run, cwd: "/repo", out: (t) => out.push(t), err: () => {} });
  const parsed = JSON.parse(out.join(""));
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.changes.map((/** @type {{ name: string }} */ c) => c.name), ["add-x", "no-spec"]);
});

test("a blocked inbox change carries its reason", async () => {
  const comp = await fixture();
  const group = { group: "g1", blocked: true, changes: [inboxChange({ blocked: { reason: "delta conflicts", paths: [], since: "x" } })] };
  const result = await buildOverview({ fetch: false }, deps(comp, [group]).deps);
  assert.ok(result.ok);
  assert.equal(result.inbox.groups[0].changes[0].blocked, "delta conflicts");
});
