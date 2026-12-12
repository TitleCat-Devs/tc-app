import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  EnvironmentId,
  ThreadId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { pantherTurnDigest } from "@t3tools/shared/panther/turnDigest";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";
import { useEffect, useSyncExternalStore } from "react";

import { appAtomRegistry, subscribeAtomChanges } from "../../rpc/atomRegistry";
import { orchestrationEnvironment } from "../../state/orchestration";
import { readEnvironmentScope } from "../../state/session";
import { liveShellEnvironmentIdsAtom } from "../../state/shell";
import { environmentThreadShells } from "../../state/threads";
import { sessionActivity } from "../home/homeLogic";
import {
  confirmedTeamShare,
  isPrivateItemSession,
  isPrivateWithdrawalPending,
  linkItemsToSession,
  makeItemSessionPrivate,
} from "../links/itemSessionsStore";
import { activityItem, type ItemRef } from "../links/itemRef";
import { readWorkObject, WORK_OBJECT_KIND, workObjectRef } from "../objects/workObject";
import { isTitlecatSignedIn, requestTitlecat, titlecatErrorCode } from "../titlecat/titlecatAdmin";
import { onTitlecatSessionReset, titlecatSessionEpoch } from "../titlecat/titlecatSession";
import { useTitlecatSignedIn } from "../useTitlecatQuery";
import { isPrivateMarker } from "./capturePrivacy";
import {
  onRequestPublication,
  readPublications,
  restorePublications,
  setPublication,
} from "./publicThreads";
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
const receipt = Schema.decodeUnknownSync(
  Schema.Struct({ ok: Schema.Literal(true), id, readItemKey: Schema.optionalKey(Schema.String) }),
);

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
    readEnvironmentScope(ref.environmentId, AuthOrchestrationOperateScope)
  );
}

async function publish(
  shell: EnvironmentThreadShell,
  snapshot: Extract<ReturnType<typeof projectPublicTranscript>, { kind: "public" }>,
  updatedAt: string,
  signal: AbortSignal,
  approvedPrivateVersion?: string,
) {
  const status = sessionActivity(shell)?.state ?? "idle";
  const completed = status === "idle" && shell.latestRun?.status === "completed";
  const turnDigest =
    completed &&
    shell.latestRun &&
    snapshot.turn?.answered &&
    snapshot.turn.usedIntegration &&
    !shell.source.latestRunBackgroundWake
      ? await pantherTurnDigest(
          scopeThreadRef(shell.environmentId, shell.id),
          shell.latestRun.runId,
        )
      : undefined;
  return receipt(
    await requestTitlecat<unknown>("/api/sessions/sync-thread", {
      method: "POST",
      body: {
        environmentId: shell.environmentId,
        threadId: shell.id,
        title: snapshot.title,
        updatedAt,
        status,
        completed,
        ...(turnDigest ? { turnDigest } : {}),
        messages: snapshot.messages,
        omitted: snapshot.omitted,
        ...(approvedPrivateVersion ? { approvedPrivateVersion } : {}),
      },
      signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
    }),
  );
}

const decodeVersion = Schema.decodeUnknownSync(
  Schema.Struct({
    privateVersion: Schema.NullOr(Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/))),
  }),
);

type Review =
  | { message: string; share?: never }
  | { message?: never; share: () => Promise<void>; count: number; omitted: number };
