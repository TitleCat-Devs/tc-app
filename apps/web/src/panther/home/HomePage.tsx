import {
  ArrowUpIcon,
  CalendarClockIcon,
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
import { useConnections } from "../connections/connections";
import { KitProposalList } from "../crm/KitProposals";
import { PantherLink, usePantherLocation } from "../panel/pantherRouter";
import { PantherPage, RefreshButton, TitlecatQueryView } from "../PantherPage";
import { useStartPantherSession } from "../sessions/startSession";
import { AttentionGroups, AttentionList } from "./HomeAttention";
import {
  reloadHome,
  useHomeAttention,
  useHomeCalendarEvents,
  useHomeKitSuggestions,
} from "./homeData";
import {
  ATTENTION_GROUP_IDS,
  attentionSummary,
  firstNameFrom,
  greetingFor,
  GROUP_TITLES,
  homeSuggestions,
  isAttentionGroupId,
  nextMeeting,
  type AttentionGroup,
  type AttentionGroupId,
  type SuggestionId,
  type TodayEvent,
} from "./homeLogic";
import { NextUpCard } from "./HomeNextUp";
import { HomeSection } from "./HomeSection";
import { ConnectGoogleCard } from "./HomeToday";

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
  const { searchParams } = usePantherLocation();
  const rawView = searchParams.get("view");
  const view = isAttentionGroupId(rawView) ? rawView : undefined;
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
    <PantherPage title="Home">
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
        <div className="mx-auto flex w-full max-w-5xl flex-col gap-8 px-4 pt-6 pb-12 sm:px-8">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-muted-foreground text-sm">
              {dateFormat.format(now)} · {greeting}
            </h2>
            <RefreshButton onClick={refresh} />
          </div>

          {next !== null ? <NextUpCard event={next} now={now} /> : null}

          <HomeComposer
            groups={attention.status === "ready" ? attention.data : []}
            next={next}
            now={now}
          />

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
              {(groups) => (
                <div className="flex flex-col gap-4">
                  <AttentionFilterPills groups={groups} activeView={view} />
                  {view === undefined ? (
                    <AttentionGroups groups={groups} now={now} />
                  ) : (
                    <AttentionList group={groups.find((group) => group.id === view)} now={now} />
                  )}
                </div>
              )}
            </TitlecatQueryView>
          </HomeSection>
        </div>
      </div>
    </PantherPage>
  );
}

function AttentionFilterPills({
  groups,
  activeView,
}: {
  readonly groups: ReadonlyArray<AttentionGroup>;
  readonly activeView: AttentionGroupId | undefined;
}) {
  const counts = new Map(groups.map((group) => [group.id, group.items.length] as const));
  const shown = ATTENTION_GROUP_IDS.filter((id) => counts.has(id) || activeView === id);
  if (shown.length <= 1 && activeView === undefined) return null;
  return (
    <div role="navigation" aria-label="Filter attention items" className="flex flex-wrap gap-1.5">
      <Button
        size="sm-pill"
        variant={activeView === undefined ? "secondary" : "ghost"}
        render={<PantherLink to="/home" />}
      >
        All
      </Button>
      {shown.map((id) => {
        const count = counts.get(id) ?? 0;
        const active = activeView === id;
        return (
          <Button
            key={id}
            size="sm-pill"
            variant={active ? "secondary" : "ghost"}
            render={<PantherLink to="/home" search={{ view: id }} />}
          >
            <span>{GROUP_TITLES[id]}</span>
            <span className="text-muted-foreground tabular-nums">{count}</span>
          </Button>
        );
      })}
    </div>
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
  const suggestions = homeSuggestions({ groups, next, now });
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
