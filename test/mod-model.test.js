import assert from "node:assert/strict";
import { test } from "node:test";

import { baseName, buildRows, mateRows, parseSessions, parseStage, resolveMate, staleChanges } from "../mod/mate-agents/model.js";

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
