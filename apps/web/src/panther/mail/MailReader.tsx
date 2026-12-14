import {
  ArchiveIcon,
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
import { type Ref, useState } from "react";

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
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { emailItemIds, presentRefs, sentryIssueRef } from "../links/itemRef";
import { usePantherLocation } from "../panel/pantherRouter";
import { onTitlecatSessionReset } from "../titlecat/titlecatSession";
import { mailThreadObject } from "./agentPrompt";
import { replyEnvelope, type ReplyMode } from "./compose";
import type { GmailLabel, GmailThread } from "./gmailApi";
import { MailAgentActions } from "./MailAgentActions";
import { MailComposer, type MailComposerHandle } from "./MailComposer";
import { MailMessageView, SenderAvatar } from "./MailMessageView";
import { gmailThreadRef } from "./mailModel";
import { loadThreadBody } from "./mailSync";
import { ReaderContent, ReaderToolbar, ToolbarButton } from "./MailReaderLayout";
import { displayName, parseMessage, type ParsedMessage } from "./mime";
import type { ComposeRequest } from "./personalDraft";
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

const threadsShowingImages = new Set<string>();
onTitlecatSessionReset(() => threadsShowingImages.clear());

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
  readonly editorRef: Ref<MailComposerHandle>;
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
  readonly onCloseComposer: Parameters<typeof MailComposer>[0]["onClose"];
  readonly onComposerSaved: Parameters<typeof MailComposer>[0]["onSaved"];
  readonly onSent: () => void;
}) {
  const { searchParams } = usePantherLocation();
  const drafts = !searchParams.get("q") && searchParams.get("label") === "DRAFT";
  const inbox = !searchParams.get("q") && (searchParams.get("label") || "INBOX") === "INBOX";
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
        <span aria-hidden className="mx-1 hidden h-4 w-px bg-border @sm/reader:block" />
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
        {trashed || (drafts && (composer || visible.length - sent.length !== 1)) ? null : (
          <ToolbarButton
            label={drafts ? "Discard draft" : "Move to Trash"}
            command="panther.mail.trash"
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
                render={<Button size="icon-sm" variant="ghost-muted" aria-label="Labels" />}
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
      </ReaderToolbar>
      <ReaderContent
        subject={subject}
        conversationId={itemIds.length ? itemIds : null}
        labels={shownLabels.map((label) => (
          <Badge key={label.id} variant={label.name === "CRM" ? "info" : "secondary"}>
            <span className="max-w-[min(16rem,75cqi)] truncate">
              {label.name === "CRM" ? "CRM · Shared with staff" : label.name}
            </span>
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
            {!showImages && blockedImages.size > 0 ? (
              <SharedTooltipTrigger
                label="Show remote images in this conversation. The sender may learn that you opened the email."
                render={
                  <Button
                    size="compact"
                    variant="ghost-muted"
                    aria-label="Show images"
                    onClick={revealImages}
                  />
                }
              >
                <ImageIcon className="size-4" />
                <span className="@max-xl/reader:sr-only">Show images</span>
              </SharedTooltipTrigger>
            ) : null}
          </>
        }
      >
        <div className="divide-y divide-border">
          {visible.map((message) =>
            message.labelIds.includes("DRAFT") ? (
              <div key={message.id} className="flex min-h-14 items-center gap-3 py-3">
                <SenderAvatar address={message.from} />
                <span className="font-medium text-destructive-foreground text-sm">Draft</span>
                <span className="min-w-0 flex-1 truncate text-muted-foreground text-sm">
                  {message.to.map(displayName).join(", ") || message.snippet}
                </span>
                <Button size="sm" variant="ghost" onClick={() => onEditDraft(message)}>
                  <PencilIcon />
                  Edit
                </Button>
              </div>
            ) : (
              <MailMessageView
                key={message.id}
                message={message}
                myEmail={myEmail}
                myEmails={myEmails}
                expanded={expanded.has(message.id)}
                showImages={showImages}
                onToggle={() => toggle(message.id)}
                onReply={(mode) => onReply(mode, message)}
                onBlockedImages={reportBlockedImages}
              >
                {sent.length > 1 && expanded.has(message.id) && (
                  <div className="mt-3">
                    <MailAgentActions
                      single
                      personal
                      links={[]}
                      load={(signal) => loadForThread(signal, message.id)}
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
            editorRef={editorRef}
            onClose={onCloseComposer}
            onSaved={onComposerSaved}
            onSent={onSent}
          />
        ) : replyTo ? (
          <div className="flex flex-wrap items-center gap-1 border-t pt-4 @lg/reader:gap-2">
            <Button size="sm" variant="outline" onClick={() => onReply("reply")}>
              <ReplyIcon className="text-info-foreground" />
              <span className="max-w-[min(16rem,40cqi)] truncate">
                Reply<span className="@max-lg/reader:sr-only"> to {displayName(replyTo)}</span>
              </span>
            </Button>
            {recipients?.cc.length ? (
              <Button size="compact" variant="ghost" onClick={() => onReply("replyAll")}>
                <ReplyAllIcon className="size-4" />
                Reply all
              </Button>
            ) : null}
            <Button size="compact" variant="ghost" onClick={() => onReply("forward")}>
              <ForwardIcon className="size-4" />
              Forward
            </Button>
          </div>
        ) : null}
      </ReaderContent>
    </div>
  );
}
