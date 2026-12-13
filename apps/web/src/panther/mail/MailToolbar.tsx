import { RotateCwIcon, SquarePenIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { Spinner } from "../../components/ui/spinner";
import { usePageShortcutLabel } from "../pageShortcuts";
import { PageSidebarToggleButton } from "../PantherPage";

export function MailToolbar({
  title,
  scope,
  count,
  hasMore,
  drafts,
  filters,
  search,
  refreshing,
  onRefresh,
  composeLabel = "Compose",
  onCompose,
}: {
  readonly title: string;
  readonly scope: string;
  readonly count: number;
  readonly hasMore: boolean;
  readonly drafts?: boolean;
  readonly filters?: ReactNode;
  readonly search?: ReactNode;
  readonly refreshing?: boolean;
  readonly onRefresh: () => void;
  readonly composeLabel?: string;
  readonly onCompose?: (() => void) | undefined;
}) {
  const shortcut = usePageShortcutLabel("mail", "panther.mail.compose");
  const noun = drafts ? "draft" : "conversation";
  // The pane decides whether the sidebar fits. Only the toolbar contents follow the remaining width.
  return (
    <div className="@container/mailbar shrink-0 border-b bg-card @2xl:[--mail-drawer:none]">
      <div className="flex flex-wrap items-center gap-2 px-3 py-2.5 @2xl/mailbar:flex-nowrap @2xl/mailbar:gap-3 @2xl/mailbar:px-5 @2xl/mailbar:py-3">
        <div className="empty:hidden [display:var(--mail-drawer,flex)]">
          <PageSidebarToggleButton label="Mail folders" />
        </div>
        <div className="min-w-0 flex-1">
          <SharedTooltipTrigger
            label={title}
            render={<h2 className="w-fit max-w-full truncate font-semibold text-base leading-5" />}
          >
            {title}
          </SharedTooltipTrigger>
          <p className="mt-0.5 truncate text-muted-foreground text-xs tabular-nums">
            {scope}
            {count > 0
              ? ` · ${count}${hasMore ? "+" : ""} ${noun}${count === 1 && !hasMore ? "" : "s"}`
              : null}
          </p>
        </div>
        {filters && (
          <div className="order-last w-full @md/mailbar:order-none @md/mailbar:w-auto">
            {filters}
          </div>
        )}
        {search ? (
          <div className="order-last w-full min-w-0 @2xl/mailbar:order-none @2xl/mailbar:w-[36%] @2xl/mailbar:max-w-lg @4xl/mailbar:w-[42%]">
            {search}
          </div>
        ) : null}
        <SharedTooltipTrigger
          side="bottom"
          label="Refresh"
          render={
            <Button
              size="icon"
              variant="ghost-muted"
              aria-label="Refresh"
              disabled={refreshing}
              onClick={onRefresh}
            >
              {refreshing ? <Spinner size="sm" /> : <RotateCwIcon />}
            </Button>
          }
        />
        {onCompose ? (
          <SharedTooltipTrigger
            side="bottom"
            label={shortcut ? `${composeLabel} (${shortcut})` : composeLabel}
            render={
              <Button aria-label={composeLabel} onClick={onCompose}>
                <SquarePenIcon />
                <span className="hidden @lg/mailbar:inline">{composeLabel}</span>
              </Button>
            }
          />
        ) : null}
      </div>
    </div>
  );
}
