import { useRouter } from "@tanstack/react-router";
import { ArrowLeftIcon } from "lucide-react";
import type { KeybindingCommand } from "@t3tools/contracts";
import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";

import { Button } from "../../components/ui/button";
import { stackedThreadToast, toastManager } from "../../components/ui/toast";
import { randomUUID } from "../../lib/utils";
import { errorMessage } from "../errorMessage";
import { workObjectRefs } from "../objects/workObject";
import { registerPageCommands } from "../pageShortcuts";
import {
  usePantherLocation,
  usePantherNavigate,
  usePantherPanelHost,
} from "../panel/pantherRouter";
import { useAddItemsToThread } from "../panel/useAddItemsToThread";
import { PageSidebarToggleButton, PantherPage, TitlecatQueryView } from "../PantherPage";
import { isTitlecatNotConnected, isTitlecatSignInRequired } from "../titlecat/titlecatAdmin";
import { useTitlecatQuery } from "../useTitlecatQuery";
import { mailReplySource } from "./AgentReply";
import { mailThreadObject } from "./agentPrompt";
import { deriveReply, draftSeed, type ReplyMode } from "./compose";
import { modifyThread, type ThreadProgress, trashThread, untrashThread } from "./gmailApi";
import { MailComposer } from "./MailComposer";
import type { ComposeAttachment, ComposeRequest } from "./personalDraft";
import {
  gmailThreadRef,
  invertChange,
  isUnread,
  type LabelChange,
  type MailView,
  SYSTEM_FOLDERS,
} from "./mailModel";
import { MailListSkeleton, useMailListFocus } from "./MailList";
import { MailReader, type ThreadActions } from "./MailReader";
import { PersonalMailSearch } from "./MailSearch";
import { MailSectionNav, type MailAccountsQuery } from "./MailSectionNav";
import { MailErrorState, MailPaneSkeleton } from "./MailStates";
import { useMailAccount } from "./mailStore";
import {
  currentMailbox,
  loadThreadBody,
  mailboxSignal,
  mailboxConnectionVersion,
  subscribeMailboxConnection,
} from "./mailSync";
import { MailThreadList } from "./MailThreadList";
import { MailToolbar } from "./MailToolbar";
import { displayName, type ParsedMessage, parseMessage } from "./mime";
import { fetchSharedAccounts } from "./sharedMailApi";
import { SharedMailPage } from "./SharedMailPage";
import { useMailbox } from "./useMailbox";

export function MailPage() {
  const { searchParams } = usePantherLocation();
  const accounts = useTitlecatQuery("shared-mail-accounts", fetchSharedAccounts);
  return searchParams.get("mailbox") ? (
    <SharedMailPage accounts={accounts} />
  ) : (
    <PersonalMail accounts={accounts} />
  );
}

function PersonalMail({ accounts }: { readonly accounts: MailAccountsQuery }) {
  const account = useMailAccount();
  const connection = useSyncExternalStore(subscribeMailboxConnection, mailboxConnectionVersion);
  const profile = useTitlecatQuery(`gmail-profile:${connection}`, () =>
    currentMailbox().then(
      ({ email }) => ({ email, error: null }),
      (error: unknown) => {
        if (isTitlecatNotConnected(error)) return { email: null, error };
        throw error;
      },
    ),
  );
  // The cached account is cleared synchronously on Google disconnect, even with a loaded profile.
  if (account && profile.status !== "signed-out")
    return <MailClient key={account} myEmail={account} accounts={accounts} />;
  return (
    <PantherPage
      title="Mail"
      sidebar={<MailSectionNav accounts={accounts} />}
      sidebarLabel="Mail folders"
      sidebarScrollKey="mail"
    >
      <div className="self-start p-2 empty:hidden">
        <PageSidebarToggleButton label="Mail folders" />
      </div>
      {profile.status === "ready" || profile.status === "error" ? (
        <MailErrorState
          error={
            profile.status === "ready"
              ? (profile.data.error ?? new Error("Google was disconnected. Reconnect in Settings."))
              : profile.message
          }
          onRetry={profile.reload}
        />
      ) : (
        <TitlecatQueryView
          state={profile}
          reason="Mail reads and sends from your own Gmail through your TitleCat connection."
        >
          {() => null}
        </TitlecatQueryView>
      )}
    </PantherPage>
  );
}

