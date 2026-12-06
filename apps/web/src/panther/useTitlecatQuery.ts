import { useEffect, useEffectEvent, useState, useSyncExternalStore } from "react";

import {
  isTitlecatSignedIn,
  isTitlecatSignInRequired,
  subscribeTitlecatAuth,
} from "./titlecat/titlecatAdmin";

/** The one TitleCat session shared by the sidebar account menu and every Panther page. */
export function useTitlecatSignedIn() {
  return useSyncExternalStore(subscribeTitlecatAuth, isTitlecatSignedIn);
}

export type TitlecatQueryState<A> =
  | { readonly status: "loading" }
  | { readonly status: "signed-out" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "ready"; readonly data: A };

/**
 * Loads TitleCat data for `key`, refetching when the key changes, `reload` is called, or the
 * TitleCat session signs in or out. Every Panther view reads remote data through this so
 * loading, sign-in and errors look the same.
 */
export function useTitlecatQuery<A>(
  key: string,
  load: (signal: AbortSignal) => Promise<A>,
): TitlecatQueryState<A> & { readonly reload: () => void } {
  const [generation, setGeneration] = useState(0);
  const signedIn = useTitlecatSignedIn();
  const requestKey = `${key}#${generation}#${signedIn}`;
  const [loaded, setLoaded] = useState<{
    readonly key: string;
    readonly state: TitlecatQueryState<A>;
  } | null>(null);

  const loadLatest = useEffectEvent((signal: AbortSignal) => load(signal));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches remote TitleCat/Google/Slack data for the current key
  useEffect(() => {
    const controller = new AbortController();
    loadLatest(controller.signal)
      .then((data) => setLoaded({ key: requestKey, state: { status: "ready", data } }))
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setLoaded({
          key: requestKey,
          state: isTitlecatSignInRequired(error)
            ? { status: "signed-out" }
            : { status: "error", message: error instanceof Error ? error.message : String(error) },
        });
      });
    return () => controller.abort();
  }, [requestKey]);

  const state: TitlecatQueryState<A> =
    loaded?.key === requestKey ? loaded.state : { status: "loading" };
  return { ...state, reload: () => setGeneration((value) => value + 1) };
}
