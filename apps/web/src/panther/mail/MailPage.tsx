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
import { isTitlecatSignInRequired } from "../titlecat/titlecatAdmin";
import { useTitlecatQuery } from "../useTitlecatQuery";
import { mailThreadObject } from "./agentPrompt";
import { deriveReply, type ReplyMode } from "./compose";
import {
  discardDraft,
  findDraftByMessage,
  modifyThread,
  type ThreadProgress,
  trashThread,
  untrashThread,
} from "./gmailApi";
import { MailComposer, confirmDraftDiscard, type MailComposerHandle } from "./MailComposer";
import { getGmailSenders } from "./mailWritingApi";
import { draftRequest, remoteAttachments, type ComposeRequest } from "./personalDraft";
import {
  gmailThreadRef,
  invertChange,
  isUnread,
  type LabelChange,
  type MailView,
  type ThreadSummary,
  SYSTEM_FOLDERS,
} from "./mailModel";
import { MailListSkeleton, useMailListFocus } from "./MailList";
import { MailReader, type ThreadActions } from "./MailReader";
import { PersonalMailSearch } from "./MailSearch";
import { MailSectionNav, type MailAccountsQuery } from "./MailSectionNav";
import { MailErrorState, MailPaneSkeleton } from "./MailStates";
import { removeDraftFromCache, useMailAccount } from "./mailStore";
import {
  currentMailbox,
  loadThreadBody,
  mailboxSignal,
  mailboxConnectionVersion,
  needsGmailConnection,
  refreshDrafts,
  subscribeMailboxConnection,
} from "./mailSync";
import { MailThreadList } from "./MailThreadList";
import { MailToolbar } from "./MailToolbar";
import { displayName, type ParsedMessage, parseMessage } from "./mime";
import { SharedMailPage } from "./SharedMailPage";
import { useMailAccounts } from "./useMailAccounts";
import { useMailbox } from "./useMailbox";

