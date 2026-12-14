import type { ScopedThreadRef } from "@t3tools/contracts";
import { beforeWorkspaceClose } from "./workspaceClose";
import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";

import type { ThreadRightPanelState, useRightPanelStore } from "../../rightPanelStore";
import { isThreadRoutePathname } from "../../threadRoutes";
import { titlecatSessionId } from "../titlecat/titlecatAdmin";
import { onTitlecatSessionReset } from "../titlecat/titlecatSession";
import {
  isWorkspaceBrowser,
  isWorkspaceSurface,
  type WorkspaceBrowserSurface,
} from "./workspaceBrowser";
import {
  defaultPantherSurfaceTarget,
  pantherSurface,
  type PantherSurface,
  type PantherSurfaceTarget,
} from "./pantherSurface";

type Panels = Record<string, ThreadRightPanelState>;
type WorkspacePanel = ThreadRightPanelState & {
  surfaces: (PantherSurface | WorkspaceBrowserSurface)[];
  preferThread?: true;
  pantherSessionId?: string;
};

// A scoped thread key always starts with a nonempty environment id. The leading ":" keeps
// workspace panels outside that namespace, including when a draft is promoted or deleted.
const PREFIX = ":panther:";

function isWorkspacePanelKey(key: string) {
  return key.startsWith(PREFIX);
}

export function workspaceSessionTag() {
  const id = typeof window === "undefined" ? null : titlecatSessionId();
  return id ? { pantherSessionId: id } : {};
}

// A browser can restart under a different login without this tab observing sign-out.
export function onWorkspaceReset(reset: (stale: (entry: object) => boolean) => void) {
  onTitlecatSessionReset(() => reset(() => true));
  if (typeof window === "undefined") return;
  const id = titlecatSessionId();
  reset((entry) => !id || !("pantherSessionId" in entry) || entry.pantherSessionId !== id);
}

export function resetWorkspacePanelsOnSessionChange(store: typeof useRightPanelStore) {
  onWorkspaceReset((stale) => {
    const panels = Object.entries(store.getState().byThreadKey);
    const remaining = panels.filter(([key, panel]) => !isWorkspacePanelKey(key) || !stale(panel));
    if (remaining.length !== panels.length) {
      store.setState({ byThreadKey: Object.fromEntries(remaining) });
    }
  });
}

type PanelUpdate = (panel: ThreadRightPanelState) => ThreadRightPanelState;
type WorkspacePatch = { readonly href?: string; readonly title?: string | undefined };

export interface WorkspacePanelActions {
  openPanther: (
    ref: ScopedThreadRef,
    target: PantherSurfaceTarget,
    options?: { readonly preserveExistingHref?: boolean },
  ) => void;
  updatePantherSurface: (ref: ScopedThreadRef, surfaceId: string, patch: WorkspacePatch) => void;
}

export function workspacePanelActions(
  commit: (ref: ScopedThreadRef, update: PanelUpdate, open?: PantherSurface) => void,
  activate: (ref: ScopedThreadRef, id: string) => void,
): WorkspacePanelActions {
  const change = (
    ref: ScopedThreadRef,
    id: string,
    patch: WorkspacePatch,
    open?: PantherSurface,
  ) => {
    const update = () => commit(ref, (panel) => updateWorkspaceTab(panel, id, patch), open);
    if (!patch.href) return update();
    beforeWorkspaceClose(
      ref.environmentId,
      [{ id }],
      update,
      (blocked) => activate(ref, blocked),
      patch.href,
    );
  };
  return {
    openPanther(ref, target, options) {
      const tab = pantherSurface(target);
      if (options?.preserveExistingHref) return commit(ref, (panel) => panel, tab);
      change(ref, tab.id, tab, tab);
    },
    updatePantherSurface: change,
  };
}

function updateWorkspaceTab(
  current: ThreadRightPanelState,
  surfaceId: string,
  patch: WorkspacePatch,
): ThreadRightPanelState {
  const tab = current.surfaces.find((surface) => surface.id === surfaceId);
  if (tab?.kind !== "panther") return current;
  const href = patch.href ?? tab.href;
  const title =
    "title" in patch || href !== tab.href ? patch.title?.trim() || undefined : tab.title;
  if (tab.href === href && tab.title === title) return current;
  const updated = pantherSurface({ section: tab.section, href, title });
  return {
    ...current,
    surfaces: current.surfaces.map((surface) => (surface === tab ? updated : surface)),
  };
}

