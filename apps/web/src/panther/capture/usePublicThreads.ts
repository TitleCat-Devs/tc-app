import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { useEffect, useSyncExternalStore } from "react";

import { appAtomRegistry, subscribeAtomChanges } from "../../rpc/atomRegistry";
import { readEnvironmentScope } from "../../state/session";
import { liveShellEnvironmentIdsAtom } from "../../state/shell";
import { environmentThreadShells } from "../../state/threads";
import { sessionActivity } from "../home/homeLogic";
import type { SessionStatus } from "../links/itemSessionsApi";
import { loadMySessions, readMySessions, sessionRef } from "../links/itemSessionsStore";
import {
  confirmedTeamShare,
  confirmThreadPrivate,
  isPrivateItemSession,
  isPrivateWithdrawalPending,
  makeItemSessionPrivate,
  resumeTeamShares,
} from "./threadVisibility";
import { isTitlecatSignedIn, titlecatErrorCode } from "../titlecat/titlecatAdmin";
import { onTitlecatSessionReset, titlecatSessionEpoch } from "../titlecat/titlecatSession";
import { useTitlecatSignedIn } from "../useTitlecatQuery";
import { linkPublishedThread } from "./linkPublishedThread";
import { loadTeamTranscript } from "./loadTeamTranscript";
import { publish, publishedThreads, refreshLiveThreads, threadVersion } from "./publicThreadApi";
import {
  forgetPublication,
  onRequestPublication,
  readPublications,
  restorePendingPublications,
  restorePublications,
  setPublication,
  type Publication,
} from "./publicThreads";
import { publishVisuals } from "./publishVisuals";
import { projectPublicTranscript } from "./publicTranscript";
import { HEARTBEAT_MS } from "./sessionCapture";
import { startThreadArchives } from "./syncThreadArchives";

function activityKey(shell: EnvironmentThreadShell) {
  const state = sessionActivity(shell)?.state;
  const last = shell.source.latestVisibleMessage;
  // Do not export the entire history for each streamed token or tool call.
  return JSON.stringify([
    shell.latestUserMessageAt,
    shell.latestRun?.runId,
    shell.latestRun?.status,
    shell.latestRun?.completedAt,
    shell.title,
    shell.settledOverride,
    state,
    !state && shell.updatedAt,
    !state && shell.visibleItemCount,
    !state && last?.id,
    !state && last?.updatedAt,
  ]);
}

export function readShell(ref: ScopedThreadRef) {
  if (
    !appAtomRegistry.get(liveShellEnvironmentIdsAtom).has(ref.environmentId) ||
    !readEnvironmentScope(ref.environmentId, AuthOrchestrationOperateScope) ||
    appAtomRegistry.get(environmentThreadShells.hiddenThreadKeysAtom).has(threadKey(ref))
  )
    return;
  const shell = appAtomRegistry.get(environmentThreadShells.quietThreadShellAtom(ref));
  if (shell?.id === ref.threadId && shell.environmentId === ref.environmentId) return shell;
}

function view(
  shell: EnvironmentThreadShell,
  transcript: Awaited<ReturnType<typeof loadTeamTranscript>>,
) {
  const snapshot = projectPublicTranscript(transcript, shell.latestRun?.runId, true);
  if (snapshot.kind === "skip") return;
  // The shell can observe completion before the transcript endpoint has the last reply.
  if (
    shell.latestRun?.status === "completed" &&
    shell.latestRun.assistantMessageId &&
    !shell.source.latestRunBackgroundWake &&
    !snapshot.turn?.answered &&
    snapshot.messages.at(-1)?.role === "user"
  ) {
    return { ...snapshot, incomplete: true as const };
  }
  return snapshot;
}

type Transcript = Awaited<ReturnType<typeof loadTeamTranscript>>;
type Snapshot = NonNullable<ReturnType<typeof view>>;

function deliver(
  { entry, reads, missing }: Awaited<ReturnType<typeof publish>>,
  snapshot: Snapshot,
  transcript: Transcript,
  signal: AbortSignal,
  previous?: Publication,
) {
  const { ref, id } = entry;
  publishVisuals(ref, id, snapshot.resources, missing, signal);
  linkPublishedThread(
    ref,
    id,
    transcript,
    snapshot,
    reads,
    previous?.repair ? undefined : previous?.updatedAt,
    signal,
  );
}

