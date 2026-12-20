// Five minutes allows 30 checks by the existing 10s watcher. Tune stallMinutes
// if long silent tools regularly trigger warnings. Silence never authorizes a retry.
export function stallTimeout(minutes: unknown): number {
  return (typeof minutes === "number" && Number.isFinite(minutes) && minutes > 0 ? minutes : 5) * 60_000;
}

export function reportedState<S extends string>(state: S, at: number | undefined, now: number, timeout: number): S | "co-the-treo" {
  return state === "working" && at !== undefined && now - at >= timeout ? "co-the-treo" : state;
}

export interface Progress { screen: string; at: number }

export function progress(previous: Progress | undefined, state: string, text: string, now: number): Progress | undefined {
  if (state !== "working") return undefined;
  // Ignore a repaint of the spinner and elapsed time. Keep token counts and tool output.
  const screen = text.replace(/^[ \t]*[⠁-⣿] /gmu, "")
    .replace(/\((?:\d+h\s*)?(?:\d+m\s*)?\d+s(?=\s*[)\u00b7])/g, "(");
  return previous?.screen === screen && previous.at <= now ? previous : { screen, at: now };
}

// Same rule as policy.ts: leave room for a turn and for the external guard to interrupt.
export const QUOTA_LIMITED_START = 80;
export function safeRecoveryUsage(quotaLimited: boolean, fiveHour: number | null, sevenDay: number | null, weeklyCap = QUOTA_LIMITED_START): boolean {
  return !quotaLimited || (fiveHour !== null && fiveHour >= 0 && fiveHour < QUOTA_LIMITED_START &&
    sevenDay !== null && sevenDay >= 0 && sevenDay < weeklyCap);
}

// Match whole CLI messages only. A local spending limit for one Copilot session,
// a context limit, or a description of a failure is not an account failure.
const limits = [
  /^out of usage credits(?:\. (?:\/model to switch models|Run \/usage-credits to continue)|\s*[-\u00b7] \/usage-credits to buy more)?[.!]?$/i,
  /^hit your usage limit\. (?:Visit https:\/\/chatgpt\.com\/settings\/usage to purchase more credits|To get more access now, send a request to your admin|Upgrade to (?:Pro|Plus)(?: to continue using Codex)? \(https:\/\/chatgpt\.com\/explore\/(?:pro|plus)\)(?:, visit https:\/\/chatgpt\.com\/settings\/usage to purchase more credits)?)(?:,? or try again (?:at )?[\w :,/-]+)?[.!]?$/i,
  /^individual quota reached\. Please upgrade your subscription to increase your limits\.(?: Resets in (?:\d+\s*[dhms]\s*)+\.?)?$/i,
  /^(?:hit your (?:session )?rate limit|reached your weekly rate limit|no remaining quota for premium requests|used all your Copilot Free chat requests for the month)[.!]?$/i,
  /^run out of your AI credits(?:\. Manage budget: https:\/\/github\.com\/settings\/copilot\/features)?[.!]?$/i,
  /^reached your additional usage limit for your plan(?:\. Go to https:\/\/github\.com\/settings\/copilot\/features for more information)?[.!]?$/i,
];

export function providerLimit(body: string): boolean {
  return limits.some(pattern => pattern.test(body));
}
