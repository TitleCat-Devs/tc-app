import {
  ArchiveIcon,
  ArrowLeftIcon,
  ForwardIcon,
  InboxIcon,
  MailIcon,
  MailOpenIcon,
  MessageSquarePlusIcon,
  OctagonAlertIcon,
  PencilIcon,
  ReplyAllIcon,
  ReplyIcon,
  StarIcon,
  TagIcon,
  Trash2Icon,
  Undo2Icon,
} from "lucide-react";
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
import type { ReplyMode } from "./compose";
import type { GmailLabel, GmailThread } from "./gmailApi";
import { MailComposer, type ComposeRequest } from "./MailComposer";
import { MailMessageView, SenderAvatar } from "./MailMessageView";
import { displayName, type ParsedMessage } from "./mime";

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
  shortcut,
  onClick,
  children,
}: {
  readonly label: string;
  readonly shortcut?: string;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={<Button size="icon-sm" variant="ghost" aria-label={label} onClick={onClick} />}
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

export function MailReader({
  thread,
  messages,
  labels,
  myEmail,
  composer,
  hiddenDraftIds,
  actions,
  onBack,
  onReply,
  onEditDraft,
  onDraftWithAgent,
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
  readonly onBack: () => void;
  readonly onReply: (mode: ReplyMode, message?: ParsedMessage) => void;
  readonly onEditDraft: (message: ParsedMessage) => void;
  readonly onDraftWithAgent: () => void;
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

  const subject = messages[0]?.subject || "(no subject)";
  const trashed = labelIds.has("TRASH");
  const spam = labelIds.has("SPAM");
  const starred = labelIds.has("STARRED");
  const unread = labelIds.has("UNREAD");
  const userLabels = [...labels.values()]
    .filter((label) => label.type === "user")
    .toSorted((left, right) => left.name.localeCompare(right.name));
  const shownLabels = userLabels.filter((label) => labelIds.has(label.id));

  const inlineComposer =
    composer?.placement === "inline" && composer.seed.threadId === thread.id ? composer : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-0.5 border-b px-2 py-1.5">
        <span className="md:hidden">
          <ToolbarButton label="Back to list" shortcut="u" onClick={onBack}>
            <ArrowLeftIcon />
          </ToolbarButton>
        </span>
        {trashed ? (
          <ToolbarButton label="Restore from Trash" onClick={actions.restore}>
            <Undo2Icon />
          </ToolbarButton>
        ) : labelIds.has("INBOX") ? (
          <ToolbarButton label="Archive" shortcut="e" onClick={actions.archive}>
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
          <ToolbarButton label="Move to Trash" shortcut="#" onClick={actions.trash}>
            <Trash2Icon />
          </ToolbarButton>
        )}
        <ToolbarButton
          label={unread ? "Mark as read" : "Mark as unread"}
          shortcut="⇧U"
          onClick={actions.toggleRead}
        >
          {unread ? <MailOpenIcon /> : <MailIcon />}
        </ToolbarButton>
        <ToolbarButton
          label={starred ? "Unstar" : "Star"}
          shortcut="s"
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
                    {label.name}
                  </MenuCheckboxItem>
                ))
              )}
            </MenuGroup>
          </MenuPopup>
        </Menu>
        <div className="flex-1" />
        <Button
          size="sm"
          variant="outline"
          aria-label="Draft with my agent"
          onClick={onDraftWithAgent}
        >
          <MessageSquarePlusIcon />
          <span className="max-sm:hidden">Draft with my agent</span>
        </Button>
      </div>
      <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-3xl flex-col gap-3 px-4 py-6 md:px-8">
          <div className="flex flex-wrap items-center gap-2 px-4">
            <h2 className="min-w-0 flex-1 text-balance font-medium text-xl">{subject}</h2>
            {shownLabels.map((label) => (
              <Badge key={label.id} variant="outline">
                {label.name}
              </Badge>
            ))}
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
                  onToggle={() => toggle(message.id)}
                  onReply={(mode) => onReply(mode, message)}
                />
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
          ) : sent.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={() => onReply("reply")}>
                <ReplyIcon />
                Reply
              </Button>
              <Button size="sm" variant="outline" onClick={() => onReply("replyAll")}>
                <ReplyAllIcon />
                Reply all
              </Button>
              <Button size="sm" variant="outline" onClick={() => onReply("forward")}>
                <ForwardIcon />
                Forward
              </Button>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
