import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef, scopedProjectKey } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  getAddProjectInitialQuery,
  getCloneDestinationPath,
  getCloneDirectoryPath,
} from "@t3tools/client-runtime/operations/projects";
import {
  findProjectByPath,
  inferProjectTitleFromPath,
  isScratchProject,
} from "@t3tools/client-runtime/state/projects";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope, type ScopedProjectRef } from "@t3tools/contracts";
import { TITLECAT_REMOTE_URL, TITLECAT_SSH_REMOTE_URL } from "@t3tools/shared/forkBrand";
import { Atom } from "effect/reactivity";
import {
  ChevronDownIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  FolderGit2Icon,
  FolderOpenIcon,
  GitForkIcon,
} from "lucide-react";
import { Fragment, type ReactNode, useState } from "react";

import { openCommandPalette } from "../../commandPaletteBus";
import { SettingsRow } from "../../components/settings/settingsLayout";
import { Button } from "../../components/ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSearchInput,
  MenuTrigger,
} from "../../components/ui/menu";
import { Spinner } from "../../components/ui/spinner";
import { isElectron } from "../../env";
import { m } from "../../i18n/messages";
import { newProjectId } from "../../lib/utils";
import { readLocalApi } from "../../localApi";
import { readProjects, useProjects } from "../../state/entities";
import { useEnvironments, usePrimaryEnvironmentId } from "../../state/environments";
import { useProjectClone } from "../../state/projectClones";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentsWithScope } from "../../state/session";
import { expectsPrimaryEnvironment } from "../../state/shell";
import { sourceControlEnvironment } from "../../state/sourceControl";
import { useAtomCommand } from "../../state/use-atom-command";
import { resolveProjectPickerTarget } from "../../wslPaths";
import { CloneAccessNotice, useTitlecatCloneAccess } from "./TitlecatCloneAccess";
import { useTitlecatProject } from "./titlecatProject";

type Failure = Parameters<typeof isAtomCommandInterrupted>[0] &
  Parameters<typeof squashAtomCommandFailure>[0];

const failureText = (failure: Failure) =>
  isAtomCommandInterrupted(failure)
    ? null
    : (thrownErrorMessage(squashAtomCommandFailure(failure), m) ?? "Something went wrong.");

const NO_PERMISSION = Atom.make(false);

