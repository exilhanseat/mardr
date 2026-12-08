import assert from "node:assert/strict";
import { test } from "node:test";

import {
  STAGE_ORDER,
  agentOrder,
  attentionCount,
  baseName,
  buildRows,
  mateRows,
  clockTime,
  firstAction,
  inboxState,
  lacksHerdrPlugin,
  markerOf,
  markerText,
  mergeOverviews,
  parseOverview,
  projectBlocks,
  ageText,
  nextStep,
  statusSince,
  parseSessions,
  parseStage,
  publishInvocation,
  resolveMate,
  stageTransitions,
  staleChanges,
  tabUpkeep,
} from "../mod/mate-agents/model.js";
import { STATIC_STAGES } from "../src/stages.js";

const agents = [
  { address: "t7", pane: "p1", status: "working" },
  { address: "t8", pane: "p2", status: "idle" },
];
/** @type {{ address: string, cwd: string, labels: Record<string, string> }[]} */
const terminals = [
  { address: "t7", cwd: "/dev/mardr", labels: { "mate.session": "s1" } },
  { address: "t8", cwd: "/dev/other", labels: {} },
];

test("tracked agent shows project, change and stage", () => {
  const sessions = new Map([["s1", { id: "s1", cwd: "/dev/mardr", change: "add-x" }]]);
  const stages = new Map([["add-x", { stage: "apply" }]]);
  const [tracked] = buildRows(agents, terminals, sessions, stages);
  assert.deepEqual(
    { project: tracked.project, change: tracked.change, stage: tracked.stage, status: tracked.status, tracked: tracked.tracked },
    { project: "mardr", change: "add-x", stage: "apply", status: "working", tracked: true },
  );
});

test("untracked agent shows its folder and no change", () => {
  const [, untracked] = buildRows(agents, terminals, new Map(), new Map());
  assert.deepEqual([untracked.project, untracked.change, untracked.stage, untracked.tracked], ["other", null, null, false]);
});

test("rows survive mate being unavailable", () => {
  const rows = buildRows(agents, terminals, null, new Map());
  assert.equal(rows.length, 2);
  assert.equal(rows[0].change, null);
  assert.equal(rows[0].project, "mardr");
});

test("staleChanges asks once per change and honours the TTL", () => {
  const sessions = [
    { cwd: "/a", change: "x" },
    { cwd: "/b", change: "x" },
    { cwd: "/c", change: "y" },
    { cwd: "/d" },
  ];
  assert.deepEqual(staleChanges(sessions, new Map(), 1000), [{ change: "x", cwd: "/a" }, { change: "y", cwd: "/c" }]);
  const cached = new Map([["x", { at: 900 }], ["y", { at: 0 }]]);
  assert.deepEqual(staleChanges(sessions, cached, 1000, 500), [{ change: "y", cwd: "/c" }]);
});

test("parsers tolerate garbage", () => {
  assert.equal(parseSessions("x"), null);
  assert.equal(parseSessions('[{"id":"s1","cwd":"/r"}]')?.get("s1")?.cwd, "/r");
  assert.equal(parseSessions('{"version":2,"sessions":[{"id":"s1","cwd":"/r"}]}')?.get("s1")?.cwd, "/r");
  assert.equal(parseStage('{"stage":"review"}'), "review");
  assert.equal(parseStage("{}"), null);
  assert.equal(baseName("/a/b/"), "b");
});

test("resolveMate runs a JS mate through the resolved node", () => {
  const out = "banner\nMATE_HERDR_NODE=/n/node\nMATE_HERDR_MATE=/n/mate\n";
  assert.deepEqual(resolveMate(out, () => "#!/usr/bin/env node"), { command: "/n/node", prefix: ["/n/mate"] });
  assert.deepEqual(resolveMate(out, () => "\u007fELF"), { command: "/n/mate", prefix: [] });
  assert.equal(resolveMate("MATE_HERDR_NODE=/n/node\nMATE_HERDR_MATE=\n", () => null), null);
});

test("mateRows keeps only agents with a mate session", () => {
  const sessions = new Map([["s1", { id: "s1", cwd: "/dev/mardr" }]]);
  assert.deepEqual(mateRows(buildRows(agents, terminals, sessions, new Map())).map((r) => r.address), ["t7"]);
  assert.deepEqual(mateRows(buildRows(agents, terminals, null, new Map())), []);
});

