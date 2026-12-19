import { useEffect, useEffectEvent, useSyncExternalStore } from "react";

import { type ThreadReadNotice, isThreadReadNotice } from "./team-sessions/threadReadNotice";
import { isTitlecatSignInRequired, openTitlecatStream } from "./titlecat/titlecatAdmin";
import { onTitlecatSessionReset, titlecatSessionEpoch } from "./titlecat/titlecatSession";

// The admin server's change feed lets sections refresh without waiting for their timers.

export type SlackNoticeType = "message" | "message_changed" | "message_deleted" | "reaction";

export type LiveNotice =
  | ThreadReadNotice
  | { readonly source: "gmail-cache" }
  | { readonly source: "gmail"; readonly historyId: string | null }
  | { readonly source: "calendar"; readonly calendarId: string | null }
  | { readonly source: "team-inbox" }
  | { readonly source: "team-threads" }
  | {
      readonly source: "slack";
      readonly type: SlackNoticeType;
      readonly channel: string;
      readonly ts: string;
      readonly threadTs: string | null;
      readonly user: string | null;
    }
  /** Someone linked, changed or ended an agent session on these items. */
  | { readonly source: "presence"; readonly items: ReadonlyArray<string> };

export type LiveEvent =
  | { readonly kind: "change"; readonly notice: LiveNotice }
  | { readonly kind: "resync" };

export type LiveFeedStatus = "off" | "connecting" | "connected";

export interface SseMessage {
  readonly event: string;
  readonly data: string;
}

/** An incremental `text/event-stream` parser: feed it decoded chunks in order. */
export function createSseParser(onMessage: (message: SseMessage) => void) {
  let buffer = "";
  let event = "";
  let data: string[] = [];
  const line = (text: string) => {
    if (text === "") {
      if (event !== "" || data.length > 0) {
        onMessage({ event: event === "" ? "message" : event, data: data.join("\n") });
      }
      event = "";
      data = [];
      return;
    }
    if (text.startsWith(":")) return;
    const colon = text.indexOf(":");
    const field = colon === -1 ? text : text.slice(0, colon);
    let value = colon === -1 ? "" : text.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") event = value;
    else if (field === "data") data.push(value);
  };
  return (chunk: string) => {
    buffer += chunk;
    let start = 0;
    for (let index = 0; index < buffer.length; index++) {
      const char = buffer[index];
      if (char !== "\n" && char !== "\r") continue;
      // A CR at the end of the chunk may be the first half of a CRLF split across chunks.
      if (char === "\r" && index === buffer.length - 1) break;
      line(buffer.slice(start, index));
      if (char === "\r" && buffer[index + 1] === "\n") index++;
      start = index + 1;
    }
    buffer = buffer.slice(start);
  };
}

const SLACK_TYPES = new Set<string>(["message", "message_changed", "message_deleted", "reaction"]);

const text = (value: unknown) => (typeof value === "string" && value !== "" ? value : null);

/** The feed event an SSE message carries, or null for `hello`, pings and anything unknown. */
export function readLiveEvent({ event, data }: SseMessage): LiveEvent | null {
  if (event === "resync") return { kind: "resync" };
  if (event !== "change") return null;
  let raw: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(data);
    if (typeof parsed !== "object" || parsed === null) return null;
    raw = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  switch (raw.source) {
    case "thread-read":
    case "thread-subagent-read":
      return isThreadReadNotice(raw) ? { kind: "change", notice: raw } : null;
    case "gmail-cache":
      return { kind: "change", notice: { source: "gmail-cache" } };
    case "gmail":
      return { kind: "change", notice: { source: "gmail", historyId: text(raw.historyId) } };
    case "calendar":
      return { kind: "change", notice: { source: "calendar", calendarId: text(raw.calendarId) } };
    case "team-threads":
      return { kind: "change", notice: { source: "team-threads" } };
    case "team-inbox":
      return { kind: "change", notice: { source: "team-inbox" } };
    case "slack": {
      const channel = text(raw.channel);
      const ts = text(raw.ts);
      if (typeof raw.type !== "string" || !SLACK_TYPES.has(raw.type)) return null;
      if (channel === null || ts === null) return null;
      return {
        kind: "change",
        notice: {
          source: "slack",
          type: raw.type as SlackNoticeType,
          channel,
          ts,
          threadTs: text(raw.threadTs),
          user: text(raw.user),
        },
      };
    }
    case "presence": {
      if (raw.refresh === true)
        return { kind: "change", notice: { source: "presence", items: [] } };
      if (!Array.isArray(raw.items)) return null;
      const items = raw.items.filter(
        (item): item is string => typeof item === "string" && item !== "",
      );
      return items.length === 0 ? null : { kind: "change", notice: { source: "presence", items } };
    }
    default:
      return null;
  }
}

let status: LiveFeedStatus = "off";
const statusListeners = new Set<() => void>();