export async function shareTeamThread(
  ref: ScopedThreadRef,
  signal: AbortSignal,
  approve: (version: string | null) => boolean,
) {
  const epoch = titlecatSessionEpoch();
  const current = () => !signal.aborted && epoch === titlecatSessionEpoch() && isTitlecatSignedIn();
  const shell = readShell(ref);
  if (!current() || !shell || shell.deletedAt)
    return "Open the original conversation on its computer and try again.";

  const [version, transcript] = await Promise.all([
    threadVersion(ref, signal),
    loadTeamTranscript(ref, signal),
  ]);
  if (!current() || isPrivateWithdrawalPending(ref)) throw new Error("Visibility changed");
  const latest = readShell(ref);
  if (!latest || latest.deletedAt) throw new Error("Thread unavailable");
  const snapshot = view(latest, transcript);
  if (!snapshot) return "Send a message before sharing this conversation.";
  if (!approve(version.privateVersion))
    return "Privacy changed. Review this conversation before sharing again.";
  const updatedAt = DateTime.formatIso(transcript.updatedAt);
  const saved = await publish(
    latest,
    snapshot,
    updatedAt,
    signal,
    version.version,
    version.privateVersion ?? undefined,
  );
  if (!current()) return;
  confirmedTeamShare(ref, signal);
  if (!current() || isPrivateItemSession(ref)) return;
  setPublication(saved.entry);
  deliver(saved, snapshot, transcript, signal);
}

const RETRY_MS = [2_000, 5_000, 15_000, 60_000, 300_000] as const;
type Retry = { stamp: string; attempts: number; after: number };

