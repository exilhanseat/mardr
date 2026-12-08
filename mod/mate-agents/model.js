// Pure data shaping for the mate-agents panel; no Herdr imports so it runs under node --test.

export const SESSION_LABEL = "mate.session";
export const CHANGE_LABEL = "mate.change";
/** Marks report agents `mate cap herdr open --show-me` started. */
export const SHOW_ME_LABEL = "mate.show-me";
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
    // mate can lose a session's change (e.g. when the session is registered again); the label stays.
    const change = session ? session.change || terminal?.labels?.[CHANGE_LABEL] || null : null;
    return {
      address: agent.address,
      pane: agent.pane,
      status: agent.status,
      focused: Boolean(agent.focused),
      sessionId,
      tracked: Boolean(session),
      showMe: Boolean(terminal?.labels?.[SHOW_ME_LABEL]),
      cwd: session?.cwd ?? terminal?.cwd ?? null,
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

/** Shell snippet printing node's and mate's paths and PATH, one per line, as the user's shell sees them. */
export const RESOLVE_SCRIPT = 'printf "\\nMATE_HERDR_NODE=%s\\nMATE_HERDR_MATE=%s\\nMATE_HERDR_PATH=%s\\n" "$(command -v node)" "$(command -v mate)" "$PATH"';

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
export const OVERVIEW_POLL_MS = 60000;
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
 * @typedef {{ capability: string, requirement: string, change: string }} Conflict
 * @typedef {{ repository: string, area: string, change: string }} SharedArea
 * @typedef {{ name: string, author: string | null, origin: "yours" | "others", blocked: string | null, conflicts: Conflict[], sharedAreas: SharedArea[] }} InboxChange
 * @typedef {{ group: string, publishable: boolean, blocked: boolean, heldBy: string[], changes: InboxChange[] }} InboxGroup
 * @typedef {{ name: string, stage: string | null, actions: unknown[] }} OverviewChange
 * @typedef {{ companion: string, project: string, changes: OverviewChange[], inbox: { fetchedAt: string | null, stale: boolean, error: string | null, groups: InboxGroup[] } }} Overview
 */

/**
 * A failed mate run whose folder's companion does not declare this plugin, so `cap herdr` is not mounted there.
 * Not an error: that folder simply has no Changes or Inbox to show.
 * @param {{ stderr?: string }} result
 */
export function lacksHerdrPlugin(result) {
  return /unknown capability command: herdr\b/.test(result.stderr ?? "");
}

/**
 * `mate cap herdr overview --json`.
 * @param {string} stdout
 * @returns {Overview | null} null when the output is not a successful overview.
 */
export function parseOverview(stdout) {
  try {
    const parsed = JSON.parse(stdout);
    if (!parsed || parsed.ok !== true || typeof parsed.companion !== "string") return null;
    /** @type {(v: unknown) => any[]} */
    const list = (v) => (Array.isArray(v) ? v : []);
    const inbox = parsed.inbox ?? {};
    return {
      companion: parsed.companion,
      project: typeof parsed.project === "string" && parsed.project ? parsed.project : baseName(parsed.companion),
      changes: list(parsed.changes)
        .filter((c) => typeof c?.name === "string")
        .map((c) => ({ name: c.name, stage: typeof c.stage === "string" ? c.stage : null, actions: list(c.actions) })),
      inbox: {
        fetchedAt: typeof inbox.fetchedAt === "string" ? inbox.fetchedAt : null,
        stale: inbox.stale === true,
        error: typeof inbox.error === "string" ? inbox.error : null,
        groups: list(inbox.groups)
          .filter((g) => g && Array.isArray(g.changes))
          .map((g) => ({
            group: String(g.group ?? ""),
            publishable: g.publishable === true,
            blocked: g.blocked === true,
            heldBy: list(g.heldBy).filter((h) => typeof h === "string"),
            changes: list(g.changes)
              .filter((c) => typeof c?.name === "string")
              .map((c) => ({
                name: c.name,
                author: typeof c.author === "string" ? c.author : null,
                origin: /** @type {"yours" | "others"} */ (c.origin === "yours" ? "yours" : "others"),
                blocked: typeof c.blocked === "string" && c.blocked ? c.blocked : null,
                conflicts: list(c.conflicts),
                sharedAreas: list(c.sharedAreas),
              })),
          }))
          .filter((g) => g.changes.length > 0),
      },
    };
  } catch {
    return null;
  }
}

/**
 * @typedef {OverviewChange & { key: string, project: string, cwd: string }} ChangeRow
 * @typedef {InboxGroup & { key: string, project: string }} GroupRow
 * @typedef {{ project: string, fetchedAt: string | null, error: string | null }} StaleInbox
 * @typedef {{ changes: ChangeRow[], groups: GroupRow[], stale: StaleInbox[], projects: Map<string, string>, multi: boolean, error: string | null }} MergedOverview
 *   `projects`: session folder → the project its overview reported.
 */

/**
 * Overviews from every session folder, merged: changes once per companion+name (the first
 * folder seen kept, to open from), groups once per companion+group, others' groups first.
 * @param {({ cwd: string, overview: Overview } | { cwd: string, error: string })[]} results
 * @returns {MergedOverview}
 */
export function mergeOverviews(results) {
  /** @type {Map<string, ChangeRow>} */
  const changes = new Map();
  /** @type {Map<string, GroupRow>} */
  const groups = new Map();
  /** @type {Map<string, StaleInbox>} */
  const stale = new Map();
  const companions = new Set();
  /** @type {Map<string, string>} */
  const projects = new Map();
  /** @type {string | null} */
  let error = null;
  for (const result of results) {
    if (!("overview" in result)) {
      error ??= result.error;
      continue;
    }
    const { overview, cwd } = result;
    const project = overview.project;
    companions.add(overview.companion);
    projects.set(cwd, project);
    for (const change of overview.changes) {
      const key = `${overview.companion}\n${change.name}`;
      if (!changes.has(key)) changes.set(key, { ...change, key, project, cwd });
    }
    for (const group of overview.inbox.groups) {
      const key = `${overview.companion}\n${group.group}`;
      if (!groups.has(key)) groups.set(key, { ...group, key, project });
    }
    if (overview.inbox.stale && overview.inbox.groups.length > 0 && !stale.has(overview.companion)) {
      stale.set(overview.companion, { project, fetchedAt: overview.inbox.fetchedAt, error: overview.inbox.error });
    }
  }
  const ownLast = [...groups.values()].sort((a, b) => Number(isOwn(a)) - Number(isOwn(b)));
  return {
    changes: [...changes.values()],
    groups: ownLast,
    stale: [...stale.values()],
    projects,
    multi: companions.size > 1,
    error: companions.size === 0 ? error : null,
  };
}

/** @param {InboxGroup} group */
function isOwn(group) {
  return group.changes.every((c) => c.origin === "yours");
}

/**
 * @param {{ publishable: boolean, blocked: boolean, heldBy: string[] }} group
 * @returns {"blocked" | "held" | "publishable" | "waiting"}
 */
export function inboxState(group) {
  if (group.blocked) return "blocked";
  if (group.heldBy.length > 0) return "held";
  if (group.publishable) return "publishable";
  return "waiting";
}

/** Panel text of an {@link inboxState}. */
export const STATE_TEXT = { blocked: "blocked", held: "held", publishable: "publishable", waiting: "waiting for merge" };

/**
 * @param {{ origin: string, conflicts: Conflict[], sharedAreas: SharedArea[] }} change
 * @returns {"conflict" | "hint" | "none"}
 */
export function markerOf(change) {
  if (change.origin === "yours") return "none";
  if (change.conflicts.length > 0) return "conflict";
  if (change.sharedAreas.length > 0) return "hint";
  return "none";
}

/**
 * Marker text: the requirements and your changes a conflict overlaps, or the changes sharing an Area.
 * @param {{ origin: string, conflicts: Conflict[], sharedAreas: SharedArea[] }} change
 * @returns {string | null}
 */
export function markerText(change) {
  const marker = markerOf(change);
  const unique = (/** @type {string[]} */ list) => [...new Set(list)].join(", ");
  if (marker === "conflict") return `conflict: ${unique(change.conflicts.map((c) => `${c.requirement} (${c.change})`))}`;
  if (marker === "hint") return `same Area as ${unique(change.sharedAreas.map((a) => a.change))}`;
  return null;
}

/**
 * First next action of a change, as panel text.
 * @param {unknown[]} actions
 * @returns {string}
 */
export function firstAction(actions) {
  const action = /** @type {{ kind?: string, skill?: string, text?: string, command?: string } | undefined} */ (actions[0]);
  if (!action) return "";
  if (typeof action.skill === "string") return `/${action.skill}`;
  if (typeof action.command === "string") return action.command;
  return typeof action.text === "string" ? action.text : "";
}

/**
 * `HH:MM` local time of an ISO timestamp.
 * @param {string | null} iso
 * @returns {string | null}
 */
export function clockTime(iso) {
  const date = iso ? new Date(iso) : null;
  if (!date || Number.isNaN(date.getTime())) return null;
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/** @param {{ changes: (string | { name: string })[] }} group */
export function publishInvocation(group) {
  return `/mate-publish-artifact ${group.changes.map((c) => (typeof c === "string" ? c : c.name)).join(" ")}`;
}

/**
 * One block per project, by name: its mate agents (`blocked` first, then by stage, show-me reports last), then its
 * changes no listed agent of the project works on, and how many agents need the user. An
 * agent's project is the one its folder's overview reported, else its folder name.
 * @template {{ cwd: string | null, project: string, change: string | null, status: string, stage: string | null, showMe?: boolean }} R
 * @param {R[]} rows Mate agent rows.
 * @param {{ changes: ChangeRow[], projects: Map<string, string> } | null} overview
 * @returns {{ project: string, agents: R[], changes: ChangeRow[], attention: number }[]}
 */
export function projectBlocks(rows, overview) {
  /** @type {Map<string, { project: string, agents: R[], changes: ChangeRow[], attention: number }>} */
  const blocks = new Map();
  const block = (/** @type {string} */ project) => {
    let found = blocks.get(project);
    if (!found) blocks.set(project, (found = { project, agents: [], changes: [], attention: 0 }));
    return found;
  };
  for (const row of rows) block((row.cwd && overview?.projects.get(row.cwd)) || row.project).agents.push(row);
  for (const change of overview?.changes ?? []) {
    const target = block(change.project);
    if (!target.agents.some((a) => a.change === change.name && !a.showMe)) target.changes.push(change);
  }
  for (const b of blocks.values()) {
    b.agents = b.agents
      .map((row, index) => ({ row, index }))
      .sort((x, y) => Number(Boolean(x.row.showMe)) - Number(Boolean(y.row.showMe)) || Number(x.row.status !== "blocked") - Number(y.row.status !== "blocked") || stageIndex(x.row.stage) - stageIndex(y.row.stage) || x.index - y.index)
      .map(({ row }) => row);
    b.attention = b.agents.filter((a) => a.status === "blocked" || a.status === "done").length;
  }
  return [...blocks.values()].filter((b) => b.agents.length > 0 || b.changes.length > 0).sort((a, b) => (a.project < b.project ? -1 : a.project > b.project ? 1 : 0));
}

/**
 * When each agent got its current status, carried over from the previous read.
 * @param {Map<string, { status: string, since: number }>} prev By address.
 * @param {{ address: string, status: string }[]} rows
 * @param {number} now
 * @returns {Map<string, { status: string, since: number }>}
 */
export function statusSince(prev, rows, now) {
  return new Map(rows.map((r) => {
    const before = prev.get(r.address);
    return [r.address, before && before.status === r.status ? before : { status: r.status, since: now }];
  }));
}

/**
 * Short age: `<1m`, `5m`, `3h`, `2d`.
 * @param {number} ms
 */
export function ageText(ms) {
  const minutes = Math.floor(ms / 60000);
  if (minutes < 1) return "<1m";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

/**
 * The next step of a change for its menu: a short label and the invocation it runs, from its
 * first next action (`mate-submit-change` → `submit`).
 * @param {unknown[]} actions
 * @param {string | null} [stage] Fallback label.
 * @returns {{ label: string | null, invocation: string | null }}
 */
export function nextStep(actions, stage = null) {
  const action = /** @type {{ skill?: unknown } | undefined} */ (actions[0]);
  if (typeof action?.skill === "string") {
    return { label: action.skill.replace(/^mate-/, "").replace(/-(change|artifact)$/, ""), invocation: `/${action.skill}` };
  }
  return { label: stage, invocation: null };
}
