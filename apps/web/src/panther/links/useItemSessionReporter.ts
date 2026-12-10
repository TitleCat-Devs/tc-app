import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { useEffect, useRef } from "react";

import {
  useAllEnvironmentShellsBootstrapped,
  useHiddenThreadKeys,
  useQuietThreadShells,
} from "../../state/entities";
import { sessionActivity } from "../home/homeLogic";
import { useTitlecatSignedIn } from "../useTitlecatQuery";
import {
  forgetSession,
  loadMySessions,
  reportSessionState,
  sendHeartbeats,
  sessionRef,
  useMySessions,
} from "./itemSessionsStore";

const HEARTBEAT_MS = 60_000;

/**
 * Keeps the server's copy of this employee's linked sessions current: a new title or status as it
 * happens, a heartbeat while one is at work, and removal once its thread is archived or deleted.
 * Mounted once, in the always-present sidebar.
 */
export function useItemSessionReporter() {
  const signedIn = useTitlecatSignedIn();
  const sessions = useMySessions();
  const shells = useQuietThreadShells();
  const hidden = useHiddenThreadKeys();
  const bootstrapped = useAllEnvironmentShellsBootstrapped();
  // Threads seen this run: one that later disappears was deleted, not just not loaded yet.
  const seen = useRef(new Set<string>());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the employee's linked sessions from the admin server on sign-in
  useEffect(() => {
    if (signedIn) void loadMySessions();
  }, [signedIn]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes thread title and status changes to the admin server
  useEffect(() => {
    if (!signedIn || sessions.size === 0) return;
    const byKey = new Map(
      shells.map((shell) => [
        scopedThreadKey(scopeThreadRef(shell.environmentId, shell.id)),
        shell,
      ]),
    );
    for (const [key, session] of sessions) {
      const shell = byKey.get(key);
      if (shell === undefined) {
        const hiddenByFilter = hidden.has(threadKey(sessionRef(session)));
        if (bootstrapped && seen.current.has(key) && !hiddenByFilter) forgetSession(key);
        continue;
      }
      seen.current.add(key);
      if (shell.archivedAt !== null || shell.deletedAt !== null) {
        forgetSession(key);
        continue;
      }
      reportSessionState(key, {
        title: shell.title,
        status: sessionActivity(shell)?.state ?? "idle",
      });
    }
  }, [signedIn, sessions, shells, bootstrapped, hidden]);

  const atWork = signedIn && [...sessions.values()].some((session) => session.status !== "idle");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- heartbeat so teammates don't see a running session go idle
  useEffect(() => {
    if (!atWork) return;
    const timer = setInterval(sendHeartbeats, HEARTBEAT_MS);
    return () => clearInterval(timer);
  }, [atWork]);
}
