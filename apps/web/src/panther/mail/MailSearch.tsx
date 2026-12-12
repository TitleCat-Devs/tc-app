import { Combobox as ComboboxPrimitive } from "@base-ui/react/combobox";
import { ListFilterIcon, MailIcon, SearchIcon, UserRoundIcon, XIcon } from "lucide-react";
import { type Ref, type RefObject, useRef, useState } from "react";

import { Button } from "../../components/ui/button";
import {
  Combobox,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxStatus,
} from "../../components/ui/combobox";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../../components/ui/input-group";
import { usePeople } from "../people/peopleDirectory";
import { formatListDate, type ThreadPage } from "./mailModel";
import { mailSearchIndex, mailSuggestions, type MailSuggestion } from "./mailSearchSuggestions";
import { useThreadList } from "./mailStore";

export function MailSearch({
  query,
  label,
  inputRef,
  maxLength,
  onSearch,
}: {
  readonly query: string;
  readonly label: string;
  readonly inputRef: Ref<HTMLInputElement>;
  readonly maxLength?: number;
  readonly onSearch: (q: string) => void;
}) {
  return (
    <form
      role="search"
      className="min-w-0 flex-1 max-w-xl"
      onSubmit={(event) => {
        event.preventDefault();
        onSearch(new FormData(event.currentTarget).get("q")?.toString().trim() ?? "");
      }}
    >
      <InputGroup>
        <InputGroupAddon>
          <SearchIcon />
        </InputGroupAddon>
        <InputGroupInput
          key={query}
          ref={inputRef}
          name="q"
          type="search"
          defaultValue={query}
          placeholder={label}
          aria-label={label}
          maxLength={maxLength}
          onKeyDown={(event) => {
            if (event.key === "Escape") event.currentTarget.blur();
          }}
        />
        {query ? (
          <InputGroupAddon align="inline-end">
            <Button
              size="icon-xs"
              type="button"
              variant="ghost"
              aria-label="Clear search"
              onClick={() => onSearch("")}
            >
              <XIcon />
            </Button>
          </InputGroupAddon>
        ) : null}
      </InputGroup>
    </form>
  );
}

function suggestionKey(row: MailSuggestion) {
  return row.kind === "thread" ? `thread:${row.thread.id}` : `${row.kind}:${row.query}`;
}

function Suggestion({ row, now }: { row: MailSuggestion; now: Date }) {
  switch (row.kind) {
    case "person":
      return (
        <>
          <UserRoundIcon />
          <span className="min-w-0 flex-1">
            <span className="sr-only">Search mail with </span>
            <span className="block truncate">{row.address.name || row.address.email}</span>
            {row.address.name && (
              <span className="block truncate text-muted-foreground text-xs">
                {row.address.email}
              </span>
            )}
          </span>
        </>
      );
    case "thread":
      return (
        <>
          <MailIcon />
          <span className="min-w-0 flex-1">
            <span className="sr-only">Open conversation </span>
            <span className="block truncate">{row.thread.subject || "(no subject)"}</span>
            <span className="flex items-center gap-2 text-muted-foreground text-xs">
              <span className="min-w-0 flex-1 truncate">{row.thread.participants}</span>
              <span className="shrink-0">{formatListDate(row.thread.date, now)}</span>
            </span>
          </span>
        </>
      );
    case "filter":
      return (
        <>
          <ListFilterIcon />
          <span className="min-w-0 flex-1 truncate">{row.label}</span>
          <span className="truncate text-muted-foreground text-xs">{row.operator}</span>
        </>
      );
    case "subject":
      return (
        <>
          <ListFilterIcon />
          <span className="truncate">{row.subject}</span>
          <span className="ms-auto text-muted-foreground text-xs">Subject</span>
        </>
      );
    case "search":
      return (
        <>
          <SearchIcon />
          <span className="truncate">Search mail for “{row.query}”</span>
        </>
      );
  }
}