function workspaceKey(threadKey: string) {
  return PREFIX + threadKey.slice(0, threadKey.indexOf(":"));
}

// Zustand selectors must return the same object until one of these two panels changes.
const composed = new WeakMap<
  ThreadRightPanelState,
  WeakMap<ThreadRightPanelState, ThreadRightPanelState>
>();

export function selectPanelByKey(
  panels: Panels,
  threadKey: string,
): ThreadRightPanelState | undefined {
  const local = panels[threadKey];
  const workspace = panels[workspaceKey(threadKey)] as WorkspacePanel | undefined;
  if (!workspace?.surfaces.length) return local;
  const cacheKey = local ?? workspace;
  let byLocal = composed.get(workspace);
  if (!byLocal) {
    byLocal = new WeakMap();
    composed.set(workspace, byLocal);
  }
  const cached = byLocal.get(cacheKey);
  if (cached) return cached;
  const { maximized: _maximized, ...rest } = local ?? { maximized: undefined };
  const front =
    workspace.preferThread && local?.activeSurfaceId && (local.isOpen || !workspace.isOpen)
      ? local
      : workspace;
  const panel: ThreadRightPanelState = {
    ...rest,
    isOpen: front.isOpen,
    activeSurfaceId: front.activeSurfaceId,
    surfaces: local ? [...workspace.surfaces, ...local.surfaces] : workspace.surfaces,
    ...(front.maximized ? { maximized: true } : {}),
  };
  byLocal.set(cacheKey, panel);
  return panel;
}

function retainedId(surfaces: ThreadRightPanelState["surfaces"], id: string | null | undefined) {
  return id && surfaces.some((surface) => surface.id === id) ? id : (surfaces[0]?.id ?? null);
}

// A workspace browser keeps its page through thread switches. Its runtime id cannot
// restore that page after a restart, and we never serialize a replacement URL.
export function persistWorkspacePanel(key: string, panel: ThreadRightPanelState) {
  if (!isWorkspacePanelKey(key) || !panel.surfaces.some(isWorkspaceBrowser)) return panel;
  const surfaces = panel.surfaces.filter((surface) => !isWorkspaceBrowser(surface));
  return {
    ...panel,
    surfaces,
    activeSurfaceId: retainedId(surfaces, panel.activeSurfaceId),
    isOpen: surfaces.length > 0 && panel.isOpen,
  };
}

/** Split a normal T3 tab mutation back into its workspace and thread owners. */
export function writeWorkspacePanel(
  panels: Panels,
  threadKey: string,
  current: ThreadRightPanelState,
  next: ThreadRightPanelState,
): ThreadRightPanelState {
  const key = workspaceKey(threadKey);
  const workspace = panels[key] as WorkspacePanel | undefined;
  if (!workspace && !next.surfaces.some(isWorkspaceSurface)) return next;

  const local = panels[threadKey];
  const tabs = next.surfaces.filter(isWorkspaceSurface);
  const tools = next.surfaces.filter((surface) => !isWorkspaceSurface(surface));
  const wasWorkspace = current.activeSurfaceId?.startsWith("panther:") === true;
  const isWorkspace = next.activeSurfaceId?.startsWith("panther:") === true;
  const selectionChanged =
    current.activeSurfaceId !== next.activeSurfaceId || current.isOpen !== next.isOpen;
  // A workspace preview can close in the background while a thread tool has focus.
  const lostSelection =
    wasWorkspace && isWorkspace && !tabs.some((tab) => tab.id === current.activeSurfaceId);
  const preferThread = selectionChanged && !lostSelection ? !isWorkspace : workspace?.preferThread;
  const workspaceMaximized = isWorkspace && wasWorkspace ? next.maximized : workspace?.maximized;
  const localMaximized = !isWorkspace && !wasWorkspace ? next.maximized : local?.maximized;
  const shared: WorkspacePanel = {
    surfaces: tabs,
    activeSurfaceId: isWorkspace
      ? next.activeSurfaceId
      : retainedId(tabs, workspace?.activeSurfaceId),
    isOpen:
      tabs.length > 0 &&
      (isWorkspace || (current.isOpen && !next.isOpen) ? next.isOpen : workspace?.isOpen === true),
    ...(workspaceMaximized ? { maximized: true } : {}),
    ...(preferThread ? { preferThread: true } : {}),
    ...(workspace?.pantherSessionId
      ? { pantherSessionId: workspace.pantherSessionId }
      : workspaceSessionTag()),
  };
  const { maximized: _maximized, ...rest } = next;
  const thread: ThreadRightPanelState = {
    ...rest,
    surfaces: tools,
    activeSurfaceId: isWorkspace ? retainedId(tools, local?.activeSurfaceId) : next.activeSurfaceId,
    isOpen: isWorkspace ? tools.length > 0 && local?.isOpen === true : next.isOpen,
    ...(localMaximized ? { maximized: true } : {}),
  };

  // Changing a thread-local tool must not invalidate selectors in every other thread.
  const unchanged =
    workspace &&
    workspace.activeSurfaceId === shared.activeSurfaceId &&
    workspace.isOpen === shared.isOpen &&
    workspace.maximized === shared.maximized &&
    workspace.preferThread === shared.preferThread &&
    workspace.pantherSessionId === shared.pantherSessionId &&
    workspace.surfaces.length === tabs.length &&
    workspace.surfaces.every((surface, index) => surface === tabs[index]);
  if (!unchanged) {
    if (tabs.length || workspaceMaximized) panels[key] = shared;
    else delete panels[key];
  }
  return thread;
}

