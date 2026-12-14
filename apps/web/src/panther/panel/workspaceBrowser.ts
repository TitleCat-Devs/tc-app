import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { type EnvironmentId, type ScopedThreadRef, ThreadId } from "@t3tools/contracts";

import { randomUUID } from "../../lib/utils";
import type { ClosedView, ClosedViewEntry } from "../../closedViewStore";
import type { RightPanelSurface } from "../../rightPanelStore";
import { onTitlecatSessionReset } from "../titlecat/titlecatSession";
import type { PantherSurface } from "./pantherSurface";

// A preview owner, never an orchestration thread or a composer. Rotate it on login so a
// late session event or an old desktop page cannot join another employee's workspace.
const OWNER_PREFIX = "panther-workspace-";
const newOwner = () => ThreadId.make(OWNER_PREFIX + randomUUID());
let owner = newOwner();
onTitlecatSessionReset(() => {
  owner = newOwner();
});

export function workspaceBrowserRef(environmentId: EnvironmentId) {
  return scopeThreadRef(environmentId, owner);
}

export function isWorkspaceOwner(ref: ScopedThreadRef) {
  return ref.threadId === owner;
}

export function isRetiredWorkspaceOwner(ref: ScopedThreadRef) {
  return ref.threadId.startsWith(OWNER_PREFIX) && !isWorkspaceOwner(ref);
}

export function reopenWorkspaceEntry(
  entry: ClosedViewEntry,
  thread: ScopedThreadRef | null,
): ClosedViewEntry {
  if (entry.kind !== "panel-tab" || entry.surface.kind !== "panther") return entry;
  const environmentId = entry.threadRef.environmentId;
  return {
    ...entry,
    threadRef:
      thread?.environmentId === environmentId ? thread : workspaceBrowserRef(environmentId),
  };
}

export function previewCloseConfirmation(
  thread: ScopedThreadRef,
  surfaces: readonly RightPanelSurface[],
  confirm: (ref: ScopedThreadRef, tabs: readonly RightPanelSurface[]) => string | null,
) {
  const mine = surfaces.filter((surface) => !isWorkspaceBrowser(surface));
  const message = mine.length ? confirm(thread, mine) : null;
  if (message || mine.length === surfaces.length) return message;
  return confirm(workspaceBrowserRef(thread.environmentId), surfaces.filter(isWorkspaceBrowser));
}

export function isWorkspaceView(view: ClosedView) {
  return view.kind === "browser"
    ? view.threadRef.threadId.startsWith(OWNER_PREFIX)
    : isWorkspaceSurface(view.surface);
}

export type WorkspaceBrowserSurface = {
  kind: "preview";
  id: `panther:browser:${string}`;
  resourceId: string;
};

export function workspaceBrowserSurface(tabId: string): WorkspaceBrowserSurface {
  return { kind: "preview", id: `panther:browser:${tabId}`, resourceId: tabId };
}

export function isWorkspaceBrowser(
  surface: RightPanelSurface | null | undefined,
): surface is WorkspaceBrowserSurface {
  return surface?.kind === "preview" && surface.id.startsWith("panther:browser:");
}

export function isBrowserForOwner(
  ref: ScopedThreadRef,
  surface: RightPanelSurface | null | undefined,
): surface is Extract<RightPanelSurface, { kind: "preview" }> {
  return surface?.kind === "preview" && isWorkspaceBrowser(surface) === isWorkspaceOwner(ref);
}

export function isWorkspaceSurface(
  surface: RightPanelSurface | null | undefined,
): surface is PantherSurface | WorkspaceBrowserSurface {
  return surface?.kind === "panther" || isWorkspaceBrowser(surface);
}

export function browserOwner(thread: ScopedThreadRef, surface: RightPanelSurface) {
  return isWorkspaceBrowser(surface) ? workspaceBrowserRef(thread.environmentId) : thread;
}

export function workspaceOwnerId() {
  return owner;
}

export function threadPreviewTab(surface: RightPanelSurface | null | undefined) {
  return surface?.kind === "preview" && !isWorkspaceBrowser(surface) ? surface.resourceId : null;
}