function remoteAttachments(message: ParsedMessage): ComposeAttachment[] {
  return message.content.attachments
    .filter((attachment) => !attachment.inline)
    .map((attachment) => ({
      key: `${message.id}:${attachment.partId}`,
      filename: attachment.filename,
      mimeType: attachment.mimeType,
      size: attachment.size,
      source: {
        messageId: message.id,
        ...(attachment.attachmentId ? { attachmentId: attachment.attachmentId } : {}),
        ...(attachment.data ? { data: attachment.data } : {}),
      },
    }));
}

function draftRequest(
  draft: ParsedMessage,
  messages: readonly ParsedMessage[],
  email: string,
): ComposeRequest {
  const threaded = messages.some((message) => !message.labelIds.includes("DRAFT"));
  const seed = draftSeed(draft);
  // A reopened draft can include arbitrary text. Only recognize an exact quote of its parent.
  const parent =
    draft.inReplyTo &&
    messages.find(
      (message) => message.messageId === draft.inReplyTo && !message.labelIds.includes("DRAFT"),
    );
  const quote = parent && deriveReply(parent, "reply", [email]).text;
  const normalized = quote ? seed.text.replace(/\r\n/g, "\n") : seed.text;
  const replyQuote =
    quote && (normalized.endsWith(quote) || normalized.trim() === quote.trim()) ? quote : undefined;
  return {
    key: `draft:${draft.id}`,
    title: threaded ? "Draft reply" : "Draft",
    placement: threaded ? "inline" : "standalone",
    seed: replyQuote ? { ...seed, text: normalized } : seed,
    ...(replyQuote ? { replyQuote } : {}),
    attachments: remoteAttachments(draft),
    draftMessageId: draft.id,
    ...(draft.content.pendingBodies.length ||
    draft.content.attachments.some((file) => file.contentId)
      ? {
          openInGmail: `https://mail.google.com/mail/?authuser=${encodeURIComponent(email)}#all/${encodeURIComponent(draft.threadId)}`,
        }
      : {}),
  };
}

