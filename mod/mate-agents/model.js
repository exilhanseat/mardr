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
