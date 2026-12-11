import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";

import { useScratchProject } from "../../hooks/useScratchProject";
import { readTitlecatProject } from "../project/titlecatProject";

/**
 * Where a Panther session starts: the TitleCat project chosen in setup, so the agent has the code
 * and the repository's instructions, else the scratch project. Null when neither is available.
 */
export function useSessionProject() {
  const { scratchEnvironmentId, openScratchProject } = useScratchProject();
  return async (): Promise<EnvironmentProject | null> => {
    const project = readTitlecatProject();
    if (project !== null) return project;
    const environmentId = scratchEnvironmentId(null);
    return environmentId === null ? null : openScratchProject(environmentId);
  };
}
