import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useEffect } from "react";

import { appAtomRegistry, subscribeAtomChanges } from "../../rpc/atomRegistry";
import { liveShellEnvironmentIdsAtom } from "../../state/shell";
import { environmentThreadShells } from "../../state/threads";
import { sessionActivity } from "../home/homeLogic";
import { isTitlecatSignedIn, requestTitlecat } from "../titlecat/titlecatAdmin";
import { onTitlecatSessionReset } from "../titlecat/titlecatSession";
import { useTitlecatSignedIn } from "../useTitlecatQuery";
import { createSessionCapture } from "./sessionCapture";
import { canSharePantherThread } from "./usePrivatePantherThread";

const decodeCaptures = Schema.decodeUnknownSync(
  Schema.Struct({
    sessions: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        version: Schema.Int,
        environmentId: EnvironmentId,
        threadId: ThreadId,
        status: Schema.Literals(["working", "needs-you", "idle"]),
      }),
    ).check(Schema.isMaxLength(500)),
  }),
);
const decodeReceipt = Schema.decodeUnknownSync(
  Schema.Struct({ ok: Schema.Literal(true), accepted: Schema.Array(Schema.String) }),
);

function startCapture() {
  const capture = createSessionCapture({
    now: Date.now,
    async load(signal) {
      const result = await requestTitlecat<unknown>("/api/sessions/captures", {
        method: "POST",
        body: {},
        signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
        read: true,
      });
      return decodeCaptures(result).sessions;
    },
    observe(ref, previous) {
      const shell = appAtomRegistry.get(environmentThreadShells.quietThreadShellAtom(ref));
      if (!shell) return;
      const state = sessionActivity(shell)?.state ?? "idle";
      if (state === "idle" && previous === "idle") return;
      return canSharePantherThread(ref, true) ? state : undefined;
    },
    async post(sessions, signal) {
      const result = await requestTitlecat<unknown>("/api/sessions/progress", {
        method: "POST",
        body: { sessions },
        signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
      });
      return decodeReceipt(result).accepted;
    },
  });
  let timer: number | undefined;
  let scheduledAt: number | undefined;
  let stopped = false;
  async function sync(refresh = false) {
    const next = await capture.sync(refresh);
    if (stopped || next === undefined || scheduledAt === next) return;
    window.clearTimeout(timer);
    scheduledAt = next;
    timer = window.setTimeout(() => {
      scheduledAt = undefined;
      void sync();
    }, next - Date.now());
  }
  void sync();
  return {
    sync,
    stop() {
      stopped = true;
      capture.stop();
      window.clearTimeout(timer);
    },
  };
}

const refreshListeners = new Set<() => void>();

export function refreshPantherSessionCapture() {
  for (const refresh of refreshListeners) refresh();
}

export function usePantherSessionCapture() {
  const signedIn = useTitlecatSignedIn();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep only the signed-in employee's explicitly shared session statuses current
  useEffect(() => {
    if (!signedIn) return;
    let capture = startCapture();
    const reset = onTitlecatSessionReset(() => {
      capture.stop();
      if (isTitlecatSignedIn()) capture = startCapture();
    });
    const update = () => void capture.sync();
    const refresh = () => void capture.sync(true);
    refreshListeners.add(refresh);
    const stopThreads = subscribeAtomChanges(environmentThreadShells.quietThreadShellsAtom, update);
    const stopEnvironments = subscribeAtomChanges(liveShellEnvironmentIdsAtom, update);
    window.addEventListener("online", refresh);
    return () => {
      capture.stop();
      refreshListeners.delete(refresh);
      reset();
      stopThreads();
      stopEnvironments();
      window.removeEventListener("online", refresh);
    };
  }, [signedIn]);
}