function MailClient({
  myEmail,
  accounts,
}: {
  readonly myEmail: string;
  readonly accounts: MailAccountsQuery;
}) {
  const { searchParams } = usePantherLocation();
  const search = {
    label: searchParams.get("label") || undefined,
    q: searchParams.get("q") || undefined,
    thread: searchParams.get("thread") || undefined,
  };
  const navigate = usePantherNavigate();
  const panelHost = usePantherPanelHost();
  const addToThread = useAddItemsToThread();
  const router = useRouter();
  const view: MailView = search.q
    ? { kind: "search", q: search.q }
    : { kind: "label", labelId: search.label ?? "INBOX" };
  const threadId = search.thread;
  const listRef = useMailListFocus(threadId, JSON.stringify(view));
  const mailbox = useMailbox({ view, threadId, myEmail });
  const [compose, setCompose] = useState<ComposeRequest | null>(null);
  const [hiddenDraftIds, setHiddenDraftIds] = useState<ReadonlySet<string>>(() => new Set());
  const [dismissedDraftThread, setDismissedDraftThread] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const searchInput = useRef<HTMLInputElement>(null);

  const threads = mailbox.list.status === "ready" ? mailbox.list.data.threads : [];
  const detail = mailbox.detail?.status === "ready" ? mailbox.detail.data : undefined;
  const messages = (detail?.messages ?? []).map(parseMessage);
  const labels = mailbox.labels ?? new Map();
  const folderName =
    view.kind === "search"
      ? `Search: ${view.q}`
      : (SYSTEM_FOLDERS.find((folder) => folder.id === view.labelId)?.name ??
        labels.get(view.labelId)?.name ??
        "Mail");

  const lastDraft = messages.findLast((message) => message.labelIds.includes("DRAFT"));
  const autoDraft =
    compose === null &&
    view.kind === "label" &&
    view.labelId === "DRAFT" &&
    detail !== undefined &&
    lastDraft !== undefined &&
    dismissedDraftThread !== detail.id &&
    !hiddenDraftIds.has(lastDraft.id)
      ? draftRequest(lastDraft, messages, myEmail)
      : null;
  const activeCompose = compose ?? autoDraft;

  const setSearch = (next: {
    readonly label?: string | undefined;
    readonly q?: string | undefined;
    readonly thread?: string | undefined;
  }) =>
    void navigate({
      to: "/mail",
      search: { label: next.label, q: next.q, thread: next.thread },
    });

  const hideDrafts = (...ids: readonly (string | undefined)[]) =>
    setHiddenDraftIds((current) => {
      const next = new Set(current);
      for (const id of ids) if (id) next.add(id);
      return next;
    });

  const closeComposer = () => {
    if (activeCompose?.draftMessageId && detail) setDismissedDraftThread(detail.id);
    setCompose(null);
  };

  const labelsOf = (id: string) =>
    threads.find((thread) => thread.id === id)?.labelIds ??
    (detail?.id === id ? [...new Set(messages.flatMap((message) => message.labelIds))] : []);

  const openThread = (id: string | undefined) => {
    if (activeCompose) setCompose(null);
    setDismissedDraftThread(null);
    setSearch({ label: search.label, q: search.q, thread: id });
    if (id === undefined) return;
    if (isUnread(labelsOf(id))) {
      mailbox.changeLabels({
        threadId: id,
        change: { add: [], remove: ["UNREAD"] },
        run: () => modifyThread(id, { removeLabelIds: ["UNREAD"] }),
      });
    }
  };

  const modify = (id: string, change: LabelChange) => () =>
    modifyThread(id, { addLabelIds: change.add, removeLabelIds: change.remove });

  const act = (
    id: string,
    change: LabelChange,
    run: () => Promise<unknown>,
    undo?: { readonly title: string; readonly run: () => Promise<unknown> },
  ) => {
    const index = threads.findIndex((thread) => thread.id === id);
    const signal = mailboxSignal();
    const { leavesView, settled } = mailbox.changeLabels({ threadId: id, change, run });
    if (leavesView && id === threadId) {
      openThread((threads[index + 1] ?? threads[index - 1])?.id);
    }
    if (undo) {
      toastManager.add(
        stackedThreadToast({
          type: "success",
          title: undo.title,
          actionProps: {
            children: "Undo",
            // This toast outlives the render that made it, so undo goes to Gmail and refreshes
            // instead of patching state from a stale closure.
            onClick: () =>
              void settled
                .then(async (applied) => {
                  if (!applied || signal.aborted) return;
                  await undo.run();
                  if (!signal.aborted) await mailbox.refresh();
                })
                .catch((cause: unknown) =>
                  toastManager.add(
                    stackedThreadToast({
                      type: "error",
                      title: "Could not undo",
                      description: errorMessage(cause),
                    }),
                  ),
                ),
          },
        }),
      );
    }
    void settled.then((ok) => {
      if (!ok && !signal.aborted) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Gmail did not accept that change",
            description: "The conversation was put back. Try again in a moment.",
          }),
        );
      }
    });
  };

  const actionsFor = (id: string): ThreadActions => {
    const has = (label: string) => labelsOf(id).includes(label);
    const toggle = (label: string) => {
      const change = has(label) ? { add: [], remove: [label] } : { add: [label], remove: [] };
      act(id, change, modify(id, change));
    };
    return {
      archive: () => {
        const change = { add: [], remove: ["INBOX"] };
        act(id, change, modify(id, change), {
          title: "Conversation archived",
          run: modify(id, { add: ["INBOX"], remove: [] }),
        });
      },
      moveToInbox: () => {
        const change = { add: ["INBOX"], remove: [] };
        act(id, change, modify(id, change), {
          title: "Moved to Inbox",
          run: modify(id, invertChange(change)),
        });
      },
      trash: () => {
        act(id, { add: ["TRASH"], remove: [] }, () => trashThread(id), {
          title: "Conversation moved to Trash",
          run: () => untrashThread(id),
        });
      },
      restore: () =>
        act(id, { add: [], remove: ["TRASH"] }, () => untrashThread(id), {
          title: "Restored from Trash",
          run: () => trashThread(id),
        }),
      toggleSpam: () => {
        const spam = has("SPAM");
        const change = spam
          ? { add: ["INBOX"], remove: ["SPAM"] }
          : { add: ["SPAM"], remove: ["INBOX"] };
        act(id, change, modify(id, change), {
          title: spam ? "Moved to Inbox" : "Reported as spam",
          run: modify(id, invertChange(change)),
        });
      },
      toggleRead: () => {
        const unread = has("UNREAD");
        toggle("UNREAD");
        if (!unread && id === threadId) setSearch({ label: search.label, q: search.q });
      },
      toggleStar: () => toggle("STARRED"),
      toggleLabel: toggle,
    };
  };

  const reply = (mode: ReplyMode, message?: ParsedMessage, text?: string) => {
    const target =
      message ?? messages.findLast((candidate) => !candidate.labelIds.includes("DRAFT"));
    if (!target) return;
    const derived = deriveReply(target, mode, [myEmail]);
    const seed = text ? { ...derived, text: `${text}${derived.text}` } : derived;
    const recipient = seed.to[0];
    const name = recipient ? displayName(recipient) : "";
    setCompose({
      key: randomUUID(),
      title:
        mode === "forward" ? "Forward" : mode === "replyAll" ? "Reply all" : `Reply to ${name}`,
      placement: "inline",
      ...(mode !== "forward" &&
      target.id === messages.findLast((entry) => !entry.labelIds.includes("DRAFT"))?.id
        ? { replySource: mailReplySource("gmail", myEmail, target.threadId, target.id) }
        : {}),
      seed,
      ...(mode === "forward"
        ? { attachments: remoteAttachments(target) }
        : { attachments: [], replyQuote: derived.text }),
    });
  };

  const newMessage = () =>
    setCompose({
      key: randomUUID(),
      title: "New message",
      placement: "standalone",
      seed: { to: [], cc: [], subject: "", text: "" },
      attachments: [],
    });

  const addMailRowToThread = async (
    summary: { readonly id: string },
    signal: AbortSignal,
    newThread: boolean,
    onProgress: ThreadProgress,
  ) => {
    const account = mailboxSignal();
    const request = AbortSignal.any([signal, account]);
    try {
      const fetched = await loadThreadBody(myEmail, summary.id, request, onProgress);
      const parsed = (fetched.messages ?? []).map(parseMessage);
      const sent = parsed.filter((message) => !message.labelIds.includes("DRAFT"));
      const ref = gmailThreadRef(sent, fetched.id);
      const object = await mailThreadObject({ messages: sent, ref, myEmail }, request);
      if (request.aborted) return;
      await addToThread({
        objects: [object],
        links: workObjectRefs(object),
        newThread,
        isCurrent: () => !account.aborted,
      });
    } catch (error) {
      if (!request.aborted) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Couldn't add conversation to thread",
            description: errorMessage(error),
          }),
        );
      }
    }
  };

  const refresh = async () => {
    setRefreshing(true);
    await mailbox.refresh();
    setRefreshing(false);
  };

  const onComposerSaved = (draft: { readonly message?: { readonly id: string } }) => {
    if (activeCompose && compose === null) setCompose(activeCompose);
    hideDrafts(activeCompose?.draftMessageId, draft.message?.id);
  };

  const onSent = () => {
    hideDrafts(activeCompose?.draftMessageId);
    if (detail) setDismissedDraftThread(detail.id);
    setCompose(null);
    void mailbox.refresh();
  };

  const closeComposerOnNavigate = useEffectEvent(() => setCompose(null));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- folder/route changes close the standalone composer (it autosaves)
  useEffect(
    () =>
      router.subscribe("onBeforeNavigate", (event) => {
        if (event.hrefChanged) closeComposerOnNavigate();
      }),
    [router],
  );

  const onCommand = useEffectEvent((command: KeybindingCommand) => {
    if (panelHost?.active === false) return false;
    const index = threadId ? threads.findIndex((thread) => thread.id === threadId) : -1;
    const current = threadId ? actionsFor(threadId) : null;
    const handlers: Partial<Record<KeybindingCommand, () => void>> = {
      "panther.mail.next": () => openThread(threads[index + 1]?.id ?? threads[index]?.id),
      "panther.mail.previous": () => openThread(threads[Math.max(0, index - 1)]?.id),
      "panther.mail.backToList": () => openThread(undefined),
      ...(current
        ? {
            ...(labelsOf(threadId!).includes("INBOX")
              ? { "panther.mail.archive": current.archive }
              : {}),
            "panther.mail.trash": current.trash,
            "panther.mail.star": current.toggleStar,
            "panther.mail.toggleRead": current.toggleRead,
          }
        : {}),
      ...(detail
        ? {
            "panther.mail.reply": () => reply("reply"),
            "panther.mail.replyAll": () => reply("replyAll"),
            "panther.mail.forward": () => reply("forward"),
          }
        : {}),
      "panther.mail.compose": newMessage,
      "panther.mail.search": () => searchInput.current?.focus(),
    };
    const handler = handlers[command];
    if (!handler) return false;
    handler();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers Gmail's keyboard shortcuts with the shortcut dispatcher
  useEffect(() => registerPageCommands("mail", (command) => onCommand(command)), []);

  if (mailbox.list.status === "error" && isTitlecatSignInRequired(mailbox.list.error)) {
    return (
      <PantherPage title="Mail">
        <TitlecatQueryView
          state={{ status: "signed-out" }}
          reason="Mail needs your TitleCat sign-in."
        >
          {() => null}
        </TitlecatQueryView>
      </PantherPage>
    );
  }

  const standalone = activeCompose?.placement === "standalone" ? activeCompose : null;
  const threadIndex = threadId ? threads.findIndex((thread) => thread.id === threadId) : -1;
  const hasMore = mailbox.list.status === "ready" && mailbox.list.data.nextPageToken !== undefined;
  const previousThread = threadIndex > 0 ? threads[threadIndex - 1] : undefined;
  const nextThread =
    threadIndex >= 0 && threadIndex < threads.length - 1 ? threads[threadIndex + 1] : undefined;

  return (
    <PantherPage
      title="Mail"
      sidebar={<MailSectionNav accounts={accounts} />}
      sidebarLabel="Mail folders"
      sidebarScrollKey="mail"
      actions={
        <span className="hidden truncate text-muted-foreground text-xs sm:inline">{myEmail}</span>
      }
    >
      <MailToolbar
        title={view.kind === "search" ? "Search results" : folderName}
        scope="My mail"
        count={threadId === undefined && standalone === null ? threads.length : 0}
        hasMore={hasMore}
        refreshing={refreshing}
        onRefresh={() => void refresh()}
        onCompose={newMessage}
        search={
          <PersonalMailSearch
            query={search.q ?? ""}
            inputRef={searchInput}
            active={panelHost?.active !== false}
            myEmail={myEmail}
            page={mailbox.list.status === "ready" ? mailbox.list.data : undefined}
            loading={mailbox.list.status === "loading"}
            onSearch={(q) => setSearch(q ? { q } : { label: search.label })}
            onOpen={openThread}
          />
        }
      />

      {standalone ? (
        <section aria-label="Compose" className="flex min-h-0 flex-1 flex-col">
          <div className="flex shrink-0 items-center gap-2 border-b px-2 py-1.5">
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Back to list"
              onClick={closeComposer}
            >
              <ArrowLeftIcon />
            </Button>
            <h2 className="truncate font-medium text-sm">{standalone.title}</h2>
          </div>
          <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto p-4">
            <div className="mx-auto max-w-4xl">
              <MailComposer
                key={standalone.key}
                request={standalone}
                onClose={closeComposer}
                onSaved={onComposerSaved}
                onSent={onSent}
              />
            </div>
          </div>
        </section>
      ) : threadId !== undefined ? (
        <section aria-label="Reading pane" className="flex min-h-0 flex-1 flex-col">
          {mailbox.detail?.status === "error" ? (
            <MailErrorState error={mailbox.detail.error} onRetry={mailbox.reloadDetail} />
          ) : detail === undefined ? (
            <MailPaneSkeleton />
          ) : (
            <MailReader
              key={detail.id}
              thread={detail}
              messages={messages}
              labels={labels}
              myEmail={myEmail}
              composer={activeCompose}
              hiddenDraftIds={
                activeCompose?.draftMessageId
                  ? new Set([...hiddenDraftIds, activeCompose.draftMessageId])
                  : hiddenDraftIds
              }
              actions={actionsFor(detail.id)}
              {...(threadIndex >= 0
                ? {
                    position: {
                      index: threadIndex,
                      total: threads.length,
                      hasMore,
                    },
                  }
                : {})}
              onBack={() => openThread(undefined)}
              {...(previousThread ? { onPrevious: () => openThread(previousThread.id) } : {})}
              {...(nextThread ? { onNext: () => openThread(nextThread.id) } : {})}
              onReply={reply}
              onEditDraft={(draft) => {
                setDismissedDraftThread(null);
                setCompose(draftRequest(draft, messages, myEmail));
              }}
              onCloseComposer={closeComposer}
              onComposerSaved={onComposerSaved}
              onSent={onSent}
            />
          )}
        </section>
      ) : (
        <section ref={listRef} aria-label={folderName} className="min-h-0 flex-1 overflow-y-auto">
          {mailbox.list.status === "loading" ? (
            <MailListSkeleton />
          ) : mailbox.list.status === "error" ? (
            <MailErrorState error={mailbox.list.error} onRetry={mailbox.reloadList} />
          ) : (
            <MailThreadList
              view={view}
              threads={threads}
              labels={labels}
              hasMore={hasMore}
              loadingMore={mailbox.loadingMore}
              onLoadMore={() => void mailbox.loadMore()}
              onEditSearch={() => searchInput.current?.select()}
              onOpen={(thread) => openThread(thread.id)}
              onToggleStar={(thread) => actionsFor(thread.id).toggleStar()}
              onArchive={(thread) => actionsFor(thread.id).archive()}
              onTrash={(thread) => actionsFor(thread.id).trash()}
              onToggleRead={(thread) => actionsFor(thread.id).toggleRead()}
              onAddToThread={addMailRowToThread}
            />
          )}
        </section>
      )}
    </PantherPage>
  );
}
