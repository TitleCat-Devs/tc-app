import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId, type ScopedThreadRef } from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

import { randomUUID } from "../../lib/utils";
import { toastManager } from "../../components/ui/toast";
import { putItemSession } from "../links/itemSessionsApi";
import {
  isTitlecatSignedIn,
  titlecatErrorCode,
  titlecatSessionId,
} from "../titlecat/titlecatAdmin";
import { onTitlecatSessionReset } from "../titlecat/titlecatSession";
import { forgetPublication } from "./publicThreads";

type Publisher = (
  ref: ScopedThreadRef,
  signal: AbortSignal,
  approve: (version: string | null) => boolean,
) => Promise<string | undefined>;

type Transition = {
  ref: ScopedThreadRef;
  storageKey: string;
  change: string | undefined;
  share: boolean;
  version: string | undefined;
  request?: AbortController;
  publish?: Publisher;
  timer?: ReturnType<typeof setTimeout>;
  attempts: number;
  restored?: boolean;
};

const prefix = "panther:pending-private:";
const delays = [1_000, 4_000, 15_000];
const hidden = new Map<string, { ref: ScopedThreadRef; version?: string }>();
const pending = new Map<string, Transition>();
const listeners = new Set<(ref: ScopedThreadRef) => void>();
export function onVisibilityChange(listener: (ref: ScopedThreadRef) => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function notify(ref: ScopedThreadRef) {
  for (const listener of listeners) listener(ref);
}

export function isPrivateItemSession(ref: ScopedThreadRef) {
  return hidden.has(scopedThreadKey(ref));
}

export function isPrivateWithdrawalPending(ref: ScopedThreadRef) {
  return !!pending.get(scopedThreadKey(ref))?.change;
}

export function useVisibilityIntent(ref: ScopedThreadRef) {
  const key = scopedThreadKey(ref);
  return useSyncExternalStore(onVisibilityChange, () => {
    const operation = pending.get(key);
    if (operation?.share) return operation.attempts ? "retry-public" : "sharing";
    if (operation?.attempts) return "retry-private";
    return hidden.has(key) ? "private" : null;
  });
}

// Persist only the login, thread, withdrawal identity and exact version the owner approved.
// A restart must never turn approval of one withdrawal into approval of a later one.
function persist(op: Transition) {
  try {
    if (pending.get(scopedThreadKey(op.ref)) !== op || (!op.change && !op.version)) {
      localStorage.removeItem(op.storageKey);
    } else {
      localStorage.setItem(
        op.storageKey,
        JSON.stringify({
          change: op.change,
          share: op.share,
          version: op.version,
        }),
      );
    }
  } catch {
    // When storage is blocked, reconnects in this window still retry the withdrawal.
  }
}

function finish(op: Transition) {
  const key = scopedThreadKey(op.ref);
  if (pending.get(key) !== op) return;
  pending.delete(key);
  clearTimeout(op.timer);
  persist(op);
  notify(op.ref);
}

function warn(title: string) {
  toastManager.add({ type: "warning", title });
}

async function send(op: Transition) {
  const { ref } = op;
  const key = scopedThreadKey(ref);
  if (op.request || !isTitlecatSignedIn() || pending.get(key) !== op) return;
  clearTimeout(op.timer);
  delete op.timer;
  const controller = new AbortController();
  op.request = controller;
  const current = () => !controller.signal.aborted && pending.get(key) === op;
  try {
    if (op.change) {
      const result = await putItemSession(
        {
          ...ref,
          status: "idle",
          private: true,
          privateChange: op.change,
          privateRetry: !!op.restored || op.attempts > 0,
        },
        [],
        [],
        AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]),
      );
      if (!current()) return;
      const version = result.privateVersion;
      hidden.set(key, { ref, ...(version ? { version } : {}) });
      if (
        op.share &&
        (result.privateChange !== undefined ? result.privateChange !== op.change : op.restored)
      ) {
        warn("Privacy changed. Review this conversation before sharing again.");
        return finish(op);
      }
      op.change = undefined;
      op.version = version;
      op.attempts = 0;
      if (!op.share) return finish(op);
      persist(op);
      notify(ref);
    }
    const publish = op.publish;
    if (!publish) return;
    const message = await publish(ref, controller.signal, (version) => {
      if (!current()) return false;
      if (version) {
        hidden.set(key, { ref, version });
        forgetPublication(ref);
        notify(ref);
        if (op.version && op.version !== version) return false;
        op.version = version;
        persist(op);
      }
      return true;
    });
    if (!current()) return;
    if (message) warn(message);
    finish(op);
  } catch (error) {
    if (!current()) return;
    const code = titlecatErrorCode(error);
    if (!op.change && (code === "private_session" || (op.version && code === "conflict"))) {
      hidden.set(key, { ref });
      forgetPublication(ref);
      finish(op);
      warn("Privacy changed. Review this conversation before sharing again.");
      return;
    }
    const delay = delays[op.attempts++];
    if (delay !== undefined) op.timer = setTimeout(() => void send(op), delay);
    else
      warn(
        op.change
          ? "TitleCat couldn’t confirm privacy. Earlier messages may still be visible. Panther will retry when you reconnect."
          : "Couldn’t share this thread. Reconnect and try again.",
      );
    notify(ref);
  } finally {
    delete op.request;
  }
}

