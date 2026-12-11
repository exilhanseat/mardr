# mardr

mardr (npm package `mate-plugin-herdr`) is an opt-in [mate](https://github.com/uniqbit-ag/mate-cli)
plugin that connects mate sessions with Herdr terminals. Herdr is optional: without it the plugin
does nothing and never blocks a session.

## What it does

| Capability | What you get |
| ---------- | ------------ |
| [`mate-agents` panel](#the-mate-agents-panel) | A Herdr side panel grouped by project: your mate agents with change, stage and status, unpublished changes nobody works on, and the inbox of submitted changes with conflict markers. |
| [Change menu](#change-menu) | From any change in the panel: focus its agent, start its next Delivery Path step, or open a "show me" report, without leaving Herdr. |
| [Inbox](#inbox) | Your and your teammates' submitted groups, whether they can be published, what holds or blocks them, and which ones touch requirements you are changing. One click copies the publish command. |
| [Background effects](#while-the-panel-runs) | Dock badge for agents that need you, toasts when a change moves stage, agent navigation order, tab names that follow the stage. |
| [`mate cap herdr open`](#open-a-change-mate-cap-herdr-open) | Opens or reuses the change's tab and hands its agent the stage's skill; starts new agents in the change's own worktree; `--show-me` starts a report agent. |
| [`mate cap herdr overview`](#overview-mate-cap-herdr-overview) | JSON of a project's unpublished changes and inbox groups, with requirement conflicts; what the panel reads. |
| [`+` menu entries](#install) | "Mate · Claude Code" and "Mate · OpenCode" under "Start an agent" in Herdr's `+` menu: one click starts `mate claude` or `mate opencode` in a new tab of the active space. |
| [Session hooks](#session-hooks) | Registers agent sessions started in Herdr terminals with mate and labels their terminals, so the panel and `open` can find them. |

## Install

From a linked working repository of your companion:

```sh
# from a local checkout
mate plugin install "mate-plugin-herdr@file:/path/to/mardr"
# or from GitHub (npm 12 blocks git packages by default; allow them for this install)
npm_config_allow_git=root mate plugin install "mate-plugin-herdr@github:exilhanseat/mardr"

mate wrap                      # projects the hooks into this repository's .claude settings
                               # rerun install + wrap after upgrading, to pick up new hooks
mate cap herdr install-mod     # copies the panel to ~/.config/herdr-app/mods/mate-agents
                               # and adds the + menu entries to ~/.config/herdr-app/programs.json
```

`install-mod` honours `HERDR_APP_HOME` and accepts `--json` (`{ ok, path, programs: { path, entries } }`).
Open the panel from Herdr's command palette ("mate agents"), or place it in a layout. Rerun
`install-mod` after upgrading the plugin.

`install-mod` also merges two entries into Herdr's `programs.json`: `mate-claude` ("Mate · Claude
Code", runs `mate claude`) and `mate-opencode` ("Mate · OpenCode", runs `mate opencode`), with
Herdr's Claude and OpenCode icons. Herdr lists them under "Start an agent" in its `+` menu, greyed
"not installed" when `mate` is not on your login shell's `PATH`. Every other entry and key in the file
is kept; a missing file is created. Each install rewrites the two mate entries, so edits you make to
them by hand are lost. An invalid `programs.json` is left untouched and `install-mod` exits non-zero
naming it. A `mate claude` session started from the menu shows up in the panel through the session
hooks; `mate opencode` sessions do not appear in the panel yet.

Needs Herdr (`hc`, a running herdr-core and `herdr-app`) for everything but the hooks' no-op path.

## The mate-agents panel

The panel shows one **block per project**, ordered by name. A project is the Working Repository
(its mate id, e.g. `mardr`), so agents in its worktrees share its block. The block header says
how many of its agents need you (`blocked` or `done`). Each block lists:

1. **Agent rows** — every Herdr agent with a mate session, `blocked` first, then by Delivery Path
   stage. A round status dot (hollow when idle, "Needs you" when blocked), the change it works
   on, its stage and how long it has had its status (`apply · 3m`), and the status word.
2. **Report rows** — agents started with "Show me", after the other agents: the change and
   `show me` instead of a stage, no menu.
3. **Change rows** — unpublished changes of the project that no agent works on: a square icon,
   the change, its next step (`next: /mate-apply-change`) and a stage chip.

Below the blocks follows the [Inbox](#inbox). The ↻ in the panel header refreshes changes and
the inbox at once.

| Agent row | Source |
| --------- | ------ |
| block     | the project the overview reports for the session's folder, else the folder name |
| change    | `change` of the session in `mate session list --json`, else the terminal's `mate.change` label |
| stage     | the overview's entry for the change, else `mate workflow next <change> --json` (cached 15 s) |
| age       | how long the agent has had its status, since the panel first saw it |
| status    | Herdr's live agent status |

Only agents with a mate session are listed. mate attributes a session to a change when a mate
command naming the change (for example `mate artifact link`) runs inside it; until then, and
without a `mate.change` label, the row says "no change yet" (its tooltip explains this).

States the panel shows instead of rows: "Connecting to mate…" until mate first answers, "No mate
sessions running", "loading changes…" until the first overview arrives, "mate unavailable: …",
and one "changes and inbox unavailable: …" notice when the overview fails in every folder.

### Clicks

| Where | Click | Right-click |
| ----- | ----- | ----------- |
| Agent row | focuses its terminal | opens the change's menu (when it has a change) |
| `⋯` on an agent row with a change | opens the change's menu | — |
| Report row | focuses its terminal | — |
| Change row | opens its menu | opens its menu |
| Publishable inbox group | copies its publish command | — |

### Change menu

Opening the menu never runs anything. Its entries:

- **Focus terminal** (agent rows only).
- **Start next step: `<step>`** — runs `mate cap herdr open <change>`: sends the step's skill to
  the change's idle agent, or opens a new tab at that step. The tooltip shows the exact skill.
- **Show me** — runs `mate cap herdr open <change> --show-me`: a report agent with
  `/mate-show-me <change>`, as a pane in the change's tab when it has one, else in a new tab.

↑/↓ move the highlight, Enter runs the entry, Escape closes the menu. While a command runs the
row says "starting…"; then a notification says what started and focuses its terminal on click,
or shows the error.

### Inbox

Every submitted group on the companion's inbox branch (`mate/inbox`), teammates' groups first,
your own last, prefixed with their project when several projects are shown. Each change shows its
author ("you" for yours) and the group one state:

- **publishable** — a **Copy publish cmd** control (tooltip: the command); clicking the group
  copies `/mate-publish-artifact <changes>` to the clipboard.
- **waiting for merge**, **held** (naming the unpublished changes holding it), or **blocked**
  (with each blocked change's reason).

A teammate's change that touches a requirement one of your local changes also touches is marked
as a **conflict** (requirement and your change); one that only shares a repository Area carries a
weaker **same Area** hint. Your own changes carry no marker. When fetching the inbox fails, the
section shows when it was last fetched. Hidden when nothing is submitted.

### Refresh

Agents and sessions refresh every 4 s; change rows and the inbox come from
`mate cap herdr overview --fetch --json`, run in each mate session's folder (skipping folders that
no longer exist) about once a minute while the window is active, and on ↻. Each run fetches the
companion's inbox branch. A change or group reported by several folders of one companion is
listed once.

### While the panel runs

- **Dock badge.** The number of mate agents whose Herdr status is `blocked` or `done`; cleared at
  zero or when mate is unavailable.
- **Stage toasts.** When a change's stage moves (`add-x: apply → submit`), a notification whose
  click focuses that change's agent. None on the first read or for blocked/done (Herdr posts
  those itself).
- **Agent order.** `agent.next`/`agent.prev` visit blocked mate agents first, then by Delivery
  Path stage, agents without a stage last.
- **Tab upkeep.** Tabs holding a terminal `open` started (`mate.opened`) are named
  `<change> · <stage>` and settled once when the stage becomes `submit` or `publish`. Tabs opened
  by hand are left alone.

Effects run only while the mod runs: with the panel closed or the window in the background,
polling, toasts and tab upkeep pause and the badge keeps its last value. The badge and clipboard
copy (`pbcopy`) are macOS-only. The panel finds `node`, `mate` and your `PATH` once through your
login shell, because Herdr's own `PATH` often lacks version-manager folders such as nvm.

## Open a change: `mate cap herdr open`

```sh
mate cap herdr open <change> [--stage <stage> | --show-me] [--here] [--json]
```

Gives the change's agent the stage's skill (`--stage apply` → `/mate-apply-change <change>`).
Without `--stage` it takes the stage from `mate workflow next <change>`; a review stage, which no
skill runs, asks for `--stage`. Stages: `clarify-intent`, `explore`, `propose`, `apply`,
`inspect-outcome`, `refine-code`, `submit`, `publish`.

- **Reuse.** A live agent terminal labelled `mate.change=<change>` (not a report) gets the
  invocation via `hc send` when idle; when it is working, the command exits non-zero and sends
  nothing.
- **Open.** Otherwise it starts `claude` with `hc run --bg` (with the caller's `PATH`, so its
  hooks find mate), labelled `mate.change=<change>` and `mate.opened=1`, in a new tab named
  `<change>` in the calling terminal's space (outside Herdr: the shown space). The agent starts
  in the change's own worktree, created or reused with `mate working worktree --change <change>`,
  so parallel changes never share a checkout. When a branch recorded for the change
  (`mate artifact link`) is already checked out in a checkout of the repository, for example the
  shared one, the agent starts there instead. The first open may wait for the worktree's
  install; if the worktree can't be set up, `open` fails with mate's reason and starts nothing.
- **`--show-me`** always starts a new agent with `/mate-show-me <change>` (a browser report of
  the change) and ignores `--stage`. When a live terminal of the change sits in a tab, the agent
  starts as a pane in that tab, in that terminal's folder; otherwise in a new tab named
  `<change> · show me`, where a new tab's agent starts.
- **`--here`** starts a new agent in the shared working repository checkout instead, without a
  worktree. Reuse ignores it.

`--json` prints `{"change","stage","terminal","action"}` (`action`: `opened` or `reused`; no
`stage` with `--show-me`), plus `path` when `opened`, or an `error` field on failure.

## Overview: `mate cap herdr overview`

```sh
mate cap herdr overview [--fetch] [--json]
```

Run in a project folder. Prints:

- `project` — the Working Repository's id from `mate session context`, else the companion's
  folder name.
- `changes` — the companion's unpublished changes (folders under `openspec/changes` without a
  dated archive), each with `stage` and `actions` from `mate workflow next`, the requirements its
  delta specs add, modify, remove or rename (`touches`), and its repository/Area scopes.
- `inbox` — the submitted groups from `mate artifact pending --json` with publishable, blocked
  and held state, `fetchedAt` and `stale`; per change its author, origin, touches, block reason,
  `conflicts` (requirements a local change of another name also touches) and `sharedAreas`
  (repository/Area pairs a local change also binds, when no conflict names it).

`--fetch` first fetches the inbox and default branches from the companion's remote; if that
fails, the last fetched groups come back with `stale: true` and the command still exits 0.
Without `--json` it prints a short summary. A failure prints `{"ok":false,"error":…}` with
`--json` and exits non-zero.

## Session hooks

Projected into the repository's Claude settings by `mate wrap`:

- **SessionStart.** Inside a Herdr terminal (`HC_TERMINAL_ID` set), registers the session with
  `mate session add` (unless mate already tracks it) and labels the terminal
  `mate.session=<id>`, plus `mate.change=<change>` when mate already knows the session's change.
- **Stop** (after each turn). Sets `mate.change` once mate has attributed the session to a
  change, so `open` and the panel find that agent; it never clears the label.
- **SessionEnd.** Removes only the sessions the hook registered.

Outside Herdr the hooks do nothing, and they never block a session.

## Terminal labels

| Label | Set by | Used for |
| ----- | ------ | -------- |
| `mate.session=<id>` | session hooks | joining a Herdr agent to its mate session |
| `mate.change=<change>` | hooks, `open` | finding the change's agent; the panel's fallback when mate lost the change |
| `mate.opened=1` | `open` (new tab) | tab upkeep (name and settle) |
| `mate.show-me=1` | `open --show-me` | report rows; never reused for a stage |

## Uninstall

Remove the `mate-plugin-herdr` entry from the companion's `.mate/config/framework.yaml`
`plugins:` list, run `mate install` and `mate wrap`, delete
`~/.config/herdr-app/mods/mate-agents`, and remove the `mate-claude` and `mate-opencode` keys from
`programs` in `~/.config/herdr-app/programs.json`.

## Develop

```sh
npm install
npm run check                   # typecheck (JSDoc via tsc) + node --test
herdr-app check mod/mate-agents # load the mod once
```

The plugin is plain ESM JavaScript with JSDoc types, so git and `file:` installs need no build
step. It imports nothing from `@uniqbit/mate-core`; mate loads its default-exported factory
(plugin API version 1). `mod/mate-agents/model.js` holds the panel's pure logic and is tested
from Node; `main.js` renders it.