/** @param {string} address @param {string} status @param {string | null} [stage] @param {boolean} [tracked] */
const row = (address, status, stage = null, tracked = true) => ({ address, status, stage, tracked, change: tracked ? "add-x" : null });

test("STAGE_ORDER mirrors the plugin's stages", () => {
  assert.deepEqual(STAGE_ORDER, Object.keys(STATIC_STAGES));
});

test("attentionCount counts blocked and done mate agents only", () => {
  assert.equal(attentionCount([row("a", "blocked"), row("b", "done"), row("c", "working")]), 2);
  assert.equal(attentionCount([row("a", "idle"), row("b", "working")]), 0);
  assert.equal(attentionCount([row("a", "blocked", null, false)]), 0);
});

test("stageTransitions reports changed stages, not first reads or unknown stages", () => {
  const prev = new Map([["add-x", { stage: "apply" }], ["add-y", { stage: "apply" }], ["add-z", { stage: null }], ["add-w", { stage: "submit" }]]);
  const next = new Map([
    ["add-x", { stage: "submit" }],
    ["add-y", { stage: null }],
    ["add-z", { stage: "apply" }],
    ["add-w", { stage: "submit" }],
    ["add-new", { stage: "apply" }],
  ]);
  assert.deepEqual(stageTransitions(prev, next), [{ change: "add-x", from: "apply", to: "submit" }]);
});

test("agentOrder puts blocked first, then stage order, unknown stage last", () => {
  assert.deepEqual(agentOrder([row("A", "working", "apply"), row("B", "blocked", "submit"), row("C", "idle", "propose")]), ["B", "C", "A"]);
  assert.deepEqual(agentOrder([row("t2", "idle", null), row("t9", "idle", "review"), row("t1", "idle", "apply"), row("t0", "idle", null, false)]), ["t1", "t2", "t9"]);
});

/** @type {{ address: string, labels: Record<string, string> }[]} */
const upkeepTerminals = [{ address: "t7", labels: { "mate.opened": "1", "mate.change": "add-x" } }, { address: "t8", labels: { "mate.change": "add-y" } }];
/** @param {Partial<{ name: string, settled: boolean }>} [tab] */
const upkeepWorld = (tab = {}) => ({
  agents: [{ address: "t7", tab: "tb1" }, { address: "t8", tab: "tb2" }],
  terminals: upkeepTerminals,
  spaces: [{ tabs: [{ id: "tb1", name: "add-x", settled: false, ...tab }, { id: "tb2", name: "add-y", settled: false }] }],
});
/** @param {string} change @param {string | null} stage @param {string} [address] */
const at = (change, stage, address = "t7") => ({ address, change, stage });

test("tabUpkeep names opened tabs after change and stage", () => {
  const w = upkeepWorld();
  const result = tabUpkeep([at("add-x", "apply"), at("add-y", "apply", "t8")], w.agents, w.terminals, w.spaces, new Map());
  assert.deepEqual(result, { renames: [{ id: "tb1", name: "add-x · apply" }], settles: [], settled: new Map() });
  const named = upkeepWorld({ name: "add-x · apply" });
  assert.deepEqual(tabUpkeep([at("add-x", "apply")], named.agents, named.terminals, named.spaces, new Map()).renames, []);
  assert.deepEqual(tabUpkeep([at("add-x", null)], w.agents, w.terminals, w.spaces, new Map()).renames, []);
});

test("tabUpkeep settles once per stage change into submit or publish", () => {
  const w = upkeepWorld({ name: "add-x · submit" });
  const first = tabUpkeep([at("add-x", "submit")], w.agents, w.terminals, w.spaces, new Map());
  assert.deepEqual(first.settles, ["tb1"]);
  // User shows the tab again; the stage stays.
  assert.deepEqual(tabUpkeep([at("add-x", "submit")], w.agents, w.terminals, w.spaces, first.settled).settles, []);
  // A missed read keeps the memo.
  const missed = tabUpkeep([], w.agents, w.terminals, w.spaces, first.settled);
  assert.deepEqual(tabUpkeep([at("add-x", "submit")], w.agents, w.terminals, w.spaces, missed.settled).settles, []);
  // Next stage settles again; leaving and re-entering does too.
  assert.deepEqual(tabUpkeep([at("add-x", "publish")], w.agents, w.terminals, w.spaces, first.settled).settles, ["tb1"]);
  const back = tabUpkeep([at("add-x", "apply")], w.agents, w.terminals, w.spaces, first.settled);
  assert.deepEqual(tabUpkeep([at("add-x", "submit")], w.agents, w.terminals, w.spaces, back.settled).settles, ["tb1"]);
  // Already settled: nothing to do, memo kept.
  const put = upkeepWorld({ name: "add-x · submit", settled: true });
  const quiet = tabUpkeep([at("add-x", "submit")], put.agents, put.terminals, put.spaces, new Map());
  assert.deepEqual([quiet.settles, [...quiet.settled]], [[], [["tb1", "submit"]]]);
});