function start() {
  const controller = new AbortController();
  const { signal } = controller;
  const epoch = titlecatSessionEpoch();
  const current = () => !signal.aborted && titlecatSessionEpoch() === epoch && isTitlecatSignedIn();
  const updateArchives = startThreadArchives(signal, current);
  const processed = new Map<string, string>();
  const retries = new Map<string, Retry>();
  let running = false;
  let queued = false;
  let indexed = false;
  let retryIndex = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let due = Infinity;
  function schedule(delay = 250) {
    if (!current()) return;
    if (running && delay <= 250) {
      queued = true;
      return;
    }
    const next = Date.now() + delay;
    if (next >= due) return;
    clearTimeout(timer);
    due = next;
    timer = setTimeout(() => {
      timer = undefined;
      due = Infinity;
      void run();
    }, delay);
  }

  let linkedLoaded = false;
  function restoreLinked() {
    if (!current() || !linkedLoaded || !indexed) return;
    // Older builds created item links even when the first transcript upload failed.
    for (const [key, session] of readMySessions()) {
      if (session.private || !session.items.length || readPublications().has(key)) continue;
      setPublication({ ref: sessionRef(session), status: "pending", repair: true });
    }
    schedule();
  }

  async function restore() {
    try {
      const entries = await publishedThreads(signal);
      if (!current()) return;
      restorePublications(entries.filter(({ ref }) => !isPrivateItemSession(ref)));
      indexed = true;
      restoreLinked();
      void heartbeat(true);
    } catch {
      retryIndex = Date.now() + 15_000;
    }
  }

  // A slow transcript, long tool run or failed publication must not silence an active session.
  // Refresh only known team copies. The server checks the owner and snapshot version atomically.
  let reporting = false;
  async function heartbeat(initial = false) {
    if (reporting || !current()) return;
    reporting = true;
    try {
      const active: { id: string; version: number; status: SessionStatus; entry: Publication }[] =
        [];
      for (const entry of readPublications().values()) {
        if (!entry.id || !entry.version || isPrivateItemSession(entry.ref)) continue;
        const shell = readShell(entry.ref);
        if (!shell || shell.deletedAt) continue;
        const status = sessionActivity(shell)?.state ?? "idle";
        // The first export updates changed status itself. A concurrent change would invalidate its version.
        if (initial && status !== entry.activity) continue;
        if (status !== "idle" || (entry.activity && entry.activity !== "idle"))
          active.push({ id: entry.id, version: entry.version, status, entry });
      }
      for (let i = 0; i < active.length && current(); i += 100) {
        const batch = active.slice(i, i + 100);
        const accepted = await refreshLiveThreads(
          batch.map(({ id, version, status }) => ({ id, version, status })),
          signal,
        );
        if (!current()) return;
        for (const { id, entry, status } of batch) {
          const key = scopedThreadKey(entry.ref);
          if (readPublications().get(key) !== entry || isPrivateItemSession(entry.ref)) continue;
          const saved = accepted.find((row) => row.id === id);
          if (!saved) {
            processed.delete(key);
            retries.delete(key);
            schedule();
          } else if (saved.version !== entry.version) {
            setPublication({
              ...entry,
              version: saved.version,
              activity: status,
              ...(entry.archive ? { archive: "upload" } : {}),
            });
            schedule();
          }
        }
      }
    } catch {
      // The next interval, foreground or reconnect will retry independently of transcript work.
    } finally {
      reporting = false;
    }
  }

  function retry(entry: Publication, stamp: string) {
    const key = scopedThreadKey(entry.ref);
    const previous = retries.get(key);
    const attempts = previous?.stamp === stamp ? previous.attempts + 1 : 0;
    const delay = RETRY_MS[Math.min(attempts, RETRY_MS.length - 1)]!;
    retries.set(key, { stamp, attempts, after: Date.now() + delay });
    setPublication({ ...entry, status: "retry" });
  }

  async function sync(entry: Publication, stamp: string) {
    const { ref } = entry;
    const key = scopedThreadKey(ref);
    const active = () =>
      current() && readPublications().get(key) === entry && !isPrivateItemSession(ref);
    try {
      const transcript = await loadTeamTranscript(ref, signal);
      if (!active()) return;
      const shell = readShell(ref);
      if (!shell || shell.deletedAt || activityKey(shell) !== stamp) {
        queued = true;
        return;
      }
      const snapshot = view(shell, transcript);
      if (!snapshot) return retry(entry, stamp);
      const updatedAt = DateTime.formatIso(transcript.updatedAt);
      const result = await publish(shell, snapshot, updatedAt, signal, entry.version);
      const saved = result.entry;
      if (!active()) return;
      if (snapshot.incomplete) retry({ ...saved, repair: true }, stamp);
      else {
        processed.set(key, stamp);
        retries.delete(key);
        setPublication(saved);
      }
      deliver(result, snapshot, transcript, signal, entry);
    } catch (error) {
      if (!active()) return;
      const code = titlecatErrorCode(error);
      if (code === "private_session") {
        confirmThreadPrivate(ref);
        return;
      }
      if (code === "conflict") {
        // Refresh the compare-and-set version. Retry with a fresh transcript, never a saved payload.
        const version = await threadVersion(ref, signal).catch(() => null);
        if (!active()) return;
        if (version?.privateVersion) return confirmThreadPrivate(ref);
        if (version?.version) return retry({ ...entry, version: version.version }, stamp);
      }
      retry(entry, stamp);
    }
  }

  async function run() {
    if (running || !current()) return;
    running = true;
    queued = false;
    try {
      resumeTeamShares(shareTeamThread, (ref) => !!readShell(ref));
      if (!indexed && Date.now() >= retryIndex) await restore();
      // One export at a time. Give new turns priority over historical repairs on upgrade.
      const pending = [...readPublications()].sort(
        ([, a], [, b]) => Number(b.status === "pending") - Number(a.status === "pending"),
      );
      let batch = 0;
      for (const [key, entry] of pending) {
        if (!current()) break;
        const { ref } = entry;
        if (isPrivateItemSession(ref)) {
          forgetPublication(ref);
          continue;
        }
        const shell = readShell(ref);
        if (!shell || readPublications().get(key) !== entry) continue;
        if (shell.deletedAt) {
          makeItemSessionPrivate(ref);
          continue;
        }
        const stamp = activityKey(shell);
        const previous = retries.get(key);
        if (entry.status !== "pending" && previous?.stamp === stamp && previous.after > Date.now())
          continue;
        if (entry.status === "public" && !entry.repair) {
          if (processed.get(key) === stamp) continue;
          if (
            !processed.has(key) &&
            entry.updatedAt !== undefined &&
            entry.updatedAt >= Date.parse(shell.updatedAt) &&
            !sessionActivity(shell) &&
            entry.activity === "idle" &&
            !!entry.settled === (shell.settledOverride === "settled") &&
            entry.completed === (shell.latestRun?.status === "completed")
          ) {
            processed.set(key, stamp);
            continue;
          }
        }
        await sync(entry, stamp);
        if (++batch >= 4) {
          queued = true;
          break;
        }
      }
    } finally {
      running = false;
      if (queued) schedule();
      if (!indexed) schedule(Math.max(1000, retryIndex - Date.now()));
      for (const [key, retry] of retries) {
        const entry = readPublications().get(key);
        if (entry?.status !== "retry") retries.delete(key);
        else if (retry.after > Date.now() || readShell(entry.ref))
          schedule(Math.max(250, retry.after - Date.now()));
      }
    }
  }

  restorePendingPublications();
  void loadMySessions().then(() => {
    linkedLoaded = true;
    restoreLinked();
  });
  const update = () => schedule();
  const stop = onRequestPublication(update);
  const stopThreads = subscribeAtomChanges(environmentThreadShells.quietThreadShellsAtom, update);
  const stopEnvironments = subscribeAtomChanges(liveShellEnvironmentIdsAtom, () => {
    update();
    updateArchives();
  });
  const wake = () => {
    retryIndex = 0;
    retries.clear();
    updateArchives();
    schedule();
    void heartbeat();
  };
  const visible = () => {
    if (document.visibilityState === "visible") wake();
  };
  const retryTimer = setInterval(() => {
    schedule();
    void heartbeat();
  }, HEARTBEAT_MS);
  window.addEventListener("online", wake);
  document.addEventListener("visibilitychange", visible);
  schedule();
  return () => {
    controller.abort();
    clearTimeout(timer);
    clearInterval(retryTimer);
    stop();
    stopThreads();
    stopEnvironments();
    window.removeEventListener("online", wake);
    document.removeEventListener("visibilitychange", visible);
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
