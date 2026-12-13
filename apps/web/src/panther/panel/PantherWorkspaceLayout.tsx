import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { AuthPreviewOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import { useLocation, useRouter } from "@tanstack/react-router";
import { FileSearchIcon } from "lucide-react";
import {
  lazy,
  Suspense,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  type ReactNode,
} from "react";

import { usePreviewAvailable } from "../../browser/previewRuntime";
import { RightPanelTabs, type RightPanelTabsHandle } from "../../components/RightPanelTabs";
import { Button } from "../../components/ui/button";
import { SidebarInset } from "../../components/ui/sidebar";
import { isElectron } from "../../env";
import { useRightPanelSurfaceClose } from "../../hooks/useRightPanelSurfaceClose";
import { isEditableFocused } from "../../lib/editableFocus";
import { isPreviewFocused } from "../../lib/previewFocus";
import { useThreadPreviewState } from "../../previewStateStore";
import {
  selectActiveRightPanelSurface,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "../../rightPanelStore";
import { registerCommands, registerMenuAction } from "../../shortcuts/dispatcher";
import { isRightPanelShortcutBlockedByContextMenu } from "../../shortcuts/rightPanelShortcuts";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { overlayOwnsKeys } from "../pageShortcuts";
import { onTitlecatSessionReset } from "../titlecat/titlecatSession";
import { TitlecatSiteFallback } from "../titlecat-site/TitlecatSitePage";
import {
  isTitlecatPreviewSession,
  openTitlecatBrowserTab,
} from "../titlecat-site/openTitlecatBrowser";
import {
  duplicatePersistentBrowser,
  openWorkspaceTab,
  releaseWorkspaceBrowsers,
  selectWorkspaceTab,
} from "./openWorkspaceTab";
import {
  defaultPantherSurfaceTarget,
  parsePantherHref,
  supportsWorkBrowser,
} from "./pantherSurface";
import { PantherRightPanelHost, PantherWorkspaceProvider } from "./PantherSurfaceContent";
import { isWorkspaceBrowser, isWorkspaceOwner } from "./workspaceBrowser";
import {
  isStandaloneWorkspace,
  useStandaloneWorkspaceRef,
  workspaceLocation,
} from "./workspaceNavigation";

const PreviewPanel = lazy(async () => ({
  default: (await import("../../components/preview/PreviewPanel")).PreviewPanel,
}));

export function PantherWorkspaceLayout({ children }: { readonly children: ReactNode }) {
  const standalone = useLocation({
    select: (location) => isStandaloneWorkspace(location.pathname),
  });
  const owner = useStandaloneWorkspaceRef();
  const ownerId = owner?.threadId;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- release this login's desktop and server pages on account change, never on a thread switch
  useEffect(() => {
    if (ownerId) return onTitlecatSessionReset(() => releaseWorkspaceBrowsers(ownerId));
  }, [ownerId]);
  return (
    <PantherWorkspaceProvider>
      {standalone && owner ? <WorkspacePanel owner={owner} /> : children}
    </PantherWorkspaceProvider>
  );
}

function useWorkspaceRoute(owner: ScopedThreadRef, browserAvailable: boolean) {
  const router = useRouter();
  const location = useLocation();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resolve deep links and history, then reflect only user changes on this standalone route back into navigation
  useLayoutEffect(() => {
    const store = useRightPanelStore.getState();
    const target = parsePantherHref(location.href);
    const panel = selectThreadRightPanelState(store.byThreadKey, owner);
    const tabId = location.state.pantherBrowserTabId;
    if (target) {
      const current = panel.surfaces.find((surface) => surface.id === panel.activeSurfaceId);
      if (!panel.isOpen || current?.kind !== "panther" || current.href !== target.href) {
        store.openPanther(owner, target);
      }
    } else if (location.pathname.startsWith("/browser")) {
      const existing = panel.surfaces.find(
        (surface) =>
          isWorkspaceBrowser(surface) &&
          (tabId ? surface.resourceId === tabId : surface.id === panel.activeSurfaceId),
      );
      if (existing) selectWorkspaceTab(owner, existing);
      else {
        void router.navigate({ ...workspaceLocation(owner), replace: true });
        return;
      }
    } else if (supportsWorkBrowser() || browserAvailable) {
      const resumed = openTitlecatBrowserTab(owner, { reuseExisting: true });
      if (resumed) {
        void router.navigate({ ...workspaceLocation(owner, resumed), replace: true });
        return;
      }
    }

    return useRightPanelStore.subscribe((next, previous) => {
      if (!isWorkspaceOwner(owner) || router.latestLocation.href !== location.href) return;
      const active = selectActiveRightPanelSurface(next.byThreadKey, owner);
      const before = selectActiveRightPanelSurface(previous.byThreadKey, owner);
      if (active === before) {
        const key = scopedThreadKey(owner);
        if (
          !location.pathname.startsWith("/titlecat") ||
          next.userActionRevisionByThreadKey[key] === previous.userActionRevisionByThreadKey[key]
        )
          return;
      }
      if (!active) {
        next.openPanther(owner, defaultPantherSurfaceTarget("home"));
        return;
      }
      const destination = workspaceLocation(owner, active);
      if (destination.href === location.href && destination.state.pantherBrowserTabId === tabId)
        return;
      void router.navigate({ ...destination, replace: before?.id === active.id });
    });
  }, [router, location, owner, browserAvailable]);
}

const noop = () => {};

function WorkspacePanel({ owner }: { readonly owner: ScopedThreadRef }) {
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const available = usePreviewAvailable(owner.environmentId);
  const canOperate = useEnvironmentScope(owner.environmentId, AuthPreviewOperateScope);
  const browserAvailable = available && canOperate;
  useWorkspaceRoute(owner, browserAvailable);

  const panel = useRightPanelStore((state) =>
    selectThreadRightPanelState(state.byThreadKey, owner),
  );
  const selected = panel.surfaces.find((surface) => surface.id === panel.activeSurfaceId);
  const preview = useThreadPreviewState(owner);
  const titlecat =
    isWorkspaceBrowser(selected) && isTitlecatPreviewSession(preview.sessions[selected.resourceId]);
  const titlecatRoute = useLocation({
    select: (location) => location.pathname.startsWith("/titlecat"),
  });
  const fallback = titlecatRoute && !titlecat;
  const active = fallback ? undefined : selected;
  const tabs = useRef<RightPanelTabsHandle>(null);
  const close = useRightPanelSurfaceClose({ threadRef: owner, terminalLabelsById: new Map() });
  const closeActive = useEffectEvent(() => {
    if (active && !tabs.current?.closeSelectedTabs()) close.closeSurface(active);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the standalone workspace owns the usual panel close shortcut while ChatView is absent
  useEffect(() => {
    const stop = registerCommands(
      {
        "rightPanel.close": (event) => {
          if (
            overlayOwnsKeys(event) ||
            isRightPanelShortcutBlockedByContextMenu("rightPanel.close")
          )
            return false;
          event.preventDefault();
          if (!event.repeat) closeActive();
        },
      },
      { context: () => ({ rightPanelOpen: true }) },
    );
    const stopMenu = registerMenuAction("rightPanel.close", () => closeActive());
    return () => {
      stop();
      stopMenu();
    };
  }, []);

  return (
    <SidebarInset className="h-svh min-h-0 overflow-hidden overscroll-y-none md:h-dvh">
      <RightPanelTabs
        ref={tabs}
        mode="inline"
        maximized
        workspaceOnly
        keybindings={keybindings}
        getShortcutContext={() => ({
          terminalFocus: false,
          terminalOpen: false,
          previewFocus: isPreviewFocused(),
          previewOpen: isWorkspaceBrowser(active),
          editableFocus: isEditableFocused(document.activeElement),
          isWeb: !isElectron,
          isDesktop: isElectron,
        })}
        surfaces={panel.surfaces}
        selectionScope={owner.environmentId}
        environmentId={owner.environmentId}
        activeSurfaceId={active?.id ?? null}
        pendingSurfaceIds={new Set()}
        previewSessions={preview.sessions}
        desktopByTabId={preview.desktopByTabId}
        terminalLabelsById={new Map()}
        onActivate={(surface) => selectWorkspaceTab(owner, surface)}
        onCloseSurface={close.closeSurface}
        onCloseSelectedSurfaces={close.closeSelectedSurfaces}
        onCloseOtherSurfaces={close.closeOtherSurfaces}
        onCloseSurfacesToRight={close.closeSurfacesToRight}
        onCloseAllSurfaces={close.closeAllSurfaces}
        onMoveSurfaces={(ids, target) =>
          useRightPanelStore.getState().moveSurfaces(owner, ids, target)
        }
        onAddPanther={(section) => openWorkspaceTab(owner, section)}
        onDuplicateBrowser={(surface) => duplicatePersistentBrowser(owner, surface)}
        layoutControls={
          titlecat ? (
            <Button
              size="xs"
              variant="ghost-muted"
              className="[-webkit-app-region:no-drag]"
              onClick={() => openWorkspaceTab(owner, "records")}
            >
              <FileSearchIcon />
              Find records
            </Button>
          ) : null
        }
        browserAvailable={browserAvailable}
        onCopyFilePath={noop}
        onAddBrowser={noop}
        onAddBrowserInProfile={noop}
        onAddTerminal={noop}
        onAddDiff={noop}
        onAddFiles={noop}
        onAddPullRequest={noop}
        onAddPullRequests={noop}
        onAddDevice={noop}
        terminalAvailable={false}
        diffAvailable={false}
        filesAvailable={false}
        pullRequestAvailable={false}
        pullRequestsAvailable={false}
        deviceAvailable={false}
      >
        <PantherRightPanelHost threadRef={owner} composerDraftTarget={null} visible={!fallback} />
        {fallback ? <TitlecatSiteFallback /> : null}
        {isWorkspaceBrowser(active) ? (
          <Suspense fallback={null}>
            <PreviewPanel mode="embedded" threadRef={owner} tabId={active.resourceId} visible />
          </Suspense>
        ) : null}
      </RightPanelTabs>
    </SidebarInset>
  );
}
