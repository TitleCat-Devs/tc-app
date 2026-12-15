import type { KeybindingCommand } from "@t3tools/contracts";
import { type RefObject, useEffect, useEffectEvent, useRef, useState } from "react";

import { stackedThreadToast, toastManager } from "../../components/ui/toast";
import { reloadWork } from "../home/workApi";
import { registerPageCommands, usePageRefresh } from "../pageShortcuts";
import {
  usePantherLocation,
  usePantherNavigate,
  usePantherPanelHost,
} from "../panel/pantherRouter";
import { PageSidebarToggleButton, PantherPage } from "../PantherPage";
import { SegmentedControl, SegmentedControlItem } from "../ui/SegmentedControl";
import { MailListSkeleton, useMailListFocus } from "./MailList";
import { MailSearch } from "./MailSearch";
import { MailSectionNav, type MailAccountsQuery } from "./MailSectionNav";
import { MailListEmpty, MailPaneSkeleton, SharedMailError, SharedMailMore } from "./MailStates";
import { MailToolbar } from "./MailToolbar";
import { SharedMailList } from "./SharedMailList";
import {
  sharedMailbox,
  TEAMMATE_FOLDERS,
  type SharedMailbox,
  type SupportReply,
} from "./sharedMail";
import { SharedMailReader } from "./SharedMailReader";
import { SupportComposer } from "./SupportComposer";
import { useSharedMailList } from "./useSharedMailPages";

export function SharedMailPage({ accounts }: { readonly accounts: MailAccountsQuery }) {
  const { searchParams } = usePantherLocation();
  // Clearing a submitted query remounts the mailbox and its search field.
  const searchInput = useRef<HTMLInputElement>(null);
  const account = accounts.status === "ready" ? sharedMailbox(accounts.data, searchParams) : null;
  usePageRefresh(
    !account && (accounts.status === "ready" || accounts.status === "error")
      ? accounts.reload
      : null,
  );
  if (account) {
    return (
      <SharedMailboxClient
        key={JSON.stringify([account.mailbox, account.search, account.support && account.folder])}
        accounts={accounts}
        account={account}
        searchInput={searchInput}
      />
    );
  }

  return (
    <PantherPage
      title="Mail"
      sidebar={<MailSectionNav accounts={accounts} />}
      sidebarLabel="Mail folders"
      sidebarScrollKey="mail"
    >
      <div className="self-start p-2 empty:hidden">
        <PageSidebarToggleButton showLabel />
      </div>
      {accounts.status === "loading" ? (
        <MailPaneSkeleton />
      ) : accounts.status === "signed-out" ? null : (
        <SharedMailError
          message={
            accounts.status === "error"
              ? accounts.message
              : "This mailbox isn’t shared with your account. Choose another mailbox or refresh access."
          }
          onRetry={accounts.reload}
        />
      )}
    </PantherPage>
  );
}

