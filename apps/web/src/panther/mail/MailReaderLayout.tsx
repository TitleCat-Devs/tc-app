import type { KeybindingCommand } from "@t3tools/contracts";
import { ArrowLeftIcon, ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Button, InlineButton } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { ItemPresence } from "../links/ItemPresence";
import type { ItemSessionIds } from "../links/itemSessionsStore";
import { usePantherPanelHost } from "../panel/pantherRouter";
import { usePageShortcutLabel } from "../pageShortcuts";

export function ToolbarButton({
  label,
  command,
  disabled,
  onClick,
  children,
}: {
  readonly label: string;
  readonly command?: KeybindingCommand;
  readonly disabled?: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  const shortcut = usePageShortcutLabel("mail", command ?? null);
  return (
    <SharedTooltipTrigger
      label={shortcut ? `${label} · ${shortcut}` : label}
      side="bottom"
      render={
        <Button
          size="icon-sm"
          variant="ghost-muted"
          aria-label={label}
          disabled={disabled}
          onClick={onClick}
        />
      }
    >
      {children}
    </SharedTooltipTrigger>
  );
}

export function ReaderToolbar({
  inbox,
  onBack,
  onPrevious,
  onNext,
  position,
  children,
}: {
  readonly inbox: boolean;
  readonly onBack: () => void;
  readonly onPrevious: (() => void) | undefined;
  readonly onNext: (() => void) | undefined;
  readonly position?: ReactNode;
  readonly children?: ReactNode;
}) {
  const shortcut = usePageShortcutLabel("mail", "panther.mail.backToList");
  const back = inbox ? "Back to Inbox" : "Back to list";
  return (
    <div className="flex min-h-11 shrink-0 items-center border-b px-1 text-sm @sm/reader:gap-1 @sm/reader:px-3 @2xl/reader:px-5">
      <div className="mx-1 flex items-center @sm/reader:me-2">
        <SharedTooltipTrigger
          side="bottom"
          label={shortcut ? `${back} · ${shortcut}` : back}
          render={<InlineButton aria-label={back} onClick={onBack} />}
        >
          <ArrowLeftIcon className="size-4 text-info-foreground" />
          {inbox ? "Inbox" : "Back"}
        </SharedTooltipTrigger>
      </div>
      {children}
      {position || onPrevious || onNext ? (
        <div className="ms-auto flex items-center">
          {position && (
            <span className="me-2 hidden text-muted-foreground text-xs tabular-nums @lg/reader:inline">
              {position}
            </span>
          )}
          <ToolbarButton
            label="Newer conversation"
            command="panther.mail.previous"
            disabled={!onPrevious}
            onClick={() => onPrevious?.()}
          >
            <ChevronLeftIcon />
          </ToolbarButton>
          <ToolbarButton
            label="Older conversation"
            command="panther.mail.next"
            disabled={!onNext}
            onClick={() => onNext?.()}
          >
            <ChevronRightIcon />
          </ToolbarButton>
        </div>
      ) : null}
    </div>
  );
}

export function ReaderContent({
  subject,
  conversationId,
  labels,
  actions,
  children,
}: {
  readonly subject: string;
  readonly conversationId: ItemSessionIds;
  readonly labels?: ReactNode;
  readonly actions: ReactNode;
  readonly children: ReactNode;
}) {
  const panel = usePantherPanelHost();
  return (
    <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-3xl px-3 pt-4 pb-8 @sm/reader:px-4 @lg/reader:px-6 @lg/reader:pt-6 @2xl/reader:px-8">
        <header className="border-b pb-3 @lg/reader:pb-4">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
            <h2 className="min-w-0 text-balance text-lg leading-snug font-semibold tracking-tight wrap-anywhere @lg/reader:text-xl">
              {subject || "(no subject)"}
            </h2>
            {labels}
            {panel?.active !== false && conversationId && <ItemPresence itemId={conversationId} />}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-x-1.5 gap-y-2 empty:hidden @lg/reader:mt-3">
            {actions}
          </div>
        </header>
        {children}
      </div>
    </div>
  );
}
