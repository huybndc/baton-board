import { fetchJson } from "./batonApi";
import type { HistoryAgent, HistoryItem, HistoryProgress, HistoryTurn } from "./historyModel";

export interface HistoryList {
  items: HistoryItem[];
  total: number;
  limit: number;
  offset: number;
}
export interface HistoryStatus {
  progress: HistoryProgress;
  agents: Record<HistoryAgent, number>;
  projects: { name: string; count: number }[];
  sessions: number;
  snapshotBytes: number;
  edits: number;
  cleanup: { days: number | null; effective: number; short: boolean };
}
export interface HistoryDetail {
  item: HistoryItem;
  turns: HistoryTurn[];
  start: number;
  total: number;
  from: "original" | "snapshot";
  resumable: boolean;
}

export const fetchHistory = (query: string): Promise<HistoryList> => fetchJson(`/api/history?${query}`);
export const fetchHistoryStatus = (): Promise<HistoryStatus> => fetchJson("/api/history/status");
export const fetchHistoryDetail = (key: string, before?: number): Promise<HistoryDetail> =>
  fetchJson(`/api/history/${encodeURIComponent(key)}${before === undefined ? "" : `?before=${before}`}`);
