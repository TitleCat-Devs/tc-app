import { isAtomCommandInterrupted, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  AuthPreviewOperateScope,
  type PreviewSessionSnapshot,
  type WorkBrowserAction,
  type ScopedThreadRef,
} from "@t3tools/contracts";

import { isPreviewAvailableFor } from "../../browser/previewRuntime";
import { openUrlInPreview, type OpenPreviewMutation } from "../../browser/openFileInPreview";
import { addBrowserSurface } from "../../components/preview/addBrowserSurface";
import { toastManager } from "../../components/ui/toast";
import {
  clearThreadPreviewState,
  previewThreadRefsAtom,
  readThreadPreviewState,
  setActivePreviewTab,
} from "../../previewStateStore";
import { useRightPanelStore, type RightPanelSurface } from "../../rightPanelStore";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { previewEnvironment } from "../../state/preview";
import { readEnvironmentScope } from "../../state/session";
import { TITLECAT_SITE_URL, matchingTitlecatTab } from "../titlecat-site/titlecatPreview";
import { titlecatSiteUrl } from "../records/recordLinks";
import { titlecatSessionId } from "../titlecat/titlecatAdmin";
import { requestWorkSite } from "../work-browser/workSite";
import {
  defaultPantherSurfaceTarget,
  pantherSurface,
  parsePantherHref,
  supportsWorkBrowser,
  type PantherLauncherSectionId,
} from "./pantherSurface";
import { isWorkspaceBrowser, workspaceBrowserRef } from "./workspaceBrowser";

export function releaseWorkspaceBrowsers(owner: ScopedThreadRef["threadId"]) {
  for (const ref of appAtomRegistry.get(previewThreadRefsAtom).values()) {
    if (ref.threadId !== owner || !readThreadPreviewState(ref).snapshot) continue;
    clearThreadPreviewState(ref);
    if (readEnvironmentScope(ref.environmentId, AuthPreviewOperateScope)) {
      void runAtomCommand(appAtomRegistry, previewEnvironment.close, {
        environmentId: ref.environmentId,
        input: { threadId: ref.threadId },
      });
    }
  }
}

type BrowserDestination = Extract<WorkBrowserAction, { type: "visit" | "titlecat" }>;

function openWorkspacePreview(
  ref: ScopedThreadRef,
  options: { url?: string; duplicateFrom?: PreviewSessionSnapshot },
) {
  const { environmentId } = ref;
  const { url, duplicateFrom } = options;
  if (
    !isPreviewAvailableFor(environmentId) ||
    !readEnvironmentScope(environmentId, AuthPreviewOperateScope)
  ) {
    if (url) window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  const threadRef = workspaceBrowserRef(environmentId);
  const openPreview: OpenPreviewMutation = (input) =>
    runAtomCommand(appAtomRegistry, previewEnvironment.open, input);
  const opening = url
    ? openUrlInPreview({ threadRef, openPreview, url })
    : addBrowserSurface({ threadRef, openPreview, ...(duplicateFrom ? { duplicateFrom } : {}) });
  void opening.then((result) => {
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add({
        type: "error",
        title: url ? "Couldn’t open TitleCat" : "Couldn’t open a persistent browser",
      });
    }
  });
}

function openBrowser(
  ref: ScopedThreadRef,
  destination?: BrowserDestination,
  reuseExisting = false,
) {
  if (supportsWorkBrowser()) {
    const target = defaultPantherSurfaceTarget("persistent-browser");
    if (destination) requestWorkSite(ref.environmentId, titlecatSessionId(), destination);
    useRightPanelStore.getState().openPanther(ref, target, { preserveExistingHref: true });
    return pantherSurface(target);
  }
  // The puzzle button hands a site to the native browser only. Never replay that
  // request into a preview if the desktop bridge disappeared while it was open.
  if (destination?.type === "visit") return;
  if (!destination) return openWorkspacePreview(ref, {});
  if (reuseExisting) {
    const existing = matchingTitlecatTab(workspaceBrowserRef(ref.environmentId), destination.url);
    if (existing) {
      selectWorkspaceTab(ref, existing);
      return existing;
    }
  }
  openWorkspacePreview(ref, { url: destination.url ?? TITLECAT_SITE_URL });
}

export function visitWorkSite(ref: ScopedThreadRef, url: string) {
  openBrowser(ref, { type: "visit", url, newTab: true });
}

/** Resume the site from the rail and preserve exact destinations from records. */
export function openTitlecatBrowserTab(
  ref: ScopedThreadRef,
  options?: {
    readonly reuseExisting?: boolean;
    readonly url?: string | undefined;
  },
) {
  const url = options?.url ? titlecatSiteUrl(options.url)?.href : undefined;
  return openBrowser(ref, { type: "titlecat", ...(url ? { url } : {}) }, options?.reuseExisting);
}

export function duplicatePersistentBrowser(ref: ScopedThreadRef, surface: RightPanelSurface) {
  if (!isWorkspaceBrowser(surface)) return;
  const snapshot = readThreadPreviewState(workspaceBrowserRef(ref.environmentId)).sessions[
    surface.resourceId
  ];
  if (snapshot) openWorkspacePreview(ref, { duplicateFrom: snapshot });
}

export function openWorkspaceTab(
  ref: ScopedThreadRef,
  section: PantherLauncherSectionId,
  reuseExisting = false,
) {
  if (section === "titlecat") {
    openTitlecatBrowserTab(ref, { reuseExisting });
  } else if (section === "persistent-browser") {
    openBrowser(ref);
  } else {
    useRightPanelStore
      .getState()
      .openPanther(ref, defaultPantherSurfaceTarget(section), { preserveExistingHref: true });
  }
}

export function selectWorkspaceTab(ref: ScopedThreadRef, surface: RightPanelSurface) {
  useRightPanelStore.getState().activateSurface(ref, surface.id);
  if (isWorkspaceBrowser(surface))
    setActivePreviewTab(workspaceBrowserRef(ref.environmentId), surface.resourceId);
}

export function launchWorkspacePage(ref: ScopedThreadRef | null, href: string) {
  if (!ref) return false;
  const section = href === "/titlecat" ? "titlecat" : parsePantherHref(href)?.section;
  if (!section) return false;
  openWorkspaceTab(ref, section, true);
  return true;
}
