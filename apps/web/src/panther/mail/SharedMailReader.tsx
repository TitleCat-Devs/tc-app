import type { KeybindingCommand } from "@t3tools/contracts";
import { formatBytes } from "@t3tools/shared/formatBytes";
import { PaperclipIcon, ReplyAllIcon, ReplyIcon } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import { Button } from "../../components/ui/button";
import { registerPageCommands } from "../pageShortcuts";
import { PantherLink, usePantherPanelHost } from "../panel/pantherRouter";
import { TitlecatQueryView } from "../PantherPage";
import { useTitlecatQuery } from "../useTitlecatQuery";
import { MailContextError, sharedMailObject } from "./agentPrompt";
import { MailAgentActions } from "./MailAgentActions";
import { MailText, MessageHeader } from "./MailMessageView";
import { ReaderContent, ReaderToolbar } from "./MailReaderLayout";
import { MailPaneSkeleton, SharedMailError, SharedMailMore } from "./MailStates";
import { parseAddressList } from "./mime";
import {
  mergeMailPages,
  sharedAttachmentUrl,
  sharedThreadRef,
  supportReplyEnvelope,
  type SharedMailbox,
  type SupportReply,
} from "./sharedMail";
import {
  fetchSharedBody,
  fetchSharedThread,
  type ReplyDraft,
  type SharedBody,
  type SharedMessage,
  type SupportCase,
} from "./sharedMailApi";
import { SupportContext } from "./SupportContext";
import { useSharedMailPages } from "./useSharedMailPages";

function supportReplyState(
  item: SupportCase | undefined,
  drafts: readonly ReplyDraft[] | undefined,
  message: SharedMessage,
) {
  if (
    !message.can_reply ||
    (item && (!item.mine || item.deliveryPending)) ||
    drafts?.some((draft) => draft.pending || draft.replyToActivityId === message.id)
  )
    return "blocked";
  return item?.reservedMessageIds?.includes(message.id) ? "reserved" : "available";
}

async function checkSupportReply(
  mailbox: string,
  threadId: string,
  item: SupportCase,
  newestId: string,
  signal: AbortSignal,
) {
  const fresh = await fetchSharedThread(mailbox, threadId, signal);
  const latest = fresh.messages.at(-1);
  if (
    fresh.case?.id !== item.id ||
    fresh.case.version !== item.version ||
    latest?.id !== newestId ||
    supportReplyState(fresh.case, fresh.replyDrafts, latest) !== "available"
  ) {
    throw new MailContextError({
      message: "This case changed. Refresh mail before drafting a reply.",
    });
  }
}

