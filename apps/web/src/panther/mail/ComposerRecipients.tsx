import { XIcon } from "lucide-react";
import { useId, useRef, useState, type ReactNode } from "react";

import { Button } from "../../components/ui/button";
import {
  Combobox,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
} from "../../components/ui/combobox";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { PersonAvatar } from "../people/PersonAvatar";
import { usePeople } from "../people/peopleDirectory";
import { mailContacts, recentMailThreads, recipientSuggestions } from "./mailSearchSuggestions";
import { readRecentMailContacts, useMailAccount, useThreadList } from "./mailStore";
import { displayName, type MailAddress, parseAddress, splitAddressList } from "./mime";
import {
  RECIPIENT_LABELS,
  recipientKey,
  recipientTokens,
  type RecipientField,
  type RecipientFields,
} from "./recipients";
import { supportReplyEnvelope, type SupportReply } from "./sharedMail";

interface RecipientsProps {
  readonly myEmail: string | undefined;
  readonly fields: RecipientFields;
  readonly readOnly: boolean;
  readonly fixed?: boolean;
  readonly autoFocus?: boolean;
  readonly onChange: (change: Partial<RecipientFields>) => void;
  readonly support?: { readonly reply: SupportReply | null };
}

export function ComposerRecipients(props: RecipientsProps) {
  const { fields, readOnly, myEmail, support, fixed } = props;
  const [expanded, setExpanded] = useState(!!(fields.cc || fields.bcc));
  const copies = !fixed && (expanded || !!fields.cc || !!fields.bcc);
  const people = usePeople();
  const account = useMailAccount();
  const personal = !fixed && !support && myEmail === account ? (account ?? "") : "";
  const [recent] = useState(() => ({
    email: personal,
    contacts: readRecentMailContacts(personal),
  }));
  const inbox = useThreadList(personal, { kind: "label", labelId: "INBOX" });
  const sent = useThreadList(personal, { kind: "label", labelId: "SENT" });
  const all = useThreadList(personal, { kind: "label", labelId: "ALL" });
  const reply =
    support?.reply && supportReplyEnvelope(myEmail ?? "", support.reply.message, "replyAll");
  const contacts = support
    ? mailContacts(myEmail ?? "", people, [], reply ? [...reply.to, ...reply.cc] : [])
    : personal
      ? mailContacts(
          personal,
          people,
          recentMailThreads(inbox?.threads ?? [], sent?.threads ?? [], all?.threads ?? []),
          recent.email === personal ? recent.contacts : [],
        )
      : [];

  return (
    <>
      <RecipientRow {...props} field="to" contacts={contacts}>
        {!copies && !fixed && (
          <Button
            size="compact"
            variant="ghost-muted"
            disabled={readOnly}
            onClick={() => setExpanded(true)}
          >
            Cc Bcc
          </Button>
        )}
      </RecipientRow>
      {copies || (fixed && fields.cc) ? (
        <RecipientRow
          {...props}
          field="cc"
          autoFocus={expanded && !fields.cc && !fields.bcc}
          contacts={contacts}
        />
      ) : null}
      {copies || (fixed && fields.bcc) ? (
        <RecipientRow {...props} field="bcc" autoFocus={false} contacts={contacts} />
      ) : null}
    </>
  );
}

