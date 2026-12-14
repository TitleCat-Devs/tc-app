import { PROVIDER_SEND_TURN_MAX_FILE_BYTES, type GranolaUtterance } from "@t3tools/contracts";
import type {
  GranolaErrorCode,
  GranolaRead,
  GranolaRequest,
  GranolaResponse,
} from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

import { accountChanged, onAccountChange } from "../connections/accountChanges";
import { accessToken, isTitlecatSignedIn, titlecatSessionId } from "../titlecat/titlecatAdmin";
import { onTitlecatSessionReset } from "../titlecat/titlecatSession";
import { useTitlecatQuery } from "../useTitlecatQuery";

const problems: Record<GranolaErrorCode, string> = {
  session: "Couldn’t verify your TitleCat account. Check your connection or sign in again.",
  storage: "Panther can’t use secure storage. Unlock your system keychain and try again.",
  disconnected: "Connect a personal Granola key in Accounts.",
  key: "Granola rejected this key. Check it or create a new personal key.",
  denied: "Your Granola key or workspace doesn’t allow access to this content.",
  missing: "This item was removed or isn’t available to your Granola account.",
  "rate-limit": "Granola is handling too many requests. Wait a minute and try again.",
  invalid: "Granola couldn’t use this request. Check the key or search filters.",
  expired: "This results page expired. Refresh to start again.",
  unavailable: "Couldn’t load Granola. Check your connection and try again.",
};

const problem = (code: GranolaErrorCode) => new Error(problems[code], { cause: code });

export function granolaMessage(error: unknown) {
  return error instanceof Error && Object.values(problems).includes(error.message)
    ? error.message
    : problems.unavailable;
}

export function hasGranolaBridge() {
  return typeof window !== "undefined" && window.desktopBridge?.granola !== undefined;
}

let session = { generation: 0, rejected: false };
const listeners = new Set<() => void>();
function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}
function invalidate(rejected = false) {
  session = { generation: session.generation + 1, rejected };
  for (const notify of listeners) notify();
}
onTitlecatSessionReset(invalidate);
onAccountChange((source, reason) => {
  if (source === "granola") invalidate(reason === "rejected");
});

export function useGranolaGeneration() {
  return useSyncExternalStore(subscribe, () => session.generation);
}

/** A global confirmation dialog can outlive the account row that opened it. */
export function captureGranolaConnection() {
  const start = session;
  const owner = titlecatSessionId();
  return () => start === session && owner !== null && owner === titlecatSessionId();
}

type Operation = GranolaRequest["operation"];
type Result<T> = Extract<GranolaResponse, { type: T }>;
type ResultType = Exclude<GranolaResponse["type"], "error">;

async function request<T extends ResultType>(
  operation: Operation,
  expected: T,
): Promise<Result<T>> {
  const bridge = window.desktopBridge?.granola;
  if (!bridge) throw problem("unavailable");
  const isCurrent = captureGranolaConnection();
  const token = await accessToken().catch(() => {
    throw problem("session");
  });
  if (!isCurrent()) throw problem("session");
  const response = await bridge({ token, operation }).catch(() => {
    throw problem("unavailable");
  });
  if (!isCurrent()) throw problem("session");
  if (response.type === "error") {
    if (response.code === "key" && operation.type !== "connect" && !session.rejected) {
      accountChanged("granola", "rejected");
    }
    throw problem(response.code);
  }
  if (response.type !== expected) throw problem("unavailable");
  return response as Result<T>;
}

export async function checkGranolaConnection() {
  return (await request({ type: "status" }, "status")).connected;
}

export function useGranolaConnection() {
  const { generation, rejected } = useSyncExternalStore(subscribe, () => session);
  // Shared TitleCat queries persist their payloads. Keep this and all note data component-local.
  const status = useTitlecatQuery(`granola:${generation}`, async () => {
    if (!isTitlecatSignedIn()) return false;
    return checkGranolaConnection();
  });
  return { ...status, generation, rejected };
}

