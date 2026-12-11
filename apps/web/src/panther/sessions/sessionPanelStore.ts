import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { availableScratchWorkspaceRoot } from "@t3tools/client-runtime/operations/projects";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import {
  createEnvironmentRpcCommand,
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  CommandId,
  type EnvironmentId,
  ORCHESTRATION_V2_WS_METHODS,
  type ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";

import { stackedThreadToast, toastManager } from "../../components/ui/toast";
import { connectionAtomRuntime } from "../../connection/runtime";
import { m } from "../../i18n/messages";
import { newThreadId, randomUUID } from "../../lib/utils";
import { requestWorkspaceFocus } from "../../lib/workspaceFocus";
import {
  selectThreadRightPanelState,
  type ThreadRightPanelState,
  useRightPanelStore,
} from "../../rightPanelStore";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { waitForThreadShell } from "../../state/entities";
import {
  readEnvironment,
  readPrimaryEnvironmentId,
  usePrimaryEnvironmentId,
} from "../../state/environments";
import { projectEnvironment } from "../../state/projects";
import { threadEnvironment } from "../../state/threads";
import { resolveLaunch } from "../ai/askThread";
import { readTitlecatProject } from "../project/titlecatProject";

/** Synthetic thread id keying Panther's shared right panel inside T3's `useRightPanelStore`. */
const PANTHER_PANEL_THREAD_ID = ThreadId.make("panther-panel");

const panelRefCache = new Map<EnvironmentId, ScopedThreadRef>();

function pantherPanelRef(environmentId: EnvironmentId): ScopedThreadRef {
  let ref = panelRefCache.get(environmentId);
  if (ref === undefined) {
    ref = scopeThreadRef(environmentId, PANTHER_PANEL_THREAD_ID);
    panelRefCache.set(environmentId, ref);
  }
  return ref;
}

export function readPantherPanelRef(): ScopedThreadRef | null {
  const environmentId = readPrimaryEnvironmentId();
  return environmentId === null ? null : pantherPanelRef(environmentId);
}

export function usePantherPanelRef(): ScopedThreadRef | null {
  const environmentId = usePrimaryEnvironmentId();
  return environmentId === null ? null : pantherPanelRef(environmentId);
}

/** Legacy-compatible projection of Panther's right panel for callers reading open session tabs. */
export interface SessionPanelState {
  readonly open: boolean;
  readonly maximized: boolean;
  readonly tabs: ReadonlyArray<ScopedThreadRef>;
  readonly newTab: boolean;
  readonly active: string | null;
}

const EMPTY_SESSION_PANEL_STATE: SessionPanelState = {
  open: false,
  maximized: false,
  tabs: [],
  newTab: false,
  active: null,
};

let cachedPanelEnvId: EnvironmentId | null = null;
let cachedPanelState: ThreadRightPanelState | null = null;
let cachedSessionState: SessionPanelState = EMPTY_SESSION_PANEL_STATE;

function projectSessionPanelState(
  panelRef: ScopedThreadRef | null,
  panel: ThreadRightPanelState,
): SessionPanelState {
  if (panelRef === null) return EMPTY_SESSION_PANEL_STATE;
  const { environmentId } = panelRef;
  if (cachedPanelEnvId === environmentId && cachedPanelState === panel) {
    return cachedSessionState;
  }
  const tabs = panel.surfaces.flatMap((surface) =>
    surface.kind === "thread" ? [scopeThreadRef(environmentId, surface.threadId)] : [],
  );
  const activeSurface = panel.surfaces.find((surface) => surface.id === panel.activeSurfaceId);
  const active =
    activeSurface?.kind === "thread"
      ? scopedThreadKey(scopeThreadRef(environmentId, activeSurface.threadId))
      : null;
  cachedPanelEnvId = environmentId;
  cachedPanelState = panel;
  cachedSessionState = {
    open: panel.isOpen,
    maximized: panel.maximized === true,
    tabs,
    newTab: false,
    active,
  };
  return cachedSessionState;
}

export function useSessionPanel<A>(select: (state: SessionPanelState) => A): A {
  const panelRef = usePantherPanelRef();
  const panel = useRightPanelStore((state) =>
    selectThreadRightPanelState(state.byThreadKey, panelRef),
  );
  return select(projectSessionPanelState(panelRef, panel));
}

export function useSessionPanelOpen(): boolean {
  const panelRef = usePantherPanelRef();
  return useRightPanelStore(
    (state) => selectThreadRightPanelState(state.byThreadKey, panelRef).isOpen,
  );
}

export function useSessionPanelMaximized(): boolean {
  const panelRef = usePantherPanelRef();
  return useRightPanelStore((state) => {
    const panel = selectThreadRightPanelState(state.byThreadKey, panelRef);
    return panel.isOpen && panel.maximized === true;
  });
}

export function readSessionPanelOpen(): boolean {
  const panelRef = readPantherPanelRef();
  return selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, panelRef).isOpen;
}

