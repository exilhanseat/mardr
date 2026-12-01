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
mate cap herdr open <change> [--stage <stage>] [--here] [--json]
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
  never share a checkout. The first open may wait for the worktree's install. If the worktree
  can't be set up, `open` fails with mate's reason and starts nothing.
  The `mate.opened` label lets the panel keep that tab's name and settled state; reuse never adds it.
- **`--here`** starts a new agent in the shared working repository checkout instead, without a
  worktree. Reuse ignores it.

`--json` prints `{"change","stage","terminal","action"}` (`action`: `opened` or `reused`), plus
`path` (where the agent started) when `opened`, or an `error` field on failure. Needs Herdr (`hc`, a running herdr-core and `herdr-app`); other mate
commands are unaffected without it.

## What the panel shows

| Column  | Source                                                        |
| ------- | ------------------------------------------------------------- |
| project | the mate session's folder name, else the terminal's folder    |
| change  | `change` of the session in `mate session list --json`         |
| stage   | `stage` of `mate workflow next <change> --json` (cached 15 s) |
| status  | Herdr's live agent status                                     |

Only agents with a mate session are listed. A session's change is attributed by mate itself
when a mate command that names a change (for example `mate artifact link`) runs inside the
session; until then its row says "no change yet".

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
- **Delivery section.** Submitted groups from `mate artifact pending --json --no-merge-check`,
  run in each mate session's folder about once a minute while the window is active, or on the
  section's ↻. Each group shows its changes and whether it is publishable or waiting for its
  merge (`--no-merge-check` keeps it local, so "publishable" can lag; publish re-checks).
  Clicking a publishable group copies `/mate-publish-artifact <changes>` to the clipboard.
  Hidden when nothing is submitted.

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
