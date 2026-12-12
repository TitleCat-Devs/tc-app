import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  EnvironmentId,
  ThreadId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { useEffect, useSyncExternalStore } from "react";

import { appAtomRegistry, subscribeAtomChanges } from "../../rpc/atomRegistry";
import { orchestrationEnvironment } from "../../state/orchestration";
import { readEnvironmentScope } from "../../state/session";
import { liveShellEnvironmentIdsAtom } from "../../state/shell";
import { environmentThreadShells } from "../../state/threads";
import { sessionActivity } from "../home/homeLogic";
import { isPrivateItemSession, makeItemSessionPrivate } from "../links/itemSessionsStore";
import { isTitlecatSignedIn, requestTitlecat, titlecatErrorCode } from "../titlecat/titlecatAdmin";
import { onTitlecatSessionReset, titlecatSessionEpoch } from "../titlecat/titlecatSession";
import { useTitlecatSignedIn } from "../useTitlecatQuery";
import { isPrivateMarker } from "./capturePrivacy";
import { onRequestPublication, readPublications, setPublication } from "./publicThreads";
import { projectPublicTranscript } from "./publicTranscript";

const id = Schema.String.check(Schema.isPattern(/^thread:[a-f0-9]{32}$/));
const index = Schema.decodeUnknownSync(
  Schema.Struct({
    threads: Schema.Array(
      Schema.Struct({
        environmentId: EnvironmentId,
        threadId: ThreadId,
        id,
        updatedAt: Schema.String,
      }),
    ).check(Schema.isMaxLength(3000)),
  }),
);
const receipt = Schema.decodeUnknownSync(Schema.Struct({ ok: Schema.Literal(true), id }));

function activityKey(shell: EnvironmentThreadShell) {
  return JSON.stringify([
    shell.latestUserMessageAt,
    shell.latestRun?.runId,
    shell.latestRun?.status,
    shell.latestRun?.completedAt,
    shell.latestRun?.assistantMessageId,
    shell.title,
    sessionActivity(shell)?.state,
  ]);
}

function eligible(shell: EnvironmentThreadShell, ref: ScopedThreadRef) {
  return (
    shell.id === ref.threadId &&
    shell.environmentId === ref.environmentId &&
    !shell.archivedAt &&
    !shell.deletedAt &&
    !shell.forkedFrom &&
    !shell.lineage.parentThreadId &&
    !shell.linkOrigin &&
    !shell.delegatedFrom &&
    !shell.workflowRun &&
    shell.latestUserMessageAt !== null &&
    !appAtomRegistry.get(environmentThreadShells.hiddenThreadKeysAtom).has(threadKey(ref)) &&
    appAtomRegistry.get(liveShellEnvironmentIdsAtom).has(ref.environmentId) &&
    readEnvironmentScope(ref.environmentId, AuthOrchestrationOperateScope) &&
    !isPrivateItemSession(ref)
  );
}

