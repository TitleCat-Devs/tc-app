import { useAtomValue } from "@effect/atom-react";
import {
  AuthPreviewOperateScope,
  type EnvironmentId,
  type PreviewSessionSnapshot,
} from "@t3tools/contracts";
import { faviconUrlForOrigin } from "@t3tools/shared/favicon";
import { ExternalLinkIcon, FileSearchIcon, Globe2Icon, PlusIcon, XIcon } from "lucide-react";
import { useEffect, useRef } from "react";

import { usePreviewAvailable } from "../../browser/previewRuntime";
import { closePreviewSession } from "../../components/preview/closePreviewSession";
import { FaviconImage } from "../../components/preview/PreviewFaviconIcon";
import { PreviewPanel } from "../../components/preview/PreviewPanel";
import { usePreviewSession } from "../../components/preview/usePreviewSession";
import { Button } from "../../components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../../components/ui/empty";
import { SidebarInset } from "../../components/ui/sidebar";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import { isElectron } from "../../env";
import { cn } from "../../lib/utils";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { setActivePreviewTab, useThreadPreviewState } from "../../previewStateStore";
import { previewEnvironment } from "../../state/preview";
import { primaryEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { PantherPage } from "../PantherPage";
import { PantherLink } from "../panel/pantherRouter";
import {
  isTitlecatPreviewSession,
  openTitlecatBrowserTab,
  TITLECAT_SITE_URL,
  titlecatPageThreadRef,
} from "./openTitlecatBrowser";

function tabLabel(snapshot: PreviewSessionSnapshot): string {
  const title = snapshot.navStatus._tag !== "Idle" ? snapshot.navStatus.title?.trim() : "";
  if (title) return title;
  if (snapshot.navStatus._tag !== "Idle") {
    const parsed = URL.parse(snapshot.navStatus.url);
    if (parsed?.hostname) return parsed.hostname;
  }
  return "TitleCat";
}

function tabFaviconSources(
  snapshot: PreviewSessionSnapshot,
  desktopFavicon?: string | null,
): ReadonlyArray<string | null | undefined> {
  const originFavicon =
    snapshot.navStatus._tag !== "Idle"
      ? (() => {
          const parsed = URL.parse(snapshot.navStatus.url);
          return parsed ? faviconUrlForOrigin(parsed.origin) : null;
        })()
      : null;
  return [desktopFavicon, originFavicon];
}

/**
 * Full-page TitleCat browser route (`/titlecat`). Reuses T3's integrated multi-tab browser so links
 * open new tabs with a full address bar and controls.
 */
export function TitlecatSitePage() {
  const environmentId = useAtomValue(primaryEnvironmentIdAtom);
  if (environmentId === null) {
    return <TitlecatExternalFallback />;
  }
  return <TitlecatBrowserPage environmentId={environmentId} />;
}

function TitlecatBrowserPage({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const browserAvailable = usePreviewAvailable(environmentId);
  const canOperatePreview = useEnvironmentScope(environmentId, AuthPreviewOperateScope);
  if (!browserAvailable || !canOperatePreview) {
    return <TitlecatExternalFallback />;
  }
  return <TitlecatBrowserWorkspace environmentId={environmentId} />;
}

function TitlecatBrowserWorkspace({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const threadRef = titlecatPageThreadRef(environmentId);
  usePreviewSession(threadRef);
  const preview = useThreadPreviewState(threadRef);
  const closePreview = useAtomCommand(previewEnvironment.close, { reportFailure: false });
  const sessions = Object.values(preview.sessions);
  const activeTabId =
    preview.activeTabId && preview.sessions[preview.activeTabId]
      ? preview.activeTabId
      : (sessions[0]?.tabId ?? null);
  const autoOpenedRef = useRef(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens an initial TitleCat browser tab once on first visit to /titlecat
  useEffect(() => {
    if (autoOpenedRef.current || !preview.listLoaded || sessions.length > 0) return;
    autoOpenedRef.current = true;
    openTitlecatBrowserTab(threadRef);
  }, [preview.listLoaded, sessions.length, threadRef]);

  return (
    <SidebarInset
      {...workspaceAreaProps("conversation", 1, "TitleCat browser")}
      className="h-dvh min-h-0 flex-col overflow-hidden overscroll-y-none"
    >
      <WorkspacePageHeader electron={isElectron} className="gap-1.5 border-b bg-background">
        <div
          role="tablist"
          aria-label="TitleCat tabs"
          className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [-webkit-app-region:no-drag]"
        >
          {sessions.map((snapshot) => {
            const active = snapshot.tabId === activeTabId;
            const desktop = preview.desktopByTabId[snapshot.tabId];
            const label = tabLabel(snapshot);
            const faviconSources = tabFaviconSources(snapshot, desktop?.favicon?.dataUrl);
            return (
              <div
                key={snapshot.tabId}
                className={cn(
                  "group flex h-7 max-w-52 shrink-0 items-center gap-1 rounded-md border px-2 text-xs transition-colors",
                  active
                    ? "border-border bg-accent text-foreground"
                    : "border-transparent text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                )}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={active}
                  className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                  onClick={() => setActivePreviewTab(threadRef, snapshot.tabId)}
                >
                  <FaviconImage
                    sources={faviconSources}
                    fallback={<Globe2Icon className="size-3.5 shrink-0 opacity-70" />}
                    className="size-3.5 shrink-0 rounded-xs object-contain"
                  />
                  <span className="truncate">{label}</span>
                </button>
                <button
                  type="button"
                  aria-label={`Close ${label}`}
                  className="inline-flex size-4 shrink-0 items-center justify-center rounded opacity-60 hover:bg-background/60 hover:opacity-100"
                  onClick={() =>
                    void closePreviewSession({
                      threadRef,
                      tabId: snapshot.tabId,
                      snapshot,
                      closePreview,
                    })
                  }
                >
                  <XIcon className="size-3" />
                </button>
              </div>
            );
          })}
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="New TitleCat tab"
            onClick={() => openTitlecatBrowserTab(threadRef)}
          >
            <PlusIcon />
          </Button>
        </div>
        {activeTabId && isTitlecatPreviewSession(preview.sessions[activeTabId]) ? (
          <div className="shrink-0 [-webkit-app-region:no-drag]">
            <Button size="xs" variant="ghost-muted" render={<PantherLink to="/records" />}>
              <FileSearchIcon />
              Find records
            </Button>
          </div>
        ) : null}
      </WorkspacePageHeader>
      <div className="flex min-h-0 flex-1 flex-col">
        <PreviewPanel mode="embedded" threadRef={threadRef} tabId={activeTabId} visible />
      </div>
    </SidebarInset>
  );
}

function TitlecatExternalFallback() {
  return (
    <PantherPage title="TitleCat">
      <Empty className="flex-1">
        <EmptyHeader>
          <EmptyTitle>TitleCat files</EmptyTitle>
          <EmptyDescription>
            Search records here in Panther or open the full TitleCat site in a new tab.
          </EmptyDescription>
        </EmptyHeader>
        <div className="flex flex-wrap justify-center gap-2">
          <Button size="sm" render={<PantherLink to="/records" />}>
            <FileSearchIcon />
            Find records
          </Button>
          <Button
            size="sm"
            variant="outline"
            render={<a href={TITLECAT_SITE_URL} target="_blank" rel="noreferrer" />}
          >
            Open TitleCat
            <ExternalLinkIcon />
          </Button>
        </div>
      </Empty>
    </PantherPage>
  );
}
