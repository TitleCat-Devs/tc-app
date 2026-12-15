import { LIST_ROW_LINK } from "../ui/ListRow";
import { ChevronRightIcon, MessageCircleQuestionMarkIcon } from "lucide-react";

import { useCursorPage } from "../ui/PageControls";
import { PantherLink } from "../panel/pantherRouter";
import { sessionName, SessionPerson, SessionAvatar } from "../team-sessions/SessionParts";
import { matchesFilter } from "./homeLogic";
import { HomeList } from "./HomeParts";
import { HomeSection } from "./HomeSection";
import { workTime } from "./workLogic";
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
    data?.items.filter((item) =>
      matchesFilter(query, "team session", item.title, item.action, item.colleague),
    ) ?? [];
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

type TeamRequests = ReturnType<typeof useTeamRequests>;

export function SessionQuestionRow({
  item,
  now,
}: {
  readonly item: TeamRequests["items"][number];
  readonly now: Date;
}) {
  const { id, sessionId, title, action, colleague, updatedAt } = item;
  return (
    <li>
      <PantherLink
        to="/sessions"
        search={{ session: sessionId, question: id }}
        data-home-row=""
        aria-label={`${action} · ${title || "Shared session"} · ${colleague}`}
        className={LIST_ROW_LINK}
      >
        <MessageCircleQuestionMarkIcon
          aria-hidden
          className="size-4 shrink-0 text-info-foreground"
        />
        <span className="min-w-0 flex-1">
          <span className="line-clamp-2 font-medium wrap-anywhere">
            {title || "Shared session"}
          </span>
          <span className="mt-0.5 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-muted-foreground text-xs">
            <span className="font-medium text-info-foreground">{action}</span>
            <SessionPerson email={colleague} />
            <time className="tabular-nums" dateTime={updatedAt}>
              {workTime(updatedAt, now)}
            </time>
          </span>
        </span>
        <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      </PantherLink>
    </li>
  );
}

export function Handovers({ team, now }: { readonly team: TeamRequests; readonly now: Date }) {
  const { incoming, offers } = team;
  if (!incoming && !offers.length) return null;
  const count = incoming || offers.length;
  const label = count === 1 ? "Review a session handover" : `Review ${count} session handovers`;
  if (!offers.length) {
    return (
      <PantherLink
        to="/sessions"
        search={{ view: "handovers" }}
        data-home-row=""
        className={LIST_ROW_LINK}
      >
        <span className="min-w-0 flex-1 font-medium wrap-anywhere">{label}</span>
        <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      </PantherLink>
    );
  }
  return (
    <HomeSection
      title="Handovers"
      description={count}
      action={
        incoming ? (
          <PantherLink
            to="/sessions"
            search={{ view: "handovers" }}
            data-home-row=""
            aria-label={label}
            className="flex min-h-9 items-center rounded-sm text-info-foreground text-xs outline-ring hover:underline focus-visible:outline-2"
          >
            View all
          </PantherLink>
        ) : null
      }
    >
      <HomeList>
        {offers.map(({ id, title, owner, updatedAt }) => (
          <li key={id}>
            <PantherLink
              to="/sessions"
              search={{ view: "handovers", session: id }}
              data-home-row=""
              aria-label={`Review handover · ${title} · ${owner}`}
              className={LIST_ROW_LINK}
            >
              <SessionAvatar name={sessionName(owner)} />
              <span className="min-w-0 flex-1">
                <span className="line-clamp-2 font-medium wrap-anywhere">{title}</span>
                <span className="mt-0.5 flex items-center gap-2 text-muted-foreground text-xs">
                  <SessionPerson email={owner} />
                  <time className="shrink-0 tabular-nums" dateTime={updatedAt}>
                    {workTime(updatedAt, now)}
                  </time>
                </span>
              </span>
              <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            </PantherLink>
          </li>
        ))}
      </HomeList>
    </HomeSection>
  );
}