function setStatus(next: LiveFeedStatus) {
  if (status === next) return;
  status = next;
  for (const listener of statusListeners) listener();
}

function subscribeStatus(listener: () => void) {
  statusListeners.add(listener);
  return () => statusListeners.delete(listener);
}

function useLiveFeedStatus(): LiveFeedStatus {
  return useSyncExternalStore(
    subscribeStatus,
    () => status,
    () => status,
  );
}

/** Whether change notices are arriving, so timers can stretch to a safety net. */
export const useLiveFeedConnected = () => useLiveFeedStatus() === "connected";

const MAX_BACKOFF_MS = 60_000;
// The server pings every 20 s; a silent stream (a laptop that slept) is dead.
const SILENCE_MS = 50_000;
// A connection that held this long resets the backoff, so a flapping server still backs off.
const STABLE_MS = 60_000;

const backoffMs = (failures: number) =>
  Math.min(MAX_BACKOFF_MS, 1000 * 2 ** Math.min(failures, 6)) * (0.5 + Math.random() / 2);

/** Resolves after `ms`, or early when `wake` fires or `signal` aborts. */
function pause(ms: number, signal: AbortSignal, wake: EventTarget | null) {
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      wake?.removeEventListener("wake", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done);
    wake?.addEventListener("wake", done);
  });
}

async function readStream(
  body: ReadableStream<Uint8Array>,
  onMessage: (message: SseMessage) => void,
  signal: AbortSignal,
) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const push = createSseParser(onMessage);
  let silence: ReturnType<typeof setTimeout> | undefined;
  const armSilence = () => {
    clearTimeout(silence);
    silence = setTimeout(() => void reader.cancel(), SILENCE_MS);
  };
  const onAbort = () => void reader.cancel();
  signal.addEventListener("abort", onAbort);
  try {
    armSilence();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      armSilence();
      push(decoder.decode(value, { stream: true }));
    }
  } finally {
    clearTimeout(silence);
    signal.removeEventListener("abort", onAbort);
  }
}

async function runFeed(
  signal: AbortSignal,
  wake: EventTarget,
  onEvent: (event: LiveEvent) => void,
  onConnected: (reconnected: boolean) => void,
) {
  let failures = 0;
  while (!signal.aborted) {
    let connectedAt: number | null = null;
    try {
      const response = await openTitlecatStream("/api/events", signal);
      if (signal.aborted) {
        await response.body?.cancel();
        return;
      }
      const isStream = response.headers.get("Content-Type")?.startsWith("text/event-stream");
      if (!response.ok || response.body === null || !isStream) {
        await response.body?.cancel();
        throw new Error(`${response.status}`);
      }
      connectedAt = Date.now();
      setStatus("connected");
      onConnected(failures > 0);
      await readStream(
        response.body,
        (message) => {
          const event = readLiveEvent(message);
          if (event !== null && !signal.aborted) onEvent(event);
        },
        signal,
      );
    } catch (error) {
      // Signing out stops the feed through the caller; nothing to retry until then.
      if (signal.aborted || isTitlecatSignInRequired(error)) return;
    }
    if (signal.aborted) return;
    failures = connectedAt !== null && Date.now() - connectedAt > STABLE_MS ? 1 : failures + 1;
    setStatus("connecting");
    await pause(backoffMs(failures), signal, wake);
  }
}

/**
 * Keeps the change feed open while `enabled`, reconnecting with backoff (at once when the window
 * regains focus or the network returns). `onConnected` runs on every (re)connect.
 */
export function useLiveEvents(
  enabled: boolean,
  onEvent: (event: LiveEvent) => void,
  onConnected: (reconnected: boolean) => void,
) {
  const epoch = useSyncExternalStore(onTitlecatSessionReset, titlecatSessionEpoch);
  const handleEvent = useEffectEvent(onEvent);
  const handleConnected = useEffectEvent(onConnected);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds the admin server's event stream open while signed in
  useEffect(() => {
    if (!enabled || epoch !== titlecatSessionEpoch()) return;
    const controller = new AbortController();
    const reset = onTitlecatSessionReset(() => controller.abort());
    const wake = new EventTarget();
    const retryNow = () => {
      if (status === "connecting") wake.dispatchEvent(new Event("wake"));
    };
    window.addEventListener("focus", retryNow);
    window.addEventListener("online", retryNow);
    setStatus("connecting");
    void runFeed(
      controller.signal,
      wake,
      (event) => handleEvent(event),
      (reconnected) => handleConnected(reconnected),
    ).finally(() => {
      if (controller.signal.aborted) return;
      setStatus("off");
    });
    return () => {
      reset();
      controller.abort();
      window.removeEventListener("focus", retryNow);
      window.removeEventListener("online", retryNow);
      setStatus("off");
    };
  }, [enabled, epoch]);
}
