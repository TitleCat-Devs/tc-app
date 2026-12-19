import { ToolbarButton as ToolbarItem, ToolbarSeparator } from "@ui-sdk/react/toolbar";
import {
  ArchiveIcon,
  ForwardIcon,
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
import { type Ref, useState } from "react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuPopup,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../../components/ui/menu";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { emailItemIds, presentRefs, sentryIssueRef } from "../links/itemRef";
import { usePantherLocation } from "../panel/pantherRouter";
import { IconAction } from "../ui/IconAction";
import { mailThreadObject } from "./agentPrompt";
import { replyEnvelope, type ReplyMode } from "./compose";
import type { GmailLabel, GmailThread } from "./gmailApi";
import { MailAgentActions } from "./MailAgentActions";
import { GmailDraftComposer, type GmailDraftComposerHandle } from "./GmailDraftComposer";
import { MailMessageView, SenderAvatar } from "./MailMessageView";
import { gmailThreadRef, type MailLabelNode, mailLabelTree, shortLabelName } from "./mailModel";
import { loadThreadBody } from "./mailSync";
import { ReaderContent, ReaderMessages, ReaderToolbar, ToolbarButton } from "./MailReaderLayout";
import { displayName, parseMessage, type ParsedMessage } from "./mime";
import type { ComposeRequest } from "./personalDraft";
import { isSentryMail, sentryIssueFromMail } from "./sentryIssue";

function LabelMenuItem({
  node,
  selected,
  toggle,
}: {
  readonly node: MailLabelNode;
  readonly selected: ReadonlySet<string>;
  readonly toggle: (id: string) => void;
}) {
  const { label, name, path, children } = node;
  const item = label && (
    <MenuCheckboxItem checked={selected.has(label.id)} onCheckedChange={() => toggle(label.id)}>
      {path === "CRM" ? "CRM · Share with staff" : name}
    </MenuCheckboxItem>
  );
  if (!children.size) return item;
  return (
    <MenuSub>
      <MenuSubTrigger inset>{name}</MenuSubTrigger>
      <MenuSubPopup>
        {item}
        {item && <MenuSeparator />}
        {[...children.values()].map((child) => (
          <LabelMenuItem key={child.path} node={child} selected={selected} toggle={toggle} />
        ))}
      </MenuSubPopup>
    </MenuSub>
  );
}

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

export function MailReader({
  thread,
  messages,
  labels,
  myEmail,
  myEmails,
  composer,
  editorRef,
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
  readonly myEmails: readonly string[];
  readonly composer: ComposeRequest | null;
  readonly editorRef: Ref<GmailDraftComposerHandle>;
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
  readonly onReply: (mode: ReplyMode, message?: ParsedMessage, helpWrite?: boolean) => void;
  readonly onEditDraft: (message: ParsedMessage) => void;
  readonly onCloseComposer: Parameters<typeof GmailDraftComposer>[0]["onClose"];
  readonly onComposerSaved: Parameters<typeof GmailDraftComposer>[0]["onSaved"];
  readonly onSent: () => void;
}) {
  const { searchParams } = usePantherLocation();
  const drafts = !searchParams.get("q") && searchParams.get("label") === "DRAFT";
  const inbox = !searchParams.get("q") && (searchParams.get("label") || "INBOX") === "INBOX";
  const visibleDrafts = messages.filter(
    (message) => message.labelIds.includes("DRAFT") && !hiddenDraftIds.has(message.id),
  );
  const sent = messages.filter((message) => !message.labelIds.includes("DRAFT"));
  const labelIds = new Set(messages.flatMap((message) => message.labelIds));
  const [initialUnread] = useState(
    () =>
      new Set(
        sent.filter((message) => message.labelIds.includes("UNREAD")).map((message) => message.id),
      ),
  );
  const [expansion, setExpansion] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const wasUnread = (message: ParsedMessage) =>
    initialUnread.has(message.id) || message.labelIds.includes("UNREAD");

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
  const recipients = lastSent && replyEnvelope(lastSent, "replyAll", myEmails);
  const replyTo = recipients?.to[0];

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
  const loadForThread = async (signal: AbortSignal, id?: string) => {
    const current = await loadThreadBody(myEmail, thread.id, signal);
    const delivered = (current.messages ?? []).filter((row) => !row.labelIds?.includes("DRAFT"));
    // A cached view can lag Gmail. Don't attach a newly arrived message the user didn't review.
    if (delivered.length !== sent.length || delivered.some((row, i) => row.id !== sent[i]?.id))
      throw new Error("The conversation changed.");
    const selected = id ? delivered.filter((row) => row.id === id) : delivered;
    return mailThreadObject(
      { messages: selected.map(parseMessage), ref: threadRef, myEmail },
      signal,
    );
  };
  const itemIds = emailItemIds(threadRef, sent);
  const links = presentRefs([
    sentry && sentryIssueRef(sentry.groupId, sentry.title, sentry.url, sentry.project),
  ]);

  return (
    <div className="@container/reader flex min-h-0 min-w-0 flex-1 flex-col">
      <ReaderToolbar
        inbox={inbox}
        onBack={onBack}
        onPrevious={onPrevious}
        onNext={onNext}
        position={
          position && `${position.index + 1} of ${position.total}${position.hasMore ? "+" : ""}`
        }
      >
        <ToolbarSeparator className="mx-1 hidden h-4 w-px bg-border @sm/reader:not-pointer-coarse:block @lg/reader:block" />
        <div className="flex flex-wrap items-center @sm/reader:gap-1 pointer-coarse:gap-3 sm:pointer-coarse:gap-4 @max-lg/reader:pointer-coarse:order-last @max-lg/reader:pointer-coarse:w-full @max-lg/reader:pointer-coarse:justify-between @max-lg/reader:pointer-coarse:px-1">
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
          <ToolbarButton
            label={spam ? "Not spam" : "Report spam"}
            confirm={
              spam
                ? "Removes the spam label in Gmail"
                : "Reports this conversation as spam in Gmail"
            }
            onClick={actions.toggleSpam}
          >
            <OctagonAlertIcon />
          </ToolbarButton>
          {trashed || (drafts && (composer || visibleDrafts.length !== 1)) ? null : (
            <ToolbarButton
              label={drafts ? "Discard draft" : "Move to Trash"}
              command="panther.mail.trash"
              confirm={
                drafts
                  ? "Discards this Gmail draft and its attachments"
                  : "Moves this conversation to Gmail Trash"
              }
              onClick={actions.trash}
            >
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
            <SharedTooltipTrigger
              label="Labels"
              side="bottom"
              render={
                <MenuTrigger
                  render={
                    <ToolbarItem
                      aria-label="Labels"
                      render={<Button size="icon-sm" variant="ghost-muted" />}
                    />
                  }
                />
              }
            >
              <TagIcon />
            </SharedTooltipTrigger>
            <MenuPopup align="start">
              <MenuGroup>
                <MenuGroupLabel>Label as</MenuGroupLabel>
                {userLabels.length === 0 ? (
                  <p className="px-2 py-1 text-muted-foreground text-xs">No labels yet</p>
                ) : (
                  mailLabelTree(userLabels).map((node) => (
                    <LabelMenuItem
                      key={node.path}
                      node={node}
                      selected={labelIds}
                      toggle={actions.toggleLabel}
                    />
                  ))
                )}
              </MenuGroup>
            </MenuPopup>
          </Menu>
        </div>
      </ReaderToolbar>
      <ReaderContent
        imageKey={JSON.stringify(["gmail", myEmail, thread.id])}
        showImagesByDefault={shownLabels.some((label) => label.name === "CRM")}
        subject={subject}
        conversationId={itemIds.length ? itemIds : null}
        labels={shownLabels.map((label) => (
          <Badge key={label.id} variant={label.name === "CRM" ? "info" : "secondary"}>
            <SharedTooltipTrigger
              label={label.name}
              render={<span className="max-w-[min(16rem,75cqi)] truncate" />}
            >
              {label.name === "CRM" ? "CRM · Shared with staff" : shortLabelName(label.name)}
            </SharedTooltipTrigger>
          </Badge>
        ))}
        actions={
          <>
            {lastSent && (
              <MailAgentActions
                key={lastSent.id}
                links={links}
                personal
                helpWrite={
                  replyTo && !inlineComposer
                    ? { open: () => onReply("reply", lastSent, true) }
                    : undefined
                }
                load={(signal) => loadForThread(signal)}
              />
            )}
          </>
        }
      >
        <ReaderMessages
          messages={sent}
          keepVisible={wasUnread}
          renderMessage={(message) => {
            const expanded =
              expansion.get(message.id) ?? (lastSent === message || wasUnread(message));
            return (
              <MailMessageView
                key={message.id}
                message={message}
                myEmail={myEmail}
                myEmails={myEmails}
                expanded={expanded}
                onToggle={() =>
                  setExpansion((current) => new Map(current).set(message.id, !expanded))
                }
                onReply={
                  sent.length > 1 || !replyTo || inlineComposer
                    ? (mode) => onReply(mode, message)
                    : undefined
                }
                addToThread={
                  sent.length > 1 && (
                    <MailAgentActions
                      single
                      personal
                      links={[]}
                      load={(signal) => loadForThread(signal, message.id)}
                    />
                  )
                }
              />
            );
          }}
        />
        {visibleDrafts.map((message) => (
          <div key={message.id} className="flex min-h-14 items-center gap-3 border-t py-3">
            <SenderAvatar address={message.from} />
            <span className="font-medium text-destructive-foreground text-sm">Draft</span>
            <span className="min-w-0 flex-1 truncate text-muted-foreground text-sm">
              {message.to.map(displayName).join(", ") || message.snippet}
            </span>
            <IconAction label="Edit draft" onClick={() => onEditDraft(message)}>
              <PencilIcon />
            </IconAction>
          </div>
        ))}
        {inlineComposer ? (
          <GmailDraftComposer
            key={inlineComposer.key}
            request={inlineComposer}
            editorRef={editorRef}
            onClose={onCloseComposer}
            onSaved={onComposerSaved}
            onSent={onSent}
          />
        ) : replyTo ? (
          <div className="flex flex-wrap items-center gap-1 border-t pt-3 pointer-coarse:gap-2 sm:pointer-coarse:gap-3">
            <IconAction label={`Reply to ${displayName(replyTo)}`} onClick={() => onReply("reply")}>
              <ReplyIcon />
            </IconAction>
            {recipients?.cc.length ? (
              <IconAction label="Reply all" onClick={() => onReply("replyAll")}>
                <ReplyAllIcon />
              </IconAction>
            ) : null}
            <IconAction label="Forward" onClick={() => onReply("forward")}>
              <ForwardIcon />
            </IconAction>
          </div>
        ) : null}
      </ReaderContent>
    </div>
  );
}
