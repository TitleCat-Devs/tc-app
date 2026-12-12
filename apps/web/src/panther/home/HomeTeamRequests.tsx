import { ArrowRightIcon, MessageCircleQuestionMarkIcon, Repeat2Icon } from "lucide-react";

import { PantherLink } from "../panel/pantherRouter";
import { matchesFilter } from "./homeLogic";
import { HomeList, PageControls, useCursorPage } from "./HomeParts";
import { useHomeHandovers, useHomeQuestions } from "./workData";

export function useTeamRequests(query: string) {
  const { cursor, controls } = useCursorPage();
  const handovers = useHomeHandovers();
  const questions = useHomeQuestions(cursor);
  const result = handovers.status === "ready" ? handovers.data : null;
  const offers =
    result?.offers.filter((offer) =>
      matchesFilter(query, "team session handovers", offer.title, offer.owner),
    ) ?? [];
  const incoming =
    result && result.total > result.offers.length && matchesFilter(query, "team session handovers")
      ? result.total
      : 0;
  const data = questions.status === "ready" ? questions.data : null;
  const items =
    data?.items.filter((item) => matchesFilter(query, "team session", item.title, item.action)) ??
    [];
  const pagination = controls("Session questions", data?.nextCursor);
  return {
    handovers,
    questions,
    incoming,
    offers,
    items,
    pagination,
    hasItems:
      incoming > 0 ||
      offers.length > 0 ||
      items.length > 0 ||
      pagination.hasMore ||
      pagination.page > 1,
  };
}

const rowClass =
  "flex items-center gap-3 px-4 py-3 text-sm outline-ring hover:bg-accent/40 focus-visible:-outline-offset-2 focus-visible:outline-2";

export function HomeTeamRequests({ team }: { readonly team: ReturnType<typeof useTeamRequests> }) {
  const { incoming, offers, items, pagination } = team;
  if (!team.hasItems) return null;
  return (
    <section aria-label="Team requests" className="flex flex-col gap-1">
      {incoming || offers.length || items.length ? (
        <HomeList>
          {offers.map(({ id, title, owner }) => (
            <li key={id}>
              <PantherLink
                to="/sessions"
                search={{ view: "handovers", session: id }}
                data-home-row=""
                className={rowClass}
              >
                <Repeat2Icon aria-hidden className="size-4 shrink-0 text-info-foreground" />
                <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
                  <span className="font-medium">Review handover</span>
                  <span className="truncate">{title}</span>
                  <span className="truncate text-muted-foreground">{owner}</span>
                </span>
                <ArrowRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              </PantherLink>
            </li>
          ))}
          {incoming > 0 ? (
            <li>
              <PantherLink
                to="/sessions"
                search={{ view: "handovers" }}
                data-home-row=""
                className={rowClass}
              >
                <Repeat2Icon aria-hidden className="size-4 shrink-0 text-info-foreground" />
                <span className="min-w-0 flex-1 font-medium">
                  {incoming === 1
                    ? "Review a session handover"
                    : `Review ${incoming} session handovers`}
                </span>
                <ArrowRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              </PantherLink>
            </li>
          ) : null}
          {items.map(({ id, sessionId, title, action }) => (
            <li key={id}>
              <PantherLink
                to="/sessions"
                search={{ session: sessionId, question: id }}
                data-home-row=""
                className={rowClass}
              >
                <MessageCircleQuestionMarkIcon
                  aria-hidden
                  className="size-4 shrink-0 text-info-foreground"
                />
                <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
                  <span className="font-medium">{action}</span>
                  <span className="truncate text-muted-foreground">
                    {title || "Shared session"}
                  </span>
                </span>
                <ArrowRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              </PantherLink>
            </li>
          ))}
        </HomeList>
      ) : null}
      <PageControls {...pagination} />
    </section>
  );
}
