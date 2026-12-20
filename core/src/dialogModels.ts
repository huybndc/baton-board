import { CLAUDE_DEFAULT_EFFORT, CLAUDE_DEFAULT_MODEL, EFFORTS } from "./agents.ts";

import type { DialogOptions, TurnSettings } from "../../shared/dialogOptions.ts";
export type { DialogModel, DialogOptions, TurnSettings } from "../../shared/dialogOptions.ts";

export const claudeOptions: DialogOptions = {
  current: { model: CLAUDE_DEFAULT_MODEL, effort: CLAUDE_DEFAULT_EFFORT },
  models: [
    [CLAUDE_DEFAULT_MODEL, "Opus 5.5"], ["claude-sonnet-5-5", "Sonnet 5.5"],
    ["claude-fable-5-2", "Fable 5.2"], ["claude-haiku-5-5", "Haiku 5.5"],
  ].map(([id, label]) => ({ id, label, efforts: EFFORTS, defaultEffort: CLAUDE_DEFAULT_EFFORT })),
};

export function supportedTurn(options: DialogOptions | undefined, value: unknown): value is TurnSettings {
  if (!value || typeof value !== "object" || !("model" in value)) return false;
  const model = options?.models.find(m => m.id === value.model);
  return !!model && (!("effort" in value) || (typeof value.effort === "string" && model.efforts.includes(value.effort)));
}
