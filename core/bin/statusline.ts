// Claude Code's statusLine for sessions Baton starts: records the 5h/7d windows, prints nothing.
// argv[2], given for a session on an account, is that login's own cache file.
import { claudeLimitsFrom, writeReading } from "../src/quota.ts";

let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c: string) => (input += c));
process.stdin.on("end", () => {
  try {
    const limits = claudeLimitsFrom(JSON.parse(input));
    if (limits) writeReading("claude", limits, Date.now(), process.argv[2] || undefined);
  } catch {
    // a malformed payload must never break the CLI's status row
  }
});
