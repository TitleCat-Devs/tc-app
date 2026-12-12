import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";

import { stackedThreadToast, toastManager } from "../../components/ui/toast";
import { useScratchProject } from "../../hooks/useScratchProject";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import {
  readEnvironment,
  readPrimaryEnvironmentId,
  useEnvironment,
  usePrimaryEnvironmentId,
} from "../../state/environments";
import { environmentProjectClonesAtom, useProjectClone } from "../../state/projectClones";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { expectsPrimaryEnvironment } from "../../state/shell";
import { readTitlecatProject, useTitlecatProject } from "../project/titlecatProject";

function unavailable(description: string) {
  toastManager.add(
    stackedThreadToast({ type: "error", title: "Couldn't start a session", description }),
  );
  return null;
}

/** Never send workspace items to a last-used repository or fail over to another computer. */
export async function resolveSessionProject({
  scratchEnvironmentId,
  scratchWorkspaceRootFor,
  openScratchProject,
}: ReturnType<typeof useScratchProject>): Promise<EnvironmentProject | null> {
  const { ref, project } = readTitlecatProject();
  if (ref !== null) {
    if (
      project === null ||
      readEnvironment(ref.environmentId)?.connection.phase !== "connected" ||
      !readEnvironmentScope(ref.environmentId, AuthOrchestrationOperateScope)
    ) {
      return unavailable(
        "Reconnect your project or switch to the default folder in Settings → Accounts.",
      );
    }
    const clone = appAtomRegistry
      .get(environmentProjectClonesAtom(ref.environmentId))
      .find((entry) => entry.projectId === ref.projectId);
    if (clone && clone.phase !== "done") {
      return unavailable(
        clone.phase === "running"
          ? "Your checkout is still cloning. Try again when it finishes."
          : "Your checkout isn't ready. Retry the clone or change folders in Settings → Accounts.",
      );
    }
    return project;
  }
  const environmentId = expectsPrimaryEnvironment()
    ? readPrimaryEnvironmentId()
    : scratchEnvironmentId(null);
  if (environmentId === null) {
    return unavailable("Connect a computer or choose a project in Settings → Accounts.");
  }
  const root = scratchWorkspaceRootFor(environmentId);
  if (root === null) {
    return unavailable(
      readEnvironment(environmentId)?.connection.phase === "connected"
        ? "A default folder isn’t available on this computer. Choose a project in Settings → Accounts."
        : "Reconnect this computer or choose a project in Settings → Accounts.",
    );
  }
  if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) {
    return unavailable("This connection doesn’t allow starting threads. Check your access.");
  }
  const opened = await openScratchProject(environmentId);
  if (opened === null) return null;
  if (opened.environmentId !== environmentId || !isScratchProject(opened, root)) {
    return unavailable("The default folder changed. Check Settings → Accounts and try again.");
  }
  return opened;
}

export function useSessionProject() {
  const scratch = useScratchProject();
  const { ref, project } = useTitlecatProject();
  const primaryId = usePrimaryEnvironmentId();
  const environmentId =
    ref?.environmentId ??
    (expectsPrimaryEnvironment() ? primaryId : scratch.scratchEnvironmentId(null));
  const environment = useEnvironment(environmentId);
  const writable = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const clone = useProjectClone(ref);
  const available =
    writable && environment?.connection.phase === "connected" && (!clone || clone.phase === "done");
  const destination = ref
    ? project?.title
    : scratch.scratchWorkspaceRootFor(environmentId)
      ? "General"
      : null;
  return {
    ref,
    destination: available ? destination : null,
    getProject: () => resolveSessionProject(scratch),
  };
}
