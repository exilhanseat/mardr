import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";

import { createHc } from "../hc.js";
import { createHerdrApp } from "../herdr-app.js";
import { CHANGE_LABEL } from "../hooks/session.js";
import { createMate } from "../mate.js";
import { runProgram } from "../run.js";
import { invocation, stageSkill } from "../stages.js";

const GIT = process.env.MATE_HERDR_GIT_BIN || "git";
const USAGE = "usage: mate cap herdr open <change> [--stage <stage> | --show-me] [--here] [--json]";
/** Agent started in a new tab. */
const AGENT = { argv0: "claude", name: "claude-code" };
/** Statuses in which an agent waits for input. */
const IDLE = ["idle", "done"];
/** Marks terminals this command started; the mate-agents mod keeps only their tabs. */
export const OPENED_LABEL = "mate.opened";
/** Marks terminals started with --show-me; never reused for a stage. */
export const SHOW_ME_LABEL = "mate.show-me";
const SHOW_ME_SKILL = "mate-show-me";

/**
 * @typedef {object} OpenDeps
 * @property {import("../mate.js").Mate} mate
 * @property {import("../run.js").Runner} [run] Runs git; defaults to spawning it.
 * @property {import("../hc.js").Hc} hc
 * @property {import("../herdr-app.js").HerdrApp} herdrApp
 * @property {NodeJS.ProcessEnv} env
 * @property {string} cwd
 * @property {() => string} [newTabId]
 * @property {(ms: number) => Promise<void>} [sleep]
 * @property {(text: string) => void} [progress] Receives worktree setup progress; omitted with --json.
 */

/**
 * @typedef {{ ok: true, change: string, stage?: string, terminal: string, action: "reused" | "opened", path?: string, warnings: string[] }
 *   | { ok: false, change?: string, stage?: string, terminal?: string, error: string }} OpenResult
 */

/**
 * @param {string[]} argv
 * @returns {{ ok: true, change: string, stage?: string, here: boolean, showMe: boolean, json: boolean } | { ok: false, json: boolean, error: string }}
 */
export function parseOpenArgs(argv) {
  const json = argv.includes("--json");
  let here = false;
  let showMe = false;
  /** @type {string | undefined} */
  let change;
  /** @type {string | undefined} */
  let stage;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--json") continue;
    if (arg === "--here") {
      here = true;
      continue;
    }
    if (arg === "--show-me") {
      showMe = true;
      continue;
    }
    if (arg === "--stage" || arg.startsWith("--stage=")) {
      const value = arg === "--stage" ? argv[++i] : arg.slice("--stage=".length);
      if (!value || value.startsWith("-")) return { ok: false, json, error: `--stage needs a value; ${USAGE}` };
      stage = value;
    } else if (arg.startsWith("-")) {
      return { ok: false, json, error: `unknown argument: ${arg}; ${USAGE}` };
    } else if (change === undefined) {
      change = arg;
    } else {
      return { ok: false, json, error: `unexpected argument: ${arg}; ${USAGE}` };
    }
  }
  if (!change) return { ok: false, json, error: `a change is required; ${USAGE}` };
  // --show-me ignores --stage: it runs no stage.
  return { ok: true, change, stage: showMe ? undefined : stage, here, showMe, json };
}

/**
 * Opens or reuses the change's Herdr tab and gives its agent the stage's skill invocation.
 * With `showMe`, always opens a new tab running `/mate-show-me <change>`.
 * @param {{ change: string, stage?: string, here?: boolean, showMe?: boolean }} request
 * @param {OpenDeps} deps
 * @returns {Promise<OpenResult>}
 */
export async function openChange({ change, stage: requested, here = false, showMe = false }, deps) {
  const existing = await deps.hc.list({ [CHANGE_LABEL]: change });
  if (existing === null) {
    return { ok: false, change, error: "Herdr is needed: hc is missing or herdr-core is not running." };
  }
  if (showMe) {
    const pane = await openPane(change, existing, deps);
    if (pane) return pane.ok ? { ok: true, change, ...pane.value } : { ok: false, change, error: pane.error };
    const opened = await openTab(change, invocation(SHOW_ME_SKILL, change, AGENT.name), here, deps, {
      labels: { [SHOW_ME_LABEL]: "1" },
      tabName: `${change} · show me`,
    });
    return opened.ok ? { ok: true, change, ...opened.value } : { ok: false, change, error: opened.error };
  }

  let stage = requested;
  if (!stage) {
    const next = await deps.mate.workflowNext(change);
    if (!next?.ok || typeof next.stage !== "string") {
      const reason = next?.problems?.map((p) => p.message).find(Boolean) ?? "mate workflow next failed";
      return { ok: false, change, error: `no stage for ${change}: ${reason}` };
    }
    stage = next.stage;
  }
  const resolved = stageSkill(stage, await deps.mate.workflowSteps(stage));
  if (!resolved.ok) {
    const error = requested ? resolved.error : `${change} is at stage ${stage}, which no skill runs; pass --stage <stage>`;
    return { ok: false, change, stage, error };
  }

  let agents = existing.filter((t) => t.state === "live" && typeof t.status === "string");
  if (agents.length > 0) {
    // Show-me tabs carry the change label too but never take a stage.
    const reports = new Set(((await deps.hc.list({ [SHOW_ME_LABEL]: "1", [CHANGE_LABEL]: change })) ?? []).map((t) => t.address));
    agents = agents.filter((t) => !reports.has(t.address));
  }
  if (agents.length > 0) {
    const idle = agents.find((t) => IDLE.includes(/** @type {string} */ (t.status)));
    if (!idle) {
      const busy = agents[0];
      return { ok: false, change, stage, terminal: busy.address, error: `agent in ${busy.address} is ${busy.status}; nothing sent` };
    }
    const sent = await deps.hc.send(idle.address, invocation(resolved.skill, change, idle.agent));
    if (!sent) return { ok: false, change, stage, terminal: idle.address, error: `hc send to ${idle.address} failed` };
    return { ok: true, change, stage, terminal: idle.address, action: "reused", warnings: [] };
  }

  const opened = await openTab(change, invocation(resolved.skill, change, AGENT.name), here, deps, {
    labels: { [OPENED_LABEL]: "1" },
    tabName: change,
  });
  return opened.ok ? { ok: true, change, stage, ...opened.value } : { ok: false, change, stage, error: opened.error };
}

