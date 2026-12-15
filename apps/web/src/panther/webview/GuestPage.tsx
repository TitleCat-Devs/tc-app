import { Toolbar, ToolbarButton, ToolbarLink } from "@ui-sdk/react/toolbar";
import { ArrowLeftIcon, ArrowRightIcon, CalendarDaysIcon, ExternalLinkIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "../../components/ui/button";
import { EmptyContent, EmptyTitle } from "../../components/ui/empty";
import { RefreshIcon } from "../../components/ui/refresh-icon";
import { cn } from "../../lib/utils";
import { usePageRefresh } from "../pageShortcuts";
import { PANTHER_PAGE_CONTENT, PantherPage } from "../PantherPage";
import { PantherLink } from "../panel/pantherRouter";
import { openExternalSite } from "../panel/pantherSurface";
import {
  pantherWebviewGoBack,
  pantherWebviewGoForward,
  pantherWebviewReload,
  type PantherWebviewId,
  usePantherWebviewStore,
} from "./pantherWebviewStore";

interface GuestTarget {
  readonly id: PantherWebviewId;
  readonly externalUrl: string;
}

const GUEST_TITLES = { slack: "Slack", calendar: "Calendar" };

function GuestToolbar({ id, externalUrl }: GuestTarget) {
  const history = usePantherWebviewStore((state) => state.ready[id]);
  const failed = usePantherWebviewStore((state) => state.loadFailed[id]);
  return (
    <Toolbar
      aria-label={`${GUEST_TITLES[id]} navigation`}
      data-agent-hidden=""
      loop
      className="flex items-center sm:gap-0.5"
    >
      {id === "calendar" ? (
        <ToolbarLink
          aria-label="Today’s agenda"
          title="Today’s agenda"
          render={
            <Button
              size="sm"
              variant="ghost"
              render={<PantherLink to="/home" search={{ view: "today" }} />}
            />
          }
        >
          <CalendarDaysIcon aria-hidden className="sm:hidden" />
          <span className="hidden sm:inline">Today’s agenda</span>
        </ToolbarLink>
      ) : null}
      <ToolbarButton
        render={<Button size="icon-sm" variant="ghost-muted" />}
        disabled={!history?.back}
        focusableWhenDisabled={false}
        title="Back"
        aria-label="Back"
        onClick={() => pantherWebviewGoBack(id)}
      >
        <ArrowLeftIcon aria-hidden />
      </ToolbarButton>
      <ToolbarButton
        render={<Button size="icon-sm" variant="ghost-muted" />}
        disabled={!history?.forward}
        focusableWhenDisabled={false}
        title="Forward"
        aria-label="Forward"
        onClick={() => pantherWebviewGoForward(id)}
      >
        <ArrowRightIcon aria-hidden />
      </ToolbarButton>
      <ToolbarButton
        render={<Button size="icon-sm" variant="ghost-muted" />}
        disabled={!history && !failed}
        focusableWhenDisabled={false}
        title="Reload"
        aria-label="Reload"
        onClick={() => pantherWebviewReload(id)}
      >
        <RefreshIcon />
      </ToolbarButton>
      <ToolbarLink
        render={<Button size="icon-sm" variant="ghost-muted" render={<a />} />}
        href={externalUrl}
        target="_blank"
        rel="noreferrer"
        onClick={openExternalSite}
        aria-label="Open in browser"
        title="Open in browser"
      >
        <ExternalLinkIcon aria-hidden />
      </ToolbarLink>
    </Toolbar>
  );
}

export function GuestPage({
  id,
  externalUrl,
  children,
}: GuestTarget & { readonly children: ReactNode }) {
  usePageRefresh(() => pantherWebviewReload(id));
  const failed = usePantherWebviewStore((state) => state.loadFailed[id]);
  const title = GUEST_TITLES[id];
  return (
    <PantherPage title={title} actions={<GuestToolbar id={id} externalUrl={externalUrl} />}>
      {failed ? (
        <div
          className={cn(
            PANTHER_PAGE_CONTENT,
            "scrollbar-gutter-both flex min-h-0 flex-1 flex-col items-center justify-center-safe overflow-y-auto py-2 text-center",
          )}
        >
          <EmptyContent>
            <EmptyTitle role="alert">{title} couldn’t load in Panther</EmptyTitle>
            <Button size="sm-touch" variant="outline" onClick={() => pantherWebviewReload(id)}>
              <RefreshIcon />
              Try again
            </Button>
          </EmptyContent>
        </div>
      ) : (
        children
      )}
    </PantherPage>
  );
}
