import {
  ArchiveIcon,
  ArrowLeftIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ForwardIcon,
  ImageIcon,
  InboxIcon,
  MailIcon,
  MailOpenIcon,
  OctagonAlertIcon,
  PencilIcon,
  ReplyAllIcon,
  ReplyIcon,
  StarIcon,
  TagIcon,
  Trash2Icon,
  Undo2Icon,
} from "lucide-react";
import type { KeybindingCommand } from "@t3tools/contracts";
import { type ReactNode, useState } from "react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuPopup,
  MenuTrigger,
} from "../../components/ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { onTitlecatSessionReset } from "../titlecat/titlecatSession";
import { MailAgentActions } from "./MailAgentActions";
import { usePageShortcutLabel } from "../pageShortcuts";
import { mailReplySource } from "./AgentReply";
import { mailThreadObject } from "./agentPrompt";
import type { ReplyMode } from "./compose";
import type { GmailLabel, GmailThread } from "./gmailApi";
import { MailComposer } from "./MailComposer";
import { gmailThreadRef } from "./mailModel";
import type { ComposeRequest } from "./personalDraft";
import { MailMessageView, SenderAvatar } from "./MailMessageView";
import { displayName, type ParsedMessage } from "./mime";
import { presentRefs, sentryIssueRef } from "../links/itemRef";
import { isSentryMail, sentryIssueFromMail } from "./sentryIssue";

export interface ThreadActions {
  readonly archive: () => void;
  readonly moveToInbox: () => void;
  readonly trash: () => void;
  readonly restore: () => void;
  readonly toggleSpam: () => void;
  readonly toggleRead: () => void;
  readonly toggleStar: () => void;
  readonly toggleLabel: (labelId: string) => void;
}

function ToolbarButton({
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
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={label}
            disabled={disabled}
            onClick={onClick}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipPopup>
        {label}
        {shortcut ? <span className="ms-2 text-muted-foreground">{shortcut}</span> : null}
      </TooltipPopup>
    </Tooltip>
  );
}

const threadsShowingImages = new Set<string>();
onTitlecatSessionReset(() => threadsShowingImages.clear());

