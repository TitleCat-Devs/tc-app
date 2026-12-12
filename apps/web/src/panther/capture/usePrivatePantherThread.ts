import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { ScopedThreadRef } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useQuietThreadProjection, useQuietThreadShell } from "../../state/entities";
import { liveShellEnvironmentIdsAtom } from "../../state/shell";
import { environmentThreadShells, environmentThreadStateAtom } from "../../state/threads";
import { isPrivateItemSession, useMySessions } from "../links/itemSessionsStore";
import {
  hasCompleteHistory,
  hasShareablePrompt,
  isPrivateMarker,
  isPrivateProjection,
} from "./capturePrivacy";

export function usePrivatePantherThread(threadRef: ScopedThreadRef | null) {
  const sessions = useMySessions();
  const thread = useQuietThreadShell(threadRef);
  const detail = useQuietThreadProjection(threadRef);
  return (
    threadRef !== null &&
    (sessions.get(scopedThreadKey(threadRef))?.private === true ||
      isPrivateMarker(thread?.title ?? "") ||
      (detail !== null &&
        (isPrivateMarker(detail.projection.thread.title) ||
          isPrivateProjection(detail.projection))))
  );
}

/** Recheck at submit time. A handwritten checkpoint may cover a thread with older pages unloaded. */
export function canSharePantherThread(ref: ScopedThreadRef, automatic = false) {
  if (isPrivateItemSession(ref)) return false;
  if (!appAtomRegistry.get(liveShellEnvironmentIdsAtom).has(ref.environmentId)) return false;
  if (appAtomRegistry.get(environmentThreadShells.hiddenThreadKeysAtom).has(threadKey(ref)))
    return false;
  const shell = appAtomRegistry.get(environmentThreadShells.quietThreadShellAtom(ref));
  if (
    !shell ||
    shell.environmentId !== ref.environmentId ||
    shell.id !== ref.threadId ||
    shell.archivedAt !== null ||
    shell.deletedAt !== null ||
    isPrivateMarker(shell.title)
  )
    return false;

  // Never open a transcript just to send a heartbeat. The active chat and running threads
  // already hold their own streams, independently of the shell's status feed.
  const stateAtom = environmentThreadStateAtom(ref.environmentId, ref.threadId);
  if (!appAtomRegistry.getNodes().has(stateAtom)) return false;
  const result = appAtomRegistry.get(stateAtom);
  if (!AsyncResult.isSuccess(result)) return false;
  const { status, data, history } = result.value;
  if (status !== "live" || Option.isNone(data) || data.value.thread.id !== ref.threadId)
    return false;
  if (automatic && !hasCompleteHistory(history)) return false;
  return hasShareablePrompt(data.value, shell.latestUserMessageAt);
}
