// Pure data shaping for the mate-agents panel; no Herdr imports so it runs under node --test.

export const SESSION_LABEL = "mate.session";
export const SESSION_POLL_MS = 4000;
export const STAGE_TTL_MS = 15000;

/** @param {string | null | undefined} dir */
export function baseName(dir) {
  if (!dir) return "";
  const parts = dir.replace(/[\\/]+$/, "").split(/[\\/]/);
  return parts[parts.length - 1] || dir;
}

/**
 * One row per Herdr agent, joined to its mate session through the terminal's
 * `mate.session` label.
 * @param {{ address: string, pane: string, status: string, focused?: boolean, tab_name?: string, title?: string }[]} agents
 * @param {{ address: string, cwd?: string | null, labels?: Record<string, string> }[]} terminals
 * @param {Map<string, { id: string, cwd: string, change?: string }> | null} sessions By id; null when mate failed.
 * @param {Map<string, { stage: string | null }>} stages By change.
 */
export function buildRows(agents, terminals, sessions, stages) {
  const byAddress = new Map(terminals.map((t) => [t.address, t]));
  return agents.map((agent) => {
    const terminal = byAddress.get(agent.address);
    const sessionId = terminal?.labels?.[SESSION_LABEL] || null;
    const session = sessionId && sessions ? (sessions.get(sessionId) ?? null) : null;
    const change = session?.change || null;
    return {
      address: agent.address,
      pane: agent.pane,
      status: agent.status,
      focused: Boolean(agent.focused),
      sessionId,
      tracked: Boolean(session),
      project: baseName(session?.cwd ?? terminal?.cwd ?? null),
      change,
      stage: change ? (stages.get(change)?.stage ?? null) : null,
    };
  });
}

/**
 * Only agents with a mate session; the panel hides the rest.
 * @template {{ tracked: boolean }} R
 * @param {R[]} rows
 * @returns {R[]}
 */
export function mateRows(rows) {
  return rows.filter((row) => row.tracked);
}

/**
 * Changes whose stage is missing or older than the TTL, each with a cwd to ask
 * `mate workflow next` from.
 * @param {Iterable<{ cwd: string, change?: string }>} sessions
 * @param {Map<string, { at: number }>} stages
 * @param {number} now
 * @param {number} [ttl]
 * @returns {{ change: string, cwd: string }[]}
 */
export function staleChanges(sessions, stages, now, ttl = STAGE_TTL_MS) {
  /** @type {Map<string, string>} */
  const due = new Map();
  for (const session of sessions) {
    const change = session.change;
    if (!change || due.has(change)) continue;
    const cached = stages.get(change);
    if (cached && now - cached.at < ttl) continue;
    due.set(change, session.cwd);
  }
  return [...due].map(([change, cwd]) => ({ change, cwd }));
}

/**
 * @param {string} stdout `mate session list --json`
 * @returns {Map<string, { id: string, cwd: string, change?: string }> | null}
 */
export function parseSessions(stdout) {
  try {
    const parsed = JSON.parse(stdout);
    // `{ version, sessions }`; older mate printed a bare array.
    const list = Array.isArray(parsed) ? parsed : parsed?.sessions;
    if (!Array.isArray(list)) return null;
    return new Map(list.filter((s) => s && typeof s.id === "string").map((s) => [s.id, s]));
  } catch {
    return null;
  }
}

/** Shell snippet printing node's and mate's paths, one per line, as the user's shell sees them. */
export const RESOLVE_SCRIPT = 'printf "\\nMATE_HERDR_NODE=%s\\nMATE_HERDR_MATE=%s\\n" "$(command -v node)" "$(command -v mate)"';

/**
 * How to start mate. The app's PATH often lacks version-manager folders (nvm),
 * and mate's `#!/usr/bin/env node` needs node too, so a JS mate runs through
 * the resolved node.
 * @param {string} stdout Output of RESOLVE_SCRIPT run in the user's shell.
 * @param {(path: string) => string | null} firstLine First line of a file, or null.
 * @returns {{ command: string, prefix: string[] } | null} null when mate is not found.
 */
