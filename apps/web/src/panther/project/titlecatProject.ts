import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { ScopedProjectRef } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import { readLocalStorageValue, useLocalStorage } from "../../hooks/useLocalStorage";
import { readProject, useProject } from "../../state/entities";

export const TITLECAT_REMOTE_URL = "https://github.com/TitleCat-Devs/titlecat.git";

// This choice belongs to the device. It can name a remote project, so keep its environment id.
const STORAGE_KEY = "panther:titlecat-project";
const StoredProject = Schema.NullOr(ScopedProjectRef);

const readRef = () => readLocalStorageValue(STORAGE_KEY, null, StoredProject);
const usable = (project: EnvironmentProject | null) =>
  project !== null && project.archivedAt == null && !project.isScratch ? project : null;

export function readTitlecatProject() {
  const ref = readRef();
  return { ref, project: ref === null ? null : usable(readProject(ref)) };
}

export function useTitlecatProject() {
  const [ref, storeRef] = useLocalStorage(STORAGE_KEY, null, StoredProject);
  const setProject = (next: ScopedProjectRef | null) => {
    storeRef(next);
    const saved = readRef();
    return saved?.environmentId === next?.environmentId && saved?.projectId === next?.projectId;
  };
  return { ref, project: usable(useProject(ref)), setProject };
}
