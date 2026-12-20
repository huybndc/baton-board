import { readFileSync } from "node:fs";
import path from "node:path";
import { batonHome } from "./paths.ts";

/** Written by web/scripts/build-info.ts at `baton-live.sh update`: who reloaded Baton and what changed. */
export const buildInfoFile = (): string => path.join(batonHome(), "build-info.json");

/** The info of the build being served, or null before any build wrote one. */
export function readBuildInfo(): Record<string, unknown> | null {
  try {
    const v = JSON.parse(readFileSync(buildInfoFile(), "utf8")) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