/**
 * Starts the show-me agent as a pane in the tab of a live terminal of the change, in its folder.
 * @param {string} change
 * @param {import("../hc.js").HcTerminal[]} existing Terminals labelled with the change.
 * @param {OpenDeps} deps
 * @returns {Promise<{ ok: true, value: { terminal: string, action: "opened", path: string, warnings: string[] } } | { ok: false, error: string } | null>}
 *   null when no such terminal sits in a tab.
 */
async function openPane(change, existing, deps) {
  const live = existing.filter((t) => t.state === "live");
  if (live.length === 0) return null;
  const reports = new Set(((await deps.hc.list({ [SHOW_ME_LABEL]: "1", [CHANGE_LABEL]: change })) ?? []).map((t) => t.address));
  // Agents first: their tab is the change's.
  const hosts = live.filter((t) => !reports.has(t.address)).sort((a, b) => Number(typeof b.status === "string") - Number(typeof a.status === "string"));
  for (const host of hosts) {
    const labels = await deps.hc.labels(host.address);
    const space = labels?.["herdr.space"];
    const tab = labels?.["herdr.tab"];
    if (!space || !tab) continue;
    const cwd = host.cwd || ((await deps.mate.repositoryPath(deps.cwd)) ?? deps.cwd);
    const pathEnv = deps.env.PATH ? ["env", `PATH=${deps.env.PATH}`] : [];
    const started = await deps.hc.run({
      argv: [...pathEnv, AGENT.argv0, invocation(SHOW_ME_SKILL, change, AGENT.name)],
      cwd,
      labels: { [CHANGE_LABEL]: change, [SHOW_ME_LABEL]: "1", "herdr.space": space, "herdr.tab": tab },
    });
    if (!started.ok) return { ok: false, error: started.error };
    return { ok: true, value: { terminal: started.terminal, action: "opened", path: cwd, warnings: [] } };
  }
  return null;
}

/**
 * Starts the agent in a new tab, in the change's worktree (or the shared checkout with `here`).
 * @param {string} change
 * @param {string} text Invocation the agent starts with.
 * @param {boolean} here
 * @param {OpenDeps} deps
 * @param {{ labels: Record<string, string>, tabName: string }} tabOptions
 * @returns {Promise<{ ok: true, value: { terminal: string, action: "opened", path: string, warnings: string[] } } | { ok: false, error: string }>}
 */
async function openTab(change, text, here, deps, { labels, tabName }) {
  const space = await callerSpace(deps);
  if (!space) {
    return { ok: false, error: "no Herdr space to open the tab in: run it from a Herdr terminal or open Herdr." };
  }
  const repository = (await deps.mate.repositoryPath(deps.cwd)) ?? deps.cwd;
  /** @type {string[]} */
  const warnings = [];
  let cwd = repository;
  if (!here) {
    const located = await changeWorktree(change, repository, deps);
    if (!located.ok) return { ok: false, error: `${located.error}; pass --here to use the shared checkout` };
    cwd = located.path;
    warnings.push(...located.warnings);
  }
  const tab = (deps.newTabId ?? newTabId)();
  // hc run takes herdr-core's env, whose PATH often lacks nvm; without the caller's PATH the agent's hooks miss mate.
  const pathEnv = deps.env.PATH ? ["env", `PATH=${deps.env.PATH}`] : [];
  const started = await deps.hc.run({
    argv: [...pathEnv, AGENT.argv0, text],
    cwd,
    labels: { [CHANGE_LABEL]: change, ...labels, "herdr.space": space, "herdr.tab": tab },
  });
  if (!started.ok) return { ok: false, error: started.error };

  if (!(await renameTab(deps, tab, tabName))) warnings.push(`could not name tab ${tab} ${tabName}`);
  return { ok: true, value: { terminal: started.terminal, action: "opened", path: cwd, warnings } };
}

