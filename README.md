# mate-plugin-herdr

Opt-in [mate](https://github.com/uniqbit-ag/mate-cli) plugin that connects mate sessions with
Herdr terminals. Herdr is optional: without it the plugin does nothing.

- **Session hooks.** When an agent session starts inside a Herdr terminal (`HC_TERMINAL_ID` set),
  the plugin registers it with `mate session add` (unless mate already tracks it) and labels the
  terminal `mate.session=<id>` (and `mate.change=<change>` when mate already knows the session's
  change). After each turn (`Stop`) it sets `mate.change` once mate has attributed the session
  to a change, so `open` finds that agent; it never clears the label. On session end it removes
  only the sessions it registered. Outside Herdr the hooks do nothing, and they never block a
  session.
- **`mate-agents` panel.** A Herdr mod listing every agent that has a mate session, with its project, mate change, stage
  and status. It refreshes every 4 s while the window is active. Click a row to focus that
  agent's terminal. It also sets a Dock badge, posts stage toasts, orders agent navigation, keeps
  tabs `open` started named after their stage and lists submitted changes awaiting publication
  (see [What the panel shows](#what-the-panel-shows)).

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
```

`install-mod` honours `HERDR_APP_HOME` and accepts `--json`. Open the panel from Herdr's command
palette ("mate agents"), or place it in a layout.

## Open a change at a stage

```sh
mate cap herdr open <change> [--stage <stage> | --show-me] [--here] [--json]
```

Gives the change's agent the stage's skill (`--stage apply` → `/mate-apply-change <change>`).
Without `--stage` it takes the stage from `mate workflow next <change>`; a review stage, which no
skill runs, asks for `--stage`. Stages: `clarify-intent`, `explore`, `propose`, `apply`,
`inspect-outcome`, `refine-code`, `submit`, `publish`.

- **Reuse.** A live agent terminal labelled `mate.change=<change>` gets the invocation via
  `hc send` when idle; when it is working, the command exits non-zero and sends nothing.
- **Open.** Otherwise it starts `claude` with `hc run --bg` (with the caller's `PATH`, so its
  hooks find mate), labelled `mate.change=<change>` and `mate.opened=1`, in a new tab named `<change>` in the calling
  terminal's space (outside Herdr: the shown space). The agent starts in the change's own
  worktree, created or reused with `mate working worktree --change <change>`, so parallel changes
  never share a checkout. When a branch recorded for the change (`mate artifact link`) is already
  checked out in a checkout of the repository, for example the shared one, the agent starts there
  instead. The first open may wait for the worktree's install. If the worktree
  can't be set up, `open` fails with mate's reason and starts nothing.
  The `mate.opened` label lets the panel keep that tab's name and settled state; reuse never adds it.
- **`--show-me`** always starts a new agent with `/mate-show-me <change>` (a browser report of
  the change) and ignores `--stage`. When a live terminal of the change sits in a tab, the agent
  starts as a pane in that tab, in that terminal's folder; otherwise in a new tab named
  `<change> · show me`, where a new tab's agent starts. The terminal is labelled `mate.change=<change>` and `mate.show-me=1`, not
  `mate.opened`; reuse never sends a stage invocation to a `mate.show-me` terminal.
- **`--here`** starts a new agent in the shared working repository checkout instead, without a
  worktree. Reuse ignores it.

`--json` prints `{"change","stage","terminal","action"}` (`action`: `opened` or `reused`), plus
`path` (where the agent started) when `opened`, or an `error` field on failure. Needs Herdr (`hc`, a running herdr-core and `herdr-app`); other mate
commands are unaffected without it.

## Overview of changes and inbox

```sh
mate cap herdr overview [--fetch] [--json]
```

Run in a project folder. Prints the project's name (the Working Repository's id from
`mate session context`, else the companion's folder name), the companion's unpublished changes (folders under
`openspec/changes` without a dated archive), each with `stage` and `actions` from
`mate workflow next` and the requirements its delta specs touch, and the submitted groups from
`mate artifact pending --json`, each inbox change with `conflicts` (requirements a local change
of another name also touches) and `sharedAreas` (repository/Area pairs a local change also
binds, when no conflict names it). `--fetch` first fetches the inbox branch from the
companion's remote; if that fails, the last fetched groups come back with `stale: true` and the
command still exits 0. A failure prints `{"ok":false,"error":…}` with `--json` and exits
non-zero.

## What the panel shows

The panel groups its rows into one block per project, ordered by name. The block header shows how
many of the project's agents need you (`blocked` or `done`). A block lists the project's mate
agents first (blocked first, then by Delivery Path stage), then its unpublished changes that no
agent works on. The ↻ in the panel header refreshes changes and the inbox.

| Agent row | Source                                                        |
| --------- | ------------------------------------------------------------- |
| block     | the project the overview reports for the session's folder (so worktrees join their repository), else the folder name |
| change    | `change` of the session in `mate session list --json`, else the terminal's `mate.change` label |
| stage     | the overview's entry for the change, else `mate workflow next <change> --json` (cached 15 s) |
| age       | how long the agent has had its status, since the panel first saw it |
| status    | Herdr's live agent status (blocked agents show "Needs you")   |

Clicking an agent row focuses its terminal. An agent row with a change has a `⋯` button; it, or a
right-click on the row, opens the change's menu: **Focus terminal**, **Start next step: <step>**
and **Show me**. Arrow keys move in the menu, Enter runs an entry, Escape closes it. While the
panel connects to mate it says so; until the first overview arrives it shows "loading changes…".

Only agents with a mate session are listed. A session's change is attributed by mate itself
when a mate command that names a change (for example `mate artifact link`) runs inside the
session; until then (and without a `mate.change` label) its row says "no change yet".

Besides the list, while the mod runs:

- **Dock badge.** The number of mate agents whose Herdr status is `blocked` or `done`; cleared
  at zero or when mate is unavailable. Agents without a mate session don't count.
- **Stage toasts.** When a change's stage moves (`add-x: apply → submit`), a notification whose
  click focuses that change's agent. No toast on the first read or for blocked/done (Herdr posts
  those itself).
- **Agent order.** `agent.next`/`agent.prev` visit blocked mate agents first, then by Delivery
  Path stage, agents without a stage last.
- **Tab upkeep.** Only tabs holding a terminal labelled `mate.opened` (started by `open`): named
  `<change> · <stage>`, and settled once when the stage becomes `submit` or `publish`. Showing
  the tab again keeps it shown while the stage stays. Tabs opened by hand, or by `open` before
  this label existed, are left alone.
- **Change rows.** Every unpublished change of the project's companion that no agent works on:
  a square icon, its next step and its stage. Clicking or right-clicking a row opens its menu:
  **Start next step: <step>** runs `mate cap herdr open <change>` (reuses the change's tab or
  opens one at its next stage), **Show me** runs `mate cap herdr open <change> --show-me`
  (`/mate-show-me <change>` in a pane of the change's tab, else a new tab). Opening the menu runs
  nothing; the row says "starting…" while a command runs, then a notification focuses the started
  terminal on click, or shows the error.
- **Inbox section.** Every submitted group on the inbox branch, teammates' groups first (with their
  project when several are shown), each change with its author. Publishable groups show a
  **Copy publish cmd** control (tooltip: the command); clicking the group copies
  `/mate-publish-artifact <changes>` to the clipboard. Other groups show waiting for merge, held
  (naming the changes holding it) or blocked (with each blocked change's reason). A teammate's
  change that touches a requirement your local change also touches is marked as a conflict
  (requirement and your change); one that only shares a repository Area carries a weaker
  "same Area" hint. When the inbox fetch fails, the section shows when it was last fetched.
  Hidden when nothing is submitted. When the overview fails everywhere, one notice replaces the
  change rows and the Inbox.

Change rows and the Inbox come from `mate cap herdr overview --fetch --json`, run in each mate session's
folder about once a minute while the window is active, or on the panel header's ↻. Each run
fetches the companion's inbox branch.

Effects run only while the mod runs: with the panel closed or the window in the background,
toasts and tab upkeep pause and the badge keeps its last value. The badge and clipboard copy
(`pbcopy`) are macOS-only.

The panel finds `node` and `mate` once through your login shell, because Herdr's own `PATH` often
lacks version-manager folders such as nvm.

## Uninstall

Remove the `mate-plugin-herdr` entry from the companion's `.mate/config/framework.yaml`
`plugins:` list, run `mate install` and `mate wrap`, and delete
`~/.config/herdr-app/mods/mate-agents`.

## Develop

```sh
npm install
npm run check                   # typecheck (JSDoc via tsc) + node --test
herdr-app check mod/mate-agents # load the mod once
```

The plugin is plain ESM JavaScript with JSDoc types, so git and `file:` installs need no build
step. It imports nothing from `@uniqbit/mate-core`; mate loads its default-exported factory
(plugin API version 1).
