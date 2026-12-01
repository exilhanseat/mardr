import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { createHc } from "../src/hc.js";
import { createMate } from "../src/mate.js";
import { CHANGE_LABEL, OWNER_LABEL, SESSION_LABEL, onSessionEnd, onSessionStart, onStop, readEvent } from "../src/hooks/session.js";
import { fakeRunner } from "./helpers.js";

/** @param {Record<string, Partial<import("../src/run.js").RunResult>>} answers */
function deps(answers) {
  const fake = fakeRunner(answers);
  return { fake, deps: { mate: createMate(fake.run), hc: createHc(fake.run) } };
}

const event = { sessionId: "s1", cwd: "/repo", terminal: "t7", origin: /** @type {const} */ ("unmanaged") };
const lines = (/** @type {string[][]} */ calls) => calls.map((c) => c.join(" "));

test("readEvent needs a session id and takes HC_TERMINAL_ID", () => {
  assert.equal(readEvent({}, {}, "/x"), null);
  assert.deepEqual(readEvent({ session_id: "s1" }, { HC_TERMINAL_ID: "t7" }, "/x"), { sessionId: "s1", cwd: "/x", terminal: "t7", origin: "unmanaged" });
  assert.deepEqual(readEvent({ session_id: "s1", cwd: "/r" }, {}, "/x"), { sessionId: "s1", cwd: "/r", terminal: undefined, origin: "unmanaged" });
  assert.equal(readEvent({ session_id: "s1" }, { MATE_SESSION_ORIGIN: "managed" }, "/x")?.origin, "managed");
  assert.equal(readEvent({ session_id: "s1" }, { MATE_SESSION_ORIGIN: "bogus" }, "/x")?.origin, "unmanaged");
});

test("start outside Herdr makes no calls", async () => {
  const { fake, deps: d } = deps({});
  assert.equal(await onSessionStart({ ...event, terminal: undefined }, d), null);
  assert.equal(fake.calls.length, 0);
});

test("start in Herdr registers and labels with owner", async () => {
  const { fake, deps: d } = deps({
    "mate session list": { ok: true, code: 0, stdout: "[]" },
    "mate session add": { ok: true, code: 0 },
    "hc label": { ok: true, code: 0 },
  });
  assert.deepEqual(await onSessionStart(event, d), { registered: true, labelled: true });
  assert.deepEqual(lines(fake.calls), [
    "mate session list --json",
    "mate session add --runtime claude --id s1 --cwd /repo --origin unmanaged --json",
    `hc label t7 ${SESSION_LABEL}=s1 ${OWNER_LABEL}=s1`,
  ]);
});

test("start for an already registered session labels without owner", async () => {
  const { fake, deps: d } = deps({
    "mate session list": { ok: true, code: 0, stdout: '[{"id":"s1","runtime":"claude","cwd":"/repo"}]' },
    "hc label": { ok: true, code: 0 },
  });
  assert.deepEqual(await onSessionStart(event, d), { registered: false, labelled: true });
  assert.deepEqual(lines(fake.calls), ["mate session list --json", `hc label t7 ${SESSION_LABEL}=s1`]);
});

test("start survives a missing hc", async () => {
  const { deps: d } = deps({
    "mate session list": { ok: true, code: 0, stdout: "[]" },
    "mate session add": { ok: true, code: 0 },
  });
  assert.deepEqual(await onSessionStart(event, d), { registered: true, labelled: false });
});

test("end removes own registration and clears labels", async () => {
  const { fake, deps: d } = deps({
    "hc get t7": { ok: true, code: 0, stdout: JSON.stringify({ labels: { [SESSION_LABEL]: "s1", [OWNER_LABEL]: "s1" } }) },
    "mate session remove": { ok: true, code: 0 },
    "hc label": { ok: true, code: 0 },
  });
  assert.deepEqual(await onSessionEnd(event, d), { removed: true, cleared: true });
  assert.deepEqual(lines(fake.calls), [
    "hc get t7 --json",
    "mate session remove s1 --json",
    `hc label t7 ${SESSION_LABEL}= ${OWNER_LABEL}=`,
  ]);
});

