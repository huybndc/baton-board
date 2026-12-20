import { useEffect, useState } from "react";
import type { Activity, ChoiceBox } from "./choice.ts";

export interface TerminalStreamPayload {
  screen: string;
  state: "working" | "waiting" | "idle";
  attention: "approval" | "error" | null;
  interactiveMenu: boolean;
  prompt: ChoiceBox | null;
  activity: Activity | null;
}

export interface TerminalStreamState {
  screen: string | null;
  state: "working" | "waiting" | "idle" | null;
  attention: "approval" | "error" | null;
  interactiveMenu: boolean;
  prompt: ChoiceBox | null;
  activity: Activity | null;
  connected: boolean;
  closed: boolean;
}

const INITIAL: TerminalStreamState = {
  screen: null,
  state: null,
  attention: null,
  interactiveMenu: false,
  prompt: null,
  activity: null,
  connected: false,
  closed: false,
};

export function parseTerminalStreamEvent(raw: string): TerminalStreamPayload | null {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (typeof parsed.screen !== "string") return null;
    const state = parsed.state === "working" || parsed.state === "waiting" || parsed.state === "idle" ? parsed.state : "idle";
    const attention = parsed.attention === "approval" || parsed.attention === "error" ? parsed.attention : null;
    return {
      screen: parsed.screen,
      state,
      attention,
      interactiveMenu: parsed.interactiveMenu === true,
      // An older core sends neither.
      prompt: Array.isArray((parsed.prompt as ChoiceBox | null | undefined)?.options) ? (parsed.prompt as ChoiceBox) : null,
      activity: typeof (parsed.activity as Activity | null | undefined)?.kind === "string" ? (parsed.activity as Activity) : null,
    };
  } catch {
    return null;
  }
}

export function buildTerminalStreamUrl(sessionId: string, opts: { ansi?: boolean; history?: number } = {}): string {
  const params = new URLSearchParams();
  params.set("ansi", opts.ansi === false ? "0" : "1");
  if (typeof opts.history === "number" && opts.history > 0) {
    params.set("history", String(Math.min(5000, Math.floor(opts.history))));
  }
  return `/api/terminal/${encodeURIComponent(sessionId)}/stream?${params.toString()}`;
}

/**
 * Subscribes to Baton core's SSE terminal stream (~250ms change push) for crisp interactive input
 * (`/model`, `/compact`, arrow keys, live output) without 3-second polling lag.
 */
export function useTerminalStream(
  sessionId: string | null | undefined,
  opts: { enabled: boolean; ansi?: boolean; history?: number } = { enabled: true },
): TerminalStreamState {
  const [data, setData] = useState<TerminalStreamState>(INITIAL);

  useEffect(() => {
    setData(INITIAL);
    if (!opts.enabled || !sessionId || typeof EventSource === "undefined") return;

    const url = buildTerminalStreamUrl(sessionId, { ansi: opts.ansi, history: opts.history });
    const es = new EventSource(url, { withCredentials: true });

    const onOpen = () => {
      setData((prev) => ({ ...prev, connected: true, closed: false }));
    };
    const onScreen = (ev: MessageEvent) => {
      const payload = parseTerminalStreamEvent(String(ev.data ?? ""));
      if (!payload) return;
      setData({
        screen: payload.screen,
        state: payload.state,
        attention: payload.attention,
        interactiveMenu: payload.interactiveMenu,
        prompt: payload.prompt,
        activity: payload.activity,
        connected: true,
        closed: false,
      });
    };
    const onClosed = () => {
      setData((prev) => ({ ...prev, connected: false, closed: true }));
      es.close();
    };
    const onError = () => {
      setData((prev) => ({ ...prev, connected: false }));
    };

    es.addEventListener("open", onOpen);
    es.addEventListener("screen", onScreen as EventListener);
    es.addEventListener("closed", onClosed);
    es.addEventListener("error", onError);

    return () => {
      es.removeEventListener("open", onOpen);
      es.removeEventListener("screen", onScreen as EventListener);
      es.removeEventListener("closed", onClosed);
      es.removeEventListener("error", onError);
      es.close();
    };
  }, [sessionId, opts.enabled, opts.ansi, opts.history]);

  return data;
}
