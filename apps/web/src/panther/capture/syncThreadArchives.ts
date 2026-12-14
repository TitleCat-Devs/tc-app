import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type ScopedThreadRef,
} from "@t3tools/contracts";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { readEnvironmentScope } from "../../state/session";
import { liveShellEnvironmentIdsAtom } from "../../state/shell";
import { environmentThreadShells } from "../../state/threads";
import { isPrivateItemSession } from "../links/itemSessionsStore";
import { onPublicationChange, readPublications, type Publication } from "./publicThreads";
import { publishThreadArchive } from "./publishThreadArchive";

type Pending = Publication & { id: string; version: number };
type Progress = { version: number; stamp: string | undefined; after: number; attempts: number };

function accessible(ref: ScopedThreadRef) {
  // Older settled threads need not have a sidebar row. Only a server-confirmed
  // publication can reach this path, and the snapshot checks the original again.
  return (
    !isPrivateItemSession(ref) &&
    appAtomRegistry.get(liveShellEnvironmentIdsAtom).has(ref.environmentId) &&
    readEnvironmentScope(ref.environmentId, AuthOrchestrationReadScope) &&
    readEnvironmentScope(ref.environmentId, AuthOrchestrationOperateScope) &&
    !appAtomRegistry.get(environmentThreadShells.hiddenThreadKeysAtom).has(threadKey(ref)) &&
    !appAtomRegistry.get(environmentThreadShells.quietThreadShellAtom(ref))?.deletedAt
  );
}

// Archiving is independent of text indexing, presence and live reads. New publications
// take priority over the first upgrade's backfill, with one bounded upload in flight.
export function startThreadArchives(lifetime: AbortSignal, current: () => boolean) {
  const progress = new Map<string, Progress>();
  let active: { entry: Pending; abort: AbortController } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let deadline = Infinity;

  function schedule(delay: number) {
    if (!current() || active || deadline <= Date.now() + delay) return;
    if (timer !== undefined) clearTimeout(timer);
    deadline = Date.now() + delay;
    timer = setTimeout(() => {
      timer = undefined;
      deadline = Infinity;
      void run();
    }, delay);
  }

  function eligible(entry: Publication): entry is Pending {
    return Boolean(
      entry.id &&
      entry.version &&
      entry.status !== "pending" &&
      (entry.archive === "backfill" || entry.archive === "upload"),
    );
  }
  function unchanged({ ref, id, version, archiveStamp }: Pending) {
    const next = readPublications().get(scopedThreadKey(ref));
    return (
      current() &&
      next?.id === id &&
      next.version === version &&
      next.archiveStamp === archiveStamp &&
      eligible(next) &&
      accessible(ref)
    );
  }

  async function run() {
    if (active || !current()) return;
    let next: Pending | undefined;
    let later = Infinity;
    const now = Date.now();
    for (const entry of readPublications().values()) {
      if (!eligible(entry)) continue;
      const previous = progress.get(entry.id);
      if (
        previous?.version === entry.version &&
        previous.stamp === entry.archiveStamp &&
        previous.after > now
      ) {
        later = Math.min(later, previous.after);
        continue;
      }
      if (!accessible(entry.ref)) continue;
      if (!next) next = entry;
      if (
        entry.archive === "upload" ||
        (previous?.version !== undefined && previous.version !== entry.version)
      ) {
        next = entry;
        break;
      }
    }
    if (!next) {
      if (Number.isFinite(later)) schedule(later - now);
      return;
    }
    const entry = next;
    const { id, version, archiveStamp: stamp } = entry;
    const abort = new AbortController();
    const signal = AbortSignal.any([lifetime, abort.signal]);
    active = { entry, abort };
    const check = () => {
      signal.throwIfAborted();
      if (!unchanged(entry)) throw new Error("Thread visibility or version changed");
    };
    try {
      check();
      const complete = await publishThreadArchive(entry.ref, { id, version }, signal, check);
      check();
      if (!complete) throw new Error("Some thread assets are still missing");
      progress.set(id, {
        version,
        stamp,
        attempts: 0,
        after: entry.activity === "working" ? Date.now() + 60_000 : Infinity,
      });
    } catch {
      if (unchanged(entry)) {
        const previous = progress.get(id);
        const attempts =
          previous?.version === version && previous.stamp === stamp ? previous.attempts + 1 : 1;
        // A missing historical source should not retry forever. A reconnect, a new
        // revision, or the next app start gives it another bounded pass.
        const delay = [3000, 15_000, 60_000, 300_000][attempts - 1] ?? Infinity;
        progress.set(id, { version, stamp, after: Date.now() + delay, attempts });
      }
    } finally {
      active = undefined;
      schedule(entry.archive === "backfill" ? 500 : 100);
    }
  }

  function wake() {
    if (active && !unchanged(active.entry)) active.abort.abort();
    schedule(150);
  }
  const stop = onPublicationChange(wake);
  wake();
  lifetime.addEventListener(
    "abort",
    () => {
      stop();
      clearTimeout(timer);
    },
    { once: true },
  );
  return () => {
    for (const [id, value] of progress) if (value.attempts) progress.delete(id);
    wake();
  };
}
