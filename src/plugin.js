import { fileURLToPath } from "node:url";

import { runInstallMod } from "./commands/install-mod.js";
import { runOpen } from "./commands/open.js";
import { runOverview } from "./commands/overview.js";

/** Command substring marking this plugin's hook groups as Mate-managed. */
export const HOOK_MARKER = "--mate-herdr-hook";

const HOOK_ENTRY = fileURLToPath(new URL("./hooks/entry.js", import.meta.url));

/** @param {string} value */
const quote = (value) => `'${value.replaceAll("'", `'\\''`)}'`;

/**
 * @param {"start" | "end" | "stop"} kind
 * @param {string} [entry]
 */
export function hookCommand(kind, entry = HOOK_ENTRY) {
  return `node ${quote(entry)} ${kind} ${HOOK_MARKER}`;
}

/**
 * Claude hook groups: register on SessionStart, clean up on SessionEnd, keep
 * `mate.change` current on Stop.
 * @param {string} [entry]
 */
export function hookGroups(entry) {
  return [
    {
      event: "SessionStart",
      marker: HOOK_MARKER,
      group: { hooks: [{ type: "command", command: hookCommand("start", entry), timeout: 20 }] },
    },
    {
      event: "SessionEnd",
      marker: HOOK_MARKER,
      group: { hooks: [{ type: "command", command: hookCommand("end", entry), timeout: 20 }] },
    },
    {
      event: "Stop",
      marker: HOOK_MARKER,
      group: { hooks: [{ type: "command", command: hookCommand("stop", entry), timeout: 20 }] },
    },
  ];
}

/**
 * Mate plugin factory (plugin API version 1). Imports nothing from mate-core.
 * @param {unknown} _config
 * @param {unknown} _host
 */
export default function createPlugin(_config, _host) {
  return {
    id: "herdr",
    kind: /** @type {const} */ ("capability"),
    label: "Herdr",
    description: "Shows mate sessions in Herdr: registers Herdr agents, opens one tab per change and ships the mate-agents panel.",
    defaultSelected: false,
    // A framework.yaml declaration activates dynamic plugins; mate overrides this.
    isEnabled: () => true,
    async apply() {},
    async teardown() {},
    getInstallRequirements: () => [],
    getRuntimeContributions: () => ({ claude: { hookGroups: hookGroups() } }),
    cliNamespace: "herdr",
    cliCommands: [
      {
        name: "install-mod",
        description: "Install the mate-agents panel into Herdr (~/.config/herdr-app/mods/mate-agents).",
        run: (/** @type {string[]} */ argv) => runInstallMod(argv),
      },
      {
        name: "open",
        description: "Open or reuse the change's Herdr tab and start its agent at a mate stage.",
        run: (/** @type {string[]} */ argv) => runOpen(argv),
      },
      {
        name: "overview",
        description: "Unpublished changes and submitted inbox groups of the project's companion, with conflict markers.",
        run: (/** @type {string[]} */ argv) => runOverview(argv),
      },
    ],
  };
}

export { createPlugin };
