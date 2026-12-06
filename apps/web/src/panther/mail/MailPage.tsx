import { useNavigate, useRouter, useSearch } from "@tanstack/react-router";
import { MailIcon, RotateCwIcon, SearchIcon, SquarePenIcon, XIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { Button } from "../../components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../../components/ui/empty";
import { Kbd } from "../../components/ui/kbd";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../../components/ui/input-group";
import { useSidebar } from "../../components/ui/sidebar";
import { stackedThreadToast, toastManager } from "../../components/ui/toast";
import { cn, randomUUID } from "../../lib/utils";
import { PantherPage, SignOutButton, TitlecatQueryView } from "../PantherPage";
import { isTitlecatNotConnected, isTitlecatSignInRequired } from "../titlecat/titlecatAdmin";
import { useTitlecatQuery } from "../useTitlecatQuery";
import { buildAgentDraftPrompt } from "./agentPrompt";
import { deriveReply, draftSeed, type ReplyMode } from "./compose";
import { getProfile, modifyThread, trashThread, untrashThread } from "./gmailApi";
import { type ComposeAttachment, type ComposeRequest, MailComposer } from "./MailComposer";
import {
  invertChange,
  type LabelChange,
  type MailView,
  SYSTEM_FOLDERS,
  type ThreadSummary,
  isUnread,
} from "./mailModel";
import { MailReader, type ThreadActions } from "./MailReader";
import { clearMailFolders, onComposeRequest } from "./mailStore";
import { errorMessage, MailErrorState, MailPaneSkeleton } from "./MailStates";
import { MailThreadList, MailThreadListSkeleton } from "./MailThreadList";
import { displayName, type ParsedMessage, parseMessage } from "./mime";
import { useMailbox } from "./useMailbox";

const POLL_MS = 60_000;

export function MailPage() {
  const profile = useTitlecatQuery("gmail-profile", (signal) =>
    getProfile(signal).then(
      (data) => ({ email: data.emailAddress, error: null }),
      (error: unknown) => {
        if (isTitlecatNotConnected(error)) return { email: null, error };
        throw error;
      },
    ),
  );
  if (profile.status === "ready" && profile.data.email !== null) {
    return (
      <MailClient
        myEmail={profile.data.email}
        onSignedOut={() => {
          clearMailFolders();
          profile.reload();
        }}
      />
    );
  }
  return (
    <PantherPage title="Mail">
      {profile.status === "ready" || profile.status === "error" ? (
        <MailErrorState
          error={profile.status === "ready" ? profile.data.error : profile.message}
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

function draftRequest(draft: ParsedMessage, messages: readonly ParsedMessage[]): ComposeRequest {
  const threaded = messages.some((message) => !message.labelIds.includes("DRAFT"));
  return {
    key: `draft:${draft.id}`,
    title: threaded ? "Draft reply" : "Draft",
    placement: threaded ? "inline" : "standalone",
    seed: draftSeed(draft),
    attachments: remoteAttachments(draft),
    draftMessageId: draft.id,
  };
}

function isEditableTarget(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT"
  );
}

function MailClient({
  myEmail,
  onSignedOut,
}: {
  readonly myEmail: string;
  readonly onSignedOut: () => void;
}) {
  const search = useSearch({ from: "/_chat/mail" });
  const navigate = useNavigate();
  const router = useRouter();
  const sidebar = useSidebar();
  const view: MailView = search.q
    ? { kind: "search", q: search.q }
    : { kind: "label", labelId: search.label ?? "INBOX" };
  const threadId = search.thread;
  const mailbox = useMailbox({ view, threadId, myEmail });
  const [compose, setCompose] = useState<ComposeRequest | null>(null);
  const [hiddenDraftIds, setHiddenDraftIds] = useState<ReadonlySet<string>>(() => new Set());
  const [dismissedDraftThread, setDismissedDraftThread] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const searchInput = useRef<HTMLInputElement>(null);

  const threads = mailbox.list.status === "ready" ? mailbox.list.data.threads : [];
  const detail = mailbox.detail?.status === "ready" ? mailbox.detail.data : undefined;
  const messages = (detail?.messages ?? []).map(parseMessage);
  const labels = mailbox.labels;
  const folderName =
    view.kind === "search"
      ? "Search results"
      : (SYSTEM_FOLDERS.find((folder) => folder.id === view.labelId)?.name ??
        labels?.get(view.labelId)?.name ??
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
      ? draftRequest(lastDraft, messages)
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
    document
      .querySelector(`[data-thread-id="${CSS.escape(id)}"]`)
      ?.scrollIntoView({ block: "nearest" });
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
                .then(undo.run)
                .then(() => mailbox.refresh())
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
      if (!ok) {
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
      seed,
      attachments: mode === "forward" ? remoteAttachments(target) : [],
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

  const draftWithAgent = () => {
    if (messages.length === 0) return;
    const prompt = buildAgentDraftPrompt(messages, myEmail);
    void navigate({ href: `/new?${new URLSearchParams({ prompt }).toString()}` });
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

  const composeFromSidebar = useEffectEvent(newMessage);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the sidebar's Compose button lives outside this page
  useEffect(() => onComposeRequest(() => composeFromSidebar()), []);

  const closeComposerOnNavigate = useEffectEvent(() => setCompose(null));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the sidebar navigates without going through this page, so any route change closes the composer (it autosaves)
  useEffect(
    () =>
      router.subscribe("onBeforeNavigate", (event) => {
        if (event.hrefChanged) closeComposerOnNavigate();
      }),
    [router],
  );

  const poll = useEffectEvent(() => void mailbox.refresh());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls Gmail every minute while the page is visible
  useEffect(() => {
    let timer: number | undefined;
    const start = () => {
      window.clearInterval(timer);
      timer = window.setInterval(poll, POLL_MS);
    };
    const onVisibility = () => {
      if (document.hidden) {
        window.clearInterval(timer);
        return;
      }
      poll();
      start();
    };
    if (!document.hidden) start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  const onShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    if (isEditableTarget(event.target)) return;
    const index = threadId ? threads.findIndex((thread) => thread.id === threadId) : -1;
    const current = threadId ? actionsFor(threadId) : null;
    const handlers: Record<string, (() => void) | undefined> = {
      j: () => openThread(threads[index + 1]?.id ?? threads[index]?.id),
      k: () => openThread(threads[Math.max(0, index - 1)]?.id),
      u: () => openThread(undefined),
      e: current
        ? () => (labelsOf(threadId!).includes("INBOX") ? current.archive() : undefined)
        : undefined,
      "#": current?.trash,
      s: current?.toggleStar,
      U: current?.toggleRead,
      r: detail ? () => reply("reply") : undefined,
      a: detail ? () => reply("replyAll") : undefined,
      f: detail ? () => reply("forward") : undefined,
      c: newMessage,
      "/": () => searchInput.current?.focus(),
    };
    const handler = handlers[event.key];
    if (!handler) return;
    event.preventDefault();
    handler();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Gmail keyboard shortcuts listen on the window
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onShortcut(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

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
  const readerOpen = threadId !== undefined || standalone !== null;

  return (
    <PantherPage
      title="Mail"
      actions={
        <>
          <span className="hidden truncate text-muted-foreground text-xs sm:inline">{myEmail}</span>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Refresh"
            disabled={refreshing}
            onClick={() => void refresh()}
          >
            <RotateCwIcon />
          </Button>
          {sidebar.isMobile || !sidebar.open ? (
            <Button size="sm" variant="outline" onClick={newMessage}>
              <SquarePenIcon />
              Compose
            </Button>
          ) : null}
          <SignOutButton onSignedOut={onSignedOut} />
        </>
      }
    >
      <div className="flex min-h-0 flex-1">
        <section
          aria-label={folderName}
          className={cn(
            "flex min-h-0 w-full shrink-0 flex-col border-r md:w-80 lg:w-96",
            readerOpen && "max-md:hidden",
          )}
        >
          <div className="flex shrink-0 flex-col gap-2 border-b p-3">
            <form
              role="search"
              onSubmit={(event) => {
                event.preventDefault();
                const q = new FormData(event.currentTarget).get("q")?.toString().trim();
                setSearch(q ? { q } : { label: search.label });
              }}
            >
              <InputGroup>
                <InputGroupAddon>
                  <SearchIcon />
                </InputGroupAddon>
                <InputGroupInput
                  key={search.q ?? ""}
                  ref={searchInput}
                  name="q"
                  type="search"
                  defaultValue={search.q ?? ""}
                  placeholder="Search mail"
                  aria-label="Search mail"
                  onKeyDown={(event) => {
                    if (event.key === "Escape") event.currentTarget.blur();
                  }}
                />
                {search.q ? (
                  <InputGroupAddon align="inline-end">
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label="Clear search"
                      onClick={() => setSearch({ label: search.label })}
                    >
                      <XIcon />
                    </Button>
                  </InputGroupAddon>
                ) : null}
              </InputGroup>
            </form>
            <h2 className="truncate px-0.5 font-medium text-sm">{folderName}</h2>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {mailbox.list.status === "loading" ? (
              <MailThreadListSkeleton />
            ) : mailbox.list.status === "error" ? (
              <MailErrorState error={mailbox.list.error} onRetry={mailbox.reloadList} />
            ) : (
              <MailThreadList
                view={view}
                threads={threads}
                selectedId={threadId}
                hasMore={mailbox.list.data.nextPageToken !== undefined}
                loadingMore={mailbox.loadingMore}
                fetchedAt={mailbox.list.data.fetchedAt}
                onLoadMore={() => void mailbox.loadMore()}
                onOpen={(thread: ThreadSummary) => openThread(thread.id)}
                onToggleStar={(thread: ThreadSummary) => actionsFor(thread.id).toggleStar()}
              />
            )}
          </div>
        </section>
        <section
          aria-label="Reading pane"
          className={cn("min-w-0 flex-1 flex-col", readerOpen ? "flex" : "hidden md:flex")}
        >
          {standalone ? (
            <div className="flex min-h-0 flex-1 flex-col p-4">
              <MailComposer
                key={standalone.key}
                request={standalone}
                onClose={closeComposer}
                onSaved={onComposerSaved}
                onSent={onSent}
              />
            </div>
          ) : threadId === undefined ? (
            <ReaderPlaceholder />
          ) : mailbox.detail?.status === "error" ? (
            <MailErrorState error={mailbox.detail.error} onRetry={mailbox.reloadDetail} />
          ) : detail === undefined ? (
            <MailPaneSkeleton />
          ) : (
            <MailReader
              key={detail.id}
              thread={detail}
              messages={messages}
              labels={labels ?? new Map()}
              myEmail={myEmail}
              composer={activeCompose}
              hiddenDraftIds={
                activeCompose?.draftMessageId
                  ? new Set([...hiddenDraftIds, activeCompose.draftMessageId])
                  : hiddenDraftIds
              }
              actions={actionsFor(detail.id)}
              onBack={() => openThread(undefined)}
              onReply={reply}
              onReplyWithText={(text) => reply("reply", undefined, text)}
              onEditDraft={(draft) => {
                setDismissedDraftThread(null);
                setCompose(draftRequest(draft, messages));
              }}
              onDraftWithAgent={draftWithAgent}
              onCloseComposer={closeComposer}
              onComposerSaved={onComposerSaved}
              onSent={onSent}
            />
          )}
        </section>
      </div>
    </PantherPage>
  );
}

function ReaderPlaceholder() {
  return (
    <Empty className="flex-1">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <MailIcon />
        </EmptyMedia>
        <EmptyTitle>No conversation open</EmptyTitle>
        <EmptyDescription>Choose one from the list to read it here.</EmptyDescription>
      </EmptyHeader>
      <p className="flex flex-wrap justify-center gap-x-3 gap-y-1 text-muted-foreground text-xs">
        <span>
          <Kbd>j</Kbd> <Kbd>k</Kbd> move
        </span>
        <span>
          <Kbd>c</Kbd> compose
        </span>
        <span>
          <Kbd>/</Kbd> search
        </span>
      </p>
    </Empty>
  );
}