/** Older builds copied a full snapshot on each thread switch. Never union those stale copies. */
export function migrateWorkspacePanels(panels: Panels, persistedState: object) {
  const saved = persistedState as {
    byThreadKey?: Record<string, WorkspacePanel>;
    terminalObservationsByThreadKey?: Record<string, { snapshotId: string; ids: string[] }>;
  };
  const migrated: Panels = {};
  const owner = workspaceSessionTag();
  const location = typeof window === "undefined" ? undefined : window.location;
  const pathname =
    location && window.desktopBridge && location.hash?.startsWith("#/")
      ? location.hash.slice(1).split(/[?#]/)[0]!
      : (location?.pathname ?? "");
  let activeKey: string | null = null;
  for (const [threadKey, panel] of Object.entries(panels)) {
    if (isWorkspacePanelKey(threadKey)) {
      const metadata = saved.byThreadKey?.[threadKey];
      migrated[threadKey] = {
        ...panel,
        ...(typeof metadata?.pantherSessionId === "string"
          ? { pantherSessionId: metadata.pantherSessionId }
          : {}),
        ...(metadata?.preferThread === true ? { preferThread: true } : {}),
      };
      continue;
    }
    const key = workspaceKey(threadKey);
    const tabs = panel.surfaces.filter((surface) => surface.kind === "panther");
    const active = panel.activeSurfaceId?.startsWith("panther:") === true;
    // Prefer the open route, even if it has no workspace tabs. Older snapshots have no timestamp.
    if (!panels[key] && activeKey !== key) {
      const ref = pathname && parseScopedThreadKey(threadKey);
      if (ref && isThreadRoutePathname(pathname, ref)) activeKey = key;
      if (tabs.length) {
        migrated[key] = {
          // Old copies had no account binding. Keep the sections, never another login's details.
          surfaces: tabs.map((tab) => pantherSurface(defaultPantherSurfaceTarget(tab.section))),
          ...owner,
          isOpen: panel.isOpen,
          activeSurfaceId: retainedId(tabs, panel.activeSurfaceId),
          ...(active && panel.maximized ? { maximized: true } : {}),
          ...(!active ? { preferThread: true } : {}),
        };
      } else if (activeKey === key) {
        delete migrated[key];
      }
    }
    if (!tabs.length) {
      migrated[threadKey] = panel;
      continue;
    }
    const tools = panel.surfaces.filter((surface) => surface.kind !== "panther");
    if (tools.length || panel.dismissedDeviceSurfaceIds?.length || panel.proactiveDiffTurnId) {
      const { maximized: _maximized, ...rest } = panel;
      migrated[threadKey] = {
        ...rest,
        surfaces: tools,
        isOpen: !active && panel.isOpen,
        activeSurfaceId: retainedId(tools, panel.activeSurfaceId),
        ...(!active && panel.maximized ? { maximized: true } : {}),
      };
    }
  }
  // v17 already persisted the baseline needed to detect terminals closed during the upgrade.
  const terminalObservationsByThreadKey = Object.fromEntries(
    Object.entries(saved.terminalObservationsByThreadKey ?? {}).filter(
      ([, value]) =>
        typeof value?.snapshotId === "string" &&
        Array.isArray(value.ids) &&
        value.ids.every((id) => typeof id === "string"),
    ),
  );
  return { byThreadKey: migrated, terminalObservationsByThreadKey };
}
