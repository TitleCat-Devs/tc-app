import type { ScopedThreadRef } from "@t3tools/contracts";

import { isWorkspacePagePath } from "../PantherWorkspaceNav";
import { openSessionInPanel, readPantherPanelRef } from "./sessionPanelStore";

/**
 * A plain click on a session while a Workspace page is open shows it beside the page and returns
 * true. Any modifier, a remote environment, or a click anywhere else opens it as the main view.
 */
export function openBesideWorkspacePage(
  event: Pick<MouseEvent, "button" | "altKey" | "ctrlKey" | "metaKey" | "shiftKey">,
  pathname: string,
  ref: ScopedThreadRef,
): boolean {
  const modified = event.altKey || event.ctrlKey || event.metaKey || event.shiftKey;
  if (event.button !== 0 || modified || !isWorkspacePagePath(pathname)) return false;
  const panelRef = readPantherPanelRef();
  if (panelRef !== null && panelRef.environmentId !== ref.environmentId) return false;
  openSessionInPanel(ref);
  return true;
}