function choose(ref: ScopedThreadRef, publish?: Publisher) {
  const login = titlecatSessionId();
  if (!login || !isTitlecatSignedIn()) return;
  const key = scopedThreadKey(ref);
  const previous = pending.get(key);
  // A re-share must wait behind the actual withdrawal, even across a restart.
  const op: Transition = previous?.change
    ? previous
    : {
        ref,
        storageKey: prefix + JSON.stringify([login, ref.environmentId, ref.threadId]),
        change: publish ? undefined : randomUUID().replaceAll("-", ""),
        share: !!publish,
        version: publish ? hidden.get(key)?.version : undefined,
        attempts: 0,
      };
  if (previous && previous !== op) {
    previous.request?.abort();
    clearTimeout(previous.timer);
  }
  op.share = !!publish;
  if (publish) op.publish = publish;
  else {
    delete op.publish;
    hidden.set(key, { ref });
    forgetPublication(ref);
  }
  pending.set(key, op);
  persist(op);
  notify(ref);
  return send(op);
}

export function requestTeamShare(ref: ScopedThreadRef, publish: Publisher) {
  return choose(ref, publish);
}

export function makeItemSessionPrivate(ref: ScopedThreadRef) {
  void choose(ref);
}

export function confirmThreadPrivate(ref: ScopedThreadRef, version?: string) {
  const key = scopedThreadKey(ref);
  if (pending.has(key) || !isTitlecatSignedIn()) return;
  if (hidden.has(key) && (!version || hidden.get(key)?.version === version)) return;
  hidden.set(key, { ref, ...(version ? { version } : {}) });
  forgetPublication(ref);
  notify(ref);
}

export function confirmedTeamShare(ref: ScopedThreadRef, signal?: AbortSignal) {
  if (signal?.aborted || !isTitlecatSignedIn() || isPrivateWithdrawalPending(ref)) return;
  hidden.delete(scopedThreadKey(ref));
  notify(ref);
}

export function retryPrivateWithdrawal(ref: ScopedThreadRef) {
  const op = pending.get(scopedThreadKey(ref));
  if (op?.change) void send(op);
}

export function retryPrivateMarkers() {
  for (const op of pending.values()) if (!op.request && (op.change || op.publish)) void send(op);
}

export function resumeTeamShares(publish: Publisher, ready: (ref: ScopedThreadRef) => boolean) {
  for (const op of pending.values()) {
    if (!op.share || op.publish || op.request || op.timer || !ready(op.ref)) continue;
    op.publish = publish;
    void send(op);
  }
}

export function privateThreads() {
  return hidden.values();
}

function restore(storageKey: string, value: string | null) {
  if (!storageKey.startsWith(prefix) || !value) return;
  try {
    const ids: unknown = JSON.parse(storageKey.slice(prefix.length));
    if (
      !Array.isArray(ids) ||
      ids.length !== 3 ||
      !ids[0] ||
      ids[0] !== titlecatSessionId() ||
      typeof ids[1] !== "string" ||
      typeof ids[2] !== "string"
    )
      return;
    const ref = scopeThreadRef(EnvironmentId.make(ids[1]), ThreadId.make(ids[2]));
    const key = scopedThreadKey(ref);
    const parsed: unknown =
      value === "1" ? { change: randomUUID().replaceAll("-", "") } : JSON.parse(value);
    if (!parsed || typeof parsed !== "object") return;
    const change =
      "change" in parsed &&
      typeof parsed.change === "string" &&
      /^[a-f0-9]{32}$/.test(parsed.change)
        ? parsed.change
        : undefined;
    const version =
      "version" in parsed &&
      typeof parsed.version === "string" &&
      /^[a-f0-9]{64}$/.test(parsed.version)
        ? parsed.version
        : undefined;
    const share = "share" in parsed && parsed.share === true;
    if (!change && !(version && share)) return;
    const old = pending.get(key);
    if (old) {
      old.request?.abort();
      clearTimeout(old.timer);
    }
    pending.set(key, { ref, storageKey, change, share, version, attempts: 0, restored: true });
    hidden.set(key, { ref, ...(version ? { version } : {}) });
    forgetPublication(ref);
    notify(ref);
  } catch {
    // Ignore malformed local storage from an older client.
  }
}

function restoreQueue() {
  try {
    for (const key of Object.keys(localStorage))
      if (key.startsWith(prefix)) restore(key, localStorage.getItem(key));
  } catch {
    // Storage is optional.
  }
}

onTitlecatSessionReset(() => {
  for (const op of pending.values()) {
    op.request?.abort();
    finish(op);
  }
  hidden.clear();
  restoreQueue();
});

if (typeof window !== "undefined") {
  restoreQueue();
  window.addEventListener("storage", (event) => {
    if (!event.key?.startsWith(prefix)) return;
    if (event.newValue) return restore(event.key, event.newValue);
    for (const op of pending.values()) {
      if (op.storageKey !== event.key) continue;
      op.request?.abort();
      clearTimeout(op.timer);
      pending.delete(scopedThreadKey(op.ref));
      notify(op.ref);
    }
  });
}
