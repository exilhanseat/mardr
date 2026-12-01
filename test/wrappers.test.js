import assert from "node:assert/strict";
import { test } from "node:test";

import { createHc } from "../src/hc.js";
import { createMate } from "../src/mate.js";
import { parseJson, runProgram } from "../src/run.js";
import { fakeRunner } from "./helpers.js";

test("runProgram resolves for a missing program", async () => {
  const result = await runProgram("definitely-not-a-program-xyz", []);
  assert.equal(result.ok, false);
  assert.equal(result.code, null);
});

test("runProgram collects output and exit code", async () => {
  const result = await runProgram(process.execPath, ["-e", "process.stdout.write('hi'); process.exit(3)"]);
  assert.deepEqual([result.ok, result.code, result.stdout], [false, 3, "hi"]);
});

test("runProgram times out", async () => {
  const result = await runProgram(process.execPath, ["-e", "setTimeout(() => {}, 5000)"], { timeoutMs: 100 });
  assert.equal(result.ok, false);
  assert.match(result.stderr, /timed out/);
});

test("runProgram streams stderr chunks to onStderr", async () => {
  /** @type {string[]} */
  const chunks = [];
  const result = await runProgram(process.execPath, ["-e", "process.stderr.write('progress')"], { onStderr: (c) => chunks.push(c) });
  assert.equal(chunks.join(""), "progress");
  assert.equal(result.stderr, "progress");
});

test("parseJson returns null on bad input", () => {
  assert.equal(parseJson("{"), null);
  assert.deepEqual(parseJson("[1]"), [1]);
});

test("mate.listSessions parses the list and returns null on failure", async () => {
  const ok = fakeRunner({ "mate session list": { ok: true, code: 0, stdout: '[{"id":"s1","runtime":"claude","cwd":"/r"}]' } });
  assert.deepEqual(await createMate(ok.run).listSessions(), [{ id: "s1", runtime: "claude", cwd: "/r" }]);
  const wrapped = fakeRunner({ "mate session list": { ok: true, code: 0, stdout: '{"version":2,"sessions":[{"id":"s2","runtime":"claude","cwd":"/r"}]}' } });
  assert.deepEqual(await createMate(wrapped.run).listSessions(), [{ id: "s2", runtime: "claude", cwd: "/r" }]);
  assert.equal(await createMate(fakeRunner().run).listSessions(), null);
  const garbage = fakeRunner({ "mate session list": { ok: true, code: 0, stdout: "nope" } });
  assert.equal(await createMate(garbage.run).listSessions(), null);
});

test("mate.addSession passes runtime, id and cwd", async () => {
  const fake = fakeRunner({ "mate session add": { ok: true, code: 0 } });
  assert.equal(await createMate(fake.run).addSession({ id: "s1", cwd: "/r" }), true);
  assert.deepEqual(fake.calls[0], ["mate", "session", "add", "--runtime", "claude", "--id", "s1", "--cwd", "/r", "--origin", "unmanaged", "--json"]);
});

test("hc.labels reads labels; hc.label joins pairs", async () => {
  const fake = fakeRunner({
    "hc get t7": { ok: true, code: 0, stdout: '{"labels":{"mate.session":"s1"}}' },
    "hc label": { ok: true, code: 0 },
  });
  const hc = createHc(fake.run);
  assert.deepEqual(await hc.labels("t7"), { "mate.session": "s1" });
  assert.equal(await hc.labels("t9"), null);
  assert.equal(await hc.label("t7", { a: "1", b: "" }), true);
  assert.deepEqual(fake.calls.at(-1), ["hc", "label", "t7", "a=1", "b="]);
});