export async function connectGranola(key: string) {
  if (key.length > 1024 || !/^grn_\S+$/.test(key)) throw problem("key");
  await request({ type: "connect", key }, "status");
  accountChanged("granola");
}

export async function disconnectGranola() {
  await request({ type: "disconnect" }, "status");
  accountChanged("granola");
}

export type NotesQuery = Extract<GranolaRead, { type: "notes" }>;

export function readNote(id: string) {
  return request({ type: "note", id }, "note").then((result) => result.note);
}

export function readPersonalNotes(id: string) {
  return request({ type: "personal", id }, "personal").then((result) => result.text);
}

export function readTranscript(id: string, from?: string, cursor?: string) {
  return request(
    {
      type: "transcript",
      id,
      ...(from ? { from } : {}),
      ...(cursor ? { cursor } : {}),
    },
    "transcript",
  );
}

/** One open meeting shares its from-the-start pages between the reader and the full attachment. */
export function meetingTranscript(id: string) {
  const pages = new Map<string, ReturnType<typeof readTranscript>>();
  const read = (cursor?: string) => {
    const key = cursor ?? "";
    const cached = pages.get(key);
    if (cached) return cached;
    const pending = readTranscript(id, undefined, cursor).catch((error: unknown) => {
      if (pages.get(key) === pending) pages.delete(key);
      if (error instanceof Error && error.cause === "expired") pages.clear();
      throw error;
    });
    pages.set(key, pending);
    return pending;
  };
  const full = async (signal: AbortSignal, progress: (count: number) => void) => {
    const items: GranolaUtterance[] = [];
    const seen = new Set<string>();
    const encoder = new TextEncoder();
    let bytes = 0;
    let cursor: string | null = null;
    do {
      signal.throwIfAborted();
      const page = await read(cursor ?? undefined);
      signal.throwIfAborted();
      for (const item of page.items) {
        bytes += encoder.encode(item.text).byteLength;
        if (bytes > PROVIDER_SEND_TURN_MAX_FILE_BYTES) {
          pages.clear();
          throw new Error(
            "This transcript exceeds the file limit. Copy the passages you need into your draft.",
            {
              cause: "oversize",
            },
          );
        }
        items.push(item);
      }
      progress(items.length);
      cursor = page.cursor;
      if (cursor !== null) {
        if (!cursor || seen.has(cursor)) {
          pages.clear();
          throw problem("expired");
        }
        seen.add(cursor);
      }
    } while (cursor !== null);
    return items;
  };
  return { read, full };
}

export function readCollection(type: "spaces" | "folders", cursor?: string) {
  return request({ type, ...(cursor ? { cursor } : {}) }, "collection");
}

export async function listNotes(input: NotesQuery, signal?: AbortSignal) {
  signal?.throwIfAborted();
  let page = await request(input, "notes");
  // Search can return an empty page with a continuation. Bound the work per click.
  for (let i = 0; i < 2 && page.cursor && page.notes.length === 0; i++) {
    signal?.throwIfAborted();
    page = await request({ ...input, cursor: page.cursor }, "notes");
  }
  signal?.throwIfAborted();
  return page;
}

export async function searchGranolaNotes(query: string, signal?: AbortSignal) {
  const search = query.trim();
  if (!search || search.length > 200) return [];
  if (!hasGranolaBridge() || !isTitlecatSignedIn()) throw problem("disconnected");
  if (session.rejected) throw problem("key");
  const page = await listNotes({ type: "notes", search }, signal);
  return page.notes.map(({ id, title, createdAt }) => ({ id, title, createdAt }));
}

export function utcTime(value: string | null | undefined) {
  if (!value) return undefined;
  const time = Date.parse(value);
  return Number.isNaN(time) ? undefined : new Date(time).toISOString();
}

export function meetingTime(value: string, withDate = false) {
  const date = utcTime(value);
  if (!date) return "";
  return new Date(date).toLocaleString(undefined, {
    ...(withDate ? { dateStyle: "medium" } : {}),
    timeStyle: "short",
  });
}
