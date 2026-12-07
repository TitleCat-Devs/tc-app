import { useEffect, useState } from "react";

import {
  Autocomplete,
  AutocompleteInput,
  AutocompleteItem,
  AutocompleteList,
  AutocompletePopup,
} from "~/components/ui/autocomplete";

import { type Person, usePeople } from "../people/peopleDirectory";
import { GuestAvatar } from "./GuestAvatar";
import { type ContactSuggestion, searchContacts, warmUpContactSearch } from "./calendarApi";

const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

/** Parses `Name <email>` or a bare address; null when it is not an email. */
function parseGuest(text: string) {
  const trimmed = text.trim().replace(/[,;]$/, "");
  const bracketed = /<([^>]+)>/.exec(trimmed)?.[1]?.trim();
  const email = bracketed ?? trimmed;
  return EMAIL.test(email) ? email : null;
}

const DIRECTORY_SUGGESTIONS = 6;

/** Colleagues whose name or address matches, best first: a name or address that starts with
 * the query, then a later word of the name, then anywhere. */
function directoryMatches(people: ReadonlyMap<string, Person> | undefined, query: string) {
  if (people === undefined || query.length < 2) return [];
  const needle = query.toLowerCase();
  const matches: Array<{ readonly rank: number; readonly suggestion: ContactSuggestion }> = [];
  for (const [email, person] of people) {
    const name = person.name.toLowerCase();
    const rank =
      name.startsWith(needle) || email.startsWith(needle)
        ? 0
        : name.split(/\s+/).some((word) => word.startsWith(needle))
          ? 1
          : name.includes(needle) || email.includes(needle)
            ? 2
            : null;
    if (rank !== null) matches.push({ rank, suggestion: { email, name: person.name } });
  }
  return matches
    .toSorted((a, b) => a.rank - b.rank || a.suggestion.email.localeCompare(b.suggestion.email))
    .slice(0, DIRECTORY_SUGGESTIONS)
    .map((match) => match.suggestion);
}

export function AttendeeInput({
  existing,
  onAdd,
  autoFocus,
}: {
  readonly existing: readonly string[];
  readonly onAdd: (email: string) => void;
  readonly autoFocus?: boolean | undefined;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<{
    readonly query: string;
    readonly items: readonly ContactSuggestion[];
  }>({ query: "", items: [] });
  const trimmed = query.trim();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- searches Google contacts as the user types, debounced
  useEffect(() => {
    if (trimmed.length < 2) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      searchContacts(trimmed, controller.signal)
        .then((items) => setResults({ query: trimmed, items }))
        .catch(() => undefined);
    }, 200);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [trimmed]);

  const people = usePeople();
  const taken = new Set(existing.map((email) => email.toLowerCase()));
  const colleagues = directoryMatches(people, trimmed);
  const contacts = results.query === trimmed ? results.items : [];
  const seen = new Set(colleagues.map((item) => item.email));
  const suggestions = [
    ...colleagues,
    ...contacts.flatMap((item) => {
      const email = item.email.toLowerCase();
      if (seen.has(email)) return [];
      seen.add(email);
      return [{ email: item.email, name: item.name ?? people?.get(email)?.name ?? null }];
    }),
  ].filter((item) => !taken.has(item.email.toLowerCase()));

  const add = (email: string) => {
    if (!taken.has(email.toLowerCase())) onAdd(email);
    setQuery("");
  };

  return (
    <Autocomplete
      items={suggestions}
      value={query}
      onValueChange={setQuery}
      itemToStringValue={(item: ContactSuggestion) => item.email}
      mode="none"
      openOnInputClick={false}
    >
      <AutocompleteInput
        placeholder="Add guests"
        aria-label="Add guests by name or email"
        autoFocus={autoFocus}
        onFocus={warmUpContactSearch}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== "," && event.key !== "Tab") return;
          const email = parseGuest(query);
          if (email === null) return;
          event.preventDefault();
          add(email);
        }}
        onPaste={(event) => {
          const emails = event.clipboardData
            .getData("text")
            .split(/[\n,;]+/)
            .map(parseGuest)
            .filter((email): email is string => email !== null);
          if (emails.length < 2) return;
          event.preventDefault();
          for (const email of emails) add(email);
        }}
      />
      {suggestions.length > 0 ? (
        <AutocompletePopup>
          <AutocompleteList scrollAreaClassName="max-h-64">
            {suggestions.map((suggestion) => (
              <AutocompleteItem
                key={suggestion.email}
                value={suggestion}
                onClick={() => add(suggestion.email)}
              >
                <GuestAvatar name={suggestion.name ?? suggestion.email} email={suggestion.email} />
                <span className="flex min-w-0 flex-col">
                  <span className="truncate text-sm">{suggestion.name ?? suggestion.email}</span>
                  {suggestion.name === null ? null : (
                    <span className="truncate text-muted-foreground text-xs">
                      {suggestion.email}
                    </span>
                  )}
                </span>
              </AutocompleteItem>
            ))}
          </AutocompleteList>
        </AutocompletePopup>
      ) : null}
    </Autocomplete>
  );
}