/** Selecting a checkout changes where future sessions run. Clearing it never touches the files. */
export function TitlecatProjectRow({ mode }: { readonly mode: "settings" | "setup" }) {
  const environmentId = usePrimaryEnvironmentId();
  const { environments } = useEnvironments();
  const writable = useEnvironmentsWithScope(environments, AuthOrchestrationOperateScope);
  const connected = environments.filter(
    (entry) => entry.connection.phase === "connected" && writable.has(entry.environmentId),
  );
  const primary = connected.find((entry) => entry.environmentId === environmentId);
  const { ref, project, setProject } = useTitlecatProject();
  const selectedHost = connected.find((entry) => entry.environmentId === ref?.environmentId);
  const clone = useProjectClone(ref);
  const canClone = useAtomValue(
    environmentId === null
      ? NO_PERMISSION
      : sourceControlEnvironment.startProjectClone.permissionAtom(environmentId),
  );
  const canRetry = useAtomValue(
    ref === null
      ? NO_PERMISSION
      : sourceControlEnvironment.retryProjectClone.permissionAtom(ref.environmentId),
  );
  const projects = useProjects();
  const existing = connected.flatMap((host) =>
    projects
      .filter(
        (candidate) =>
          candidate.environmentId === host.environmentId &&
          candidate.archivedAt == null &&
          !isScratchProject(candidate, host.serverConfig?.scratchWorkspaceRoot),
      )
      .map((candidate) => ({
        ref: scopeProjectRef(host.environmentId, candidate.id),
        path: candidate.workspaceRoot,
        title: candidate.title,
        host: host.label,
      })),
  );
  const createProject = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  const startClone = useAtomCommand(sourceControlEnvironment.startProjectClone, {
    reportFailure: false,
  });
  const retryClone = useAtomCommand(sourceControlEnvironment.retryProjectClone, {
    reportFailure: false,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const access = useTitlecatCloneAccess();
  const [retrying, setRetrying] = useState(false);

  const save = (next: ScopedProjectRef | null) => {
    access.clear();
    return setProject(next) ? null : "Couldn't save the choice on this device. Check your storage.";
  };

  const run = (action: () => Promise<string | null>) => {
    if (busy) return;
    setBusy(true);
    access.clear();
    setError(null);
    void action()
      .then(setError, () => setError("Couldn't open the project. Try again."))
      .finally(() => setBusy(false));
  };

  const findRegistered = (path: string) =>
    findProjectByPath(
      readProjects().filter(
        (candidate) => candidate.environmentId === environmentId && candidate.archivedAt == null,
      ),
      path,
    );

  const chooseFolder = () =>
    run(async () => {
      if (environmentId === null || !primary) return "Connect this computer first.";
      const targetEnvironmentId = resolveProjectPickerTarget({
        browseEnvironmentId: environmentId,
        primaryEnvironmentId: environmentId,
        desktopInstanceId: null,
        wslConfiguration:
          primary.serverConfig?.environment.platform.os === "linux"
            ? ((await window.desktopBridge?.getWslState().catch(() => null)) ?? null)
            : null,
      });
      const path = await readLocalApi()?.dialogs.pickFolder(
        targetEnvironmentId ? { targetEnvironmentId } : undefined,
      );
      if (!path) return null;
      const registered = findRegistered(path);
      if (registered) {
        return save(
          isScratchProject(registered, primary.serverConfig?.scratchWorkspaceRoot)
            ? null
            : scopeProjectRef(environmentId, registered.id),
        );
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
      return result._tag === "Failure"
        ? failureText(result)
        : save(scopeProjectRef(environmentId, projectId));
    });

  const startTitlecat = (signIn: boolean) =>
    run(async () => {
      const settings = primary?.serverConfig?.settings;
      const root = primary?.serverConfig?.newProjectsRoot;
      if (environmentId === null || !settings || !root || !canClone) {
        return "This computer can't clone yet. Choose an existing project instead.";
      }
      const ghq = settings.ghqCloneLayout === true;
      const destinationPath = getCloneDestinationPath(
        ghq ? getAddProjectInitialQuery(settings.addProjectBaseDirectory) : root,
        getCloneDirectoryPath(TITLECAT_REMOTE_URL, ghq),
      );
      if (findRegistered(destinationPath)) {
        return "A project already uses this folder. Select it from the list of existing projects.";
      }
      setRetrying(false);
      const remoteUrl = await access.check(environmentId, signIn);
      if (!remoteUrl) return null;
      const result = await startClone({
        environmentId,
        input: {
          projectId: newProjectId(),
          title: "titlecat",
          createdAt: new Date().toISOString(),
          remoteUrl,
          destinationPath,
        },
      });
      return result._tag === "Failure"
        ? failureText(result)
        : save(scopeProjectRef(environmentId, result.value.projectId));
    });

  const retryTitlecat = (signIn: boolean) =>
    run(async () => {
      if (ref === null || !canRetry) return null;
      if (
        clone?.remoteUrl === TITLECAT_REMOTE_URL ||
        clone?.remoteUrl === TITLECAT_SSH_REMOTE_URL
      ) {
        setRetrying(true);
        if (!(await access.check(ref.environmentId, signIn))) return null;
      }
      const result = await retryClone({
        environmentId: ref.environmentId,
        input: { projectId: ref.projectId },
      });
      return result._tag === "Failure" ? failureText(result) : null;
    });

  const cloneTitlecat = () => startTitlecat(false);
  const retry = () => retryTitlecat(false);
  const offerFolder = isElectron && primary !== undefined;
  const offerClone = canClone && Boolean(primary?.serverConfig?.newProjectsRoot);
  const projectRequired = expectsPrimaryEnvironment()
    ? Boolean(primary?.serverConfig && !primary.serverConfig.scratchWorkspaceRoot)
    : connected.length > 0 &&
      connected.every((host) => host.serverConfig !== null) &&
      connected.filter((host) => host.serverConfig?.scratchWorkspaceRoot).length !== 1;
  const hasChoices = offerFolder || offerClone || existing.length > 0;
  const promote = mode === "setup" && ref === null;
  const offerAdd =
    !offerFolder && existing.length === 0 && (projectRequired || (promote && connected.length > 0));
  const cloneFailed = clone?.phase === "failed" || clone?.phase === "cancelled";
  const status =
    access.status !== null ? (
      <CloneAccessNotice
        status={access.status}
        onSignIn={() => (retrying ? retryTitlecat(true) : startTitlecat(true))}
        onCancel={access.cancel}
      />
    ) : error !== null ? (
      <Warn>{error}</Warn>
    ) : clone?.phase === "running" ? (
      <span className="inline-flex items-center gap-1.5">
        <Spinner />
        Cloning TitleCat{clone.percent === null ? "…" : ` (${clone.percent}%)`}
      </span>
    ) : cloneFailed ? (
      <Warn>{clone.error ?? "The clone didn't finish."}</Warn>
    ) : ref === null ? (
      projectRequired ? (
        <Warn>Choose a project to start agent threads. A default folder isn’t available.</Warn>
      ) : hasChoices || offerAdd ? null : (
        <span>Connect a computer with project access to choose a folder.</span>
      )
    ) : project === null || selectedHost === undefined ? (
      <Warn>Project unavailable. Reconnect or choose a different folder.</Warn>
    ) : (
      <span className="inline-flex max-w-full items-center gap-1.5">
        <CircleCheckIcon className="size-3.5 shrink-0 text-success" />
        <span className="wrap-anywhere">
          {selectedHost.label} · {project.workspaceRoot}
        </span>
      </span>
    );

  return (
    <SettingsRow
      id="code-checkout"
      title={
        <span className="inline-flex items-center gap-2">
          <FolderGit2Icon className="size-4 text-muted-foreground" />
          {promote
            ? "TitleCat project"
            : ref === null && !projectRequired
              ? "Working with code?"
              : "Project for new sessions"}
        </span>
      }
      description={
        ref === null
          ? projectRequired
            ? undefined
            : promote
              ? "Recommended for code. Choose a checkout or keep General for everyday work."
              : "Threads start in General with their own folder. Choose a project if your agent needs its files and instructions."
          : "New sessions start in this folder. Changing the selection leaves your files in place."
      }
      status={status}
      control={
        <div className="flex flex-wrap items-center justify-end gap-2">
          {busy ? <Spinner /> : null}
          {cloneFailed && canRetry ? (
            <Button size="sm" variant="outline" disabled={busy} onClick={retry}>
              Retry clone
            </Button>
          ) : null}
          {promote && offerFolder ? (
            <Button size="sm" variant="outline" disabled={busy} onClick={chooseFolder}>
              <FolderOpenIcon /> Choose folder
            </Button>
          ) : null}
          {promote && offerClone ? (
            <Button size="sm" variant="outline" disabled={busy} onClick={cloneTitlecat}>
              <GitForkIcon /> Clone TitleCat
            </Button>
          ) : null}
          {(promote ? existing.length > 0 : hasChoices) ? (
            <MenuPrimitive.FilterProvider filter={null}>
              <Menu>
                <MenuTrigger render={<Button size="sm" variant="outline" disabled={busy} />}>
                  {ref === null ? "Choose a project" : "Change"}
                  <ChevronDownIcon />
                </MenuTrigger>
                <MenuPopup align="end">
                  <ProjectChoices projects={existing} onChoose={(next) => setError(save(next))}>
                    {!promote && offerFolder ? (
                      <MenuItem onClick={chooseFolder}>
                        <FolderOpenIcon />
                        Choose folder…
                      </MenuItem>
                    ) : null}
                    {!promote && offerClone ? (
                      <MenuItem onClick={cloneTitlecat}>
                        <GitForkIcon />
                        Clone TitleCat
                      </MenuItem>
                    ) : null}
                  </ProjectChoices>
                </MenuPopup>
              </Menu>
            </MenuPrimitive.FilterProvider>
          ) : null}
          {offerAdd ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => openCommandPalette({ open: "add-project" })}
            >
              Add a project
            </Button>
          ) : null}
          {ref !== null ? (
            <Button
              size="sm"
              variant="ghost-muted"
              disabled={busy}
              onClick={() => setError(save(null))}
            >
              {projectRequired ? "Clear choice" : "Use default folder"}
            </Button>
          ) : null}
        </div>
      }
    />
  );
}

function ProjectChoices({
  projects,
  onChoose,
  children,
}: {
  readonly projects: ReadonlyArray<{
    ref: ScopedProjectRef;
    title: string;
    host: string;
    path: string;
  }>;
  readonly onChoose: (ref: ScopedProjectRef) => void;
  readonly children: ReactNode;
}) {
  const [filter, setFilter] = useState("");
  const query = filter.trim().toLowerCase();
  const searchable = projects.length > 8;
  const Items = searchable ? MenuPrimitive.List : Fragment;
  const visible =
    !searchable || !query
      ? projects
      : projects.filter(({ title, path, host }) =>
          [title, path, host].some((value) => value.toLowerCase().includes(query)),
        );
  return (
    <>
      {searchable ? (
        <MenuSearchInput
          autoFocus
          render={<MenuPrimitive.Input />}
          value={filter}
          onChange={(event) => setFilter(event.currentTarget.value)}
          placeholder="Find a project"
          aria-label="Find a project"
        />
      ) : null}
      <Items>
        {!searchable || !query ? children : null}
        {projects.length > 0 ? (
          <MenuGroup>
            <MenuGroupLabel>Existing projects</MenuGroupLabel>
            {visible.length === 0 ? <MenuItem disabled>No projects match</MenuItem> : null}
            {visible.map((entry) => (
              <MenuItem key={scopedProjectKey(entry.ref)} onClick={() => onChoose(entry.ref)}>
                <span className="flex min-w-0 max-w-80 flex-col">
                  <span className="truncate">
                    {entry.title} · {entry.host}
                  </span>
                  <span className="wrap-anywhere text-xs text-muted-foreground">{entry.path}</span>
                </span>
              </MenuItem>
            ))}
          </MenuGroup>
        ) : null}
      </Items>
    </>
  );
}

function Warn({ children }: { readonly children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 wrap-anywhere">
      <CircleAlertIcon className="size-3.5 shrink-0 text-warning" />
      {children}
    </span>
  );
}