function start() {
  const controller = new AbortController();
  const { signal } = controller;
  const epoch = titlecatSessionEpoch();
  const current = () => !signal.aborted && titlecatSessionEpoch() === epoch && isTitlecatSignedIn();
  const processed = new Map<string, string>();
  const retry = new Map<string, number>();
  let running = false;
  let queued = false;
  let indexed = false;
  let retryIndex = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = () => {
    if (!current()) return;
    if (running) queued = true;
    else
      timer ??= setTimeout(() => {
        timer = undefined;
        void run();
      }, 250);
  };

  async function restore() {
    try {
      const result = await requestTitlecat<unknown>("/api/sessions/thread-index", {
        method: "POST",
        body: {},
        read: true,
        signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
      });
      if (!current()) return;
      for (const row of index(result).threads) {
        const ref = scopeThreadRef(row.environmentId, row.threadId);
        if (!readPublications().has(scopedThreadKey(ref)) && !isPrivateItemSession(ref))
          setPublication({
            ref,
            id: row.id,
            status: "public",
            updatedAt: Date.parse(row.updatedAt),
          });
      }
      indexed = true;
    } catch {
      retryIndex = Date.now() + 60_000;
    }
  }

  async function run() {
    if (running || !current()) return;
    running = true;
    queued = false;
    try {
      if (!indexed && Date.now() >= retryIndex) await restore();
      // A single export at a time. Never walk transcripts just because a computer was paired.
      for (const [key, entry] of readPublications()) {
        if (!current()) break;
        const { ref } = entry;
        const atom = environmentThreadShells.quietThreadShellAtom(ref);
        const shell = appAtomRegistry.get(atom);
        if (!shell || isPrivateItemSession(ref)) continue;
        if (
          isPrivateMarker(shell.title) ||
          isPrivateMarker(shell.source.latestVisibleMessage?.text ?? "") ||
          shell.deletedAt
        ) {
          makeItemSessionPrivate(ref);
          continue;
        }
        if (!eligible(shell, ref)) continue;
        const stamp = activityKey(shell);
        if (
          entry.status !== "pending" &&
          (processed.get(key) === stamp || (retry.get(key) ?? 0) > Date.now())
        )
          continue;
        if (
          !processed.has(key) &&
          entry.status === "public" &&
          entry.updatedAt !== undefined &&
          entry.updatedAt >= Date.parse(shell.updatedAt) &&
          !sessionActivity(shell)
        ) {
          processed.set(key, stamp);
          continue;
        }
        const active = () =>
          current() && readPublications().get(key) === entry && !isPrivateItemSession(ref);
        try {
          const loaded = await runAtomCommand(
            appAtomRegistry,
            orchestrationEnvironment.threadTranscript,
            { environmentId: ref.environmentId, input: { threadId: ref.threadId } },
            { signal, reportFailure: false, reportDefect: false },
          );
          if (!active()) continue;
          if (loaded._tag !== "Success" || loaded.value.threadId !== ref.threadId)
            throw new Error("Missing transcript");
          const latest = appAtomRegistry.get(atom);
          if (!latest || !eligible(latest, ref) || activityKey(latest) !== stamp) {
            queued = true;
            continue;
          }
          const snapshot = projectPublicTranscript(loaded.value);
          if (snapshot.kind === "private") {
            makeItemSessionPrivate(ref);
            continue;
          }
          if (snapshot.kind === "skip") {
            processed.set(key, stamp);
            setPublication({ ...entry, status: "withheld" });
            continue;
          }
          const updatedAt = DateTime.formatIso(loaded.value.updatedAt);
          const status = sessionActivity(latest)?.state ?? "idle";
          const result = await requestTitlecat<unknown>("/api/sessions/sync-thread", {
            method: "POST",
            body: {
              environmentId: ref.environmentId,
              threadId: ref.threadId,
              title: snapshot.title,
              updatedAt,
              status,
              completed: status === "idle" && latest.latestRun?.status === "completed",
              messages: snapshot.messages,
              omitted: snapshot.omitted,
            },
            signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
          });
          if (!active()) continue;
          const saved = receipt(result);
          processed.set(key, stamp);
          retry.delete(key);
          setPublication({ ref, id: saved.id, updatedAt: Date.parse(updatedAt), status: "public" });
        } catch (error) {
          if (!active()) continue;
          const code = titlecatErrorCode(error);
          if (code === "private_session") {
            makeItemSessionPrivate(ref);
          } else if (
            code === "sensitive_text" ||
            code === "invalid_request" ||
            code === "conflict"
          ) {
            processed.set(key, stamp);
            setPublication({ ...entry, status: "withheld" });
          } else {
            retry.set(key, Date.now() + 60_000);
            setPublication({ ...entry, status: "retry" });
          }
        }
      }
    } finally {
      running = false;
      if (queued) schedule();
    }
  }

  const stop = onRequestPublication(schedule);
  const stopThreads = subscribeAtomChanges(environmentThreadShells.quietThreadShellsAtom, schedule);
  const stopEnvironments = subscribeAtomChanges(liveShellEnvironmentIdsAtom, schedule);
  const wake = () => {
    retryIndex = 0;
    retry.clear();
    schedule();
  };
  const retryTimer = setInterval(schedule, 60_000);
  window.addEventListener("online", wake);
  schedule();
  return () => {
    controller.abort();
    clearTimeout(timer);
    clearInterval(retryTimer);
    stop();
    stopThreads();
    stopEnvironments();
    window.removeEventListener("online", wake);
  };
}

export function usePublicThreads() {
  const signedIn = useTitlecatSignedIn();
  const epoch = useSyncExternalStore(onTitlecatSessionReset, titlecatSessionEpoch);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scope transcript exports to the employee who sent or shared the thread
  useEffect(() => {
    if (signedIn && epoch === titlecatSessionEpoch()) return start();
  }, [signedIn, epoch]);
}
