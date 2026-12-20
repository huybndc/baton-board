export type TurnSettings = { model: string; effort?: string };
export type DialogModel = { id: string; label: string; efforts: readonly string[]; defaultEffort?: string };
export type DialogOptions = { models: DialogModel[]; current: TurnSettings };