function useMailSearchIndex(myEmail: string, page: ThreadPage | undefined) {
  const people = usePeople();
  const inbox = useThreadList(myEmail, { kind: "label", labelId: "INBOX" });
  const sent = useThreadList(myEmail, { kind: "label", labelId: "SENT" });
  return {
    index: mailSearchIndex(
      myEmail,
      people,
      page?.threads ?? [],
      inbox?.threads ?? [],
      sent?.threads ?? [],
    ),
    now: new Date(page?.fetchedAt ?? inbox?.fetchedAt ?? sent?.fetchedAt ?? 0),
  };
}

export function PersonalMailSearch({
  query,
  inputRef,
  active,
  myEmail,
  page,
  loading,
  onSearch,
  onOpen,
}: {
  readonly query: string;
  readonly inputRef: RefObject<HTMLInputElement | null>;
  readonly active: boolean;
  readonly myEmail: string;
  readonly page: ThreadPage | undefined;
  readonly loading: boolean;
  readonly onSearch: (q: string) => void;
  readonly onOpen: (threadId: string) => void;
}) {
  const [previousQuery, setPreviousQuery] = useState(query);
  const [draft, setDraft] = useState(query);
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLFormElement>(null);
  const { index, now } = useMailSearchIndex(myEmail, page);
  const rows = mailSuggestions(draft, index);
  if (previousQuery !== query) {
    setPreviousQuery(query);
    setDraft(query);
  }
  if (!active && open) setOpen(false);

  function submit(text: string) {
    setOpen(false);
    inputRef.current?.blur();
    setDraft(text);
    onSearch(text);
  }

  return (
    <Combobox<MailSuggestion>
      items={rows}
      filter={null}
      highlightItemOnHover={false}
      open={open}
      onOpenChange={setOpen}
      value={null}
      itemToStringLabel={suggestionKey}
      inputValue={draft}
      onInputValueChange={(text, details) => {
        if (details.reason === "input-change") setDraft(text);
      }}
      onValueChange={(row, details) => {
        if (!row) return;
        if (row.kind === "thread") {
          setDraft(query);
          inputRef.current?.blur();
          onOpen(row.thread.id);
        } else if (row.kind === "filter" && row.operator.endsWith(":")) {
          details.cancel();
          setDraft(row.query);
        } else {
          submit(row.query);
        }
      }}
    >
      {/* Keep the combobox's hidden text input outside the form so Enter submits free text. */}
      <form
        role="search"
        ref={anchor}
        className="min-w-0 flex-1 max-w-xl"
        onSubmit={(event) => {
          event.preventDefault();
          submit(draft.trim());
        }}
      >
        <ComboboxPrimitive.InputGroup render={<InputGroup />}>
          <InputGroupAddon>
            <SearchIcon />
          </InputGroupAddon>
          <ComboboxPrimitive.Input
            render={<InputGroupInput nativeInput />}
            ref={inputRef}
            name="q"
            type="search"
            placeholder="Search mail"
            aria-label="Search mail"
            onFocus={() => setOpen(true)}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
              event.preventDefault();
              event.stopPropagation();
              if (!open) event.currentTarget.blur();
            }}
          />
          {draft || query ? (
            <InputGroupAddon align="inline-end">
              <Button
                size="icon-xs"
                type="button"
                variant="ghost"
                aria-label="Clear search"
                onClick={() => {
                  setDraft("");
                  if (query) onSearch("");
                  inputRef.current?.focus();
                }}
              >
                <XIcon />
              </Button>
            </InputGroupAddon>
          ) : null}
        </ComboboxPrimitive.InputGroup>
      </form>
      <ComboboxPopup anchor={anchor} className="w-(--anchor-width)">
        <ComboboxStatus>
          {loading
            ? "Loading conversations…"
            : rows.length === 1 && rows[0]?.kind === "search"
              ? "No local suggestions"
              : null}
        </ComboboxStatus>
        <ComboboxList aria-label="Mail suggestions">
          {rows.map((row) => (
            <ComboboxItem key={suggestionKey(row)} value={row} hideIndicator>
              <Suggestion row={row} now={now} />
            </ComboboxItem>
          ))}
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  );
}
