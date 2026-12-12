import type { KeybindingCommand } from "@t3tools/contracts";
import { PaperclipIcon, RotateCwIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../../components/ui/empty";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { stackedThreadToast, toastManager } from "../../components/ui/toast";
import { reloadWork } from "../home/workApi";
import { supportStatusLabel } from "../home/workLogic";
import { ItemPresence } from "../links/ItemPresence";
import { registerPageCommands } from "../pageShortcuts";
import {
  usePantherLocation,
  usePantherNavigate,
  usePantherPanelHost,
} from "../panel/pantherRouter";
import { PageSidebarToggleButton, PantherPage, TitlecatQueryView } from "../PantherPage";
import { formatListDate } from "./mailModel";
import { MailSearch } from "./MailSearch";
import { MailSectionNav, type MailAccountsQuery } from "./MailSectionNav";
import { MailPaneSkeleton, SharedMailError, SharedMailMore } from "./MailStates";
import { MailThreadListSkeleton } from "./MailThreadList";
import { displayName, parseAddressList } from "./mime";
import {
  mergeMailPages,
  sharedMailbox,
  sharedMailItemId,
  type SharedMailbox,
  type SupportReply,
} from "./sharedMail";
import { fetchSharedMail, type SharedRow } from "./sharedMailApi";
import { SharedMailReader } from "./SharedMailReader";
import { SupportComposer } from "./SupportComposer";
import { useSharedMailPages } from "./useSharedMailPages";

export function SharedMailPage({ accounts }: { readonly accounts: MailAccountsQuery }) {
  const { searchParams } = usePantherLocation();
  const account = accounts.status === "ready" ? sharedMailbox(accounts.data, searchParams) : null;
  if (account) {
    return (
      <SharedMailboxClient key={JSON.stringify(account)} accounts={accounts} account={account} />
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
        <PageSidebarToggleButton label="Mail folders" />
      </div>
      {accounts.status === "loading" ? (
        <MailPaneSkeleton />
      ) : accounts.status === "signed-out" ? (
        <TitlecatQueryView state={accounts} reason="Sign in to see the mail shared with your team.">
          {() => null}
        </TitlecatQueryView>
      ) : (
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
}: {
  readonly accounts: MailAccountsQuery;
  readonly account: SharedMailbox;
}) {
  const { searchParams } = usePantherLocation();
  const navigate = usePantherNavigate();
  const panel = usePantherPanelHost();
  const searchInput = useRef<HTMLInputElement>(null);
  const [selection, setComposer] = useState<
    "new" | SupportReply | { threadId: string; draftId: string } | null
  >(null);
  const [generation, setGeneration] = useState(0);
  const drafts = account.folder === "drafts";
  const threadId = drafts ? null : searchParams.get("thread");
  const composer = selection === "new" || selection?.threadId === threadId ? selection : null;
  // A personal draft opened inside a shared conversation stays out of that conversation's URL.
  const draftId = drafts
    ? searchParams.get("supportDraft")
    : composer && composer !== "new" && "draftId" in composer
      ? composer.draftId
      : null;
  const list = useSharedMailPages(
    "shared-mail-list",
    (signal, page) => fetchSharedMail(account, signal, page),
    (current, next) => ({ ...next, threads: mergeMailPages(current.threads, next.threads) }),
  );
  const rows = list.data?.threads ?? [];
  const now = new Date(list.data?.fetchedAt ?? 0);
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
      sidebar={<MailSectionNav accounts={accounts} onCompose={compose} />}
      sidebarLabel="Mail folders"
      sidebarScrollKey="mail"
      actions={
        account.support ? (
          <span className="truncate text-muted-foreground text-xs">{account.mailbox}</span>
        ) : null
      }
    >
      <div className="@container/mail flex min-h-0 flex-1 flex-col">
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b px-3 py-2">
          <PageSidebarToggleButton label="Mail folders" />
          <div className="flex min-w-0 flex-1 items-center gap-2 @xl/mail:max-w-[45%]">
            <h2 className="truncate font-medium text-sm">{account.title}</h2>
            {!account.support ? <Badge variant="secondary">Read only</Badge> : null}
          </div>
          {drafts ? null : (
            <div className="order-last flex w-full @xl/mail:order-none @xl/mail:w-auto @xl/mail:flex-1">
              <MailSearch
                inputRef={searchInput}
                query={account.search}
                maxLength={500}
                label={
                  account.support
                    ? `Search ${account.title.replace(" · ", " ")}`
                    : "Search CRM mail"
                }
                onSearch={(q) => void navigate({ to: "/mail", search: { ...route, q } })}
              />
            </div>
          )}
          <Button size="icon-sm" variant="ghost" aria-label="Refresh" onClick={refresh}>
            <RotateCwIcon />
          </Button>
        </div>
        <section
          hidden={!!threadId}
          aria-label={account.title}
          className="min-h-0 flex-1 overflow-y-auto"
        >
          {list.state.status === "loading" ? (
            <MailThreadListSkeleton />
          ) : list.state.status === "error" ? (
            <SharedMailError message={list.state.message} onRetry={list.state.reload} />
          ) : list.state.status === "signed-out" ? (
            <TitlecatQueryView
              state={list.state}
              reason="Sign in to see the mail shared with your team."
            >
              {() => null}
            </TitlecatQueryView>
          ) : rows.length === 0 ? (
            <Empty size="compact">
              <EmptyHeader>
                <EmptyTitle>
                  {account.search ? "No results" : drafts ? "No drafts" : "No conversations"}
                </EmptyTitle>
                <EmptyDescription>
                  {account.search
                    ? `Nothing matched “${account.search}” in ${account.title}.`
                    : drafts
                      ? "Your saved Support drafts will appear here."
                      : account.support
                        ? "There’s no Support mail in this folder yet."
                        : "Only conversations labelled CRM in Gmail appear here."}
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <>
              <ul aria-label={drafts ? "Support drafts" : "Conversations"}>
                {rows.map((row) => (
                  <SharedMailRow
                    key={row.id}
                    account={account}
                    row={row}
                    showPresence={!threadId && !row.draft}
                    now={now}
                    onOpen={() => open(row.id)}
                  />
                ))}
              </ul>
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
        {threadId ? (
          <SharedMailReader
            key={`${threadId}:${generation}`}
            account={account}
            threadId={threadId}
            onBack={() => open()}
            onPrevious={previous ? () => open(previous.id) : undefined}
            onNext={next ? () => open(next.id) : undefined}
            onReply={(reply) => setComposer(reply)}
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

function SharedMailRow({
  account,
  row,
  showPresence,
  now,
  onOpen,
}: {
  readonly account: SharedMailbox;
  readonly row: SharedRow;
  readonly showPresence: boolean;
  readonly now: Date;
  readonly onOpen: () => void;
}) {
  const from = parseAddressList(row.from)[0];
  const outgoing =
    row.draft ||
    account.folder === "sent" ||
    (account.support && from?.email.toLowerCase() === account.mailbox.toLowerCase());
  const participant = outgoing
    ? `To ${parseAddressList(row.to).map(displayName).join(", ") || row.to || "(no recipient)"}`
    : from
      ? displayName(from)
      : row.from || "Unknown sender";
  const sources = account.route === "crm" ? row.mailboxes : undefined;
  return (
    <li className="flex items-center border-b hover:bg-accent/50">
      <button
        type="button"
        onClick={onOpen}
        className="flex min-w-0 flex-1 flex-col gap-1 px-3 py-2 text-start text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset @2xl/mail:flex-row @2xl/mail:items-center @2xl/mail:gap-3"
      >
        <span className="flex min-w-0 items-center gap-1.5 @2xl/mail:w-40 @2xl/mail:shrink-0 @4xl/mail:w-56">
          <span className="truncate font-medium">{participant}</span>
          {row.count > 1 ? (
            <span className="text-muted-foreground text-xs tabular-nums">{row.count}</span>
          ) : null}
          <span className="ms-auto shrink-0 text-muted-foreground text-xs tabular-nums @2xl/mail:hidden">
            {formatListDate(row.date, now)}
          </span>
        </span>
        <span className="flex min-w-0 items-center gap-1.5 @2xl/mail:flex-1">
          <span className="min-w-0 truncate">
            <span>{row.subject || "(no subject)"}</span>
            {row.snippet ? <span className="text-muted-foreground"> · {row.snippet}</span> : null}
          </span>
          {row.attachments ? (
            <PaperclipIcon
              aria-label="Has attachments"
              className="size-3.5 shrink-0 text-muted-foreground"
            />
          ) : null}
        </span>
        {sources?.length ? (
          <SharedTooltipTrigger
            label={`Shared by ${sources.join(", ")}`}
            render={
              <span className="max-w-full truncate text-muted-foreground text-xs @2xl/mail:max-w-40" />
            }
          >
            <span className="sr-only">Shared by </span>
            <span aria-hidden>via </span>
            {sources.map((email) => email.split("@")[0]).join(", ")}
          </SharedTooltipTrigger>
        ) : null}
        {account.support && row.case ? (
          <Badge variant={row.case.mine ? "info" : "secondary"}>
            {row.case.mine ? "Mine · " : ""}
            {supportStatusLabel(row.case)}
          </Badge>
        ) : null}
        <span className="hidden shrink-0 text-muted-foreground text-xs tabular-nums @2xl/mail:inline">
          {formatListDate(row.date, now)}
        </span>
      </button>
      {showPresence && (
        <ItemPresence itemId={sharedMailItemId(row.id)} compact className="shrink-0 pe-3" />
      )}
    </li>
  );
}
