import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { EnvironmentId, ProjectId, type ScopedProjectRef } from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

import { readProject, useProject } from "../../state/entities";

// The project Panther sessions start in, chosen once per device: a TitleCat checkout the user
// picked or that Panther cloned. Project ids belong to one machine, so it is never synced.

export const TITLECAT_REMOTE_URL = "https://github.com/TitleCat-Devs/titlecat.git";

const STORAGE_KEY = "panther:titlecat-project";

function readStored(): ScopedProjectRef | null {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
    const { environmentId, projectId } = (parsed ?? {}) as Record<string, unknown>;
    return typeof environmentId === "string" && typeof projectId === "string"
      ? scopeProjectRef(EnvironmentId.make(environmentId), ProjectId.make(projectId))
      : null;
  } catch {
    return null;
  }
}

let stored = readStored();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function setTitlecatProject(ref: ScopedProjectRef | null) {
  stored = ref;
  try {
    if (ref === null) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, JSON.stringify(ref));
  } catch {
    // Storage can be unavailable; the choice still holds until the app restarts.
  }
  for (const listener of listeners) listener();
}

const usable = (project: EnvironmentProject | null) =>
  project !== null && project.archivedAt == null ? project : null;

/** The chosen project, or null when none is chosen or it was removed or archived since. */
export function readTitlecatProject(): EnvironmentProject | null {
  return stored === null ? null : usable(readProject(stored));
}

export function useTitlecatProject(): {
  readonly ref: ScopedProjectRef | null;
  readonly project: EnvironmentProject | null;
} {
  const ref = useSyncExternalStore(subscribe, () => stored);
  return { ref, project: usable(useProject(ref)) };
}
