import { useEffect, useSyncExternalStore } from "react";

import { fetchUserGroups, type SlackUserGroup } from "./slackApi";

// The workspace's user groups, for @-mentions. Loaded once per session the first time a composer
// mounts; without the usergroups:read scope the list stays empty and people still resolve.

let groups: ReadonlyArray<SlackUserGroup> = [];
let started = false;
const listeners = new Set<() => void>();

function load() {
  if (started) return;
  started = true;
  fetchUserGroups().then(
    (loaded) => {
      groups = loaded;
      for (const listener of listeners) listener();
    },
    () => undefined,
  );
}

export function useSlackUserGroups(): ReadonlyArray<SlackUserGroup> {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts the one-time user group download; no React state is set
  useEffect(load, []);
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => groups,
  );
}
