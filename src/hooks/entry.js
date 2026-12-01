#!/usr/bin/env node
// Claude hook entry: `node entry.js start|end|stop --mate-herdr-hook`. Always exits 0.
import { createHc } from "../hc.js";
import { createMate } from "../mate.js";
import { onSessionEnd, onSessionStart, onStop, readEvent } from "./session.js";

/** @returns {Promise<string>} */
async function readStdin() {
  if (process.stdin.isTTY) return "";
  let text = "";
  for await (const chunk of process.stdin) text += chunk;
  return text;
}

async function main() {
  const kind = process.argv[2];
  // Outside Herdr: skip before reading input or spawning anything.
  if (!process.env.HC_TERMINAL_ID) return;
  let input = null;
  try {
    input = JSON.parse((await readStdin()) || "null");
  } catch {
    /* no payload */
  }
  const event = readEvent(input, process.env, process.cwd());
  if (!event) return;
  const deps = {
    mate: createMate(),
    hc: createHc(),
    log: (/** @type {string} */ message) => process.stderr.write(`mate-herdr: ${message}\n`),
  };
  if (kind === "start") await onSessionStart(event, deps);
  else if (kind === "end") await onSessionEnd(event, deps);
  else if (kind === "stop") await onStop(event, deps);
}

main()
  .catch((error) => process.stderr.write(`mate-herdr: ${String(error)}\n`))
  .finally(() => {
    process.exitCode = 0;
  });
