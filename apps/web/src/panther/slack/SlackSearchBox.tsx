import { SearchIcon, XIcon } from "lucide-react";
import { useId, useState } from "react";

import { Button } from "~/components/ui/button";
import { SidebarInput } from "~/components/ui/sidebar";
import { cn } from "~/lib/utils";

import type { SlackConversation } from "./slackApi";
import { conversationName, conversationTitle } from "./slackLogic";
import type { SlackDirectory } from "./slackStore";
import { ConversationIcon } from "./SlackAvatar";

const SUGGESTION_LIMIT = 6;

type Suggestion =
  | { readonly kind: "conversation"; readonly conversation: SlackConversation }
  | { readonly kind: "search" };

/** Conversations whose name, or DM partner's handle or real name, contains the typed text. */
function conversationSuggestions(directory: SlackDirectory, text: string): SlackConversation[] {
  const needle = text.trim().toLowerCase();
  if (needle === "" || needle.includes(":")) return [];
  const me = directory.identity.user_id;
  const ranked = directory.conversations.flatMap((conversation) => {
    if (conversation.is_archived) return [];
    const user = conversation.is_im ? directory.users.get(conversation.user ?? "") : undefined;
    if (user?.deleted) return [];
    const names = [
      conversationName(conversation, directory.users, me),
      user?.name,
      user?.real_name,
    ].flatMap((name) => (name ? [name.toLowerCase()] : []));
    if (!names.some((name) => name.includes(needle))) return [];
    const prefix = names.some((name) => name.startsWith(needle));
    return [{ conversation, prefix, latest: Number(directory.latest.get(conversation.id) ?? 0) }];
  });
  return ranked
    .toSorted((a, b) => Number(b.prefix) - Number(a.prefix) || b.latest - a.latest)
    .slice(0, SUGGESTION_LIMIT)
    .map((item) => item.conversation);
}

/**
 * The sidebar's Slack search, with Slack's typeahead: matching conversations to jump to, then
 * the full search. Suggestions come from the loaded directory, so typing sends no requests.
 */
export function SlackSearchBox({
  directory,
  routeQuery,
  onSearch,
  onOpen,
  onClear,
}: {
  readonly directory: SlackDirectory;
  /** The query of the search on screen, if one is. */
  readonly routeQuery: string | null;
  readonly onSearch: (query: string) => void;
  readonly onOpen: (conversation: string) => void;
  readonly onClear: () => void;
}) {
  const listId = useId();
  const [query, setQuery] = useState(routeQuery ?? "");
  const [shownRouteQuery, setShownRouteQuery] = useState(routeQuery);
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);
  if (routeQuery !== shownRouteQuery) {
    setShownRouteQuery(routeQuery);
    setQuery(routeQuery ?? "");
  }

  const trimmed = query.trim();
  const suggestions: Suggestion[] =
    trimmed === ""
      ? []
      : [
          ...conversationSuggestions(directory, trimmed).map((conversation): Suggestion => ({
            kind: "conversation",
            conversation,
          })),
          { kind: "search" },
        ];
  const expanded = open && suggestions.length > 0;
  const active = Math.min(highlight, suggestions.length - 1);

  const close = () => {
    setOpen(false);
    setHighlight(0);
  };
  const pick = (suggestion: Suggestion | undefined) => {
    if (trimmed === "") return;
    close();
    if (suggestion?.kind === "conversation") {
      setQuery("");
      onOpen(suggestion.conversation.id);
    } else {
      onSearch(trimmed);
    }
  };
  const clear = () => {
    setQuery("");
    close();
    onClear();
  };

  return (
    <form
      role="search"
      className="relative mb-1"
      onSubmit={(event) => {
        event.preventDefault();
        pick(expanded ? suggestions[active] : undefined);
      }}
    >
      <div className="flex h-8 min-w-0 items-center gap-2 rounded-md px-2 py-1.5 font-medium text-sidebar-muted-foreground text-sm focus-within:bg-sidebar-row-hover focus-within:text-sidebar-foreground focus-within:ring-1 focus-within:ring-ring/70 focus-within:ring-inset hover:bg-sidebar-row-hover hover:text-sidebar-foreground">
        <SearchIcon className="size-4 shrink-0 text-(--sidebar-icon-color)" />
        <SidebarInput
          nativeInput
          type="search"
          role="combobox"
          aria-label="Search Slack"
          aria-autocomplete="list"
          aria-expanded={expanded}
          aria-controls={listId}
          aria-activedescendant={expanded ? `${listId}-${active}` : undefined}
          placeholder={`Search ${directory.identity.team}`}
          value={query}
          onChange={(event) => {
            setQuery(event.currentTarget.value);
            setOpen(true);
            setHighlight(0);
          }}
          onFocus={() => setOpen(true)}
          onBlur={close}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              if (suggestions.length === 0) return;
              event.preventDefault();
              const step = event.key === "ArrowDown" ? 1 : -1;
              setOpen(true);
              setHighlight(
                expanded ? (active + step + suggestions.length) % suggestions.length : 0,
              );
            } else if (event.key === "Escape") {
              if (expanded) {
                event.preventDefault();
                close();
              } else if (query !== "") {
                event.preventDefault();
                clear();
              }
            }
          }}
        />
        {query !== "" ? (
          <Button
            type="button"
            size="icon-micro"
            variant="ghost-muted"
            className="shrink-0"
            aria-label="Clear search"
            onClick={clear}
          >
            <XIcon className="size-3" />
          </Button>
        ) : null}
      </div>
      {expanded ? (
        <div
          id={listId}
          role="listbox"
          aria-label="Search suggestions"
          className="absolute inset-x-0 top-full z-50 mt-1 max-h-80 overflow-y-auto rounded-lg border bg-popover p-1 text-popover-foreground shadow-lg"
        >
          {suggestions.map((suggestion, index) => (
            <div
              key={suggestion.kind === "search" ? "search" : suggestion.conversation.id}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={index === active}
              tabIndex={-1}
              onMouseDown={(event) => {
                event.preventDefault();
                pick(suggestion);
              }}
              onMouseEnter={() => setHighlight(index)}
              className={cn(
                "flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm",
                index === active && "bg-accent",
              )}
            >
              {suggestion.kind === "conversation" ? (
                <>
                  <ConversationIcon
                    conversation={suggestion.conversation}
                    users={directory.users}
                  />
                  <span className="min-w-0 flex-1 truncate">
                    {conversationTitle(
                      suggestion.conversation,
                      directory.users,
                      directory.identity.user_id,
                    )}
                  </span>
                </>
              ) : (
                <>
                  <SearchIcon className="size-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">
                    Search for “<span className="font-semibold">{trimmed}</span>”
                  </span>
                </>
              )}
            </div>
          ))}
        </div>
      ) : null}
    </form>
  );
}
