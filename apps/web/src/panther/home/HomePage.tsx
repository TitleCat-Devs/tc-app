import { useNavigate, useSearch } from "@tanstack/react-router";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  ArrowUpIcon,
  CalendarClockIcon,
  ChevronRightIcon,
  ListChecksIcon,
  type LucideIcon,
  MailIcon,
  MessageSquareIcon,
} from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Spinner } from "../../components/ui/spinner";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useVisibleThreadShells } from "../../state/entities";
import { buildThreadRouteParams } from "../../threadRoutes";
import { useStartPantherSession } from "../sessions/startSession";
import { KitProposalList } from "../crm/KitProposals";
import { PantherPage, RefreshButton, TitlecatQueryView } from "../PantherPage";
import { useUnreadConversations } from "../slack/slackStore";
import { useConnections } from "../connections/connections";

import {
  reloadHome,
  useHomeAttention,
  useHomeCalendarEvents,
  useHomeKitSuggestions,
} from "./homeData";
import { AttentionGroups, AttentionList } from "./HomeAttention";
import { DailyBrief } from "./HomeDailyBrief";
import { NextUpCard } from "./HomeNextUp";
import { HomeSection } from "./HomeSection";
import { HomeSectionNav } from "./HomeSectionNav";
import { ConnectGoogleCard } from "./HomeToday";
import {
  activeSessions,
  attentionSummary,
  firstNameFrom,
  GROUP_TITLES,
  greetingFor,
  homeSuggestions,
  nextMeeting,
  type AttentionGroup,
  type SuggestionId,
  type TodayEvent,
} from "./homeLogic";

const dateFormat = new Intl.DateTimeFormat("en-US", {
  weekday: "long",
  month: "short",
  day: "numeric",
});

const SUGGESTION_ICONS: Record<SuggestionId, LucideIcon> = {
  plan: ListChecksIcon,
  reply: MailIcon,
  prep: CalendarClockIcon,
  slack: MessageSquareIcon,
};

export function HomePage() {
  const view = useSearch({ from: "/_chat/home", select: (search) => search.view });
  const now = new Date(`${useNowMinute()}Z`);
  const connections = useConnections();
  const attention = useHomeAttention();
  const events = useHomeCalendarEvents();
  const refresh = () => {
    connections.reload();
    reloadHome();
  };

  const name =
    connections.status === "ready"
      ? (firstNameFrom(connections.data.employee) ?? firstNameFrom(connections.data.google.email))
      : null;
  const greeting = `${greetingFor(now)}${name ? `, ${name}` : ""}`;
  const next =
    events.status === "ready" && events.data.connected ? nextMeeting(events.data.data, now) : null;
  const reason = "Your tasks, drafts and follow-ups come from TitleCat.";

  return (
    <PantherPage
      title={view === undefined ? "Home" : GROUP_TITLES[view]}
      actions={<RefreshButton onClick={refresh} />}
      sidebar={<HomeSectionNav />}
      sidebarLabel="Home navigation"
      sidebarScrollKey="home"
    >
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
        {view === undefined ? (
          <div className="mx-auto flex w-full max-w-6xl flex-col gap-8 px-4 pt-8 pb-12 sm:px-8">
            <div className="flex flex-col gap-3">
              <h2 className="text-muted-foreground text-sm">
                {dateFormat.format(now)} · {greeting}
              </h2>
              {attention.status === "ready" ? (
                <DailyBrief groups={attention.data} now={now} />
              ) : null}
            </div>

            {next !== null ? <NextUpCard event={next} now={now} /> : null}

            <HomeComposer
              groups={attention.status === "ready" ? attention.data : []}
              next={next}
              now={now}
            />
            <YourSessions />

            {connections.status === "ready" && !connections.data.google.connected ? (
              <ConnectGoogleCard onRefresh={refresh} />
            ) : null}

            <KitSuggests />

            <HomeSection
              title="Needs your attention"
              description={
                attention.status === "ready" ? attentionSummary(attention.data) : "From TitleCat"
              }
            >
              <TitlecatQueryView state={attention} reason={reason}>
                {(groups) => <AttentionGroups groups={groups} now={now} />}
              </TitlecatQueryView>
            </HomeSection>
          </div>
        ) : (
          <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 pt-8 pb-12 sm:px-8">
            <TitlecatQueryView state={attention} reason={reason}>
              {(groups) => (
                <AttentionList group={groups.find((group) => group.id === view)} now={now} />
              )}
            </TitlecatQueryView>
          </div>
        )}
      </div>
    </PantherPage>
  );
}

