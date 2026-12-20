import type { SessionStatus } from "../fixtures/data";
import type { Box } from "../lib/mailbox";
import type { HeadBand } from "../lib/mindMap";

export function sidebarStatus(
  status?: SessionStatus,
  head?: Pick<HeadBand, "running" | "asks">,
  presence?: Box["presence"] | "online",
  reports = 0,
): SessionStatus {
  if (status) return status;
  if (reports || head?.asks) return "review";
  // The mailbox currently distinguishes a live hook from an active listener.
  if (head?.running || presence === "online" || presence === "hook" || presence === "listen") return "running";
  return "idle";
}