export function MailPage() {
  const { searchParams } = usePantherLocation();
  const accounts = useMailAccounts();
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
        if (needsGmailConnection(error)) return { email: null, error };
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

async function discardListedDraft(thread: ThreadSummary, myEmail: string) {
  const signal = mailboxSignal();
  if (!thread.draftMessageId) {
    toastManager.add(
      stackedThreadToast({
        type: "info",
        title: "Open the conversation and choose the draft to discard.",
      }),
    );
    return;
  }
  const confirmed = await confirmDraftDiscard();
  if (!confirmed || signal.aborted) return;
  try {
    const draft = await findDraftByMessage(thread.draftMessageId, signal);
    signal.throwIfAborted();
    if (!draft || draft.message.threadId !== thread.id)
      throw new Error(
        "This draft changed in Gmail. Check the latest version before discarding it.",
      );
    await discardDraft(draft, signal);
    if (signal.aborted) return;
    removeDraftFromCache(myEmail, thread.draftMessageId);
    toastManager.add(stackedThreadToast({ type: "success", title: "Draft discarded" }));
  } catch (cause) {
    if (signal.aborted) return;
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: "Couldn’t discard this draft",
        description: errorMessage(cause),
      }),
    );
  }
  void refreshDrafts();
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
  const view: MailView = search.q
    ? { kind: "search", q: search.q }
    : { kind: "label", labelId: search.label ?? "INBOX" };
  const threadId = search.thread;
  const listRef = useMailListFocus(threadId, JSON.stringify(view));
  const [compose, setCompose] = useState<ComposeRequest | null>(null);
  const mailbox = useMailbox({ view, threadId, myEmail, editing: compose !== null });
  const aliases = useTitlecatQuery(`gmail-senders:${myEmail}`, async (signal) => {
    const senders = await getGmailSenders(myEmail, signal);
    return senders.filter((sender) => !sender.isPrimary).map((sender) => sender.sendAsEmail);
  });
  const myEmails = aliases.status === "ready" ? [myEmail, ...aliases.data] : [myEmail];
  const editor = useRef<MailComposerHandle>(null);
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

  const drafts = messages.filter((message) => message.labelIds.includes("DRAFT"));
  const onlyDraft = drafts.length === 1 ? drafts[0] : undefined;
  const autoDraft =
    compose === null &&
    view.kind === "label" &&
    view.labelId === "DRAFT" &&
    detail !== undefined &&
    onlyDraft !== undefined &&
    dismissedDraftThread !== detail.id &&
    !hiddenDraftIds.has(onlyDraft.id)
      ? draftRequest(onlyDraft, messages, myEmail)
      : null;
  // Keep the original editor mounted when a background read reports a replacement message ID.
  if (autoDraft) setCompose(autoDraft);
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

  const clearComposer = () => {
    if (detail) setDismissedDraftThread(detail.id);
    setCompose(null);
    setHiddenDraftIds(new Set());
  };

  const closeComposer = (reason?: "navigate") => {
    clearComposer();
    if (reason === "navigate") return;
    if (activeCompose?.placement === "standalone" && activeCompose.draftMessageId) {
      setSearch({ label: search.label, q: search.q });
    } else if (detail) mailbox.reloadDetail();
  };

  const afterClose = (next: () => void) => {
    if (!editor.current) return next();
    void editor.current.close(() => {
      clearComposer();
      next();
    });
  };

  const labelsOf = (id: string) =>
    threads.find((thread) => thread.id === id)?.labelIds ??
    (detail?.id === id ? [...new Set(messages.flatMap((message) => message.labelIds))] : []);

  const openThread = (id: string | undefined) =>
    afterClose(() => {
      setDismissedDraftThread(threadId ?? null);
      setHiddenDraftIds(new Set());
      setSearch({ label: search.label, q: search.q, thread: id });
      if (id === undefined) return;
      if (isUnread(labelsOf(id))) {
        mailbox.changeLabels({
          threadId: id,
          change: { add: [], remove: ["UNREAD"] },
          run: () => modifyThread(id, { removeLabelIds: ["UNREAD"] }),
        });
      }
    });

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
        if (view.kind === "label" && view.labelId === "DRAFT") {
          if (editor.current) editor.current.discard();
          else {
            const row = threads.find((thread) => thread.id === id);
            if (row) void discardListedDraft(row, myEmail);
          }
          return;
        }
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
        if (has("UNREAD") || id !== threadId) return toggle("UNREAD");
        afterClose(() => {
          toggle("UNREAD");
          setSearch({ label: search.label, q: search.q });
        });
      },
      toggleStar: () => toggle("STARRED"),
      toggleLabel: toggle,
    };
  };

  const reply = (mode: ReplyMode, message?: ParsedMessage, helpWrite?: boolean) => {
    const target =
      message ?? messages.findLast((candidate) => !candidate.labelIds.includes("DRAFT"));
    if (!target) return;
    const seed = deriveReply(target, mode, myEmails);
    const recipient = seed.to[0];
    const name = recipient ? displayName(recipient) : "";
    afterClose(() =>
      setCompose({
        myEmail,
        key: randomUUID(),
        title: mode === "forward" ? "Forward" : seed.cc.length ? "Reply all" : `Reply to ${name}`,
        placement: "inline",
        ...(helpWrite ? { helpWrite } : {}),
        seed,
        ...(mode === "forward"
          ? { attachments: remoteAttachments(target) }
          : { attachments: [], replyQuote: seed.text }),
      }),
    );
  };

  const newMessage = () =>
    afterClose(() =>
      setCompose({
        myEmail,
        key: randomUUID(),
        title: "New message",
        placement: "standalone",
        seed: { to: [], cc: [], subject: "", text: "" },
        attachments: [],
      }),
    );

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
    editor.current?.refresh();
    setRefreshing(true);
    await mailbox.refresh();
    setRefreshing(false);
  };

  const onComposerSaved = (draft: { readonly message?: { readonly id: string } }) => {
    hideDrafts(activeCompose?.draftMessageId, draft.message?.id);
  };

  const onSent = () => {
    closeComposer();
    mailbox.reloadList();
  };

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
            "panther.mail.trash": () => {
              if (editor.current) editor.current.discard();
              else current.trash();
            },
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
      sidebar={<MailSectionNav accounts={accounts} beforeOpen={afterClose} />}
      sidebarLabel="Mail folders"
      sidebarScrollKey="mail"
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
            onSearch={(q) => afterClose(() => setSearch(q ? { q } : { label: search.label }))}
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
              onClick={() => editor.current?.close()}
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
                editorRef={editor}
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
              myEmails={myEmails}
              composer={activeCompose}
              editorRef={editor}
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
              onEditDraft={(draft) =>
                afterClose(() => {
                  setDismissedDraftThread(null);
                  setCompose(draftRequest(draft, messages, myEmail));
                })
              }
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
