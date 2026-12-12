import { Badge } from "../../components/ui/badge";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { supportStatusLabel } from "../home/workLogic";
import { MailList, MailListRow } from "./MailList";
import { displayName, parseAddressList } from "./mime";
import { sharedMailItemId, type SharedMailbox } from "./sharedMail";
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
  return (
    <MailList label={account.folder === "drafts" ? "Support drafts" : "Conversations"}>
      {rows.map((row) => {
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