/** Shows `ref` in Panther's right panel, opening the panel and adding a tab when needed. */
export function openSessionInPanel(ref: ScopedThreadRef): void {
  const panelRef = readPantherPanelRef() ?? pantherPanelRef(ref.environmentId);
  if (panelRef.environmentId !== ref.environmentId) return;
  useRightPanelStore.getState().openThread(panelRef, ref.threadId);
}

export function setSessionPanelOpen(open: boolean): void {
  const panelRef = readPantherPanelRef();
  if (panelRef === null) return;
  const store = useRightPanelStore.getState();
  if (open) {
    store.show(panelRef);
  } else {
    store.setMaximized(panelRef, false);
    store.close(panelRef);
  }
}

export function toggleSessionPanelMaximized(): void {
  const panelRef = readPantherPanelRef();
  if (panelRef === null) return;
  const store = useRightPanelStore.getState();
  const current = selectThreadRightPanelState(store.byThreadKey, panelRef);
  if (!current.isOpen) {
    requestWorkspaceFocus({ area: "panel" });
    store.show(panelRef);
    store.setMaximized(panelRef, true);
    return;
  }
  const nextMaximized = current.maximized !== true;
  if (nextMaximized) requestWorkspaceFocus({ area: "panel" });
  store.setMaximized(panelRef, nextMaximized);
}

const launchSessionCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:panther:session-launch",
  tag: ORCHESTRATION_V2_WS_METHODS.launchThread,
});

async function resolveDefaultSessionProject(): Promise<EnvironmentProject | null> {
  const project = readTitlecatProject();
  if (project !== null) return project;
  const environmentId = readPrimaryEnvironmentId();
  if (environmentId === null) return null;
  const environment = readEnvironment(environmentId);
  if (
    availableScratchWorkspaceRoot(environment?.connection.phase, environment?.serverConfig) === null
  ) {
    return null;
  }
  const result = await runAtomCommand(
    appAtomRegistry,
    projectEnvironment.openScratch,
    { environmentId, input: {} },
    { label: projectEnvironment.openScratch.label, reportFailure: false, reportDefect: true },
  );
  return result._tag === "Success" ? result.value : null;
}

async function launchIdleSession(
  resolveProject: () => Promise<EnvironmentProject | null>,
): Promise<void> {
  const project = await resolveProject();
  const launch = project === null ? null : resolveLaunch(project);
  if (project === null || launch === null) {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: "Could not start a new session",
        description:
          project === null
            ? "No project or scratch workspace is available."
            : "No ready model is configured for this project.",
      }),
    );
    return;
  }
  const panelRef = readPantherPanelRef() ?? pantherPanelRef(project.environmentId);
  if (panelRef.environmentId !== project.environmentId) {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: "Could not start a new session",
        description: "The session project belongs to a different environment.",
      }),
    );
    return;
  }
  const threadId = newThreadId();
  const result = await runAtomCommand(
    appAtomRegistry,
    launchSessionCommand,
    {
      environmentId: project.environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        creationSource: "web",
        threadId,
        projectId: project.id,
        title: "New session",
        modelSelection: launch.modelSelection,
        runtimeMode: launch.runtimeMode,
        interactionMode: "default",
        workspaceStrategy: { type: "root" },
      },
    },
    { reportFailure: false },
  );
  if (result._tag === "Failure") {
    if (!isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Could not start a new session",
          description:
            thrownErrorMessage(squashAtomCommandFailure(result), m) ?? "An error occurred.",
        }),
      );
    }
    return;
  }
  const targetRef = scopeThreadRef(project.environmentId, threadId);
  if (!(await waitForThreadShell(targetRef))) {
    void runAtomCommand(
      appAtomRegistry,
      threadEnvironment.delete,
      { environmentId: project.environmentId, input: { threadId, onlyIfUnused: true } },
      { reportFailure: false },
    );
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: "Could not start a new session",
        description: "The session was created, but it did not reach this client.",
      }),
    );
    return;
  }
  useRightPanelStore.getState().openThread(panelRef, threadId);
  requestWorkspaceFocus({
    area: "panel",
    selector: `[data-panther-session-pane="${CSS.escape(threadId)}"] [data-workspace-area="composer"] [contenteditable="true"]`,
  });
}

let launchingSession: Promise<void> | null = null;

/**
 * Launches an idle session thread in the session project and opens it in Panther's right panel,
 * giving the tab T3's real composer right away.
 */
export function openNewSessionTab(
  resolveProject: () => Promise<EnvironmentProject | null> = resolveDefaultSessionProject,
): Promise<void> {
  if (launchingSession !== null) return launchingSession;
  const run = launchIdleSession(resolveProject).finally(() => {
    if (launchingSession === run) launchingSession = null;
  });
  launchingSession = run;
  return run;
}
