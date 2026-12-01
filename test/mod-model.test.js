import assert from "node:assert/strict";
import { test } from "node:test";

import {
  STAGE_ORDER,
  agentOrder,
  attentionCount,
  baseName,
  buildRows,
  mateRows,
  parseDelivery,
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

test("parseDelivery reads submitted groups", () => {
  const out = JSON.stringify({
    companionPath: "/c",
    submitted: {
      groups: [
        { group: "g1", changes: [{ name: "add-x" }], publishable: true },
        { group: "g2", changes: [{ name: "add-y" }, { name: "add-z" }], publishable: false },
      ],
    },
  });
  assert.deepEqual(parseDelivery(out), [
    { key: "/c\ng1", changes: ["add-x"], publishable: true },
    { key: "/c\ng2", changes: ["add-y", "add-z"], publishable: false },
  ]);
  assert.deepEqual(parseDelivery(JSON.stringify({ submitted: { groups: [] } })), []);
  assert.deepEqual(parseDelivery(JSON.stringify({ pending: [] })), []);
  assert.equal(parseDelivery("nope"), null);
  assert.equal(parseDelivery("[]"), null);
});

test("publishInvocation lists the group's changes", () => {
  assert.equal(publishInvocation({ changes: ["add-x"] }), "/mate-publish-artifact add-x");
  assert.equal(publishInvocation({ changes: ["add-y", "add-z"] }), "/mate-publish-artifact add-y add-z");
});
