import fs from "node:fs/promises";
import path from "node:path";

import { createMate } from "../mate.js";
import { runProgram } from "../run.js";

const USAGE = "usage: mate cap herdr overview [--fetch] [--json]";
const GIT = process.env.MATE_HERDR_GIT_BIN || "git";
const SECTION = /^##\s+(ADDED|MODIFIED|REMOVED|RENAMED)\s+Requirements\s*$/i;
const REQUIREMENT = /^###\s+Requirement:\s*(.+?)\s*$/;
const RENAMED_FROM = /^\s*[-*]\s*FROM:\s*`?\s*(?:###\s+Requirement:\s*)?(.+?)\s*`?\s*$/;
const DATED = /^\d{4}-\d{2}-\d{2}-(.+)$/;

/** @typedef {{ capability: string, requirement: string }} Touch */
/** @typedef {{ repository: string, area: string }} AreaPair */
/** @typedef {{ name: string, stage: string | null, actions: unknown[], touches: Touch[], areas: AreaPair[] }} LocalChange */

/**
 * @typedef {object} InboxChange
 * @property {string} name
 * @property {string | null} author
 * @property {"yours" | "others"} origin
 * @property {Touch[]} touches
 * @property {string | null} blocked The block's reason, when blocked.
 * @property {(Touch & { change: string })[]} conflicts
 * @property {(AreaPair & { change: string })[]} sharedAreas
 */

/**
 * @typedef {object} InboxGroup
 * @property {string} group
 * @property {boolean} publishable
 * @property {boolean} blocked
 * @property {string[]} heldBy
 * @property {boolean} needsRefresh
 * @property {InboxChange[]} changes
 */

/**
 * @typedef {{ ok: true, companion: string, project: string, changes: LocalChange[], inbox: { fetchedAt: string | null, stale: boolean, error: string | null, groups: InboxGroup[] } }
 *   | { ok: false, error: string }} OverviewResult
 */

/**
 * @param {string[]} argv
 * @returns {{ ok: true, json: boolean, fetch: boolean } | { ok: false, json: boolean, error: string }}
 */
export function parseOverviewArgs(argv) {
  const json = argv.includes("--json");
  let fetch = false;
  for (const arg of argv) {
    if (arg === "--json") continue;
    if (arg === "--fetch") fetch = true;
    else return { ok: false, json, error: `unknown argument: ${arg}; ${USAGE}` };
  }
  return { ok: true, json, fetch };
}

/**
 * Requirements a delta spec adds, modifies, removes or renames (the `FROM:` name), and the
 * repository/Area pairs of its `mate:delta` scopes.
 * @param {string} text
 * @returns {{ requirements: string[], scopes: AreaPair[] }}
 */
export function parseDelta(text) {
  /** @type {string[]} */
  const requirements = [];
  /** @type {string | null} */
  let section = null;
  let fenced = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    if (fenced) continue;
    if (/^##\s/.test(line)) {
      section = SECTION.exec(line)?.[1]?.toUpperCase() ?? null;
      continue;
    }
    if (!section) continue;
    const name = section === "RENAMED" ? RENAMED_FROM.exec(line)?.[1] : REQUIREMENT.exec(line)?.[1];
    if (name && !requirements.includes(name)) requirements.push(name);
  }
  return { requirements, scopes: deltaScopes(text) };
}

/**
 * `scopes` pairs from the `<!-- mate:delta … -->` comment.
 * @param {string} text
 * @returns {AreaPair[]}
 */