export function SharedMailReader({
  account,
  threadId,
  onBack,
  onPrevious,
  onNext,
  composerOpen,
  onReply,
  onCaseChange,
  onResumeDraft,
}: {
  readonly account: SharedMailbox;
  readonly threadId: string;
  readonly onBack: () => void;
  readonly onPrevious: (() => void) | undefined;
  readonly onNext: (() => void) | undefined;
  readonly composerOpen: boolean;
  readonly onReply: (reply: SupportReply) => void;
  readonly onCaseChange: () => void;
  readonly onResumeDraft: (id: string) => void;
}) {
  const panel = usePantherPanelHost();
  const thread = useSharedMailPages(
    `shared-mail-thread:${account.mailbox}:${threadId}`,
    (signal, page) => fetchSharedThread(account.mailbox, threadId, signal, page),
    (current, older) => ({
      ...current,
      messages: mergeMailPages(older.messages, current.messages),
      next_page: older.next_page,
    }),
  );
  const [showAll, setShowAll] = useState(false);
  const [changing, setChanging] = useState(false);
  const item = thread.data?.case;
  const drafts = thread.data?.replyDrafts;
  const messages = thread.data?.messages ?? [];
  const newest = messages.at(-1);
  const conversation = sharedThreadRef(account, threadId);
  const canReply = account.support && !changing && !composerOpen;
  const replyState = (message: SharedMessage) =>
    canReply ? supportReplyState(item, drafts, message) : "blocked";
  const visible = showAll ? messages : messages.slice(-3);
  const hidden = messages.length - visible.length;
  const onCommand = useEffectEvent((command: KeybindingCommand) => {
    if (panel?.active === false || !newest || replyState(newest) !== "available") return false;
    if (command !== "panther.mail.reply" && command !== "panther.mail.replyAll") return false;
    onReply({
      message: newest,
      threadId,
      latestId: newest.id,
      mode:
        command === "panther.mail.replyAll" &&
        supportReplyEnvelope(account.mailbox, newest, "replyAll").cc.length
          ? "replyAll"
          : "reply",
    });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- routes reply shortcuts to the newest Support message only
  useEffect(() => registerPageCommands("mail", (command) => onCommand(command)), []);

  return (
    <section
      aria-label="Reading pane"
      className="@container/reader flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <ReaderToolbar
        inbox={account.folder === "inbox" && !account.search}
        onBack={onBack}
        onPrevious={onPrevious}
        onNext={onNext}
      >
        {!account.support && (
          <span className="min-w-0 flex-1 px-2 py-1 text-muted-foreground text-xs">
            Shared through the CRM label in Gmail
          </span>
        )}
      </ReaderToolbar>
      {thread.state.status === "loading" ? (
        <MailPaneSkeleton />
      ) : thread.state.status === "signed-out" ? (
        <TitlecatQueryView state={thread.state} reason="Sign in to see this conversation.">
          {() => null}
        </TitlecatQueryView>
      ) : !newest ? (
        <>
          <SharedMailError
            message={
              thread.state.status === "error"
                ? thread.state.message
                : "This conversation is no longer available."
            }
            onRetry={thread.state.reload}
          />
          {account.support ? (
            <div className="flex flex-col items-center gap-2 px-4 pb-8 text-center text-muted-foreground text-sm">
              <p>Some imported cases have no conversation in the Support mailbox.</p>
              <Button size="sm" variant="outline" render={<PantherLink to="/home" />}>
                Back to Home
              </Button>
            </div>
          ) : null}
        </>
      ) : (
        <ReaderContent
          subject={newest.subject ?? ""}
          conversationId={conversation.id}
          actions={
            <MailAgentActions
              key={`${newest.id}:${item?.version}:${canReply}`}
              links={[conversation]}
              helpWrite={
                replyState(newest) === "available"
                  ? {
                      check: async (signal) => {
                        if (item)
                          await checkSupportReply(
                            account.mailbox,
                            threadId,
                            item,
                            newest.id,
                            signal,
                          );
                      },
                      open: () =>
                        onReply({
                          message: newest,
                          threadId,
                          latestId: newest.id,
                          mode: "reply",
                          helpWrite: true,
                        }),
                    }
                  : undefined
              }
              load={(signal, progress) =>
                sharedMailObject({ account, threadId, selected: messages }, signal, progress)
              }
            />
          }
        >
          {account.support && thread.data ? (
            <SupportContext
              item={item}
              drafts={drafts}
              onChange={onCaseChange}
              onChanging={setChanging}
              onReload={() => {
                setChanging(false);
                thread.state.reload();
              }}
              onResume={onResumeDraft}
            />
          ) : null}
          <div className="divide-y divide-border">
            {hidden > 0 ? (
              <div className="flex justify-center p-2">
                <Button size="xs" variant="ghost" onClick={() => setShowAll(true)}>
                  Show {hidden} earlier {hidden === 1 ? "message" : "messages"}
                </Button>
              </div>
            ) : thread.data?.next_page ? (
              <SharedMailMore
                label="Load earlier messages"
                loading={thread.loadingMore}
                error={thread.moreError}
                onClick={thread.loadMore}
              />
            ) : null}
            {visible.map((message) => (
              <SharedMessageView
                key={message.id}
                account={account}
                threadId={threadId}
                message={message}
                offerSingle={messages.length > 1 || !!thread.data?.next_page}
                newest={newest.id === message.id}
                replyState={replyState(message)}
                onReply={(mode) => onReply({ mode, threadId, latestId: newest.id, message })}
              />
            ))}
          </div>
        </ReaderContent>
      )}
    </section>
  );
}

function SharedMessageView({
  account,
  threadId,
  message,
  offerSingle,
  newest,
  replyState,
  onReply,
}: {
  readonly account: SharedMailbox;
  readonly threadId: string;
  readonly message: SharedMessage;
  readonly offerSingle: boolean;
  readonly newest: boolean;
  readonly replyState: ReturnType<typeof supportReplyState>;
  readonly onReply: (mode: SupportReply["mode"]) => void;
}) {
  const [expanded, setExpanded] = useState(newest);
  const sender = parseAddressList(message.from)[0] ?? null;
  const sources = account.route === "crm" ? message.mailboxes : undefined;
  return (
    <article className="py-3 @lg/reader:py-4">
      <MessageHeader
        sender={sender}
        fallback={message.from}
        date={new Date(message.date)}
        recipients={[message.to && `To ${message.to}`, message.cc && `Cc ${message.cc}`]
          .filter(Boolean)
          .join(" · ")}
        snippet={message.snippet}
        sources={sources}
        expanded={expanded}
        onToggle={() => setExpanded(!expanded)}
      />
      {expanded ? (
        <div className="mt-3 space-y-3 @lg/reader:ps-11">
          <ExpandedMail
            account={account}
            threadId={threadId}
            message={message}
            offerSingle={offerSingle}
          />
          {replyState === "available" ? (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Button size="sm" variant="outline" onClick={() => onReply("reply")}>
                <ReplyIcon className="text-info-foreground" />
                Reply
              </Button>
              {supportReplyEnvelope(account.mailbox, message, "replyAll").cc.length ? (
                <Button size="sm" variant="ghost" onClick={() => onReply("replyAll")}>
                  <ReplyAllIcon />
                  Reply all
                </Button>
              ) : null}
            </div>
          ) : replyState === "reserved" ? (
            <p className="text-muted-foreground text-xs">
              A reply is already in progress. Check{" "}
              <PantherLink className="underline" to="/home">
                Home
              </PantherLink>{" "}
              or ask your team before replying.
            </p>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

function ExpandedMail({
  account,
  threadId,
  message,
  offerSingle,
}: {
  readonly account: SharedMailbox;
  readonly threadId: string;
  readonly message: SharedMessage;
  readonly offerSingle: boolean;
}) {
  const body = useTitlecatQuery(`shared-mail:${account.mailbox}:${message.id}`, (signal) =>
    fetchSharedBody(account.mailbox, message.id, signal),
  );
  const ref = sharedThreadRef(account, threadId);
  if (body.status === "error")
    return <SharedMailError message={body.message} onRetry={body.reload} />;
  if (body.status !== "ready")
    return <p className="text-muted-foreground text-xs">Loading message…</p>;
  return (
    <>
      <SharedBodyContent content={body.data} inspectRecords />
      {offerSingle && (
        <MailAgentActions
          links={[ref]}
          single
          load={(signal, progress) =>
            sharedMailObject(
              { account, threadId, selected: [message], single: true },
              signal,
              progress,
            )
          }
        />
      )}
    </>
  );
}

export function SharedBodyContent({
  content,
  inspectRecords = false,
}: {
  readonly content: SharedBody;
  readonly inspectRecords?: boolean;
}) {
  return (
    <>
      {content.body ? (
        <MailText text={content.body} inspectRecords={inspectRecords} />
      ) : (
        <p className="text-muted-foreground text-sm">No message text</p>
      )}
      {content.truncated ? (
        <p className="text-muted-foreground text-xs">
          Showing the first part of this long message.
        </p>
      ) : null}
      {content.attachments.length > 0 ? (
        <ul className="flex flex-wrap gap-2" aria-label="Attachments">
          {content.attachments.map((file) => {
            const url = sharedAttachmentUrl(file.url);
            return (
              <li
                key={url ?? `${file.name}:${file.size}`}
                className="flex min-h-8 min-w-0 items-center gap-2 text-sm"
              >
                <PaperclipIcon className="size-4 shrink-0 text-muted-foreground" />
                {url ? (
                  <a
                    href={url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-info-foreground underline-offset-2 wrap-anywhere hover:underline focus-visible:underline"
                  >
                    {file.name}
                  </a>
                ) : (
                  <span className="wrap-anywhere">{file.name} (unavailable)</span>
                )}
                <span className="shrink-0 text-muted-foreground text-xs">
                  {formatBytes(file.size)}
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}
    </>
  );
}
