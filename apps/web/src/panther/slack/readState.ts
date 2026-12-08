import { useSyncExternalStore } from "react";

import {
  employeeStorageKey,
  readEmployeeItem,
  subscribeTitlecatEmployee,
  writeEmployeeItem,
} from "../titlecat/titlecatSession";
import { compareTs, seedReadMarks, tsBefore } from "./slackLogic";

// Read state lives in this browser, per employee: one last-read timestamp per conversation, keyed
// by workspace. It stays in step with Slack's own read point both ways: marks follow Slack's
// (followSlackReads), and reading or marking unread here moves Slack's (conversations.mark).
// Thread replies stay local.
const STORAGE_KEY = "panther:slack:read-marks";

type Marks = Readonly<Record<string, string>>;

const listeners = new Set<() => void>();
let cached: { readonly raw: string | null; readonly marks: Marks } | null = null;

function readMarks(): Marks {
  const raw = readEmployeeItem(STORAGE_KEY);
  if (cached?.raw === raw) return cached.marks;
  let marks: Marks = {};
  try {
    marks = raw === null ? {} : (JSON.parse(raw) as Marks);
  } catch {
    marks = {};
  }
  cached = { raw, marks };
  return marks;
}

function writeMarks(next: Marks) {
  const raw = JSON.stringify(next);
  writeEmployeeItem(STORAGE_KEY, raw);
  cached = { raw, marks: next };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key !== null && event.key === employeeStorageKey(STORAGE_KEY)) listener();
  };
  window.addEventListener("storage", onStorage);
  const unsubscribeEmployee = subscribeTitlecatEmployee(listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
    unsubscribeEmployee();
  };
}

export const markKey = (teamId: string, conversationId: string) => `${teamId}:${conversationId}`;

export function useReadMarks(): Marks {
  return useSyncExternalStore(subscribe, readMarks, readMarks);
}

export function getReadMark(key: string): string | undefined {
  return readMarks()[key];
}

/** Moves the mark forward to `ts`; never backward, so a stale poll can't unread a conversation. */
export function markRead(key: string, ts: string) {
  const marks = readMarks();
  const current = marks[key];
  if (current !== undefined && compareTs(current, ts) >= 0) return;
  writeMarks({ ...marks, [key]: ts });
}

export function markUnreadFrom(key: string, ts: string) {
  writeMarks({ ...readMarks(), [key]: tsBefore(ts) });
}

/** Stores marks only for conversations that have none yet. */
export function seedMarks(entries: Readonly<Record<string, string>>) {
  const marks = readMarks();
  const seeded = seedReadMarks(new Map(Object.entries(entries)), marks);
  if (Object.keys(seeded).length === 0) return;
  writeMarks({ ...marks, ...seeded });
}

/** Keeps only the marks `keep` accepts, so marks for conversations you left don't pile up. */
export function pruneMarks(keep: (key: string, ts: string) => boolean) {
  const marks = readMarks();
  const kept = Object.entries(marks).filter(([key, ts]) => keep(key, ts));
  if (kept.length < Object.keys(marks).length) writeMarks(Object.fromEntries(kept));
}
