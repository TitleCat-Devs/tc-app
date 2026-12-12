import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useEffect, useSyncExternalStore } from "react";

import { appAtomRegistry, subscribeAtomChanges } from "../../rpc/atomRegistry";
import { liveShellEnvironmentIdsAtom } from "../../state/shell";
import { environmentThreadShells } from "../../state/threads";
import { isPrivateMarker } from "../capture/capturePrivacy";
import { sessionActivity } from "../home/homeLogic";
import { onTitlecatSessionReset, titlecatSessionEpoch } from "../titlecat/titlecatSession";
import { useTitlecatSignedIn } from "../useTitlecatQuery";
import type { SessionStatus } from "./itemSessionsApi";
import {
  loadMySessions,
  makeItemSessionPrivate,
  reportLiveSessions,
  retryPrivateMarkers,
  sendHeartbeats,
} from "./itemSessionsStore";

const HEARTBEAT_MS = 60_000;

function reportShells() {
  const live = appAtomRegistry.get(liveShellEnvironmentIdsAtom);
  const shells = appAtomRegistry.get(environmentThreadShells.quietThreadShellsAtom);
  const visible = new Map<string, SessionStatus>();
  const deleted = new Set<string>();
  for (const shell of shells) {
    if (!live.has(shell.environmentId)) continue;
    const ref = scopeThreadRef(shell.environmentId, shell.id);
    const key = scopedThreadKey(ref);
    const latest = shell.source.latestVisibleMessage;
    if (isPrivateMarker(shell.title) || (latest?.role === "user" && isPrivateMarker(latest.text))) {
      makeItemSessionPrivate(ref);
    } else if (shell.deletedAt !== null) {
      deleted.add(key);
    } else {
      visible.set(
        key,
        shell.archivedAt !== null ? "idle" : (sessionActivity(shell)?.state ?? "idle"),
      );
    }
  }
  reportLiveSessions(visible, deleted);
}

export function useItemSessionReporter() {
  const signedIn = useTitlecatSignedIn();
  const epoch = useSyncExternalStore(onTitlecatSessionReset, titlecatSessionEpoch);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- sync links and unsent privacy markers with the current employee's account
  useEffect(() => {
    if (!signedIn || epoch !== titlecatSessionEpoch()) return;
    retryPrivateMarkers();
    let stopped = false;
    const update = () => {
      if (!stopped && epoch === titlecatSessionEpoch()) reportShells();
    };
    const stopThreads = subscribeAtomChanges(environmentThreadShells.quietThreadShellsAtom, update);
    const stopEnvironments = subscribeAtomChanges(liveShellEnvironmentIdsAtom, update);
    // Load confirmed markers before walking history, so opening Panther doesn't
    // repost every private thread. New shell events still take effect immediately.
    void loadMySessions().then(update);
    const timer = setInterval(() => {
      if (epoch !== titlecatSessionEpoch()) return;
      // Recheck the live registry when waking from sleep, even before React has rendered.
      reportShells();
      sendHeartbeats();
    }, HEARTBEAT_MS);
    window.addEventListener("online", retryPrivateMarkers);
    return () => {
      stopped = true;
      clearInterval(timer);
      stopThreads();
      stopEnvironments();
      window.removeEventListener("online", retryPrivateMarkers);
      reportLiveSessions(new Map());
    };
  }, [signedIn, epoch]);
}