function SharedMailboxClient({
  accounts,
  account,
  searchInput,
}: {
  readonly accounts: MailAccountsQuery;
  readonly account: SharedMailbox;
  readonly searchInput: RefObject<HTMLInputElement | null>;
}) {
  const { searchParams } = usePantherLocation();
  const navigate = usePantherNavigate();
  const panel = usePantherPanelHost();
  const [selection, setComposer] = useState<
    "new" | SupportReply | { threadId: string; draftId: string } | null
  >(null);
  const [generation, setGeneration] = useState(0);
  const drafts = account.folder === "drafts";
  const threadId = drafts ? null : searchParams.get("thread");
  const listRef = useMailListFocus(threadId, account.folder);
  const composer = selection === "new" || selection?.threadId === threadId ? selection : null;
  // A personal draft opened inside a shared conversation stays out of that conversation's URL.
  const draftId = drafts
    ? searchParams.get("supportDraft")
    : composer && composer !== "new" && "draftId" in composer
      ? composer.draftId
      : null;
  const list = useSharedMailList(account);
  const denied =
    list.state.status === "signed-out" ||
    (list.state.status === "error" &&
      (list.state.httpStatus === 403 || list.state.httpStatus === 404));
  // An aggregate conversation can lose some or all of its messages when staff access changes.
  const owners =
    account.route === "crm" && accounts.status === "ready" ? accounts.data.accounts : null;
  const rows = list.data?.threads ?? [];
  const index = rows.findIndex((item) => item.id === threadId);
  const previous = rows[index - 1];
  const next = index >= 0 ? rows[index + 1] : undefined;
  const label = drafts ? "DRAFT" : searchParams.get("label");
  const route = { mailbox: account.route, label };
  const open = (id?: string, replace = false) => {
    void navigate({
      to: "/mail",
      replace,
      search: { ...route, q: account.search, ...(drafts ? { supportDraft: id } : { thread: id }) },
    });
  };
  const refresh = () => {
    list.state.reload();
    setGeneration((n) => n + 1);
  };
  usePageRefresh(refresh);
  const compose =
    account.support && list.data?.account.can_compose ? () => setComposer("new") : undefined;
  const onCommand = useEffectEvent((command: KeybindingCommand) => {
    if (panel?.active === false || composer || draftId) return false;
    const handlers: Partial<Record<KeybindingCommand, (() => void) | undefined>> = {
      "panther.mail.next": () => {
        const row = threadId ? next : rows[0];
        if (row) open(row.id);
      },
      "panther.mail.previous": () => {
        if (previous) open(previous.id);
      },
      "panther.mail.backToList": threadId ? () => open() : undefined,
      "panther.mail.compose": compose,
      "panther.mail.search": drafts ? undefined : () => searchInput.current?.focus(),
    };
    const handler = handlers[command];
    if (!handler) return false;
    handler();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- connects only the actions this mailbox supports to Panther's keyboard dispatcher
  useEffect(() => registerPageCommands("mail", (command) => onCommand(command)), []);

  return (
    <PantherPage
      title="Mail"
      sidebar={<MailSectionNav accounts={accounts} />}
      sidebarLabel="Mail folders"
      sidebarScrollKey="mail"
    >
      <div className="flex min-h-0 flex-1 flex-col">
        <MailToolbar
          title={account.title}
          scope={
            account.support
              ? drafts
                ? "Yours"
                : "Shared"
              : account.route === "crm"
                ? "Read only"
                : "CRM · Read only"
          }
          count={threadId ? 0 : rows.length}
          hasMore={!!list.data?.next_page}
          drafts={drafts}
          onRefresh={refresh}
          onCompose={compose}
          composeLabel="Write as Support"
          filters={
            !account.support && account.route !== "crm" ? (
              <SegmentedControl
                aria-label="Teammate CRM mail"
                className="@max-md/mailbar:w-full"
                value={account.folder}
                onValueChange={(next) => {
                  const filter = TEAMMATE_FOLDERS.find(({ folder }) => folder === next);
                  if (!filter) return;
                  void navigate({
                    to: "/mail",
                    search: {
                      mailbox: account.route,
                      label: filter.folder === "all" ? undefined : filter.id,
                      q: account.search,
                    },
                  });
                }}
              >
                {TEAMMATE_FOLDERS.map(({ folder, name }) => (
                  <SegmentedControlItem
                    key={folder}
                    value={folder}
                    className="@max-md/mailbar:flex-1"
                  >
                    {name}
                  </SegmentedControlItem>
                ))}
              </SegmentedControl>
            ) : null
          }
          search={
            drafts ? null : (
              <MailSearch
                inputRef={searchInput}
                query={account.search}
                maxLength={500}
                label={
                  account.support
                    ? `Search ${account.title.replace(" · ", " ")}`
                    : "Search CRM mail"
                }
                onSearch={(q) => {
                  void navigate({ to: "/mail", search: { ...route, q } }).then(() => {
                    if (!q) searchInput.current?.focus();
                  });
                }}
              />
            )
          }
        />
        <section
          key={account.folder}
          ref={listRef}
          hidden={!!threadId && !denied}
          aria-label={account.title}
          className="min-h-0 flex-1 overflow-y-auto"
        >
          {list.state.status === "loading" ? (
            <MailListSkeleton />
          ) : list.state.status === "error" ? (
            <SharedMailError message={list.state.message} onRetry={list.state.reload} />
          ) : list.state.status === "signed-out" ? null : rows.length === 0 ? (
            <MailListEmpty
              title={account.search ? "No results" : drafts ? "No drafts" : "No conversations"}
              description={
                account.search
                  ? `Nothing matched “${account.search}” in ${account.title}.`
                  : drafts
                    ? "Your saved Support drafts will appear here."
                    : account.support
                      ? "There’s no Support mail in this folder yet."
                      : "Only conversations labelled CRM in Gmail appear here."
              }
              onEditSearch={account.search ? () => searchInput.current?.select() : undefined}
            />
          ) : (
            <>
              <SharedMailList rows={rows} account={account} active={!threadId} onOpen={open} />
              {list.data?.next_page ? (
                <SharedMailMore
                  label={drafts ? "More drafts" : "More conversations"}
                  loading={list.loadingMore}
                  error={list.moreError}
                  onClick={list.loadMore}
                />
              ) : null}
            </>
          )}
        </section>
        {threadId && !denied ? (
          <SharedMailReader
            key={JSON.stringify([threadId, generation, owners])}
            account={account}
            threadId={threadId}
            onBack={() => open()}
            onPrevious={previous ? () => open(previous.id) : undefined}
            onNext={next ? () => open(next.id) : undefined}
            composerOpen={!!(composer || draftId)}
            onReply={(reply) =>
              setComposer((current) =>
                current === "new" || current?.threadId === threadId ? current : reply,
              )
            }
            onResumeDraft={(draftId) => setComposer({ threadId, draftId })}
            onCaseChange={list.state.reload}
          />
        ) : null}
        {account.support && (composer || draftId) ? (
          <SupportComposer
            key={draftId ?? "compose"}
            sender={account.mailbox}
            draftId={draftId}
            reply={composer && composer !== "new" && "message" in composer ? composer : null}
            onClose={(result) => {
              setComposer(null);
              if (drafts && draftId) open(undefined, true);
              if (result !== "closed") {
                if (result === "sent") reloadWork();
                refresh();
                if (result === "refresh") return;
                toastManager.add(
                  stackedThreadToast({
                    type: "success",
                    ...(result === "saved" && !drafts
                      ? {
                          actionProps: {
                            children: "Open drafts",
                            onClick: () =>
                              void navigate({
                                to: "/mail",
                                search: { mailbox: "support", label: "DRAFT" },
                              }),
                          },
                        }
                      : {}),
                    title:
                      result === "sent"
                        ? "Sent from Support"
                        : result === "discarded"
                          ? "Support draft discarded"
                          : "Saved in Support drafts",
                  }),
                );
              }
            }}
          />
        ) : null}
      </div>
    </PantherPage>
  );
}
