import { Badge } from "../../components/ui/badge";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { stackedThreadToast, toastManager } from "../../components/ui/toast";
import { supportStatusLabel } from "../home/workLogic";
import { useAddItemsToThread } from "../panel/useAddItemsToThread";
import { titlecatSessionId } from "../titlecat/titlecatAdmin";
import { onTitlecatSessionReset } from "../titlecat/titlecatSession";
import { isMailContextError, sharedMailObject } from "./agentPrompt";
import type { ThreadProgress } from "./gmailApi";
import { MailList, MailListRow } from "./MailList";
import { displayName, parseAddressList } from "./mime";
import { sharedMailItemId, sharedThreadRef, type SharedMailbox } from "./sharedMail";
import type { SharedRow } from "./sharedMailApi";

export function SharedMailList({
  rows,
  account,
  active,
  onOpen,
}: {
  readonly rows: readonly SharedRow[];
  readonly account: SharedMailbox;
  readonly active: boolean;
  readonly onOpen: (id: string) => void;
}) {
  const addToThread = useAddItemsToThread();
  const attach = async (
    row: SharedRow,
    signal: AbortSignal,
    newThread: boolean,
    progress: ThreadProgress,
  ) => {
    const login = titlecatSessionId();
    if (!login || !active || row.draft) return;
    const session = new AbortController();
    const unsubscribe = onTitlecatSessionReset(() => session.abort());
    const request = AbortSignal.any([signal, session.signal]);
    const isCurrent = () => !session.signal.aborted && titlecatSessionId() === login;
    try {
      const object = await sharedMailObject(
        { account, threadId: row.id, selected: null },
        request,
        (loaded) => progress(loaded, row.count),
      );
      if (!request.aborted && isCurrent()) {
        await addToThread({
          objects: [object],
          links: [sharedThreadRef(account, row.id)],
          newThread,
          isCurrent,
        });
      }
    } catch (error) {
      if (!request.aborted && isCurrent()) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Couldn't add conversation to thread",
            description: isMailContextError(error)
              ? error.message
              : "Couldn’t load the full message history. Refresh mail and try again.",
          }),
        );
      }
    }
    unsubscribe();
  };
  return (
    <MailList label={account.folder === "drafts" ? "Support drafts" : "Conversations"}>
      {rows.map((row) => {
        const from = parseAddressList(row.from)[0];
        const outgoing =
          row.draft ||
          account.folder === "sent" ||
          (account.route !== "crm" &&
            (row.direction === "outbound" ||
              (!row.direction &&
                account.support &&
                from?.email.toLowerCase() === account.mailbox.toLowerCase())));
        const participant = outgoing
          ? `To ${parseAddressList(row.to).map(displayName).join(", ") || row.to || "(no recipient)"}`
          : from
            ? displayName(from)
            : row.from || "Unknown sender";
        const sources = account.route === "crm" ? row.mailboxes : undefined;
        return (
          <MailListRow
            key={row.id}
            id={row.id}
            sender={participant}
            count={row.count}
            subject={row.subject}
            snippet={row.snippet}
            timestamp={row.date}
            attachment={row.attachments}
            itemId={active && !row.draft ? sharedMailItemId(row.id) : null}
            onOpen={() => onOpen(row.id)}
            onAddToThread={
              active && !row.draft
                ? (signal, newThread, progress) => attach(row, signal, newThread, progress)
                : undefined
            }
            metadata={
              account.support && row.case ? (
                <Badge variant={row.case.mine ? "info" : "secondary"} className="max-w-full">
                  <span className="truncate">
                    {row.case.mine ? "Mine · " : ""}
                    {supportStatusLabel(row.case)}
                  </span>
                </Badge>
              ) : sources?.length ? (
                <SharedTooltipTrigger
                  label={`Shared by ${sources.join(", ")}`}
                  render={<span className="truncate text-muted-foreground" />}
                >
                  <span className="sr-only">Shared by </span>
                  <span aria-hidden>via </span>
                  {sources.map((email) => email.split("@")[0]).join(", ")}
                </SharedTooltipTrigger>
              ) : null
            }
          />
        );
      })}
    </MailList>
  );
}
