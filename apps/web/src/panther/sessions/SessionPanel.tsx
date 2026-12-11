import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { errorDisplayMessage, thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { formatFilePathForClipboard } from "@t3tools/client-runtime/media-actions";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  AuthPreviewOperateScope,
  type EditorId,
  type PreviewSessionSnapshot,
  type ResolvedKeybindingsConfig,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { resolvePathLinkTarget } from "@t3tools/shared/fileLinks";
import { resolveProjectScripts } from "@t3tools/shared/projectScripts";
import { lazy, Suspense, useEffect, useEffectEvent, useRef, useState } from "react";

import { isBrowserSettingsReadError } from "../../browser/openFileInPreview";
import { usePreviewAvailable } from "../../browser/previewRuntime";
import { previewRuntimeTabId } from "../../browser/previewRuntimeTabId";
import { useClosedViewStore } from "../../closedViewStore";
import { isCommandPaletteOpen } from "../../commandPaletteBus";
import { agentControlledBrowserCloseConfirmation } from "../../components/ChatView.logic";
import { TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR } from "../../components/chat/composerFocusRedirect";
import { LinkedThreadPane } from "../../components/chat/LinkedThreadPane";
import {
  PanelLayoutControls,
  RightPanelMaximizeControl,
} from "../../components/chat/PanelLayoutControls";
import { closeThreadFindIn } from "../../components/chat/threadFindStore";
import { addBrowserSurface } from "../../components/preview/addBrowserSurface";
import { closePreviewSession } from "../../components/preview/closePreviewSession";
import { getConfiguredPreviewUrls } from "../../components/preview/previewEmptyStateLogic";
import { usePreviewSession } from "../../components/preview/usePreviewSession";
import { RightPanelSheet } from "../../components/RightPanelSheet";
import {
  RightPanelTabs,
  type RightPanelTabsHandle,
  type RightPanelTabsProps,
} from "../../components/RightPanelTabs";
import { stackedThreadToast, toastManager } from "../../components/ui/toast";
import WorkflowThreadPane from "../../components/workflows/WorkflowThreadPane";
import { DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { isElectron } from "../../env";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useOpenSurfaceInMainView } from "../../hooks/useOpenSurfaceInMainView";
import { usePreviewPanelInlineSize } from "../../hooks/usePreviewPanelInlineSize";
import { useStableCallback } from "../../hooks/useStableCallback";
import { m } from "../../i18n/messages";
import { resolveShortcutCommand, shortcutLabelForCommand } from "../../keybindings";
import { isPreviewFocused } from "../../lib/previewFocus";
import { releaseComposerDraftUploads } from "../../lib/composerDraftUploads";
import { requestWorkspaceFocus } from "../../lib/workspaceFocus";
import { readLocalApi } from "../../localApi";
import { usePanelAnimationSettings, usePanelPresence } from "../../panelAnimations";
import { setActivePreviewTab, useThreadPreviewState } from "../../previewStateStore";
import { RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY } from "../../rightPanelLayout";
import {
  hostRightPanel,
  rightPanelHostRef,
  type RightPanelSurface,
  selectActiveRightPanelSurface,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "../../rightPanelStore";
import { isRightPanelShortcutBlockedByContextMenu } from "../../shortcuts/rightPanelShortcuts";
import {
  readThreadShell,
  useEnvironmentSupportsServerBrowser,
  waitForThreadShellRemoval,
} from "../../state/entities";
import { previewEnvironment } from "../../state/preview";
import { primaryServerKeybindingsAtom, serverEnvironment } from "../../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useEnvironmentShellHasSnapshot } from "../../state/shell";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { SessionLinkedItems } from "../links/SessionLinkedItems";
import { useTitlecatProject } from "../project/titlecatProject";
import {
  openNewSessionTab,
  readSessionPanelOpen,
  setSessionPanelOpen,
  toggleSessionPanelMaximized,
  usePantherPanelRef,
} from "./sessionPanelStore";
import { useSessionProject } from "./sessionProject";

const PreviewPanel = lazy(() =>
  import("../../components/preview/PreviewPanel").then((module) => ({
    default: module.PreviewPanel,
  })),
);
const FilePreviewPanel = lazy(() => import("../../components/files/FilePreviewPanel"));

// DraftId makes FilePreviewPanel serve workspace media/files via cwd without a DB thread row.
const PANTHER_PANEL_DRAFT_ID = DraftId.make("panther-panel");
const PANEL_WIDTH_STORAGE_KEY = "panther:session-panel-width";
const EMPTY_SURFACES: readonly RightPanelSurface[] = [];
const EMPTY_PENDING_SURFACES: ReadonlySet<string> = new Set();
const EMPTY_TERMINAL_LABELS: ReadonlyMap<string, string> = new Map();
const EMPTY_EDITORS: ReadonlyArray<EditorId> = [];
const noop = () => undefined;

type PantherRightPanelProps = Omit<RightPanelTabsProps, "mode" | "inlineSize" | "maximized"> & {
  readonly sheet: boolean;
  readonly maximized: boolean;
  readonly workspaceLayoutElement: HTMLElement | null;
  readonly widthStorageKey: string;
  readonly sheetAnimationDurationMs: number;
  readonly onCloseSheet: () => void;
};

function PantherRightPanel(props: PantherRightPanelProps) {
  const {
    sheet,
    workspaceLayoutElement,
    widthStorageKey,
    sheetAnimationDurationMs,
    onCloseSheet,
    maximized,
    ...tabs
  } = props;
  const inlineSize = usePreviewPanelInlineSize({
    container: workspaceLayoutElement,
    widthStorageKey,
  });
  if (!sheet) {
    return <RightPanelTabs {...tabs} mode="inline" maximized={maximized} inlineSize={inlineSize} />;
  }
  return (
    <RightPanelSheet
      animationDurationMs={sheetAnimationDurationMs}
      open={tabs.open === true}
      onClose={onCloseSheet}
    >
      <RightPanelTabs {...tabs} mode="sheet" inlineSize={inlineSize} />
    </RightPanelSheet>
  );
}

function PreviewSessionSync(props: { readonly threadRef: ScopedThreadRef }) {
  usePreviewSession(props.threadRef);
  return null;
}

function PantherThreadPane(props: {
  readonly panelRef: ScopedThreadRef;
  readonly threadRef: ScopedThreadRef;
}) {
  const { panelRef, threadRef } = props;
  const { environmentId, threadId } = threadRef;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- routes embedded session panel actions to Panther's right panel and closes find on unmount
  useEffect(() => {
    const ref = scopeThreadRef(environmentId, threadId);
    const unhost = hostRightPanel(ref, panelRef);
    return () => {
      unhost();
      // Crossing the sheet breakpoint remounts the pane in the same commit, which re-hosts it.
      queueMicrotask(() => {
        if (rightPanelHostRef(ref) === ref) closeThreadFindIn(scopedThreadKey(ref));
      });
    };
  }, [environmentId, panelRef, threadId]);

  return (
    <div data-panther-session-pane={threadId} className="flex min-h-0 flex-1 flex-col">
      <SessionLinkedItems sessionKey={scopedThreadKey(threadRef)} />
      <WorkflowThreadPane
        key={scopedThreadKey(threadRef)}
        viaEnvironmentId={environmentId}
        threadRef={threadRef}
      />
    </div>
  );
}

function PantherSurfaceContent(props: {
  readonly surface: RightPanelSurface | null;
  readonly activeSurfaceId: string | null;
  readonly panelRef: ScopedThreadRef;
  readonly visible: boolean;
  readonly keybindings: ResolvedKeybindingsConfig;
  readonly configuredPreviewUrls: ReadonlyArray<string> | undefined;
  readonly filesProject: EnvironmentProject | null;
  readonly availableEditors: ReadonlyArray<EditorId>;
  readonly pendingSurfaceIds: ReadonlySet<string>;
  readonly onOpenFile: (relativePath: string) => void;
  readonly onPendingChange: (relativePath: string, pending: boolean) => void;
}) {
  const { surface, panelRef, visible, filesProject } = props;
  if (surface === null) return null;
  switch (surface.kind) {
    case "thread":
      return (
        <PantherThreadPane
          key={surface.id}
          panelRef={panelRef}
          threadRef={scopeThreadRef(panelRef.environmentId, surface.threadId)}
        />
      );
    case "linked-thread":
      return (
        <LinkedThreadPane
          key={surface.id}
          panelRef={panelRef}
          surface={surface}
          visible={visible && props.activeSurfaceId === surface.id}
        />
      );
    case "preview":
      return (
        <Suspense fallback={null}>
          <PreviewPanel
            mode="embedded"
            threadRef={panelRef}
            tabId={surface.resourceId}
            configuredUrls={props.configuredPreviewUrls}
            visible={visible}
          />
        </Suspense>
      );
    case "files":
    case "file": {
      const attachment = surface.kind === "file" ? surface.attachment : undefined;
      if (!attachment && filesProject === null) return null;
      return (
        <Suspense fallback={null}>
          <FilePreviewPanel
            key={`${panelRef.environmentId}:${
              attachment ? `attachment:${attachment.id}` : filesProject!.workspaceRoot
            }`}
            environmentId={panelRef.environmentId}
            cwd={filesProject?.workspaceRoot ?? ""}
            projectName={filesProject?.title ?? ""}
            projectId={filesProject?.id}
            threadRef={panelRef}
            composerDraftTarget={PANTHER_PANEL_DRAFT_ID}
            keybindings={props.keybindings}
            availableEditors={props.availableEditors}
            openInShortcutEnabled={visible}
            relativePath={surface.kind === "file" ? surface.relativePath : null}
            {...(attachment ? { attachment } : {})}
            revealLine={surface.kind === "file" ? (surface.revealLine ?? null) : null}
            revealRequestId={surface.kind === "file" ? surface.revealRequestId : 0}
            onOpenFile={props.onOpenFile}
            onNavigateFolder={(relativePath, folderTrail, keepSource) =>
              useRightPanelStore
                .getState()
                .navigateFolder(panelRef, surface.id, relativePath, folderTrail, keepSource)
            }
            folderTrail={surface.folderTrail}
            onPendingChange={props.onPendingChange}
            selectedFilePending={surface.kind === "file" && props.pendingSurfaceIds.has(surface.id)}
            workspaceMutationId={null}
          />
        </Suspense>
      );
    }
    default:
      return null;
  }
}

function usePantherSurfaceClose(panelRef: ScopedThreadRef | null) {
  const closePreview = useAtomCommand(previewEnvironment.close, "preview close");
  const deleteThread = useAtomCommand(threadEnvironment.delete, "session delete");
  const canOperatePreview = useEnvironmentScope(
    panelRef?.environmentId ?? null,
    AuthPreviewOperateScope,
  );
  const previewState = useThreadPreviewState(panelRef);
  const surfaces = useRightPanelStore(
    (state) => selectThreadRightPanelState(state.byThreadKey, panelRef).surfaces,
  );

  const releaseSurfaceResources = (ref: ScopedThreadRef, surface: RightPanelSurface) => {
    if (canOperatePreview && surface.kind === "preview" && surface.resourceId) {
      void closePreviewSession({
        closePreview,
        snapshot: previewState.sessions[surface.resourceId] ?? null,
        tabId: surface.resourceId,
        threadRef: ref,
      });
    }
    if (surface.kind === "thread") {
      const sessionRef = scopeThreadRef(ref.environmentId, surface.threadId);
      const shell = readThreadShell(sessionRef);
      if (
        shell !== null &&
        shell.latestUserMessageAt === null &&
        readEnvironmentScope(ref.environmentId, AuthOrchestrationOperateScope)
      ) {
        // Closing an untouched "New session" removes it on the server; one with messages stays.
        void deleteThread({
          environmentId: ref.environmentId,
          input: { threadId: surface.threadId, onlyIfUnused: true },
        }).then(async (result) => {
          if (result._tag !== "Success" || !(await waitForThreadShellRemoval(sessionRef))) return;
          releaseComposerDraftUploads(sessionRef);
          useComposerDraftStore.getState().clearDraftThread(sessionRef);
          useClosedViewStore.getState().forget({ kind: "panel-tab", threadRef: ref, surface });
        });
      }
    }
  };

  const finishClose = (toClose: readonly RightPanelSurface[]) => {
    if (!panelRef) return;
    const store = useRightPanelStore.getState();
    const { activeSurfaceId, surfaces: currentSurfaces } = selectThreadRightPanelState(
      store.byThreadKey,
      panelRef,
    );
    const openIds = new Set(currentSurfaces.map((surface) => surface.id));
    const closingSurfaces = toClose.filter((surface) => openIds.has(surface.id));
    if (closingSurfaces.length === 0) return;
    store.closeSurfaces(
      panelRef,
      closingSurfaces.map((surface) => surface.id),
    );
    const nextState = selectThreadRightPanelState(
      useRightPanelStore.getState().byThreadKey,
      panelRef,
    );
    if (!nextState.isOpen && nextState.maximized === true) {
      store.setMaximized(panelRef, false);
    }
    const releaseOrder = closingSurfaces.toSorted(
      (left, right) => Number(left.id === activeSurfaceId) - Number(right.id === activeSurfaceId),
    );
    for (const surface of releaseOrder) {
      releaseSurfaceResources(panelRef, surface);
    }
    const nextActiveSurface = selectActiveRightPanelSurface(
      useRightPanelStore.getState().byThreadKey,
      panelRef,
    );
    if (nextActiveSurface?.kind === "preview" && nextActiveSurface.resourceId) {
      setActivePreviewTab(panelRef, nextActiveSurface.resourceId);
    }
  };

  const closeSurfaces = (toClose: readonly RightPanelSurface[]) => {
    if (!panelRef) return;
    const message = agentControlledBrowserCloseConfirmation(toClose, previewState.desktopByTabId);
    if (!message) {
      finishClose(toClose);
      return;
    }
    const localApi = readLocalApi();
    if (!localApi) return;
    void localApi.dialogs.confirm(message, { variant: "destructive" }).then(
      (confirmed) => {
        if (confirmed) finishClose(toClose);
      },
      () => undefined,
    );
  };

  const closeSurface = useStableCallback((surface: RightPanelSurface) => closeSurfaces([surface]));
  const closeSelectedSurfaces = useStableCallback(closeSurfaces);
  const closeOtherSurfaces = useStableCallback((surface: RightPanelSurface) =>
    closeSurfaces(surfaces.filter((entry) => entry.id !== surface.id)),
  );
  const closeSurfacesToRight = useStableCallback((surface: RightPanelSurface) => {
    const surfaceIndex = surfaces.findIndex((entry) => entry.id === surface.id);
    if (surfaceIndex < 0) return;
    closeSurfaces(surfaces.slice(surfaceIndex + 1));
  });
  const closeAllSurfaces = useStableCallback(() => closeSurfaces(surfaces));

  return {
    closeSurface,
    closeSelectedSurfaces,
    closeOtherSurfaces,
    closeSurfacesToRight,
    closeAllSurfaces,
  };
}

/**
 * Panther's shared right panel beside every Workspace page: built on T3's `RightPanelTabs`,
 * hosting agent sessions, live Browser tabs, and TitleCat codebase files.
 */
export function SessionPanel({
  workspaceLayoutElement = null,
}: {
  readonly workspaceLayoutElement?: HTMLElement | null;
}) {
  const panelRef = usePantherPanelRef();
  const environmentId = panelRef?.environmentId ?? null;
  const panelKey = panelRef === null ? null : scopedThreadKey(panelRef);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const availableEditors = serverConfig?.availableEditors ?? EMPTY_EDITORS;
  const canOperateOrchestration = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canOperatePreview = useEnvironmentScope(environmentId, AuthPreviewOperateScope);
  const browserAvailable = usePreviewAvailable(environmentId);
  const serverBrowser = useEnvironmentSupportsServerBrowser(environmentId);
  const bootstrapComplete = useEnvironmentShellHasSnapshot(environmentId);
  const { project: titlecatProject } = useTitlecatProject();
  const filesProject =
    titlecatProject !== null && titlecatProject.environmentId === environmentId
      ? titlecatProject
      : null;
  const filesProjectKey =
    filesProject === null ? null : `${filesProject.environmentId}:${filesProject.workspaceRoot}`;
  const projectScripts =
    filesProject !== null && serverConfig !== null
      ? resolveProjectScripts(serverConfig.settings, filesProject)
      : undefined;
  const configuredPreviewUrls = getConfiguredPreviewUrls(projectScripts);

  const rightPanelState = useRightPanelStore((state) =>
    selectThreadRightPanelState(state.byThreadKey, panelRef),
  );
  const activeRightPanelSurface = useRightPanelStore((state) =>
    selectActiveRightPanelSurface(state.byThreadKey, panelRef),
  );
  const rightPanelOpen = rightPanelState.isOpen;
  const rightPanelMaximized = rightPanelOpen && rightPanelState.maximized === true;
  const prefersSheet = useMediaQuery(RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY);
  const sheet = prefersSheet && !rightPanelMaximized;
  const { active: panelAnimationsActive, durationMs: panelAnimationDurationMs } =
    usePanelAnimationSettings();
  const rightPanelPresence = usePanelPresence(
    rightPanelOpen && panelRef !== null,
    rightPanelState,
    panelAnimationsActive,
    panelKey,
    panelAnimationDurationMs,
  );
  const renderedState = rightPanelPresence.value;
  const renderedSurfaces = renderedState?.surfaces ?? EMPTY_SURFACES;
  const renderedSurface =
    renderedState === null
      ? null
      : (renderedState.surfaces.find((surface) => surface.id === renderedState.activeSurfaceId) ??
        null);

  const previewState = useThreadPreviewState(panelRef);
  const previewServerEpoch = previewState.serverEpoch;
  const resolvePreviewRuntimeTabId = panelRef
    ? (tabId: string) => previewRuntimeTabId(panelRef, previewServerEpoch, tabId)
    : undefined;

  const [pendingFileSurfaceIdsByProject, setPendingFileSurfaceIdsByProject] = useState<
    ReadonlyMap<string, ReadonlySet<string>>
  >(() => new Map());
  const pendingFileSurfaceIds = filesProjectKey
    ? (pendingFileSurfaceIdsByProject.get(filesProjectKey) ?? EMPTY_PENDING_SURFACES)
    : EMPTY_PENDING_SURFACES;
  const handleFilePendingChange = useStableCallback((relativePath: string, pending: boolean) => {
    if (!filesProjectKey) return;
    setPendingFileSurfaceIdsByProject((currentByProject) => {
      const current = currentByProject.get(filesProjectKey) ?? EMPTY_PENDING_SURFACES;
      const surfaceId = `file:${relativePath}`;
      if (current.has(surfaceId) === pending) return currentByProject;
      const next = new Set(current);
      if (pending) next.add(surfaceId);
      else next.delete(surfaceId);
      const nextByProject = new Map(currentByProject);
      if (next.size === 0) nextByProject.delete(filesProjectKey);
      else nextByProject.set(filesProjectKey, next);
      return nextByProject;
    });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drops workspace file tabs if the TitleCat project is removed after bootstrap
  useEffect(() => {
    if (!panelRef || !bootstrapComplete) return;
    useRightPanelStore.getState().reconcileFileSurfaces(panelRef, filesProject !== null);
  }, [bootstrapComplete, filesProject, panelRef]);

  const sessionProject = useSessionProject();
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  const openSurfaceInMainView = useOpenSurfaceInMainView(panelRef);
  const {
    closeSurface,
    closeSelectedSurfaces,
    closeOtherSurfaces,
    closeSurfacesToRight,
    closeAllSurfaces,
  } = usePantherSurfaceClose(panelRef);

  const rightPanelTabsRef = useRef<RightPanelTabsHandle>(null);

  const createBrowserSurface = (profileId?: string, duplicateFrom?: PreviewSessionSnapshot) => {
    if (!panelRef || !canOperatePreview) return;
    void addBrowserSurface({
      threadRef: panelRef,
      openPreview,
      ...(profileId === undefined ? {} : { profileId }),
      ...(duplicateFrom === undefined ? {} : { duplicateFrom }),
    }).then((result) => {
      if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
      const error = squashAtomCommandFailure(result);
      if (isBrowserSettingsReadError(error)) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Unable to open browser",
            description: errorDisplayMessage(error, m) ?? error.message,
          }),
        );
      }
    });
  };
  const createBrowserSurfaceStable = useStableCallback(createBrowserSurface);
  const addDefaultBrowserSurface = useStableCallback(() => createBrowserSurface());
  const duplicateBrowserSurface = useStableCallback((surface: RightPanelSurface) => {
    if (surface.kind !== "preview" || !surface.resourceId) return;
    const snapshot = previewState.sessions[surface.resourceId];
    if (snapshot) createBrowserSurface(undefined, snapshot);
  });

  const addFilesSurface = useStableCallback(() => {
    if (!panelRef || !filesProject) return;
    useRightPanelStore.getState().open(panelRef, "files");
  });
  const openFileSurface = useStableCallback((relativePath: string) => {
    if (!panelRef || !filesProject) return;
    useRightPanelStore.getState().openFile(panelRef, relativePath);
  });
  const copyFilePath = useStableCallback((relativePath: string) => {
    if (typeof window === "undefined" || !navigator.clipboard?.writeText) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Failed to copy path",
          description: "Clipboard API unavailable.",
        }),
      );
      return;
    }
    const clipboardPath = formatFilePathForClipboard(
      relativePath,
      resolvePathLinkTarget(relativePath, filesProject?.workspaceRoot ?? ""),
    );
    void navigator.clipboard.writeText(clipboardPath).then(undefined, (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Failed to copy path",
          description: thrownErrorMessage(error, m) ?? "An error occurred.",
        }),
      );
    });
  });

  const addSessionSurface = useStableCallback(() => {
    void openNewSessionTab(sessionProject);
  });

  const activateSurface = useStableCallback((surface: RightPanelSurface) => {
    if (!panelRef) return;
    useRightPanelStore.getState().activateSurface(panelRef, surface.id);
    if (surface.kind === "preview" && surface.resourceId) {
      setActivePreviewTab(panelRef, surface.resourceId);
    }
    if (surface.kind === "thread") {
      requestWorkspaceFocus({
        area: "panel",
        selector: `[data-panther-session-pane="${CSS.escape(surface.threadId)}"] [data-workspace-area="composer"] [contenteditable="true"]`,
      });
    }
  });

  const moveSurfaces = useStableCallback((surfaceIds: readonly string[], targetId: string) => {
    if (panelRef) useRightPanelStore.getState().moveSurfaces(panelRef, surfaceIds, targetId);
  });

  const closePanel = useStableCallback(() => setSessionPanelOpen(false));
  const togglePanel = useStableCallback(() => setSessionPanelOpen(!readSessionPanelOpen()));
  const closeActiveSurface = useStableCallback(() => {
    if (rightPanelTabsRef.current?.closeSelectedTabs()) return;
    if (activeRightPanelSurface !== null) closeSurface(activeRightPanelSurface);
  });

  const getShortcutContext = useStableCallback(() => ({
    isWeb: !isElectron,
    isDesktop: isElectron,
    terminalFocus: false,
    terminalOpen: false,
    previewFocus: isPreviewFocused(),
    previewOpen: rightPanelOpen && activeRightPanelSurface?.kind === "preview" && browserAvailable,
    rightPanelOpen: readSessionPanelOpen(),
  }));

  const handleKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || isCommandPaletteOpen()) return;
    const open = readSessionPanelOpen();
    const command = resolveShortcutCommand(event, keybindings, {
      context: getShortcutContext(),
    });
    if (isRightPanelShortcutBlockedByContextMenu(command)) return;
    const blockedByFloatingLayer =
      (command === "rightPanel.close" ||
        command === "rightPanel.toggle" ||
        command === "rightPanel.new") &&
      document.querySelector(TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR) !== null;
    if (blockedByFloatingLayer) return;
    switch (command) {
      case "rightPanel.toggle":
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) togglePanel();
        return;
      case "rightPanel.toggleMaximized":
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) toggleSessionPanelMaximized();
        return;
      case "rightPanel.new":
        // When open, RightPanelTabs's capture listener handles rightPanel.new to open its '+' menu.
        if (open) return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) addSessionSurface();
        return;
      case "rightPanel.close":
        if (!open || activeRightPanelSurface === null) return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) closeActiveSurface();
        return;
      default:
        return;
    }
  });

  const handleDesktopMenuAction = useEffectEvent((action: string) => {
    if (action === "rightPanel.toggle") togglePanel();
    else if (action === "rightPanel.toggleMaximized") toggleSessionPanelMaximized();
    else if (action === "rightPanel.close") closeActiveSurface();
    else if (action === "rightPanel.new" && !readSessionPanelOpen()) addSessionSurface();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes document keydown and Electron menu actions (forwarded from focused browser tabs) for right-panel shortcuts
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => handleKeyDown(event);
    document.addEventListener("keydown", onKeyDown);
    const unsubscribe = window.desktopBridge?.onMenuAction(handleDesktopMenuAction);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      unsubscribe?.();
    };
  }, []);

  const toggleShortcutLabel = shortcutLabelForCommand(keybindings, "rightPanel.toggle");
  const maximizeShortcutLabel = shortcutLabelForCommand(keybindings, "rightPanel.toggleMaximized");
  const layoutControls = rightPanelOpen ? (
    <div className="mr-px flex shrink-0 items-center gap-1 [-webkit-app-region:no-drag]">
      <RightPanelMaximizeControl
        maximized={rightPanelMaximized}
        onToggle={toggleSessionPanelMaximized}
        shortcutLabel={maximizeShortcutLabel}
      />
      <PanelLayoutControls
        showTerminalControl={false}
        showThreadPanelControl={false}
        terminalAvailable={false}
        terminalOpen={false}
        terminalShortcutLabel={null}
        threadPanelOpen={false}
        threadPanelPresentation="inline"
        threadPanelShortcutLabel={null}
        onToggleTerminal={noop}
        onToggleThreadPanel={noop}
        rightPanelAvailable
        rightPanelOpen={rightPanelOpen}
        rightPanelShortcutLabel={toggleShortcutLabel}
        onToggleRightPanel={closePanel}
      />
    </div>
  ) : (
    // Keeps tabbar right padding stable during exit slide without duplicating the toggle button.
    <span aria-hidden className="w-16 shrink-0" />
  );

  return (
    <>
      {canOperatePreview && panelRef !== null && serverBrowser ? (
        <PreviewSessionSync threadRef={panelRef} />
      ) : null}
      {rightPanelPresence.present && panelRef !== null ? (
        <PantherRightPanel
          ref={rightPanelTabsRef}
          sheet={sheet}
          workspaceLayoutElement={workspaceLayoutElement}
          widthStorageKey={PANEL_WIDTH_STORAGE_KEY}
          sheetAnimationDurationMs={panelAnimationsActive ? panelAnimationDurationMs : 0}
          onCloseSheet={closePanel}
          open={rightPanelOpen}
          maximized={rightPanelMaximized}
          keybindings={keybindings}
          getShortcutContext={getShortcutContext}
          layoutControls={layoutControls}
          surfaces={renderedSurfaces}
          selectionScope={panelKey}
          environmentId={panelRef.environmentId}
          activeSurfaceId={renderedSurface?.id ?? null}
          pendingSurfaceIds={pendingFileSurfaceIds}
          previewSessions={previewState.sessions}
          desktopByTabId={previewState.desktopByTabId}
          previewRuntimeTabId={resolvePreviewRuntimeTabId}
          terminalLabelsById={EMPTY_TERMINAL_LABELS}
          onActivate={activateSurface}
          onCloseSurface={closeSurface}
          onCloseSelectedSurfaces={closeSelectedSurfaces}
          onOpenInMainView={openSurfaceInMainView}
          onCloseOtherSurfaces={closeOtherSurfaces}
          onCloseSurfacesToRight={closeSurfacesToRight}
          onCloseAllSurfaces={closeAllSurfaces}
          onMoveSurfaces={moveSurfaces}
          onCopyFilePath={copyFilePath}
          onAddBrowser={addDefaultBrowserSurface}
          onAddBrowserInProfile={createBrowserSurfaceStable}
          onDuplicateBrowser={duplicateBrowserSurface}
          onAddTerminal={noop}
          onAddDiff={noop}
          onAddFiles={addFilesSurface}
          onAddPullRequest={noop}
          onAddPullRequests={noop}
          onAddDevice={noop}
          onAddSideChat={addSessionSurface}
          browserAvailable={canOperatePreview && browserAvailable}
          terminalAvailable={false}
          diffAvailable={false}
          filesAvailable={filesProject !== null}
          pullRequestAvailable={false}
          pullRequestsAvailable={false}
          deviceAvailable={false}
          sideChatAvailable={canOperateOrchestration}
          sideChatDisabledReason={
            canOperateOrchestration ? null : "Orchestration access is required to start a session."
          }
        >
          <PantherSurfaceContent
            surface={renderedSurface}
            activeSurfaceId={activeRightPanelSurface?.id ?? null}
            panelRef={panelRef}
            visible={rightPanelOpen}
            keybindings={keybindings}
            configuredPreviewUrls={configuredPreviewUrls}
            filesProject={filesProject}
            availableEditors={availableEditors}
            pendingSurfaceIds={pendingFileSurfaceIds}
            onOpenFile={openFileSurface}
            onPendingChange={handleFilePendingChange}
          />
        </PantherRightPanel>
      ) : null}
    </>
  );
}