test("tabUpkeep leaves tabs without a mate.opened terminal alone", () => {
  const w = upkeepWorld();
  assert.deepEqual(tabUpkeep([at("add-y", "submit", "t8")], w.agents, w.terminals, w.spaces, new Map()), { renames: [], settles: [], settled: new Map() });
});

/** @param {object} [fields] */
const overview = (fields = {}) => ({
  ok: true,
  companion: "/c/app",
  project: "app",
  changes: [{ name: "add-x", stage: "apply", actions: [{ kind: "skill", skill: "mate-apply-change" }], touches: [] }],
  inbox: {
    fetchedAt: "2026-12-01T14:41:00.000Z",
    stale: false,
    error: null,
    groups: [
      { group: "g-own", publishable: true, blocked: false, heldBy: [], changes: [{ name: "add-x", author: "me", origin: "yours", conflicts: [], sharedAreas: [] }] },
      { group: "g-ana", publishable: false, blocked: false, heldBy: [], changes: [{ name: "fix-z", author: "ana", origin: "others", conflicts: [], sharedAreas: [] }] },
    ],
  },
  ...fields,
});

test("parseOverview reads changes and groups, rejects failures", () => {
  const parsed = parseOverview(JSON.stringify(overview()));
  assert.deepEqual(parsed?.changes, [{ name: "add-x", stage: "apply", actions: [{ kind: "skill", skill: "mate-apply-change" }] }]);
  assert.deepEqual(parsed?.inbox.groups.map((g) => g.group), ["g-own", "g-ana"]);
  assert.equal(parseOverview(JSON.stringify({ ok: false, error: "x" })), null);
  assert.equal(parseOverview("nope"), null);
});

test("mergeOverviews dedupes per companion, orders others first, flags several companions", () => {
  const a = /** @type {import("../mod/mate-agents/model.js").Overview} */ (parseOverview(JSON.stringify(overview())));
  const b = /** @type {import("../mod/mate-agents/model.js").Overview} */ (parseOverview(JSON.stringify(overview({ companion: "/c/api", project: "api" }))));
  const one = mergeOverviews([{ cwd: "/wt1", overview: a }, { cwd: "/wt2", overview: a }]);
  assert.deepEqual(one.changes.map((c) => [c.name, c.cwd, c.project]), [["add-x", "/wt1", "app"]]);
  assert.deepEqual(one.groups.map((g) => g.group), ["g-ana", "g-own"]);
  assert.deepEqual([one.multi, one.error], [false, null]);
  const two = mergeOverviews([{ cwd: "/wt1", overview: a }, { cwd: "/api", overview: b }]);
  assert.deepEqual(two.changes.map((c) => c.project), ["app", "api"]);
  assert.equal(two.multi, true);
});

test("mergeOverviews reports an error only when every folder failed", () => {
  const a = /** @type {import("../mod/mate-agents/model.js").Overview} */ (parseOverview(JSON.stringify(overview())));
  assert.equal(mergeOverviews([{ cwd: "/x", error: "boom" }, { cwd: "/wt1", overview: a }]).error, null);
  assert.equal(mergeOverviews([{ cwd: "/x", error: "boom" }, { cwd: "/y", error: "bang" }]).error, "boom");
  assert.deepEqual(mergeOverviews([]), { changes: [], groups: [], stale: [], projects: new Map(), multi: false, error: null });
});