test("end leaves an editor-registered session in mate", async () => {
  const { fake, deps: d } = deps({
    "hc get t7": { ok: true, code: 0, stdout: JSON.stringify({ labels: { [SESSION_LABEL]: "s1" } }) },
    "hc label": { ok: true, code: 0 },
  });
  assert.deepEqual(await onSessionEnd(event, d), { removed: false, cleared: true });
  assert.ok(!lines(fake.calls).some((l) => l.startsWith("mate session remove")));
});

test("end ignores labels of another session", async () => {
  const { fake, deps: d } = deps({
    "hc get t7": { ok: true, code: 0, stdout: JSON.stringify({ labels: { [SESSION_LABEL]: "s2", [OWNER_LABEL]: "s2" } }) },
  });
  assert.deepEqual(await onSessionEnd(event, d), { removed: false, cleared: false });
  assert.deepEqual(lines(fake.calls), ["hc get t7 --json"]);
});

test("hook entry exits 0 outside Herdr and with a broken hc", () => {
  const entry = fileURLToPath(new URL("../src/hooks/entry.js", import.meta.url));
  const input = JSON.stringify({ session_id: "s1", cwd: "/tmp" });
  const outside = spawnSync(process.execPath, [entry, "start"], { input, env: { PATH: process.env.PATH } });
  assert.equal(outside.status, 0);
  const broken = spawnSync(process.execPath, [entry, "start"], {
    input,
    env: { PATH: process.env.PATH, HC_TERMINAL_ID: "t7", MATE_HERDR_HC_BIN: "no-such-hc", MATE_HERDR_MATE_BIN: "no-such-mate" },
  });
  assert.equal(broken.status, 0);
});

test("start labels the change mate knows for the session", async () => {
  const { fake, deps: d } = deps({
    "mate session list": { ok: true, code: 0, stdout: '[{"id":"s1","runtime":"claude","cwd":"/repo","change":"add-x"}]' },
    "hc label": { ok: true, code: 0 },
  });
  await onSessionStart(event, d);
  assert.deepEqual(lines(fake.calls).at(-1), `hc label t7 ${SESSION_LABEL}=s1 ${CHANGE_LABEL}=add-x`);
});

test("stop labels a change mate attributed after start", async () => {
  const { fake, deps: d } = deps({
    "mate session list": { ok: true, code: 0, stdout: '[{"id":"s1","runtime":"claude","cwd":"/repo","change":"add-x"}]' },
    "hc get t7": { ok: true, code: 0, stdout: JSON.stringify({ labels: { [SESSION_LABEL]: "s1" } }) },
    "hc label": { ok: true, code: 0 },
  });
  assert.deepEqual(await onStop(event, d), { labelled: true });
  assert.deepEqual(lines(fake.calls), ["mate session list --json", "hc get t7 --json", `hc label t7 ${CHANGE_LABEL}=add-x`]);
});

test("stop sets no label when it already names the change", async () => {
  const { fake, deps: d } = deps({
    "mate session list": { ok: true, code: 0, stdout: '[{"id":"s1","runtime":"claude","cwd":"/repo","change":"add-x"}]' },
    "hc get t7": { ok: true, code: 0, stdout: JSON.stringify({ labels: { [CHANGE_LABEL]: "add-x" } }) },
  });
  assert.deepEqual(await onStop(event, d), { labelled: false });
  assert.ok(!lines(fake.calls).some((l) => l.startsWith("hc label")));
});

test("stop leaves labels alone for a session without a change", async () => {
  const { fake, deps: d } = deps({ "mate session list": { ok: true, code: 0, stdout: '[{"id":"s1","runtime":"claude","cwd":"/repo"}]' } });
  assert.deepEqual(await onStop(event, d), { labelled: false });
  assert.deepEqual(lines(fake.calls), ["mate session list --json"]);
});

test("stop outside Herdr makes no calls", async () => {
  const { fake, deps: d } = deps({});
  assert.equal(await onStop({ ...event, terminal: undefined }, d), null);
  assert.equal(fake.calls.length, 0);
});

test("stop survives failing mate and hc", async () => {
  const { deps: none } = deps({});
  assert.deepEqual(await onStop(event, none), { labelled: false });
  const { deps: noHc } = deps({
    "mate session list": { ok: true, code: 0, stdout: '[{"id":"s1","runtime":"claude","cwd":"/repo","change":"add-x"}]' },
  });
  assert.deepEqual(await onStop(event, noHc), { labelled: false });
});