function deltaScopes(text) {
  const block = /<!--\s*mate:delta\b([\s\S]*?)-->/.exec(text)?.[1];
  if (!block) return [];
  /** @type {AreaPair[]} */
  const pairs = [];
  /** @type {{ repository?: string, area?: string } | null} */
  let entry = null;
  let inScopes = false;
  const flush = () => {
    if (entry?.repository && entry.area) addPair(pairs, { repository: entry.repository, area: entry.area });
    entry = null;
  };
  for (const line of block.split(/\r?\n/)) {
    if (/^\S/.test(line)) {
      flush();
      inScopes = /^scopes:\s*$/.test(line);
      continue;
    }
    if (!inScopes) continue;
    const item = /^\s*-\s+(repository|area):\s*(.+?)\s*$/.exec(line);
    if (item) {
      flush();
      entry = { [item[1]]: unquote(item[2]) };
      continue;
    }
    const field = /^\s+(repository|area):\s*(.+?)\s*$/.exec(line);
    if (field && entry) entry[/** @type {"repository" | "area"} */ (field[1])] = unquote(field[2]);
  }
  flush();
  return pairs;
}

/** @param {string} value */
function unquote(value) {
  return value.replace(/^(["'])(.*)\1$/, "$2");
}

/**
 * @param {AreaPair[]} pairs
 * @param {AreaPair} pair
 */
function addPair(pairs, pair) {
  if (!pairs.some((p) => p.repository === pair.repository && p.area === pair.area)) pairs.push(pair);
}

/**
 * Unpublished change names: folders under `openspec/changes` without a dated archive of the same name.
 * @param {string} companion
 * @returns {Promise<string[]>}
 */
export async function unpublishedChanges(companion) {
  const root = path.join(companion, "openspec", "changes");
  const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
  const archived = new Set(
    (await fs.readdir(path.join(root, "archive")).catch(() => []))
      .map((name) => DATED.exec(name)?.[1])
      .filter(Boolean),
  );
  return entries
    .filter((e) => e.isDirectory() && e.name !== "archive" && !e.name.startsWith(".") && !archived.has(e.name))
    .map((e) => e.name)
    .sort();
}

/**
 * Touches and Areas of a local change, from its delta specs.
 * @param {string} companion
 * @param {string} name
 * @returns {Promise<{ touches: Touch[], areas: AreaPair[] }>}
 */
export async function localDeltas(companion, name) {
  const specs = path.join(companion, "openspec", "changes", name, "specs");
  const capabilities = await fs.readdir(specs, { withFileTypes: true }).catch(() => []);
  /** @type {Touch[]} */
  const touches = [];
  /** @type {AreaPair[]} */
  const areas = [];
  for (const entry of capabilities.filter((e) => e.isDirectory()).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const text = await fs.readFile(path.join(specs, entry.name, "spec.md"), "utf8").catch(() => null);
    if (text === null) continue;
    const delta = parseDelta(text);
    for (const requirement of delta.requirements) touches.push({ capability: entry.name, requirement });
    for (const pair of delta.scopes) addPair(areas, pair);
  }
  return { touches, areas };
}

/**
 * Areas of an inbox change, from its delta specs on the inbox ref.
 * @param {import("../run.js").Runner} run
 * @param {string} companion
 * @param {string} ref
 * @param {string} changePath Folder on the inbox ref.
 * @returns {Promise<AreaPair[]>}
 */
async function inboxAreas(run, companion, ref, changePath) {
  const listed = await run(GIT, ["-C", companion, "ls-tree", "--name-only", `${ref}:${changePath}/specs`], { timeoutMs: 10000 });
  if (!listed.ok) return [];
  /** @type {AreaPair[]} */
  const areas = [];
  for (const capability of listed.stdout.split("\n").map((l) => l.trim()).filter(Boolean)) {
    const shown = await run(GIT, ["-C", companion, "show", `${ref}:${changePath}/specs/${capability}/spec.md`], { timeoutMs: 10000 });
    if (!shown.ok) continue;
    for (const pair of parseDelta(shown.stdout).scopes) addPair(areas, pair);
  }
  return areas;
}

/**
 * Conflicts and shared Areas of an inbox change against the local changes of other names.
 * @param {{ name: string, touches: Touch[], areas: AreaPair[] }} inbox
 * @param {{ name: string, touches: Touch[], areas: AreaPair[] }[]} locals
 */
export function overlap(inbox, locals) {
  /** @type {(Touch & { change: string })[]} */
  const conflicts = [];
  /** @type {(AreaPair & { change: string })[]} */
  const sharedAreas = [];
  for (const local of locals) {
    if (local.name === inbox.name) continue;
    const hits = inbox.touches.filter((t) => local.touches.some((l) => l.capability === t.capability && l.requirement === t.requirement));
    for (const t of hits) conflicts.push({ capability: t.capability, requirement: t.requirement, change: local.name });
    if (hits.length > 0) continue;
    for (const a of inbox.areas) {
      if (local.areas.some((l) => l.repository === a.repository && l.area === a.area)) sharedAreas.push({ repository: a.repository, area: a.area, change: local.name });
    }
  }
  return { conflicts, sharedAreas };
}

/** @param {unknown} value */
const str = (value) => (typeof value === "string" ? value : null);

/**
 * @param {unknown} list
 * @returns {Touch[]}
 */
function touchesOf(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((t) => typeof t?.capability === "string" && typeof t?.requirement === "string")
    .map((t) => ({ capability: t.capability, requirement: t.requirement }));
}

/**
 * Refreshes the inbox and default branches the way mate does in Git mode `auto`.
 * @param {import("../run.js").Runner} run
 * @param {string} companion
 * @param {string} ref `submitted.ref`, e.g. `refs/remotes/origin/mate/inbox`.
 * @param {string} branch `submitted.pendingBranch`.
 * @returns {Promise<string | null>} The error, or null when the fetch succeeded.
 */
async function fetchInbox(run, companion, ref, branch) {
  const suffix = `/${branch}`;
  if (!ref.startsWith("refs/remotes/") || !ref.endsWith(suffix)) return `cannot fetch ${ref}`;
  const remote = ref.slice("refs/remotes/".length, -suffix.length);
  if (!remote) return `cannot fetch ${ref}`;
  const refspecs = [`+refs/heads/${branch}*:refs/remotes/${remote}/${branch}*`];
  const head = await run(GIT, ["-C", companion, "symbolic-ref", "--short", `refs/remotes/${remote}/HEAD`], { timeoutMs: 5000 });
  const defaultBranch = head.ok ? head.stdout.trim().slice(remote.length + 1) : "";
  if (defaultBranch) refspecs.push(`+refs/heads/${defaultBranch}:refs/remotes/${remote}/${defaultBranch}`);
  const fetched = await run(GIT, ["-C", companion, "fetch", "--prune", remote, ...refspecs], { timeoutMs: 30000 });
  if (fetched.ok) return null;
  return fetched.stderr.trim().split("\n").at(-1) || "git fetch failed";
}

/**
 * @typedef {object} OverviewDeps
 * @property {import("../run.js").Runner} run
 * @property {import("../mate.js").Mate} mate
 * @property {string} cwd
 */

/**
 * Unpublished local changes and the submitted inbox groups of the cwd's companion.
 * @param {{ fetch: boolean }} request
 * @param {OverviewDeps} deps
 * @returns {Promise<OverviewResult>}
 */
export async function buildOverview({ fetch }, deps) {
  let pending = await deps.mate.pending(deps.cwd);
  if (!pending.ok) return { ok: false, error: pending.error };
  let submitted = pending.value.submitted;
  const companion = pending.value.companionPath;
  let stale = submitted.stale;
  let error = submitted.error;
  const ref = str(submitted.ref);
  const branch = str(submitted.pendingBranch);
  if (fetch && ref && branch) {
    const failure = await fetchInbox(deps.run, companion, ref, branch);
    if (failure) {
      stale = true;
      error = failure;
    } else {
      pending = await deps.mate.pending(deps.cwd);
      if (!pending.ok) return { ok: false, error: pending.error };
      submitted = pending.value.submitted;
      // mate without Git mode `auto` reports any unfetched read as stale; this one was just fetched.
      stale = Boolean(submitted.error);
      error = submitted.error;
    }
  }

  /** @type {LocalChange[]} */
  const changes = [];
  for (const name of await unpublishedChanges(companion)) {
    const next = await deps.mate.workflowNext(name, deps.cwd);
    const { touches, areas } = await localDeltas(companion, name);
    changes.push({
      name,
      stage: next?.ok !== false && typeof next?.stage === "string" ? next.stage : null,
      actions: Array.isArray(next?.actions) ? next.actions : [],
      touches,
      areas,
    });
  }

  const inboxRef = str(submitted.ref);
  /** @type {InboxGroup[]} */
  const groups = [];
  for (const g of Array.isArray(submitted.groups) ? submitted.groups : []) {
    if (!g || !Array.isArray(g.changes)) continue;
    /** @type {InboxChange[]} */
    const groupChanges = [];
    for (const c of g.changes) {
      const name = str(c?.name);
      if (!name) continue;
      const touches = touchesOf(c.touches);
      const changePath = str(c.path);
      const areas = inboxRef && changePath ? await inboxAreas(deps.run, companion, inboxRef, changePath) : [];
      groupChanges.push({
        name,
        author: str(c.author),
        origin: c.origin === "yours" ? "yours" : "others",
        touches,
        blocked: c.blocked ? (str(c.blocked.reason) ?? "blocked") : null,
        ...overlap({ name, touches, areas }, changes),
      });
    }
    if (groupChanges.length === 0) continue;
    groups.push({
      group: str(g.group) ?? groupChanges.map((c) => c.name).join(" "),
      publishable: g.publishable === true,
      blocked: g.blocked === true,
      heldBy: Array.isArray(g.heldBy) ? g.heldBy.filter((/** @type {unknown} */ h) => typeof h === "string") : [],
      needsRefresh: g.needsRefresh === true,
      changes: groupChanges,
    });
  }

  return {
    ok: true,
    companion,
    project: (await deps.mate.repositoryId(deps.cwd)) ?? path.basename(companion),
    changes,
    inbox: { fetchedAt: str(submitted.fetchedAt), stale: Boolean(stale), error: str(error), groups },
  };
}

/**
 * `mate cap herdr overview [--fetch] [--json]`.
 * @param {string[]} argv
 * @param {Partial<OverviewDeps> & { out?: (text: string) => void, err?: (text: string) => void }} [deps]
 */
export async function runOverview(argv, deps = {}) {
  const out = deps.out ?? ((text) => process.stdout.write(text));
  const err = deps.err ?? ((text) => process.stderr.write(text));
  const args = parseOverviewArgs(argv);
  /** @type {OverviewResult} */
  let result;
  if (!args.ok) {
    result = { ok: false, error: args.error };
  } else {
    const run = deps.run ?? runProgram;
    try {
      result = await buildOverview(args, { run, mate: deps.mate ?? createMate(run), cwd: deps.cwd ?? process.cwd() });
    } catch (error) {
      result = { ok: false, error: `overview failed: ${String(error)}` };
    }
  }

  if (!result.ok) {
    if (args.json) out(`${JSON.stringify(result)}\n`);
    err(`mate-herdr: ${result.error}\n`);
    process.exitCode = 1;
    return;
  }
  if (args.json) {
    out(`${JSON.stringify(result)}\n`);
    return;
  }
  const lines = [`${result.project}: changes (${result.changes.length})`];
  for (const c of result.changes) lines.push(`  ${c.name}  ${c.stage ?? "?"}`);
  const { inbox } = result;
  lines.push(`Inbox (${inbox.groups.length})${inbox.stale ? `, last fetched ${inbox.fetchedAt ?? "never"}${inbox.error ? `: ${inbox.error}` : ""}` : ""}`);
  for (const g of inbox.groups) {
    for (const c of g.changes) {
      const marks = c.conflicts.length > 0 ? `  conflict: ${c.conflicts.map((x) => `${x.requirement} (${x.change})`).join(", ")}` : "";
      lines.push(`  ${c.name}  ${c.author ?? c.origin}  ${g.publishable ? "publishable" : "waiting"}${marks}`);
    }
  }
  out(`${lines.join("\n")}\n`);
}