export async function reviewTeamShare(ref: ScopedThreadRef, signal: AbortSignal): Promise<Review> {
  const epoch = titlecatSessionEpoch();
  const atom = environmentThreadShells.quietThreadShellAtom(ref);
  const shell = appAtomRegistry.get(atom);
  if (!shell || !eligible(shell, ref) || isPrivateWithdrawalPending(ref))
    return { message: "Open the original conversation on its computer and try again." } as const;
  const stamp = activityKey(shell);
  const hidden = isPrivateItemSession(ref);
  const current = () => {
    const now = appAtomRegistry.get(atom);
    return (
      !signal.aborted &&
      epoch === titlecatSessionEpoch() &&
      isTitlecatSignedIn() &&
      !!now &&
      eligible(now, ref) &&
      activityKey(now) === stamp &&
      isPrivateItemSession(ref) === hidden &&
      !isPrivateWithdrawalPending(ref)
    );
  };
  const version = hidden
    ? decodeVersion(
        await requestTitlecat<unknown>("/api/sessions/thread-index", {
          method: "POST",
          body: { environmentId: ref.environmentId, threadId: ref.threadId },
          signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
          read: true,
        }),
      ).privateVersion
    : null;
  if (!current()) throw new Error();
  const loaded = await runAtomCommand(
    appAtomRegistry,
    orchestrationEnvironment.threadTranscript,
    { environmentId: ref.environmentId, input: { threadId: ref.threadId } },
    { signal, reportFailure: false, reportDefect: false },
  );
  if (!current() || loaded._tag !== "Success" || loaded.value.threadId !== ref.threadId)
    throw new Error();
  const snapshot = projectPublicTranscript(loaded.value);
  if (snapshot.kind === "private")
    return {
      message:
        "This conversation contains [private] or a private handover. Start a new thread to share with the team.",
    } as const;
  if (snapshot.kind !== "public")
    return {
      message:
        "This conversation contains protected content or incomplete history. You can share a separate handover instead.",
    } as const;
  const links = new Map<string, ItemRef>();
  for (const { item } of loaded.value.items) {
    if (item.type !== "user_message") continue;
    for (const record of item.context?.records ?? []) {
      if (record.kind !== WORK_OBJECT_KIND || !("payload" in record)) continue;
      const object = Option.getOrUndefined(readWorkObject(record.payload));
      const link = object && workObjectRef(object);
      const activity = link && activityItem(link);
      if (activity && links.size < 50) links.set(activity.id, activity);
    }
  }
  const updatedAt = DateTime.formatIso(loaded.value.updatedAt);
  return {
    count: snapshot.messages.length,
    omitted: snapshot.omitted,
    async share() {
      if (!current()) throw new Error();
      const saved = await publish(shell, snapshot, updatedAt, signal, version ?? undefined);
      if (epoch !== titlecatSessionEpoch()) return;
      if (hidden) await confirmedTeamShare(ref);
      if (epoch !== titlecatSessionEpoch() || isPrivateItemSession(ref)) return;
      setPublication({ ref, id: saved.id, updatedAt: Date.parse(updatedAt), status: "public" });
      if (links.size)
        linkItemsToSession(ref, [...links.values()], { title: "Linked thread", status: "idle" });
    },
  } as const;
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
      restorePublications(
        index(result).threads.flatMap((row) => {
          const ref = scopeThreadRef(row.environmentId, row.threadId);
          return isPrivateItemSession(ref)
            ? []
            : [
                {
                  ref,
                  id: row.id,
                  status: "public" as const,
                  updatedAt: Date.parse(row.updatedAt),
                },
              ];
        }),
      );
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
          const snapshot = projectPublicTranscript(loaded.value, latest.latestRun?.runId);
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
          const saved = await publish(latest, snapshot, updatedAt, signal);
          if (!active()) continue;
          processed.set(key, stamp);
          retry.delete(key);
          setPublication({ ref, id: saved.id, updatedAt: Date.parse(updatedAt), status: "public" });
          const prompts =
            snapshot.turn?.prompts
              .filter(
                ({ timestamp }) => !entry.updatedAt || Date.parse(timestamp) > entry.updatedAt,
              )
              .map(({ text }) => text) ?? [];
          const readKey =
            snapshot.turn?.answered && snapshot.turn.usedIntegration
              ? saved.readItemKey
              : undefined;
          if (
            readKey ||
            prompts.some((text) => /TIT-\d|\/(?:mail|crm|slack|me|archives)[/?]/i.test(text))
          ) {
            const valid = () => {
              const published = readPublications().get(key);
              return (
                current() &&
                published?.id === saved.id &&
                published.status === "public" &&
                !isPrivateItemSession(ref)
              );
            };
            void import("../links/publishedItems")
              .then(async ({ publishedItems }) => {
                if (!valid()) return;
                const items = await publishedItems(
                  prompts,
                  readKey,
                  AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
                );
                if (items.length && valid())
                  linkItemsToSession(ref, items, {
                    title: "Linked thread",
                    status: "idle",
                    automatic: true,
                  });
              })
              .catch(() => undefined);
          }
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