test("mergeOverviews lists stale inboxes with their last fetch", () => {
  const stale = overview({ inbox: { ...overview().inbox, stale: true, error: "offline" } });
  const merged = mergeOverviews([{ cwd: "/wt1", overview: /** @type {any} */ (parseOverview(JSON.stringify(stale))) }]);
  assert.deepEqual(merged.stale, [{ project: "app", fetchedAt: "2026-12-01T14:41:00.000Z", error: "offline" }]);
});

test("inboxState: blocked > held > publishable > waiting", () => {
  assert.equal(inboxState({ blocked: true, heldBy: ["a"], publishable: true }), "blocked");
  assert.equal(inboxState({ blocked: false, heldBy: ["a"], publishable: true }), "held");
  assert.equal(inboxState({ blocked: false, heldBy: [], publishable: true }), "publishable");
  assert.equal(inboxState({ blocked: false, heldBy: [], publishable: false }), "waiting");
});

test("markerOf: conflict > hint > none, none for your own", () => {
  const conflict = { capability: "auth", requirement: "Login", change: "add-x" };
  const area = { repository: "org/app", area: ".", change: "add-y" };
  assert.equal(markerOf({ origin: "others", conflicts: [conflict], sharedAreas: [area] }), "conflict");
  assert.equal(markerOf({ origin: "others", conflicts: [], sharedAreas: [area] }), "hint");
  assert.equal(markerOf({ origin: "others", conflicts: [], sharedAreas: [] }), "none");
  assert.equal(markerOf({ origin: "yours", conflicts: [conflict], sharedAreas: [] }), "none");
  assert.equal(markerText({ origin: "others", conflicts: [conflict], sharedAreas: [] }), "conflict: Login (add-x)");
  assert.equal(markerText({ origin: "others", conflicts: [], sharedAreas: [area, area] }), "same Area as add-y");
});

test("firstAction and clockTime", () => {
  assert.equal(firstAction([{ kind: "skill", skill: "mate-apply-change" }, { kind: "text", text: "x" }]), "/mate-apply-change");
  assert.equal(firstAction([{ kind: "text", text: "Review proposal" }]), "Review proposal");
  assert.equal(firstAction([]), "");
  assert.equal(clockTime(new Date(2026, 11, 1, 14, 41).toISOString()), "14:41");
  assert.equal(clockTime(null), null);
});

test("publishInvocation lists the group's changes", () => {
  assert.equal(publishInvocation({ changes: ["add-x"] }), "/mate-publish-artifact add-x");
  assert.equal(publishInvocation({ changes: ["add-y", "add-z"] }), "/mate-publish-artifact add-y add-z");
  assert.equal(publishInvocation({ changes: [{ name: "fix-z" }] }), "/mate-publish-artifact fix-z");
});

test("parseOverview falls back to the companion folder for the project", () => {
  const { project: _p, ...rest } = overview();
  assert.equal(parseOverview(JSON.stringify(rest))?.project, "app");
});

test("projectBlocks: by name, agents then changes no agent works on, worktrees under their project", () => {
  const app = /** @type {import("../mod/mate-agents/model.js").Overview} */ (parseOverview(JSON.stringify(overview())));
  const api = /** @type {import("../mod/mate-agents/model.js").Overview} */ (
    parseOverview(JSON.stringify(overview({ companion: "/c/api", project: "api", changes: [{ name: "fix-y", stage: "propose", actions: [] }] })))
  );
  const merged = mergeOverviews([{ cwd: "/dev/app-add-x", overview: app }, { cwd: "/dev/api", overview: api }]);
  const rows = [
    { address: "t1", cwd: "/dev/app-add-x", project: "app-add-x", change: "add-x", status: "idle", stage: "apply" },
    { address: "t2", cwd: "/dev/other", project: "other", change: null, status: "idle", stage: null },
  ];
  const blocks = projectBlocks(rows, merged);
  assert.deepEqual(
    blocks.map((b) => [b.project, b.agents.map((a) => a.address), b.changes.map((c) => c.name)]),
    [["api", [], ["fix-y"]], ["app", ["t1"], []], ["other", ["t2"], []]],
  );
  assert.deepEqual(projectBlocks(rows, null).map((b) => b.project), ["app-add-x", "other"]);
});

