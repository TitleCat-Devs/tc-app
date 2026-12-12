import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, OrchestrationV2ProviderThread, ThreadId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { useEffect, useRef, useSyncExternalStore } from "react";

import { isElectron } from "../../env";
import { useThreadRouteRef } from "../../hooks/useThreadRouteTarget";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { localEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { liveShellEnvironmentIdsAtom } from "../../state/shell";
import { environmentThreadStateAtom, runningThreadKeepAliveAtom } from "../../state/threads";
import {
  isPrivateWithdrawalPending,
  readMySessions,
  useMySessions,
} from "../links/itemSessionsStore";
import {
  requestTitlecat,
  subscribeTitlecatAuth,
  titlecatSessionId,
} from "../titlecat/titlecatAdmin";
import { onTitlecatSessionReset } from "../titlecat/titlecatSession";

const decodeReceipt = Schema.decodeUnknownSync(Schema.Struct({ ok: Schema.Literal(true) }));
const SEND_DELAYS_MS = [100, 1_000, 4_000, 15_000];

function archiveTool(driver: string) {
  switch (driver) {
    case "codex":
    case "cursor":
      return driver;
    case "claudeAgent":
      return "claude";
  }
}

interface Copy {
  readonly tool: NonNullable<ReturnType<typeof archiveTool>>;
  readonly sessionId: string;
}

interface Withdrawal {
  readonly threadId: ThreadId;
  readonly pending: Map<string, Copy>;
  busy: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  failures: number;
}

export function createPrivateArchiveCopies(login: string, environmentId: EnvironmentId) {
  const controller = new AbortController();
  // Provider replacement can overwrite the native ref before the user makes the thread private.
  // Remember only identifiers observed in this login. A shared native ID has no unique owner.
  const owners = new Map<string, ThreadId | null>();
  const withdrawals = new Map<ThreadId, Withdrawal>();

  function confirmed(threadId: ThreadId, sessions = readMySessions()) {
    const ref = scopeThreadRef(environmentId, threadId);
    const session = sessions.get(scopedThreadKey(ref));
    return (
      session?.private === true &&
      session.threadId === threadId &&
      session.environmentId === environmentId &&
      !isPrivateWithdrawalPending(ref) &&
      !controller.signal.aborted &&
      titlecatSessionId() === login &&
      appAtomRegistry.get(localEnvironmentIdAtom) === environmentId &&
      appAtomRegistry.get(liveShellEnvironmentIdsAtom).has(environmentId)
    );
  }

  function schedule(entry: Withdrawal, sessions = readMySessions()) {
    const delay = SEND_DELAYS_MS[entry.failures];
    if (
      entry.busy ||
      entry.timer !== null ||
      delay === undefined ||
      !entry.pending.size ||
      !confirmed(entry.threadId, sessions)
    )
      return;
    entry.timer = setTimeout(() => {
      entry.timer = null;
      void send(entry);
    }, delay);
  }

  async function send(entry: Withdrawal) {
    const { threadId, pending } = entry;
    if (!pending.size || !confirmed(threadId)) return;
    const batch = [...pending].slice(0, 32);
    entry.busy = true;
    try {
      const result = await requestTitlecat<unknown>("/api/sessions/private-copies", {
        method: "POST",
        body: { environmentId, threadId, copies: batch.map(([, copy]) => copy) },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]),
      });
      decodeReceipt(result);
      for (const [key] of batch) pending.delete(key);
      entry.failures = 0;
    } catch {
      entry.failures++;
    }
    entry.busy = false;
    schedule(entry);
  }

  function observe(threadId: ThreadId, providers: readonly OrchestrationV2ProviderThread[]) {
    if (controller.signal.aborted) return;
    let entry = withdrawals.get(threadId);
    for (const { driver, appThreadId, ownerNodeId, nativeThreadRef: ref } of providers) {
      const tool = archiveTool(driver);
      if (
        appThreadId !== threadId ||
        ownerNodeId !== null ||
        !tool ||
        ref?.strength !== "strong" ||
        ref.driver !== driver ||
        !ref.nativeId ||
        !/^[A-Za-z0-9_-]{1,160}$/.test(ref.nativeId)
      )
        continue;
      const key = `${tool}:${ref.nativeId}`;
      const owner = owners.get(key);
      if (owner !== undefined && owner !== threadId) {
        if (owner) withdrawals.get(owner)?.pending.delete(key);
        owners.set(key, null);
        continue;
      }
      if (owner === threadId) continue;
      owners.set(key, threadId);
      if (!entry) {
        entry = { threadId, pending: new Map(), busy: false, timer: null, failures: 0 };
        withdrawals.set(threadId, entry);
      }
      entry.pending.set(key, { tool, sessionId: ref.nativeId });
    }
    if (entry) schedule(entry);
  }

  function sync(sessions = readMySessions(), reconnect = false) {
    for (const entry of withdrawals.values()) {
      if (reconnect) entry.failures = 0;
      schedule(entry, sessions);
    }
  }

  function stop() {
    controller.abort();
    for (const entry of withdrawals.values()) {
      if (entry.timer !== null) clearTimeout(entry.timer);
    }
    withdrawals.clear();
    owners.clear();
  }

  function watch(active: ThreadId | null) {
    const tracker = Atom.make((get) => {
      if (!get(liveShellEnvironmentIdsAtom).has(environmentId)) return;
      const ids = new Set(isElectron ? get(runningThreadKeepAliveAtom).get(environmentId) : []);
      if (active) ids.add(active);
      for (const id of ids) {
        const providers = Atom.map(environmentThreadStateAtom(environmentId, id), (state) => {
          if (!AsyncResult.isSuccess(state) || state.value.status !== "live") return null;
          const projection = Option.getOrNull(state.value.data);
          return projection?.thread.id === id && projection.thread.deletedAt === null
            ? projection.providerThreads
            : null;
        });
        get.subscribe(
          providers,
          (rows) => {
            if (rows) observe(id, rows);
          },
          { immediate: true },
        );
      }
      sync();
    });
    return appAtomRegistry.mount(tracker);
  }

  return { watch, sync, stop };
}

export function usePrivateArchiveCopies() {
  const login = useSyncExternalStore(subscribeTitlecatAuth, titlecatSessionId);
  const environmentId = useAtomValue(localEnvironmentIdAtom);
  const route = useThreadRouteRef();
  const active = route?.environmentId === environmentId ? route.threadId : null;
  const sessions = useMySessions();
  const current = useRef<ReturnType<typeof createPrivateArchiveCopies> | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scope pending archive withdrawals and receipts to one authenticated workspace
  useEffect(() => {
    if (!login || !environmentId) return;
    const copies = createPrivateArchiveCopies(login, environmentId);
    current.current = copies;
    const reset = onTitlecatSessionReset(copies.stop);
    const online = () => copies.sync(readMySessions(), true);
    window.addEventListener("online", online);
    return () => {
      current.current = null;
      copies.stop();
      reset();
      window.removeEventListener("online", online);
    };
  }, [login, environmentId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follow only the open chat and the detail streams desktop already keeps running
  useEffect(() => {
    if (environmentId && login) return current.current?.watch(active);
  }, [active, environmentId, login]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a privacy receipt can arrive after the chat closes
  useEffect(() => current.current?.sync(sessions), [sessions]);
}
