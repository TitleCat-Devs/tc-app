import type { KeybindingCommand } from "@t3tools/contracts";
import { formatBytes } from "@t3tools/shared/formatBytes";
import {
  ArrowLeftIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  PaperclipIcon,
  ReplyAllIcon,
  ReplyIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import { Button } from "../../components/ui/button";
import { registerPageCommands } from "../pageShortcuts";
import { PantherLink, usePantherPanelHost } from "../panel/pantherRouter";
import { TitlecatQueryView } from "../PantherPage";
import { useTitlecatQuery } from "../useTitlecatQuery";
import { mailReplySource } from "./AgentReply";
import { MailContextError, sharedMailObject } from "./agentPrompt";
import { MailAgentActions } from "./MailAgentActions";
import { formatMailDate } from "./compose";
import { MailText, SenderAvatar } from "./MailMessageView";
import { MailPaneSkeleton, SharedMailError, SharedMailMore } from "./MailStates";
import { parseAddressList } from "./mime";
import {
  mergeMailPages,
  sharedAttachmentUrl,
  sharedThreadRef,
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
  onReply,
  onCaseChange,
  onResumeDraft,
}: {
  readonly account: SharedMailbox;
  readonly threadId: string;
  readonly onBack: () => void;
  readonly onPrevious: (() => void) | undefined;
  readonly onNext: (() => void) | undefined;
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
  const replyState = (message: SharedMessage) =>
    account.support && !changing ? supportReplyState(item, drafts, message) : "blocked";
  const visible = showAll ? messages : messages.slice(-3);
  const hidden = messages.length - visible.length;
  const onCommand = useEffectEvent((command: KeybindingCommand) => {
    if (panel?.active === false || !newest || replyState(newest) !== "available") return false;
    if (command !== "panther.mail.reply" && command !== "panther.mail.replyAll") return false;
    onReply({
      message: newest,
      threadId,
      latestId: newest.id,
      mode: command === "panther.mail.replyAll" ? "replyAll" : "reply",
    });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- routes reply shortcuts to the newest Support message only
  useEffect(() => registerPageCommands("mail", (command) => onCommand(command)), []);

  return (
    <section aria-label="Reading pane" className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-1 border-b px-2 py-1.5">
        <Button
          size={account.support ? "sm" : "icon-sm"}
          variant="ghost"
          aria-label="Back to list"
          onClick={onBack}
        >
          <ArrowLeftIcon />
          {account.support && "Back to list"}
        </Button>
        <span className="min-w-0 flex-1 truncate text-muted-foreground text-xs">
          {!account.support && "Shared through the CRM label in Gmail"}
        </span>
        {onPrevious || onNext ? (
          <>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Newer conversation"
              disabled={!onPrevious}
              onClick={onPrevious}
            >
              <ChevronLeftIcon />
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Older conversation"
              disabled={!onNext}
              onClick={onNext}
            >
              <ChevronRightIcon />
            </Button>
          </>
        ) : null}
      </div>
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
        <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
          <div className="@container/reader mx-auto flex max-w-7xl flex-col gap-3 px-3 py-5 @xl/mail:px-5">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="min-w-0 flex-[1_1_16rem] font-medium text-xl wrap-anywhere">
                {newest.subject || "(no subject)"}
              </h2>
              <MailAgentActions
                key={`${newest.id}:${item?.version}:${changing}`}
                links={[sharedThreadRef(account, threadId)]}
                reply={
                  replyState(newest) === "available"
                    ? {
                        source: mailReplySource("support", account.mailbox, threadId, newest.id),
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
                          }),
                      }
                    : undefined
                }
                load={(signal, progress) =>
                  sharedMailObject({ account, threadId, selected: messages }, signal, progress)
                }
              />
            </div>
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
            <div className="flex flex-col divide-y overflow-hidden rounded-xl border bg-card">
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
          </div>
        </div>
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
    <article>
      <button
        type="button"
        className="flex w-full items-start gap-3 px-3 py-3 text-start outline-none hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        <SenderAvatar address={sender} />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
            <span className="font-medium text-sm wrap-anywhere">
              {message.from || "Unknown sender"}
            </span>
            <span className="text-muted-foreground text-xs">
              {formatMailDate(new Date(message.date))}
            </span>
          </span>
          {expanded ? (
            <span className="text-muted-foreground text-xs wrap-anywhere">
              {message.to ? `To ${message.to}` : ""}
              {message.cc ? ` · Cc ${message.cc}` : ""}
            </span>
          ) : (
            <span className="truncate text-muted-foreground text-xs">{message.snippet}</span>
          )}
          {sources?.length ? (
            <span className="text-muted-foreground text-xs wrap-anywhere">
              Shared by {sources.join(", ")}
            </span>
          ) : null}
        </span>
      </button>
      {expanded ? (
        <div className="space-y-3 px-3 pb-4 @lg/mail:ps-14">
          <ExpandedMail
            account={account}
            threadId={threadId}
            message={message}
            offerSingle={offerSingle}
          />
          {replyState === "available" ? (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={() => onReply("reply")}>
                <ReplyIcon />
                Reply
              </Button>
              <Button size="sm" variant="outline" onClick={() => onReply("replyAll")}>
                <ReplyAllIcon />
                Reply all
              </Button>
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
                className="flex min-w-0 items-center gap-1.5 rounded-md border px-2 py-1 text-xs"
              >
                <PaperclipIcon className="size-3 shrink-0" />
                {url ? (
                  <a
                    href={url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="truncate underline underline-offset-2"
                  >
                    {file.name}
                  </a>
                ) : (
                  <span className="truncate">{file.name} (unavailable)</span>
                )}
                <span className="shrink-0 text-muted-foreground">{formatBytes(file.size)}</span>
              </li>
            );
          })}
        </ul>
      ) : null}
    </>
  );
}
