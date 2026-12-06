import {
  AtSignIcon,
  ChevronDownIcon,
  InfoIcon,
  MessagesSquareIcon,
  SearchIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "~/components/ui/input-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";

import type { SlackConversation } from "./slackApi";
import { useSlack } from "./slackContext";
import { compareTs, conversationName } from "./slackLogic";
import { ConversationIcon } from "./SlackConversationView";

export type SlackView =
  | { readonly kind: "conversation"; readonly channel: string; readonly focusTs: string | null }
  | { readonly kind: "mentions" }
  | { readonly kind: "threads" }
  | { readonly kind: "search"; readonly query: string };

const DM_LIMIT = 25;

function Row({
  current,
  unread,
  count,
  onClick,
  children,
}: {
  readonly current: boolean;
  readonly unread: boolean;
  readonly count?: number;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-current={current ? "page" : undefined}
      onClick={onClick}
      className={cn(
        "flex h-7 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        current
          ? "bg-sidebar-row-selected text-foreground shadow-xs"
          : unread
            ? "font-semibold text-foreground hover:bg-sidebar-row-hover"
            : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-foreground",
      )}
    >
      {children}
      {count ? (
        <span className="ml-auto grid h-4.5 min-w-4.5 place-items-center rounded-full bg-primary px-1 font-semibold text-3xs text-primary-foreground tabular-nums">
          {count}
        </span>
      ) : unread ? (
        <span aria-label="Unread" className="ml-auto size-2 shrink-0 rounded-full bg-primary" />
      ) : null}
    </button>
  );
}

function SectionLabel({ children }: { readonly children: ReactNode }) {
  return (
    <div className="px-2 pt-4 pb-1 font-medium text-2xs text-sidebar-muted-foreground uppercase tracking-wide">
      {children}
    </div>
  );
}

export function SlackSidebar({
  view,
  unread,
  mentionCount,
  onSelect,
}: {
  readonly view: SlackView | null;
  readonly unread: ReadonlySet<string>;
  readonly mentionCount: number;
  readonly onSelect: (view: SlackView) => void;
}) {
  const { directory } = useSlack();
  const [query, setQuery] = useState(view?.kind === "search" ? view.query : "");
  const [showAllDms, setShowAllDms] = useState(false);
  const me = directory.identity.user_id;
  const name = (conversation: SlackConversation) =>
    conversationName(conversation, directory.users, me);
  const channels = directory.conversations
    .filter((conversation) => !conversation.is_im && !conversation.is_mpim)
    .toSorted((a, b) => name(a).localeCompare(name(b)));
  const dms = directory.conversations
    .filter((conversation) => conversation.is_im || conversation.is_mpim)
    .toSorted((a, b) => {
      const aTs = directory.latest.get(a.id);
      const bTs = directory.latest.get(b.id);
      if (aTs === undefined || bTs === undefined)
        return aTs === undefined ? (bTs === undefined ? 0 : 1) : -1;
      return compareTs(bTs, aTs);
    });
  const visibleDms = showAllDms
    ? dms
    : dms.filter((conversation, index) => index < DM_LIMIT || unread.has(conversation.id));
  const isCurrent = (id: string) => view?.kind === "conversation" && view.channel === id;

  return (
    <nav
      aria-label="Slack conversations"
      className="flex min-h-0 w-full flex-col bg-sidebar md:w-64 md:shrink-0 md:border-r"
    >
      <form
        className="shrink-0 p-2"
        onSubmit={(event) => {
          event.preventDefault();
          const trimmed = query.trim();
          if (trimmed !== "") onSelect({ kind: "search", query: trimmed });
        }}
      >
        <InputGroup>
          <InputGroupAddon>
            <SearchIcon />
          </InputGroupAddon>
          <InputGroupInput
            type="search"
            aria-label="Search Slack"
            placeholder={`Search ${directory.identity.team}`}
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
        </InputGroup>
      </form>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        <Row
          current={view?.kind === "mentions"}
          unread={mentionCount > 0}
          count={mentionCount}
          onClick={() => onSelect({ kind: "mentions" })}
        >
          <AtSignIcon className="size-4 shrink-0" />
          <span className="truncate">Mentions</span>
        </Row>
        <Row
          current={view?.kind === "threads"}
          unread={false}
          onClick={() => onSelect({ kind: "threads" })}
        >
          <MessagesSquareIcon className="size-4 shrink-0" />
          <span className="truncate">Threads</span>
        </Row>

        <SectionLabel>Channels</SectionLabel>
        {channels.length === 0 ? (
          <p className="px-2 text-muted-foreground text-xs">You're not in any channels.</p>
        ) : null}
        {channels.map((conversation) => (
          <Row
            key={conversation.id}
            current={isCurrent(conversation.id)}
            unread={unread.has(conversation.id) && !isCurrent(conversation.id)}
            onClick={() =>
              onSelect({ kind: "conversation", channel: conversation.id, focusTs: null })
            }
          >
            <ConversationIcon conversation={conversation} />
            <span className="truncate">{name(conversation)}</span>
          </Row>
        ))}

        <SectionLabel>Direct messages</SectionLabel>
        {visibleDms.map((conversation) => (
          <Row
            key={conversation.id}
            current={isCurrent(conversation.id)}
            unread={unread.has(conversation.id) && !isCurrent(conversation.id)}
            onClick={() =>
              onSelect({ kind: "conversation", channel: conversation.id, focusTs: null })
            }
          >
            <ConversationIcon conversation={conversation} />
            <span className="truncate">{name(conversation)}</span>
          </Row>
        ))}
        {dms.length > visibleDms.length || showAllDms ? (
          <Button size="xs" variant="ghost-muted" onClick={() => setShowAllDms(!showAllDms)}>
            <ChevronDownIcon className={showAllDms ? "rotate-180" : undefined} />
            {showAllDms ? "Show fewer" : `Show all ${dms.length}`}
          </Button>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-1.5 border-t px-3 py-2 text-muted-foreground text-xs">
        <span className="truncate">{directory.identity.team}</span>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button size="icon-micro" variant="ghost-muted" aria-label="About unread markers" />
            }
          >
            <InfoIcon />
          </TooltipTrigger>
          <TooltipPopup side="top">
            Unread markers are kept on this device. Reading here doesn't mark messages read in
            Slack.
          </TooltipPopup>
        </Tooltip>
      </div>
    </nav>
  );
}