export function resolveMate(stdout, firstLine) {
  // Marked lines: interactive shells may print banners around them.
  const node = /^MATE_HERDR_NODE=(.*)$/m.exec(stdout)?.[1]?.trim();
  const mate = /^MATE_HERDR_MATE=(.*)$/m.exec(stdout)?.[1]?.trim();
  if (!mate || !mate.startsWith("/")) return null;
  const shebang = firstLine(mate) ?? "";
  if (node && node.startsWith("/") && /^#!.*\bnode\b/.test(shebang)) return { command: node, prefix: [mate] };
  return { command: mate, prefix: [] };
}

/**
 * @param {string} stdout `mate workflow next <change> --json`
 * @returns {string | null}
 */
export function parseStage(stdout) {
  try {
    const parsed = JSON.parse(stdout);
    return parsed && typeof parsed.stage === "string" ? parsed.stage : null;
  } catch {
    return null;
  }
}

export const OPENED_LABEL = "mate.opened";
export const DELIVERY_POLL_MS = 60000;
/** Delivery Path stages, earliest first; mirrors `src/stages.js` (the installed mod cannot import `src/`). */
export const STAGE_ORDER = ["clarify-intent", "explore", "propose", "apply", "inspect-outcome", "refine-code", "submit", "publish"];
/** Stages whose opened tab gets settled. */
export const SETTLE_STAGES = ["submit", "publish"];

/**
 * Mate agents that need the user: Herdr status `blocked` or `done`.
 * @param {{ tracked: boolean, status: string }[]} rows
 */
export function attentionCount(rows) {
  return rows.filter((r) => r.tracked && (r.status === "blocked" || r.status === "done")).length;
}

/**
 * Stage changes between two reads; a first read or an unknown stage on either side is none.
 * @param {Map<string, { stage: string | null }>} prev By change, before the read.
 * @param {Map<string, { stage: string | null }>} next By change, the fresh reads.
 * @returns {{ change: string, from: string, to: string }[]}
 */
export function stageTransitions(prev, next) {
  /** @type {{ change: string, from: string, to: string }[]} */
  const out = [];
  for (const [change, { stage: to }] of next) {
    const from = prev.get(change)?.stage;
    if (from && to && from !== to) out.push({ change, from, to });
  }
  return out;
}

/** @param {string | null} stage */
function stageIndex(stage) {
  const i = stage ? STAGE_ORDER.indexOf(stage) : -1;
  return i < 0 ? STAGE_ORDER.length : i;
}

/**
 * Agent navigation order: blocked first, then by stage (earliest first, unknown last), then address.
 * @param {{ tracked: boolean, address: string, status: string, stage: string | null }[]} rows
 * @returns {string[]}
 */
export function agentOrder(rows) {
  return rows
    .filter((r) => r.tracked)
    .map((r) => ({ r, key: [r.status === "blocked" ? 0 : 1, stageIndex(r.stage)] }))
    .sort((a, b) => a.key[0] - b.key[0] || a.key[1] - b.key[1] || (a.r.address < b.r.address ? -1 : a.r.address > b.r.address ? 1 : 0))
    .map(({ r }) => r.address);
}

/**
 * Renames and settles for tabs holding a terminal labelled `mate.opened`.
 * A tab is settled once per stage change into `submit`/`publish`; `settled` is the memo to keep.
 * @param {{ address: string, change: string | null, stage: string | null }[]} rows
 * @param {{ address: string, tab: string }[]} agents
 * @param {{ address: string, labels?: Record<string, string> }[]} terminals
 * @param {{ tabs: { id: string, name: string, settled: boolean }[] }[]} spaces
 * @param {Map<string, string>} settledMemo Tab id → stage it was settled at.
 * @returns {{ renames: { id: string, name: string }[], settles: string[], settled: Map<string, string> }}
 */
export function tabUpkeep(rows, agents, terminals, spaces, settledMemo) {
  const opened = new Set(terminals.filter((t) => t.labels?.[OPENED_LABEL]).map((t) => t.address));
  const tabOf = new Map(agents.map((a) => [a.address, a.tab]));
  const tabs = new Map(spaces.flatMap((s) => s.tabs).map((t) => [t.id, t]));
  /** @type {Map<string, { change: string, stage: string }>} */
  const wanted = new Map();
  for (const row of rows) {
    const id = tabOf.get(row.address);
    if (!opened.has(row.address) || !id || !row.change || !row.stage || wanted.has(id)) continue;
    wanted.set(id, { change: row.change, stage: row.stage });
  }
  /** @type {{ id: string, name: string }[]} */
  const renames = [];
  /** @type {string[]} */
  const settles = [];
  // Tabs without a fresh stage keep their memo, so a missed read does not settle again; closed tabs drop it.
  const settled = new Map([...settledMemo].filter(([id]) => tabs.has(id)));
  for (const [id, { change, stage }] of wanted) {
    const tab = tabs.get(id);
    if (!tab) continue;
    const name = `${change} · ${stage}`;
    if (tab.name !== name) renames.push({ id, name });
    if (!SETTLE_STAGES.includes(stage)) {
      settled.delete(id);
      continue;
    }
    if (settled.get(id) !== stage && !tab.settled) settles.push(id);
    settled.set(id, stage);
  }
  return { renames, settles, settled };
}

/**
 * @typedef {{ key: string, changes: string[], publishable: boolean }} DeliveryGroup
 */

/**
 * Submitted groups from `mate artifact pending --json --no-merge-check`.
 * @param {string} stdout
 * @returns {DeliveryGroup[] | null} null when the output is not pending JSON.
 */
export function parseDelivery(stdout) {
  try {
    const parsed = JSON.parse(stdout);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const groups = parsed.submitted?.groups;
    if (!Array.isArray(groups)) return [];
    const companion = typeof parsed.companionPath === "string" ? parsed.companionPath : "";
    return groups
      .filter((g) => g && Array.isArray(g.changes))
      .map((g) => ({
        key: `${companion}\n${g.group ?? ""}`,
        changes: changeNames(g.changes),
        publishable: g.publishable === true,
      }))
      .filter((g) => g.changes.length > 0);
  } catch {
    return null;
  }
}

/**
 * @param {unknown[]} changes
 * @returns {string[]}
 */
function changeNames(changes) {
  /** @type {string[]} */
  const names = [];
  for (const c of changes) {
    const name = /** @type {{ name?: unknown } | null} */ (c)?.name;
    if (typeof name === "string" && name) names.push(name);
  }
  return names;
}

/** @param {{ changes: string[] }} group */
export function publishInvocation(group) {
  return `/mate-publish-artifact ${group.changes.join(" ")}`;
}
