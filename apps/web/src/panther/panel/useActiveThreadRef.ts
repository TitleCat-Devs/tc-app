import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";

import { useComposerDraftStore } from "../../composerDraftStore";
import { useThreadRouteTarget } from "../../hooks/useThreadRouteTarget";

/**
 * Returns the `ScopedThreadRef` of the thread currently open on the left side (server thread or
 * draft thread), or `null` when the main view is not a thread.
 */
export function useActiveThreadRef(): ScopedThreadRef | null {
  const target = useThreadRouteTarget();
  const draftSession = useComposerDraftStore((store) =>
    target?.kind === "draft" ? store.getDraftSession(target.draftId) : null,
  );
  if (target === null) return null;
  if (target.kind === "server") return target.threadRef;
  return draftSession ? scopeThreadRef(draftSession.environmentId, draftSession.threadId) : null;
}