/**
 * Path of the change's worktree for the Working Repository, created or reused by mate.
 * @param {string} change
 * @param {string} repository Working Repository checkout.
 * @param {OpenDeps} deps
 * @returns {Promise<{ ok: true, path: string, warnings: string[] } | { ok: false, error: string }>}
 */
async function changeWorktree(change, repository, deps) {
  // mate refuses a branch already checked out elsewhere (e.g. a change applied in the shared checkout).
  const checkedOut = await checkoutWithBranch(repository, await deps.mate.deliveryBranches(change), deps.run ?? runProgram);
  if (checkedOut) return { ok: true, path: checkedOut, warnings: [] };
  deps.progress?.(`Setting up worktree for ${change}…\n`);
  const result = await deps.mate.worktree(change, { onStderr: deps.progress });
  if (!result.ok) return result;
  const target = await realpath(repository);
  const entries = result.repositories.filter((r) => typeof r?.path === "string" && r.path);
  /** @type {typeof entries[number] | undefined} */
  let entry;
  for (const candidate of entries) {
    if (typeof candidate.checkout === "string" && (await realpath(candidate.checkout)) === target) entry = candidate;
  }
  if (!entry && result.repositories.length === 1) entry = entries[0];
  if (!entry) return { ok: false, error: `mate reported no worktree for ${repository}` };
  return { ok: true, path: entry.path, warnings: result.warnings };
}

/**
 * A checkout of the repository (main or linked) that has one of the branches checked out.
 * @param {string} repository
 * @param {string[]} branches
 * @param {import("../run.js").Runner} run
 * @returns {Promise<string | null>}
 */
async function checkoutWithBranch(repository, branches, run) {
  if (branches.length === 0) return null;
  const listed = await run(GIT, ["-C", repository, "worktree", "list", "--porcelain"], { timeoutMs: 5000 });
  if (!listed.ok) return null;
  /** @type {string | null} */
  let current = null;
  for (const line of listed.stdout.split("\n")) {
    if (line.startsWith("worktree ")) current = line.slice("worktree ".length);
    else if (current && line.startsWith("branch refs/heads/") && branches.includes(line.slice("branch refs/heads/".length))) return current;
  }
  return null;
}

/** @param {string} file */
async function realpath(file) {
  return fs.realpath(file).catch(() => file);
}

/**
 * Space of the calling Herdr terminal, else the shown local space.
 * @param {OpenDeps} deps
 */
async function callerSpace(deps) {
  const caller = deps.env.HC_TERMINAL_ID;
  const labels = caller ? await deps.hc.labels(caller) : null;
  return labels?.["herdr.space"] || (await deps.herdrApp.activeSpace());
}

/**
 * Herdr adopts the new terminal asynchronously, so its tab id may be unknown at first.
 * @param {OpenDeps} deps
 * @param {string} tab
 * @param {string} name
 */
async function renameTab(deps, tab, name) {
  const sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  for (let attempt = 0; attempt < 10; attempt++) {
    if (await deps.herdrApp.renameTab(tab, name)) return true;
    await sleep(300);
  }
  return false;
}

/** A tab id Herdr does not know yet, shaped like its own. */
function newTabId() {
  return `tb${randomBytes(16).toString("hex")}`;
}

/**
 * `mate cap herdr open <change> [--stage <stage>] [--json]`.
 * @param {string[]} argv
 * @param {Partial<OpenDeps> & { out?: (text: string) => void, err?: (text: string) => void }} [deps]
 */
export async function runOpen(argv, deps = {}) {
  const out = deps.out ?? ((text) => process.stdout.write(text));
  const err = deps.err ?? ((text) => process.stderr.write(text));
  const args = parseOpenArgs(argv);
  /** @type {OpenResult} */
  let result;
  if (!args.ok) {
    result = { ok: false, error: args.error };
  } else {
    try {
      result = await openChange(args, {
        mate: deps.mate ?? createMate(),
        hc: deps.hc ?? createHc(),
        herdrApp: deps.herdrApp ?? createHerdrApp(),
        env: deps.env ?? process.env,
        run: deps.run,
        cwd: deps.cwd ?? process.cwd(),
        newTabId: deps.newTabId,
        sleep: deps.sleep,
        progress: args.json ? undefined : (deps.progress ?? err),
      });
    } catch (error) {
      result = { ok: false, change: args.change, error: `open failed: ${String(error)}` };
    }
  }

  if (!result.ok) {
    if (args.json) {
      const { ok: _ok, ...fields } = result;
      out(`${JSON.stringify(fields)}\n`);
    }
    err(`mate-herdr: ${result.error}\n`);
    process.exitCode = 1;
    return;
  }
  for (const warning of result.warnings) err(`mate-herdr: ${warning}\n`);
  const { change, stage, terminal, action, path } = result;
  const at = stage ? ` at ${stage}` : "";
  if (args.json) out(`${JSON.stringify(action === "opened" ? { change, stage, terminal, action, path } : { change, stage, terminal, action })}\n`);
  else out(action === "reused" ? `Sent ${change}${at} to ${terminal} (reused)\n` : `Opened ${change}${stage ? at : " (show me)"} in ${terminal} (${path})\n`);
}
