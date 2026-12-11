import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  getAddProjectInitialQuery,
  getCloneDestinationPath,
  getCloneDirectoryPath,
} from "@t3tools/client-runtime/operations/projects";
import {
  findProjectByPath,
  inferProjectTitleFromPath,
} from "@t3tools/client-runtime/state/projects";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { CircleAlertIcon, CircleCheckIcon, FolderGit2Icon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { SettingsRow } from "../../components/settings/settingsLayout";
import { Button } from "../../components/ui/button";
import { Spinner } from "../../components/ui/spinner";
import { isElectron } from "../../env";
import { m } from "../../i18n/messages";
import { newProjectId } from "../../lib/utils";
import { readLocalApi } from "../../localApi";
import { readProjects } from "../../state/entities";
import { useEnvironments, usePrimaryEnvironmentId } from "../../state/environments";
import { useProjectClone } from "../../state/projectClones";
import { projectEnvironment } from "../../state/projects";
import { sourceControlEnvironment } from "../../state/sourceControl";
import { useAtomCommand } from "../../state/use-atom-command";
import { setTitlecatProject, TITLECAT_REMOTE_URL, useTitlecatProject } from "./titlecatProject";

type Failure = Parameters<typeof isAtomCommandInterrupted>[0] &
  Parameters<typeof squashAtomCommandFailure>[0];

const failureText = (failure: Failure) =>
  isAtomCommandInterrupted(failure)
    ? null
    : (thrownErrorMessage(squashAtomCommandFailure(failure), m) ?? "Something went wrong.");

/**
 * The TitleCat checkout Panther sessions start in, so agents can read the code and the
 * repository's instructions. Chosen once: an existing folder, or a clone Panther makes.
 */
export function TitlecatProjectRow({ mode }: { readonly mode: "setup" | "settings" }) {
  const environmentId = usePrimaryEnvironmentId();
  const { environments } = useEnvironments();
  const { ref, project } = useTitlecatProject();
  const clone = useProjectClone(ref);
  const createProject = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  const startClone = useAtomCommand(sourceControlEnvironment.startProjectClone, {
    reportFailure: false,
  });
  const retryClone = useAtomCommand(sourceControlEnvironment.retryProjectClone, {
    reportFailure: false,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = (action: () => Promise<string | null>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    void action()
      .then(setError, () => setError("Something went wrong."))
      .finally(() => setBusy(false));
  };

  const chooseFolder = () =>
    run(async () => {
      if (environmentId === null) return "Panther isn't connected to this machine yet.";
      const path = await readLocalApi()?.dialogs.pickFolder();
      if (!path) return null;
      const existing = findProjectByPath(
        readProjects().filter(
          (candidate) => candidate.environmentId === environmentId && candidate.archivedAt == null,
        ),
        path,
      );
      if (existing) {
        setTitlecatProject(scopeProjectRef(environmentId, existing.id));
        return null;
      }
      const projectId = newProjectId();
      const result = await createProject({
        environmentId,
        input: {
          projectId,
          title: inferProjectTitleFromPath(path),
          workspaceRoot: path,
          createWorkspaceRootIfMissing: false,
          defaultModelSelection: null,
        },
      });
      if (result._tag === "Failure") return failureText(result);
      setTitlecatProject(scopeProjectRef(environmentId, projectId));
      return null;
    });

  const cloneTitlecat = () =>
    run(async () => {
      const serverConfig = environments.find(
        (entry) => entry.environmentId === environmentId,
      )?.serverConfig;
      const settings = serverConfig?.settings;
      const root = serverConfig?.newProjectsRoot;
      if (environmentId === null || !settings || !root) {
        return "This machine can't clone yet. Choose a folder instead.";
      }
      const ghq = settings.ghqCloneLayout === true;
      const result = await startClone({
        environmentId,
        input: {
          projectId: newProjectId(),
          title: "titlecat",
          createdAt: new Date().toISOString(),
          remoteUrl: TITLECAT_REMOTE_URL,
          destinationPath: getCloneDestinationPath(
            ghq ? getAddProjectInitialQuery(settings.addProjectBaseDirectory) : root,
            getCloneDirectoryPath(TITLECAT_REMOTE_URL, ghq),
          ),
        },
      });
      if (result._tag === "Failure") return failureText(result);
      setTitlecatProject(scopeProjectRef(environmentId, result.value.projectId));
      return null;
    });

  const retry = () =>
    run(async () => {
      if (ref === null) return null;
      const result = await retryClone({
        environmentId: ref.environmentId,
        input: { projectId: ref.projectId },
      });
      return result._tag === "Failure" ? failureText(result) : null;
    });

  const cloning = clone?.phase === "running";
  const cloneFailed = clone?.phase === "failed";
  const status =
    error !== null ? (
      <Warn>{error}</Warn>
    ) : project === null ? (
      <span>
        {ref === null
          ? "Not set. Sessions start without a project, so agents can't read TitleCat's code."
          : "The project was removed. Choose it again."}
      </span>
    ) : cloning ? (
      <span className="inline-flex items-center gap-1.5">
        <Spinner />
        Cloning into {project.workspaceRoot}
        {clone.percent === null ? "" : ` (${clone.percent}%)`}
      </span>
    ) : cloneFailed ? (
      <Warn>Clone failed: {clone.error ?? "unknown error"}</Warn>
    ) : (
      <span className="inline-flex min-w-0 items-center gap-1.5">
        <CircleCheckIcon className="size-3.5 shrink-0 text-success" />
        <span className="truncate">{project.workspaceRoot}</span>
      </span>
    );

  return (
    <SettingsRow
      title={
        <span className="inline-flex items-center gap-2">
          <FolderGit2Icon className="size-4 text-muted-foreground" />
          TitleCat project
        </span>
      }
      description="Sessions start in your TitleCat checkout, so agents can read the code and follow its instructions and skills."
      status={status}
      control={
        <div className="flex flex-wrap items-center justify-end gap-2">
          {busy ? <Spinner /> : null}
          {cloneFailed ? (
            <Button size="sm" variant="outline" disabled={busy} onClick={retry}>
              Try again
            </Button>
          ) : null}
          {isElectron ? (
            <Button
              size="sm"
              variant={project === null ? "default" : "outline"}
              disabled={busy}
              onClick={chooseFolder}
            >
              {project === null ? "Choose folder…" : "Change…"}
            </Button>
          ) : null}
          {project === null ? (
            <Button size="sm" variant="outline" disabled={busy} onClick={cloneTitlecat}>
              Clone TitleCat
            </Button>
          ) : mode === "settings" ? (
            <Button
              size="sm"
              variant="ghost-muted"
              disabled={busy}
              onClick={() => setTitlecatProject(null)}
            >
              Remove
            </Button>
          ) : null}
        </div>
      }
    />
  );
}

function Warn({ children }: { readonly children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <CircleAlertIcon className="size-3.5 shrink-0 text-warning" />
      {children}
    </span>
  );
}