function HomeComposer({
  groups,
  next,
  now,
}: {
  readonly groups: ReadonlyArray<AttentionGroup>;
  readonly next: TodayEvent | null;
  readonly now: Date;
}) {
  const startSession = useStartPantherSession();
  const slackUnread = useUnreadConversations().size;
  const [prompt, setPrompt] = useState("");
  const [starting, setStarting] = useState(false);
  const start = async (text: string, clearInput: boolean) => {
    const trimmed = text.trim();
    if (trimmed.length === 0 || starting) return;
    setStarting(true);
    const ref = await startSession({ prompt: trimmed });
    setStarting(false);
    if (ref !== null && clearInput) setPrompt("");
  };
  const suggestions = homeSuggestions({ groups, next, now, slackUnread });
  return (
    <div className="flex flex-col gap-3">
      <form
        className="flex items-center gap-2 rounded-full border bg-card py-1.5 ps-4 pe-1.5 text-base shadow-md/5 focus-within:border-ring sm:text-sm"
        onSubmit={(event) => {
          event.preventDefault();
          void start(prompt, true);
        }}
      >
        <Input
          unstyled
          nativeInput
          className="min-w-0 flex-1"
          aria-label="Ask an agent"
          placeholder="Ask anything, or start from a skill"
          value={prompt}
          disabled={starting}
          onChange={(event) => setPrompt(event.target.value)}
        />
        <Button
          type="submit"
          size="icon-sm-pill"
          aria-label="Start a session"
          disabled={starting || prompt.trim().length === 0}
        >
          {starting ? <Spinner size="sm" /> : <ArrowUpIcon />}
        </Button>
      </form>
      <div className="flex flex-wrap gap-1.5">
        {suggestions.map(({ id, label, prompt: suggestion }) => {
          const Icon = SUGGESTION_ICONS[id];
          return (
            <Button
              key={id}
              size="sm-pill"
              variant="outline"
              disabled={starting}
              onClick={() => void start(suggestion, false)}
            >
              <Icon />
              <span className="max-w-56 truncate">{label}</span>
            </Button>
          );
        })}
      </div>
    </div>
  );
}

/** Kit's pending proposals across every company; hidden when there are none. */
function KitSuggests() {
  const kit = useHomeKitSuggestions();
  if (kit.status !== "ready") return null;
  return (
    <KitProposalList
      proposals={kit.data.proposals}
      companyNames={kit.data.companyNames}
      onDecided={kit.reload}
    />
  );
}

function YourSessions() {
  const navigate = useNavigate();
  const sessions = activeSessions(useVisibleThreadShells());
  if (sessions.length === 0) return null;
  return (
    <HomeSection title="Your sessions">
      <div className="flex flex-wrap gap-2">
        {sessions.map(({ thread, state, label }) => (
          <Button
            key={`${thread.environmentId}:${thread.id}`}
            size="sm-pill"
            variant="outline"
            onClick={() =>
              void navigate({
                to: "/$environmentId/$threadId",
                params: buildThreadRouteParams(scopeThreadRef(thread.environmentId, thread.id)),
              })
            }
          >
            <span
              aria-hidden
              className={
                state === "needs-you"
                  ? "size-2 shrink-0 rounded-full bg-warning"
                  : "size-2 shrink-0 rounded-full bg-info"
              }
            />
            <span className="max-w-56 truncate">{thread.title}</span>
            <span className="text-muted-foreground">{label}</span>
            <ChevronRightIcon />
          </Button>
        ))}
      </div>
    </HomeSection>
  );
}
