/** Delivery Path skill stages and their entry skills; used when `mate workflow steps` cannot run. */
export const STATIC_STAGES = /** @type {Readonly<Record<string, string>>} */ ({
  "clarify-intent": "mate-clarify-intent",
  explore: "mate-explore-change",
  propose: "mate-propose-change",
  apply: "mate-apply-change",
  "inspect-outcome": "mate-show-me",
  "refine-code": "mate-simplify-code",
  submit: "mate-submit-change",
  publish: "mate-publish-artifact",
});

/** Skill-invocation prefix per Herdr agent name (mate skill-invocation rule); `/` otherwise. */
const PREFIXES = /** @type {Readonly<Record<string, string>>} */ ({
  opencode: "@",
  codex: "$",
  pi: "/skill:",
});

/**
 * @typedef {{ ok: true, stage: string, skill: string } | { ok: false, stage: string, error: string }} StageSkill
 */

/**
 * Entry skill of a stage: from `mate workflow steps <stage> --json` when mate
 * answers, else from STATIC_STAGES.
 * @param {string} stage
 * @param {unknown} steps Parsed `mate workflow steps` output; null when mate did not answer.
 * @returns {StageSkill}
 */
export function stageSkill(stage, steps) {
  const parsed = /** @type {{ ok?: unknown, entry?: unknown, problems?: { message?: unknown }[] } | null} */ (steps);
  if (parsed && typeof parsed === "object") {
    if (parsed.ok === true && typeof parsed.entry === "string" && parsed.entry) {
      return { ok: true, stage, skill: parsed.entry };
    }
    if (parsed.ok === false) {
      const message = parsed.problems?.map((p) => p?.message).find((m) => typeof m === "string");
      return { ok: false, stage, error: message ?? `unknown stage ${stage}: ${unknownStageMessage()}` };
    }
  }
  const skill = STATIC_STAGES[stage];
  return skill ? { ok: true, stage, skill } : { ok: false, stage, error: `unknown stage ${stage}: ${unknownStageMessage()}` };
}

function unknownStageMessage() {
  return `the skill stages are ${Object.keys(STATIC_STAGES).join(", ")}.`;
}

/**
 * Text that runs a skill for a change in the given agent, e.g. `/mate-apply-change add-x`.
 * @param {string} skill
 * @param {string} change
 * @param {string | undefined} agent Herdr agent name (`claude-code`, `opencode`, ...).
 */
export function invocation(skill, change, agent) {
  const prefix = (agent && PREFIXES[agent]) ?? "/";
  return `${prefix}${skill} ${change}`;
}
