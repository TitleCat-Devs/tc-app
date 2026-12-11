import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type {
  ModelSelection,
  RuntimeMode,
  ScopedThreadRef,
  ThreadEnvMode,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { PROMPT_LINK_MAX_PROMPT_LENGTH } from "@t3tools/shared/promptLinks";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";
import { useNavigate } from "@tanstack/react-router";

import { resolveDefaultWorktreeBaseBranch } from "../../components/BranchToolbar.logic";
import { stackedThreadToast, toastManager } from "../../components/ui/toast";
import { m } from "../../i18n/messages";
import { peekT3ProjectFile, readT3ProjectFile } from "../../lib/t3ProjectFileDefaults";
import { newMessageId, newThreadId } from "../../lib/utils";
import { resolveProjectDefaultProviderModelSelection } from "../../providerInstances";
import { readProject } from "../../state/entities";
import { readEnvironment, readEnvironmentProviders } from "../../state/environments";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { vcsEnvironment } from "../../state/vcs";
import type { ItemRef } from "../links/itemRef";
import { linkItemsToSession } from "../links/itemSessionsStore";
import { recordHandoff } from "../links/sessionStart";
import { draftPrompt, sessionMessage, type WorkObject } from "../objects/workObject";
import { openSessionInPanel } from "./sessionPanelStore";
import { useSessionProject } from "./sessionProject";

const PROJECT_FILE_TIMEOUT_MS = 3_000;
const WORKTREE_BASE_TIMEOUT_MS = 5_000;

interface PantherLaunchConfig {
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly defaultThreadEnvMode: ThreadEnvMode | null;
  readonly newWorktreesStartFromOrigin: boolean;
}

export interface StartPantherSessionOptions {
  readonly prompt: string;
  /** Work items carried on the first message as `panther-item` chips. */
  readonly objects?: ReadonlyArray<WorkObject>;
  /** Shared work items to link to the session so teammates see who is on them. */
  readonly links?: ReadonlyArray<ItemRef>;
  /** Replaces the default read-only workspace rules on the session note. */
  readonly rules?: ReadonlyArray<string>;
  /** Thread title; defaults to `prompt`. */
  readonly title?: string;
  /** Opens the new session in the right panel once started; defaults to true. */
  readonly openInPanel?: boolean;
}

/** The model, runtime mode, and workspace defaults a new thread in `project` starts with. */
export function resolveLaunch(project: EnvironmentProject): PantherLaunchConfig | null {
  const projectRef = scopeProjectRef(project.environmentId, project.id);
  const settings = readEnvironment(project.environmentId)?.serverConfig?.settings;
  if (!settings) return null;
  const providers = readEnvironmentProviders(project.environmentId) ?? [];
  const projectSettings = resolveProjectSettings(
    settings,
    project.id,
    readProject(projectRef) ?? undefined,
  ).settings;
  const { selection } = resolveNewThreadModelSelection({
    defaultSelection:
      projectSettings.defaultModelSelection ??
      resolveProjectDefaultProviderModelSelection(providers, settings, project.id),
    fallbackSelection: settings.fallbackModelSelection ?? null,
    providers,
    settings,
    projectId: project.id,
    now: Date.now(),
  });
  return selection
    ? {
        modelSelection: selection,
        runtimeMode: projectSettings.defaultRuntimeMode,
        defaultThreadEnvMode: projectSettings.defaultThreadEnvMode,
        newWorktreesStartFromOrigin: projectSettings.newWorktreesStartFromOrigin,
      }
    : null;
}

/**
 * Starts a Panther session in the session project, honoring its model, runtime mode, and worktree
 * settings, with optional `panther-item` context chips, presence links, and right-panel reveal.
 * Without a ready model it navigates to `/new?prompt=...` and resolves to null.
 */
export function useStartPantherSession() {
  const navigate = useNavigate();
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const readRefs = useAtomCommand(vcsEnvironment.readRefs, { reportFailure: false });
  const sessionProject = useSessionProject();

  const resolveWorktree = async (project: EnvironmentProject, launch: PantherLaunchConfig) => {
    const environment = readEnvironment(project.environmentId);
    const settings = environment?.serverConfig?.settings;
    if (!settings || isScratchProject(project, environment.serverConfig?.scratchWorkspaceRoot)) {
      return undefined;
    }
    const projectEntity = readProject(scopeProjectRef(project.environmentId, project.id));
    let envMode: ThreadEnvMode;
    if (launch.defaultThreadEnvMode !== null) {
      envMode = launch.defaultThreadEnvMode;
    } else {
      const projectFile =
        peekT3ProjectFile(project.environmentId, project.workspaceRoot) ??
        (await readT3ProjectFile(
          project.environmentId,
          project.workspaceRoot,
          AbortSignal.timeout(PROJECT_FILE_TIMEOUT_MS),
        ));
      envMode = resolveProjectSettings(settings, project.id, projectEntity, projectFile).settings
        .defaultThreadEnvMode;
    }
    if (envMode !== "worktree") return undefined;

    const refsResult = await readRefs(
      {
        environmentId: project.environmentId,
        input: { cwd: project.workspaceRoot, limit: 2 },
      },
      { signal: AbortSignal.timeout(WORKTREE_BASE_TIMEOUT_MS) },
    );
    if (refsResult._tag === "Success" && refsResult.value.isRepo) {
      const baseBranch = resolveDefaultWorktreeBaseBranch(refsResult.value.refs);
      if (baseBranch === null) return undefined;
      return {
        projectCwd: project.workspaceRoot,
        baseBranch,
        startFromOrigin: launch.newWorktreesStartFromOrigin,
      };
    }
    if ((projectEntity?.trackedFolders?.length ?? 0) > 0) {
      return {
        projectCwd: project.workspaceRoot,
        baseBranch: "HEAD",
        startFromOrigin: launch.newWorktreesStartFromOrigin,
      };
    }
    return undefined;
  };

  return async (options: StartPantherSessionOptions): Promise<ScopedThreadRef | null> => {
    const objects = options.objects ?? [];
    const links = options.links ?? [];
    const project = await sessionProject();
    const launch = project === null ? null : resolveLaunch(project);
    if (project === null || launch === null) {
      const prompt =
        objects.length > 0 || options.rules !== undefined
          ? draftPrompt(
              options.prompt,
              objects,
              PROMPT_LINK_MAX_PROMPT_LENGTH - 1_000,
              options.rules,
            )
          : options.prompt.slice(0, PROMPT_LINK_MAX_PROMPT_LENGTH);
      await navigate({ href: `/new?${new URLSearchParams({ prompt }).toString()}` });
      return null;
    }

    const prepareWorktree = await resolveWorktree(project, launch);
    const threadId = newThreadId();
    const ref = scopeThreadRef(project.environmentId, threadId);
    const createdAt = new Date().toISOString();
    const titleSeed = (options.title ?? options.prompt).trim() || "New session";
    const title = titleSeed.slice(0, 80);
    // The note carries the session id, so the agent can link the items it works on.
    const { text, context } = sessionMessage(options.prompt, objects, ref, options.rules);
    const result = await startTurn({
      environmentId: project.environmentId,
      input: {
        threadId,
        message: {
          messageId: newMessageId(),
          role: "user",
          text,
          context,
          attachments: [],
        },
        modelSelection: launch.modelSelection,
        runtimeMode: launch.runtimeMode,
        interactionMode: "default",
        titleSeed,
        bootstrap: {
          createThread: {
            projectId: project.id,
            title,
            modelSelection: launch.modelSelection,
            runtimeMode: launch.runtimeMode,
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdAt,
          },
          ...(prepareWorktree === undefined ? {} : { prepareWorktree, runSetupScript: true }),
        },
        createdAt,
      },
    });
    if (result._tag === "Failure") {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Could not start the session",
          description:
            thrownErrorMessage(squashAtomCommandFailure(result), m) ?? "An error occurred.",
        }),
      );
      return null;
    }

    if (links.length > 0) {
      linkItemsToSession(ref, links, { title, status: "working" });
      recordHandoff(ref, options.prompt, links);
    }
    if (options.openInPanel !== false) {
      openSessionInPanel(ref);
    }
    return ref;
  };
}

/**
 * Starts a session from a typed prompt without opening the panel itself (callers such as the
 * panel's new-session tab place the returned ref directly).
 */
export function useStartSession() {
  const start = useStartPantherSession();
  return (prompt: string): Promise<ScopedThreadRef | null> => start({ prompt, openInPanel: false });
}
