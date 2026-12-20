// The login named by a route during recovery is NOT an explicit user override.
import { DEFAULT_ACCOUNT, type Login } from "./accounts.ts";
import { isAgent } from "./agents.ts";
import type { Stamped } from "./chat.ts";
import { agentStatus, guardedClaude, loadPolicy, pickLogin, cappedWeeklyCap, readPolicyRaw, type Policy } from "./policy.ts";
import { recordQuotaHit } from "./quotaHits.ts";
import { parseQuotaResetSec, quotaNoticeLine, stripAnsi } from "./screen.ts";
import { safeRecoveryUsage } from "./stall.ts";

export function recoveryAllowed(login: Login, policy: Policy, now: Date): boolean {
  const status = agentStatus(login.agent, policy.rules, now, login);
  return status.verdict.ok && safeRecoveryUsage(login.quotaLimited || guardedClaude(login), status.fiveHour, status.sevenDay,
    cappedWeeklyCap(login, now));
}

/** Within one provider accounts[] is already in priority order. Cross-provider
 * continuation requires an explicit order, and must never change a reviewer's agent. */
export function replacement(agent: string, account: string | null, sameAgent: boolean, now = new Date()): Login | null {
  if (!isAgent(agent)) return null;
  const policy = loadPolicy(undefined, now);
  const raw = readPolicyRaw().order;
  const key = account ? agent + ":" + account : agent;
  const order = Array.isArray(raw) && raw.length ? raw : [agent];
  for (const name of order) {
    if (typeof name !== "string") continue;
    const provider = name.split(":")[0];
    if (!isAgent(provider) || (sameAgent && provider !== agent)) continue;
    for (const login of policy.logins[provider]) {
      if ((name !== provider && name !== login.key) || login.key === key) continue;
      if (pickLogin(provider, login.accountId ?? DEFAULT_ACCOUNT, policy, now, false).ok &&
          recoveryAllowed(login, policy, now)) return login;
    }
  }
  return null;
}

export function recordChatLimit(key: string, id: string, event: Stamped): boolean {
  const error = event.t === "error" ? event.message : event.t === "turn_end" && !event.ok ? event.result : "";
  if (!error) return false;
  const notice = stripAnsi(error).split("\n").find(quotaNoticeLine);
  if (!notice) return false;
  recordQuotaHit(key, parseQuotaResetSec(notice, event.at), "chat " + id, event.at);
  return true;
}