function RecipientRow({
  fields,
  field,
  contacts,
  readOnly,
  fixed,
  autoFocus,
  onChange,
  support,
  children,
}: RecipientsProps & {
  readonly field: RecipientField;
  readonly contacts: ReturnType<typeof mailContacts>;
  readonly children?: ReactNode;
}) {
  const label = RECIPIENT_LABELS[field];
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const anchor = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const value = fields[field];
  const tokens = splitAddressList(value);
  const input = editing === value ? (tokens.pop()?.trimStart() ?? "") : "";
  const chips = [...new Set(tokens.map((token) => token.trim()).filter(Boolean))];
  const selected = new Set(
    [
      ...chips,
      ...(["to", "cc", "bcc"] as const)
        .filter((name) => name !== field)
        .flatMap((name) => recipientTokens(fields[name])),
    ].flatMap((token) => recipientKey(token) ?? []),
  );
  const matches = recipientSuggestions(input, contacts, selected);
  const visible = open && !readOnly && matches.length > 0;
  const maxLength = support ? 5000 : undefined;

  function update(text: string, commit = false, previous = chips) {
    if (readOnly) return;
    const parts = splitAddressList(text);
    const pending =
      commit && recipientKey(parts.at(-1) ?? "") ? "" : (parts.pop()?.trimStart() ?? "");
    const entries = [...previous];
    const seen = new Set(selected);
    let warning = commit && pending ? "Enter an email address or choose a suggestion." : "";
    for (const raw of parts) {
      const entry = raw.trim();
      if (!entry) continue;
      const key = recipientKey(entry);
      if (key && seen.has(key)) {
        warning = `${key} is already a recipient.`;
        continue;
      }
      if (key) seen.add(key);
      entries.push(entry);
    }
    const next = [...entries, pending].filter(Boolean).join(", ");
    if (maxLength && next.length > maxLength) {
      setNotice(`${label} can contain up to ${maxLength} characters.`);
      return;
    }
    setNotice(warning);
    setEditing(pending ? next : null);
    setOpen(!commit && !!pending);
    if (value !== next) onChange({ [field]: next });
  }

  return (
    <div className="border-b text-sm focus-within:border-ring">
      <div className="flex min-h-11 items-center gap-1">
        {fixed ? (
          <span className="w-12 shrink-0 text-muted-foreground">{label}</span>
        ) : (
          <label htmlFor={id} className="w-12 shrink-0 text-muted-foreground">
            {label}
          </label>
        )}
        <div ref={anchor} className="flex min-w-0 flex-1 flex-wrap items-center gap-1 py-1">
          {chips.map((token) => {
            const email = parseAddress(token)?.email || token;
            return (
              <span
                key={token}
                className={
                  fixed
                    ? "inline-flex max-w-full items-center rounded-full border bg-muted/40 px-2.5 py-0.5 text-xs"
                    : "inline-flex max-w-full items-center gap-1 rounded-full border bg-muted/40 ps-2.5 pe-0.5 text-xs"
                }
              >
                <SharedTooltipTrigger label={token} render={<span className="truncate" />}>
                  {fixed ? token : email}
                </SharedTooltipTrigger>
                {!fixed ? (
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    disabled={readOnly}
                    aria-label={`Remove ${email} from ${label}`}
                    onClick={() => {
                      update(
                        input,
                        false,
                        chips.filter((entry) => entry !== token),
                      );
                      inputRef.current?.focus();
                    }}
                  >
                    <XIcon />
                  </Button>
                ) : null}
              </span>
            );
          })}
          {fixed && chips.length === 0 ? (
            <span className="text-muted-foreground">No recipients</span>
          ) : null}
          {!fixed ? (
            <div className="min-w-0 flex-1 basis-10 pointer-coarse:[&_input]:text-base">
              <Combobox<MailAddress>
                items={matches}
                filter={null}
                value={null}
                inputValue={input}
                open={visible}
                onOpenChange={setOpen}
                readOnly={readOnly}
                autoHighlight={!recipientKey(input)}
                highlightItemOnHover={false}
                itemToStringLabel={(address) => address.email}
                onInputValueChange={(text, details) => {
                  if (details.reason === "input-change") update(text);
                }}
                onValueChange={(address) => {
                  if (address) update(address.email, true);
                }}
              >
                <ComboboxInput
                  id={id}
                  ref={inputRef}
                  aria-label={label}
                  autoFocus={autoFocus}
                  autoComplete="off"
                  inputMode="email"
                  spellCheck={false}
                  showTrigger={false}
                  unstyled
                  onFocus={() => setOpen(true)}
                  onBlur={() => {
                    if (input) update(input, true);
                    setOpen(false);
                  }}
                  onPaste={(event) => {
                    const text = event.clipboardData.getData("text/plain");
                    if (!/[\r\n]/.test(text)) return;
                    event.preventDefault();
                    const { selectionStart, selectionEnd } = event.currentTarget;
                    // A copied MIME display name can span several encoded words on folded lines.
                    const pasted = text
                      .replace(/(\?=)\r?\n[ \t]+(?==\?|<)/g, "$1 ")
                      .replace(/[\r\n]+/g, ", ");
                    update(
                      input.slice(0, selectionStart ?? 0) +
                        pasted +
                        input.slice(selectionEnd ?? input.length),
                      true,
                    );
                  }}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing || event.metaKey || event.ctrlKey) return;
                    if (event.key === "Escape" && visible) {
                      event.stopPropagation();
                      setOpen(false);
                    } else if (event.key === "Backspace" && !input && chips.length) {
                      event.preventDefault();
                      if (!event.repeat) update("", false, chips.slice(0, -1));
                    } else if (
                      event.key === "Enter" &&
                      !event.currentTarget.getAttribute("aria-activedescendant")
                    ) {
                      event.preventDefault();
                      update(input, true);
                    }
                  }}
                />
                <ComboboxPopup anchor={anchor} className="w-(--anchor-width)">
                  <ComboboxList aria-label={`${label} suggestions`}>
                    {matches.map((address) => (
                      <ComboboxItem key={address.email} value={address} hideIndicator>
                        <PersonAvatar name={displayName(address)} size="md" />
                        <span className="min-w-0">
                          <span className="block truncate">{displayName(address)}</span>
                          {address.name && (
                            <span className="block truncate text-muted-foreground text-xs">
                              {address.email}
                            </span>
                          )}
                        </span>
                      </ComboboxItem>
                    ))}
                  </ComboboxList>
                </ComboboxPopup>
              </Combobox>
            </div>
          ) : null}
        </div>
        {children}
      </div>
      {notice && (
        <p role="status" className="pb-2 ps-12 text-muted-foreground text-xs wrap-anywhere">
          {notice}
        </p>
      )}
    </div>
  );
}
