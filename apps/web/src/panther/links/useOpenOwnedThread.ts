import { threadKey } from "@t3tools/client-runtime/state/entities";
import { AuthOrchestrationReadScope, type ScopedThreadRef } from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";

import { toastManager } from "../../components/ui/toast";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useRightPanelStore } from "../../rightPanelStore";
import { readThreadShell } from "../../state/entities";
import { environmentUnreachableAtom } from "../../state/presentation";
import { readEnvironmentScope } from "../../state/session";
import { environmentThreadShells, threadFamilies } from "../../state/threads";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";
import { buildThreadRouteParams, isThreadRoutePathname } from "../../threadRoutes";
import { isChromeSidePanel } from "../chrome-extension/runtime";
import { usePantherNavigate } from "../panel/pantherRouter";
import { revealPantherThread } from "../panel/usePromotePageToPanel";
import { onTitlecatSessionReset, titlecatSessionEpoch } from "../titlecat/titlecatSession";

let opening: AbortController | null = null;

type OriginalTarget = ScopedThreadRef | ((signal: AbortSignal) => Promise<ScopedThreadRef | null>);
type OpenOptions = {
  readonly fallback?: string | (() => void | Promise<void>) | null;
  readonly onOpen?: (() => void) | undefined;
  readonly signal?: AbortSignal;
  readonly replace?: boolean;
};

/** Callers supply original IDs only for sessions the signed-in employee owns. */
export function useOpenOwnedThread() {
  const router = useRouter();
  const navigate = usePantherNavigate();
  const lookup = useAtomQueryRunner(
    (ref: ScopedThreadRef) => threadFamilies.familyAtom(ref.environmentId, ref.threadId),
    { reportFailure: false },
  );

  return (target: OriginalTarget, options: OpenOptions = {}) => {
    const { fallback, onOpen, signal: lifetime, replace } = options;
    if (lifetime?.aborted) return Promise.resolve();
    opening?.abort();
    const request = new AbortController();
    opening = request;
    const epoch = titlecatSessionEpoch();
    const origin = router.state.location;
    const signal = AbortSignal.any([
      request.signal,
      AbortSignal.timeout(5_000),
      ...(lifetime ? [lifetime] : []),
    ]);
    const stillCurrent = () =>
      !request.signal.aborted &&
      !lifetime?.aborted &&
      epoch === titlecatSessionEpoch() &&
      router.state.location === origin;
    async function resolve() {
      const ref = typeof target === "function" ? await target(signal).catch(() => null) : target;
      if (!stillCurrent()) return;
      let release: (() => void) | undefined;
      if (
        ref &&
        !appAtomRegistry.get(environmentUnreachableAtom(ref.environmentId)) &&
        !readThreadShell(ref)
      ) {
        threadFamilies.refresh(appAtomRegistry, ref.environmentId, ref.threadId);
        const reply = await lookup(ref, { signal });
        if (!stillCurrent()) return;
        if (
          reply._tag === "Success" &&
          reply.value.threads.some((thread) => thread.id === ref.threadId)
        ) {
          // Keep the authorized family in the shell so the route can apply its usual tag filter.
          release = threadFamilies.mount(appAtomRegistry, ref.environmentId, ref.threadId);
        }
      }
      const thread = ref && readThreadShell(ref);
      if (
        ref &&
        thread &&
        !thread.deletedAt &&
        readEnvironmentScope(ref.environmentId, AuthOrchestrationReadScope) &&
        !appAtomRegistry.get(environmentThreadShells.hiddenThreadKeysAtom).has(threadKey(ref))
      ) {
        const stop = () => {
          release?.();
          stopWatching?.();
          stopReset?.();
        };
        const stopWatching =
          release &&
          router.subscribe("onResolved", ({ toLocation }) => {
            if (!isThreadRoutePathname(toLocation.pathname, ref)) stop();
          });
        const stopReset = release && onTitlecatSessionReset(stop);
        onOpen?.();
        if (isChromeSidePanel()) useRightPanelStore.getState().close(ref);
        else revealPantherThread(ref);
        await router
          .navigate({
            to: "/$environmentId/$threadId",
            params: buildThreadRouteParams(ref),
            ...(replace ? { replace } : {}),
          })
          .finally(() => {
            if (!isThreadRoutePathname(router.state.location.pathname, ref)) stop();
          });
        return;
      }

      release?.();
      if (fallback) {
        onOpen?.();
        if (typeof fallback === "function") await fallback();
        else await navigate({ to: "/sessions", search: { session: fallback } });
      } else {
        toastManager.add({ type: "info", title: "Original thread unavailable" });
      }
    }
    return resolve().finally(() => {
      if (opening === request) opening = null;
    });
  };
}
