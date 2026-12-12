import { Combobox as ComboboxPrimitive } from "@base-ui/react/combobox";
import {
  ArrowDownLeftIcon,
  ArrowUpRightIcon,
  ListFilterIcon,
  MailIcon,
  MailOpenIcon,
  PaperclipIcon,
  SearchIcon,
  TextIcon,
  UserRoundIcon,
  XIcon,
} from "lucide-react";
import { Fragment, type ReactNode, type RefObject, useRef, useState } from "react";

import { Button } from "../../components/ui/button";
import {
  Combobox,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxStatus,
} from "../../components/ui/combobox";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../../components/ui/input-group";
import { Kbd } from "../../components/ui/kbd";
import { usePageShortcutLabel } from "../pageShortcuts";
import { usePeople } from "../people/peopleDirectory";
import { MailTime } from "./MailList";
import type { ThreadPage } from "./mailModel";
import { mailSearchIndex, mailSuggestions, type MailSuggestion } from "./mailSearchSuggestions";
import { useThreadList } from "./mailStore";

function useSearchDraft(
  query: string,
  inputRef: RefObject<HTMLInputElement | null>,
  onSearch: (q: string) => void,
) {
  const [previousQuery, setPreviousQuery] = useState(query);
  const [draft, setDraft] = useState(query);
  if (previousQuery !== query) {
    setPreviousQuery(query);
    setDraft(query);
  }
  const clear = () => {
    setDraft("");
    if (query) onSearch("");
    inputRef.current?.focus();
  };
  return { draft, setDraft, clear: draft || query ? clear : undefined };
}

function SearchEnd({ clear }: { readonly clear?: (() => void) | undefined }) {
  const shortcut = usePageShortcutLabel("mail", "panther.mail.search");
  if (!clear && !shortcut) return null;
  return (
    <InputGroupAddon align="inline-end">
      {clear ? (
        <span className="flex">
          <Button
            size="icon-xs"
            type="button"
            variant="ghost-muted"
            aria-label="Clear search"
            onClick={clear}
          >
            <XIcon />
          </Button>
        </span>
      ) : (
        <span className="flex max-w-24 overflow-hidden">
          <Kbd>{shortcut}</Kbd>
        </span>
      )}
    </InputGroupAddon>
  );
}

export function MailSearch({
  query,
  label,
  inputRef,
  maxLength,
  onSearch,
}: {
  readonly query: string;
  readonly label: string;
  readonly inputRef: RefObject<HTMLInputElement | null>;
  readonly maxLength?: number;
  readonly onSearch: (q: string) => void;
}) {
  const { draft, setDraft, clear } = useSearchDraft(query, inputRef, onSearch);
  return (
    <form
      role="search"
      className="flex min-w-0"
      onSubmit={(event) => {
        event.preventDefault();
        onSearch(draft.trim());
      }}
    >
      <InputGroup>
        <InputGroupAddon>
          <SearchIcon />
        </InputGroupAddon>
        <InputGroupInput
          ref={inputRef}
          name="q"
          type="search"
          value={draft}
          autoComplete="off"
          onChange={(event) => setDraft(event.currentTarget.value)}
          placeholder={label}
          aria-label={label}
          maxLength={maxLength}
          onKeyDown={(event) => {
            if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            event.stopPropagation();
            setDraft(query);
            event.currentTarget.blur();
          }}
        />
        <SearchEnd clear={clear} />
      </InputGroup>
    </form>
  );
}

function suggestionKey(row: MailSuggestion) {
  return row.kind === "thread" ? `thread:${row.thread.id}` : `${row.kind}:${row.query}`;
}

const sectionNames = {
  person: "People",
  thread: "Conversations",
  filter: "Filters",
  subject: "Subjects",
  search: "",
};

const filterIcons: Readonly<Record<string, ReactNode>> = {
  "from:": <ArrowDownLeftIcon />,
  "to:": <ArrowUpRightIcon />,
  "subject:": <TextIcon />,
  "has:attachment": <PaperclipIcon />,
  "is:unread": <MailIcon />,
};

function Suggestion({ row }: { row: MailSuggestion }) {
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
          <MailOpenIcon />
          <span className="min-w-0 flex-1">
            <span className="sr-only">Open conversation </span>
            <span className="block truncate">{row.thread.subject || "(no subject)"}</span>
            <span className="flex items-center gap-2 text-muted-foreground text-xs">
              <span className="min-w-0 flex-1 truncate">{row.thread.participants}</span>
              <MailTime timestamp={row.thread.date} />
            </span>
          </span>
        </>
      );
    case "filter":
      return (
        <>
          {filterIcons[row.operator] ?? <ListFilterIcon />}
          <span className="min-w-0 flex-1 truncate">{row.label}</span>
          <span className="truncate text-muted-foreground text-xs">{row.operator}</span>
        </>
      );
    case "subject":
      return (
        <>
          <TextIcon />
          <span className="truncate">{row.subject}</span>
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
  return mailSearchIndex(
    myEmail,
    people,
    page?.threads ?? [],
    inbox?.threads ?? [],
    sent?.threads ?? [],
  );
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
  const { draft, setDraft, clear } = useSearchDraft(query, inputRef, onSearch);
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLFormElement>(null);
  const index = useMailSearchIndex(myEmail, page);
  const rows = mailSuggestions(draft, index);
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
        className="flex min-w-0"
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
            autoComplete="off"
            aria-label="Search mail"
            onFocus={() => setOpen(true)}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
              event.preventDefault();
              event.stopPropagation();
              if (!open) event.currentTarget.blur();
            }}
          />
          <SearchEnd clear={clear} />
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
          {rows.map((row, i) => (
            <Fragment key={suggestionKey(row)}>
              {row.kind !== "search" && row.kind !== rows[i - 1]?.kind ? (
                <div
                  aria-hidden
                  className="px-2 pt-2 pb-1 font-medium text-muted-foreground text-xs"
                >
                  {sectionNames[row.kind]}
                </div>
              ) : null}
              <ComboboxItem value={row} hideIndicator>
                <span className="flex min-h-6 min-w-0 flex-1 items-center gap-2 text-sm">
                  <Suggestion row={row} />
                </span>
              </ComboboxItem>
            </Fragment>
          ))}
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  );
}
