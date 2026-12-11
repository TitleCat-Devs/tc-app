import type { ScopedThreadRef } from "@t3tools/contracts";

import { isWorkspacePagePath } from "../PantherWorkspaceNav";
import { openSessionInPanel } from "./sessionPanelStore";

/**
 * A plain click on a session while a Workspace page is open shows it beside the page and returns
 * true. Any modifier, or a click anywhere else, is left to open it as the main view.
 */
export function openBesideWorkspacePage(
  event: Pick<MouseEvent, "button" | "altKey" | "ctrlKey" | "metaKey" | "shiftKey">,
  pathname: string,
  ref: ScopedThreadRef,
): boolean {
  const modified = event.altKey || event.ctrlKey || event.metaKey || event.shiftKey;
  if (event.button !== 0 || modified || !isWorkspacePagePath(pathname)) return false;
  openSessionInPanel(ref);
  return true;
}