test("an agent's change falls back to its terminal's mate.change label", () => {
  const labelled = [{ address: "t7", cwd: "/dev/mardr", labels: { "mate.session": "s1", "mate.change": "add-x" } }];
  const stages = new Map([["add-x", { stage: "apply" }]]);
  const [lost] = buildRows([agents[0]], labelled, new Map([["s1", { id: "s1", cwd: "/dev/mardr" }]]), stages);
  assert.deepEqual([lost.change, lost.stage], ["add-x", "apply"]);
  const [own] = buildRows([agents[0]], labelled, new Map([["s1", { id: "s1", cwd: "/dev/mardr", change: "add-y" }]]), stages);
  assert.equal(own.change, "add-y");
  const [untracked] = buildRows([agents[0]], labelled, new Map(), stages);
  assert.equal(untracked.change, null);
});

test("projectBlocks orders blocked agents first, then by stage, and counts attention", () => {
  const rows = [
    { address: "t1", cwd: "/a", project: "a", change: "x", status: "working", stage: "submit" },
    { address: "t2", cwd: "/a", project: "a", change: "y", status: "idle", stage: "apply" },
    { address: "t3", cwd: "/a", project: "a", change: "z", status: "blocked", stage: "publish" },
    { address: "t4", cwd: "/a", project: "a", change: null, status: "done", stage: null },
  ];
  const [block] = projectBlocks(rows, null);
  assert.deepEqual(block.agents.map((a) => a.address), ["t3", "t2", "t1", "t4"]);
  assert.equal(block.attention, 2);
});

test("statusSince keeps the time while the status stays", () => {
  const first = statusSince(new Map(), [{ address: "t1", status: "idle" }], 1000);
  const same = statusSince(first, [{ address: "t1", status: "idle" }], 5000);
  assert.equal(same.get("t1")?.since, 1000);
  const changed = statusSince(same, [{ address: "t1", status: "working" }], 9000);
  assert.deepEqual(changed.get("t1"), { status: "working", since: 9000 });
  assert.deepEqual([ageText(30000), ageText(5 * 60000), ageText(3 * 3600000), ageText(50 * 3600000)], ["<1m", "5m", "3h", "2d"]);
});

test("nextStep labels the step after its skill", () => {
  assert.deepEqual(nextStep([{ kind: "skill", skill: "mate-submit-change" }]), { label: "submit", invocation: "/mate-submit-change" });
  assert.deepEqual(nextStep([{ kind: "skill", skill: "mate-publish-artifact" }]), { label: "publish", invocation: "/mate-publish-artifact" });
  assert.deepEqual(nextStep([{ kind: "text", text: "Review" }], "review"), { label: "review", invocation: null });
});

test("parseOverview keeps a blocked inbox change's reason", () => {
  const o = /** @type {any} */ (overview());
  o.inbox.groups[1].changes[0] = { ...o.inbox.groups[1].changes[0], blocked: "delta conflicts" };
  assert.equal(parseOverview(JSON.stringify(o))?.inbox.groups[1].changes[0].blocked, "delta conflicts");
});

test("show-me agents are marked and listed after the project's other agents", () => {
  /** @type {{ address: string, cwd: string, labels: Record<string, string> }[]} */
  const terms = [
    { address: "t1", cwd: "/a", labels: { "mate.session": "s1" } },
    { address: "t2", cwd: "/a", labels: { "mate.session": "s2", "mate.change": "add-x", "mate.show-me": "1" } },
  ];
  const sessions = new Map([["s1", { id: "s1", cwd: "/a", change: "add-x" }], ["s2", { id: "s2", cwd: "/a" }]]);
  const rows = buildRows([{ address: "t2", pane: "p2", status: "working" }, { address: "t1", pane: "p1", status: "idle" }], terms, sessions, new Map());
  assert.deepEqual(rows.map((r) => [r.address, r.showMe, r.change]), [["t2", true, "add-x"], ["t1", false, "add-x"]]);
  const [block] = projectBlocks(rows, null);
  assert.deepEqual(block.agents.map((a) => a.address), ["t1", "t2"]);
});

test("lacksHerdrPlugin spots a folder whose companion does not declare the plugin", () => {
  assert.equal(lacksHerdrPlugin({ stderr: "mate: unknown capability command: herdr\nWrong or unclear? Run: …" }), true);
  assert.equal(lacksHerdrPlugin({ stderr: "mate: unknown capability command: herdrx" }), false);
  assert.equal(lacksHerdrPlugin({ stderr: "boom" }), false);
  assert.equal(lacksHerdrPlugin({}), false);
});
