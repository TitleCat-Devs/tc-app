import type { KeybindingCommand } from "@t3tools/contracts";
import { Toolbar, ToolbarButton as ToolbarItem } from "@ui-sdk/react/toolbar";
import { ArrowLeftIcon, ChevronLeftIcon, ChevronRightIcon, ImageIcon } from "lucide-react";
import { createContext, type ReactNode, useState } from "react";
import { onTitlecatSessionReset } from "../titlecat/titlecatSession";

import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { ItemPresence } from "../links/ItemPresence";
import type { ItemSessionIds } from "../links/itemSessionsStore";
import { usePantherPanelHost } from "../panel/pantherRouter";
import { usePageShortcutLabel } from "../pageShortcuts";
import { PANTHER_PAGE_CONTENT } from "../PantherPage";
import { IconAction } from "../ui/IconAction";

export function ToolbarButton({
  label,
  command,
  disabled = false,
  confirm,
  onClick,
  children,
}: {
  readonly label: string;
  readonly command?: KeybindingCommand;
  readonly disabled?: boolean;
  readonly confirm?: string;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  const shortcut = usePageShortcutLabel("mail", command ?? null);
  return (
    <SharedTooltipTrigger
      label={shortcut ? `${label} · ${shortcut}` : label}
      side="bottom"
      render={
        <ToolbarItem
          render={<Button size="icon-sm" variant="ghost-muted" />}
          aria-label={label}
          data-agent-confirm={confirm}
          disabled={disabled}
          focusableWhenDisabled={false}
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
    <Toolbar
      aria-label="Conversation"
      className={`${PANTHER_PAGE_CONTENT} flex min-h-11 shrink-0 flex-wrap items-center border-b py-1.5 text-sm @md/reader:gap-1 pointer-coarse:gap-3 sm:pointer-coarse:gap-4`}
    >
      <SharedTooltipTrigger
        side="bottom"
        label={shortcut ? `${back} · ${shortcut}` : back}
        render={
          <ToolbarItem
            render={<Button size="sm" variant="ghost" />}
            aria-label={back}
            onClick={onBack}
          />
        }
      >
        <ArrowLeftIcon className="text-info-foreground" />
        <span className="hidden @md/reader:inline pointer-coarse:inline">Back</span>
      </SharedTooltipTrigger>
      {children}
      {position || onPrevious || onNext ? (
        <div className="ms-auto flex items-center @sm/reader:gap-1 pointer-coarse:gap-3 sm:pointer-coarse:gap-4">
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
    </Toolbar>
  );
}

const threadsShowingImages = new Set<string>();
onTitlecatSessionReset(() => threadsShowingImages.clear());

export const MailImageContext = createContext<{
  readonly showImages: boolean;
  readonly reportBlockedImages: (id: string, blocked: boolean) => void;
} | null>(null);

export function ReaderContent({
  imageKey,
  subject,
  conversationId,
  labels,
  actions,
  children,
}: {
  readonly imageKey: string;
  readonly subject: string;
  readonly conversationId: ItemSessionIds;
  readonly labels?: ReactNode;
  readonly actions: ReactNode;
  readonly children: ReactNode;
}) {
  const panel = usePantherPanelHost();
  const [showImages, setShowImages] = useState(() => threadsShowingImages.has(imageKey));
  const [blockedImages, setBlockedImages] = useState<ReadonlySet<string>>(() => new Set());
  const reportBlockedImages = (messageId: string, blocked: boolean) =>
    setBlockedImages((current) => {
      if (current.has(messageId) === blocked) return current;
      const next = new Set(current);
      if (blocked) next.add(messageId);
      else next.delete(messageId);
      return next;
    });
  const revealImages = () => {
    threadsShowingImages.add(imageKey);
    setShowImages(true);
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className={`${PANTHER_PAGE_CONTENT} pt-4 pb-8 @lg/reader:pt-6`}>
        <header className="flex flex-wrap items-start gap-x-3 gap-y-2 border-b pb-3 @lg/reader:pb-4">
          <div className="flex min-h-8 min-w-0 grow basis-40 flex-wrap items-center gap-x-2 gap-y-1.5">
            <h2 className="min-w-0 text-balance text-lg leading-snug font-semibold tracking-tight wrap-anywhere @lg/reader:text-xl">
              {subject || "(no subject)"}
            </h2>
            {labels}
            {panel?.active !== false && conversationId && <ItemPresence itemId={conversationId} />}
          </div>
          <div className="ms-auto flex max-w-full flex-wrap items-center gap-1 empty:hidden pointer-coarse:gap-2 sm:pointer-coarse:gap-3">
            {actions}
            {!showImages && blockedImages.size > 0 ? (
              <ShowMailImages onClick={revealImages} />
            ) : null}
          </div>
        </header>
        <MailImageContext value={{ showImages, reportBlockedImages }}>{children}</MailImageContext>
      </div>
    </div>
  );
}

export function ShowMailImages({ onClick }: { readonly onClick: () => void }) {
  return (
    <IconAction
      label="Show images"
      tooltip="Show remote images in this conversation. The sender may learn that you opened the email."
      onClick={onClick}
    >
      <ImageIcon />
    </IconAction>
  );
}
