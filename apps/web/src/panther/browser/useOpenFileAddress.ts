import { scopeProjectRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { mediaFileReference } from "@t3tools/client-runtime/media-reference";
import {
  AuthFilesystemReadScope,
  AuthPreviewOperateScope,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import {
  isAbsolutePath,
  isExplicitRelativePath,
  isHostPath,
  isNetworkPath,
  stripSlashPrefixedWindowsDrive,
} from "@t3tools/shared/path";
import { resolveAddressBarInput } from "@t3tools/shared/preview";
import { parseUrl } from "@t3tools/shared/url";
import { useRouter } from "@tanstack/react-router";

import { toastManager } from "../../components/ui/toast";
import {
  rightPanelHostRef,
  selectActiveRightPanelSurface,
  useRightPanelStore,
} from "../../rightPanelStore";
import { readProject, readThreadShell } from "../../state/entities";
import { readEnvironmentScope, readPreparedConnection } from "../../state/session";
import { isThreadRoutePathname } from "../../threadRoutes";

export function isFileAddress(address: string) {
  // An empty search template distinguishes web addresses like //example.com from paths.
  if (address.startsWith("//")) return resolveAddressBarInput(address, "") === "";
  if (isHostPath(address) || isExplicitRelativePath(address) || /^(?:file\s*:|\\)/i.test(address))
    return true;
  if (!/\.html?$/i.test(address) || address.includes(":")) return false;
  return address.includes("/") ? resolveAddressBarInput(address, "") === "" : !/\s/.test(address);
}

function localPath(address: string) {
  if (!/^file:/i.test(address)) return address;
  const url = parseUrl(address);
  if (
    !/^file:\//i.test(address) ||
    !url ||
    url.host ||
    url.search ||
    url.hash ||
    /%2f|%5c/i.test(url.pathname)
  ) {
    return null;
  }
  try {
    return stripSlashPrefixedWindowsDrive(decodeURIComponent(url.pathname));
  } catch {
    return null;
  }
}

function rejectFile(description: string) {
  toastManager.add({ type: "error", title: "Couldn’t open this file", description });
  return true;
}

export function useOpenFileAddress(threadRef: ScopedThreadRef, tabId: string | null) {
  const router = useRouter();
  return (input: string) => {
    const address = input
      .trim()
      .replace(/^(["'])(.*)\1$/, "$2")
      .trim();
    if (!isFileAddress(address)) return false;

    const { environmentId } = threadRef;
    const panels = useRightPanelStore.getState();
    const surface = selectActiveRightPanelSurface(panels.byThreadKey, threadRef);
    if (
      !isThreadRoutePathname(router.latestLocation.pathname, threadRef) ||
      scopedThreadKey(rightPanelHostRef(threadRef)) !== scopedThreadKey(threadRef) ||
      surface?.kind !== "preview" ||
      (surface.resourceId !== null && surface.resourceId !== tabId)
    ) {
      return rejectFile("Open the browser in the project thread that owns this file.");
    }
    if (
      !readEnvironmentScope(environmentId, AuthFilesystemReadScope) ||
      !readEnvironmentScope(environmentId, AuthPreviewOperateScope)
    ) {
      return rejectFile("This connection needs permission to read files and use the browser.");
    }

    const thread = readThreadShell(threadRef);
    const project = thread && readProject(scopeProjectRef(environmentId, thread.projectId));
    if (!project || !readPreparedConnection(environmentId)) {
      return rejectFile("Wait for this thread’s project to connect and try again.");
    }
    const path = localPath(address);
    if (
      !path ||
      !isAbsolutePath(path) ||
      isNetworkPath(path) ||
      /[\x00-\x1f]/.test(path) ||
      !/\.html?$/i.test(path)
    ) {
      return rejectFile("Enter the full path to an .html or .htm file in this workspace.");
    }
    const { relativePath } = mediaFileReference(path, thread.worktreePath ?? project.workspaceRoot);
    // File Preview also accepts absolute paths and expands home directories. Only pass workspace entries.
    if (!relativePath || isHostPath(relativePath.trim())) {
      return rejectFile("Choose an HTML file inside this thread’s workspace.");
    }
    panels.openFile(threadRef, relativePath);
    return true;
  };
}