export function MailReader({
  thread,
  messages,
  labels,
  myEmail,
  composer,
  hiddenDraftIds,
  actions,
  position,
  onBack,
  onPrevious,
  onNext,
  onReply,
  onEditDraft,
  onCloseComposer,
  onComposerSaved,
  onSent,
}: {
  readonly thread: GmailThread;
  readonly messages: readonly ParsedMessage[];
  readonly labels: ReadonlyMap<string, GmailLabel>;
  readonly myEmail: string;
  readonly composer: ComposeRequest | null;
  readonly hiddenDraftIds: ReadonlySet<string>;
  readonly actions: ThreadActions;
  readonly position?: {
    readonly index: number;
    readonly total: number;
    readonly hasMore: boolean;
  };
  readonly onBack: () => void;
  readonly onPrevious?: () => void;
  readonly onNext?: () => void;
  /** `text` goes above the quote of an unsent reply. */
  readonly onReply: (mode: ReplyMode, message?: ParsedMessage, text?: string) => void;
  readonly onEditDraft: (message: ParsedMessage) => void;
  readonly onCloseComposer: () => void;
  readonly onComposerSaved: Parameters<typeof MailComposer>[0]["onSaved"];
  readonly onSent: () => void;
}) {
  const visible = messages.filter(
    (message) => !(message.labelIds.includes("DRAFT") && hiddenDraftIds.has(message.id)),
  );
  const sent = visible.filter((message) => !message.labelIds.includes("DRAFT"));
  const labelIds = new Set(messages.flatMap((message) => message.labelIds));
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () =>
      new Set(
        sent
          .filter(
            (message, index) => index === sent.length - 1 || message.labelIds.includes("UNREAD"),
          )
          .map((message) => message.id),
      ),
  );
  const toggle = (id: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const imageKey = JSON.stringify([myEmail, thread.id]);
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

  const subject = messages[0]?.subject || "(no subject)";
  const trashed = labelIds.has("TRASH");
  const spam = labelIds.has("SPAM");
  const starred = labelIds.has("STARRED");
  const unread = labelIds.has("UNREAD");
  const userLabels = [...labels.values()]
    .filter((label) => label.type === "user")
    .toSorted((left, right) => left.name.localeCompare(right.name));
  const shownLabels = userLabels.filter((label) => labelIds.has(label.id));

  const lastSent = sent.at(-1);
  const replyTo =
    lastSent?.from && lastSent.from.email.toLowerCase() !== myEmail.toLowerCase()
      ? lastSent.from
      : (lastSent?.to[0] ?? lastSent?.from ?? null);

  const inlineComposer =
    composer?.placement === "inline" && composer.seed.threadId === thread.id ? composer : null;
  const sender =
    sent.find((message) => message.from?.email.toLowerCase() !== myEmail.toLowerCase())?.from ??
    sent[0]?.from;
  const sentry =
    sender && isSentryMail({ from: sender.email, labels: shownLabels.map((label) => label.name) })
      ? sentryIssueFromMail({
          subject,
          bodies: sent.flatMap((message) =>
            [message.content.text, message.content.html].filter((body) => body !== null),
          ),
        })
      : null;
  const threadRef = gmailThreadRef(sent, thread.id);
  const links = presentRefs([
    threadRef,
    sentry && sentryIssueRef(sentry.groupId, sentry.title, sentry.url, sentry.project),
  ]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-0.5 border-b px-2 py-1.5">
        <ToolbarButton label="Back to list" command="panther.mail.backToList" onClick={onBack}>
          <ArrowLeftIcon />
        </ToolbarButton>
        <span aria-hidden className="mx-1 h-4 w-px bg-border" />
        {trashed ? (
          <ToolbarButton label="Restore from Trash" onClick={actions.restore}>
            <Undo2Icon />
          </ToolbarButton>
        ) : labelIds.has("INBOX") ? (
          <ToolbarButton label="Archive" command="panther.mail.archive" onClick={actions.archive}>
            <ArchiveIcon />
          </ToolbarButton>
        ) : (
          <ToolbarButton label="Move to Inbox" onClick={actions.moveToInbox}>
            <InboxIcon />
          </ToolbarButton>
        )}
        <ToolbarButton label={spam ? "Not spam" : "Report spam"} onClick={actions.toggleSpam}>
          <OctagonAlertIcon />
        </ToolbarButton>
        {trashed ? null : (
          <ToolbarButton label="Move to Trash" command="panther.mail.trash" onClick={actions.trash}>
            <Trash2Icon />
          </ToolbarButton>
        )}
        <ToolbarButton
          label={unread ? "Mark as read" : "Mark as unread"}
          command="panther.mail.toggleRead"
          onClick={actions.toggleRead}
        >
          {unread ? <MailOpenIcon /> : <MailIcon />}
        </ToolbarButton>
        <ToolbarButton
          label={starred ? "Unstar" : "Star"}
          command="panther.mail.star"
          onClick={actions.toggleStar}
        >
          <StarIcon className={starred ? "fill-warning text-warning" : undefined} />
        </ToolbarButton>
        <Menu>
          <MenuTrigger render={<Button size="icon-sm" variant="ghost" aria-label="Labels" />}>
            <TagIcon />
          </MenuTrigger>
          <MenuPopup align="start">
            <MenuGroup>
              <MenuGroupLabel>Label as</MenuGroupLabel>
              {userLabels.length === 0 ? (
                <p className="px-2 py-1 text-muted-foreground text-xs">No labels yet</p>
              ) : (
                userLabels.map((label) => (
                  <MenuCheckboxItem
                    key={label.id}
                    checked={labelIds.has(label.id)}
                    onCheckedChange={() => actions.toggleLabel(label.id)}
                  >
                    {label.name === "CRM" ? "CRM · Share with staff" : label.name}
                  </MenuCheckboxItem>
                ))
              )}
            </MenuGroup>
          </MenuPopup>
        </Menu>
        {position ? (
          <div className="ms-auto flex items-center gap-1 pe-1">
            <span className="text-muted-foreground text-xs tabular-nums">
              {position.index + 1} of {position.total}
              {position.hasMore ? "+" : ""}
            </span>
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
      <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
        <div className="@container/reader mx-auto flex max-w-7xl flex-col gap-3 px-3 py-6 md:px-5">
          <div className="flex flex-wrap items-center gap-2 @lg/reader:px-4">
            <h2 className="min-w-0 flex-[1_1_16rem] text-balance font-medium text-xl wrap-anywhere">
              {subject}
            </h2>
            {shownLabels.map((label) => (
              <Badge key={label.id} variant="outline">
                {label.name === "CRM" ? "CRM · Shared with staff" : label.name}
              </Badge>
            ))}
            {lastSent && (
              <MailAgentActions
                key={lastSent.id}
                links={links}
                personal
                reply={
                  replyTo && !inlineComposer
                    ? {
                        source: mailReplySource("gmail", myEmail, thread.id, lastSent.id),
                        open: () => onReply("reply", lastSent),
                      }
                    : undefined
                }
                load={(signal) =>
                  mailThreadObject({ messages: sent, ref: threadRef, myEmail }, signal)
                }
              />
            )}
            {!showImages && blockedImages.size > 0 ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      size="xs"
                      variant="ghost-muted"
                      aria-label="Show images"
                      onClick={revealImages}
                    />
                  }
                >
                  <ImageIcon />
                  <span className="@max-sm/reader:sr-only">Show images</span>
                </TooltipTrigger>
                <TooltipPopup>
                  Show remote images in this conversation. The sender may learn that you opened the
                  email.
                </TooltipPopup>
              </Tooltip>
            ) : null}
          </div>
          <div className="flex flex-col divide-y overflow-hidden rounded-xl border bg-card">
            {visible.map((message) =>
              message.labelIds.includes("DRAFT") ? (
                <div key={message.id} className="flex items-center gap-3 px-4 py-3">
                  <SenderAvatar address={message.from} />
                  <span className="font-medium text-destructive-foreground text-sm">Draft</span>
                  <span className="min-w-0 flex-1 truncate text-muted-foreground text-sm">
                    {message.to.map(displayName).join(", ") || message.snippet}
                  </span>
                  <Button size="xs" variant="outline" onClick={() => onEditDraft(message)}>
                    <PencilIcon />
                    Edit
                  </Button>
                </div>
              ) : (
                <MailMessageView
                  key={message.id}
                  message={message}
                  myEmail={myEmail}
                  expanded={expanded.has(message.id)}
                  showImages={showImages}
                  onToggle={() => toggle(message.id)}
                  onReply={(mode) => onReply(mode, message)}
                  onBlockedImages={reportBlockedImages}
                >
                  {sent.length > 1 && expanded.has(message.id) && (
                    <div className="mt-2">
                      <MailAgentActions
                        single
                        personal
                        links={presentRefs([threadRef])}
                        load={(signal) =>
                          mailThreadObject({ messages: [message], ref: threadRef, myEmail }, signal)
                        }
                      />
                    </div>
                  )}
                </MailMessageView>
              ),
            )}
          </div>
          {inlineComposer ? (
            <MailComposer
              key={inlineComposer.key}
              request={inlineComposer}
              onClose={onCloseComposer}
              onSaved={onComposerSaved}
              onSent={onSent}
            />
          ) : replyTo ? (
            <div className="overflow-hidden rounded-xl border bg-card">
              <button
                type="button"
                onClick={() => onReply("reply")}
                className="flex w-full items-center gap-2 px-4 py-3 text-left text-muted-foreground text-sm outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              >
                <ReplyIcon className="size-4 shrink-0" />
                <span className="min-w-0 truncate">Reply to {displayName(replyTo)}…</span>
              </button>
              <div className="flex flex-wrap items-center gap-1.5 border-t px-3 py-2">
                <Button size="sm" variant="ghost" onClick={() => onReply("replyAll")}>
                  <ReplyAllIcon />
                  Reply all
                </Button>
                <Button size="sm" variant="ghost" onClick={() => onReply("forward")}>
                  <ForwardIcon />
                  Forward
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
