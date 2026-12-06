import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  ArrowUpIcon,
  CalendarClockIcon,
  ChevronRightIcon,
  MailIcon,
  NewspaperIcon,
} from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { RefreshIcon } from "../../components/ui/refresh-icon";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useVisibleThreadShells } from "../../state/entities";
import { buildThreadRouteParams } from "../../threadRoutes";
import { PantherPage, SignOutButton, TitlecatQueryView } from "../PantherPage";
import { fetchConnections } from "../titlecat/workspaceApi";
import { useTitlecatQuery } from "../useTitlecatQuery";
import { reloadHome, useHomeAttention } from "./homeData";
import { AttentionGroups, AttentionList } from "./HomeAttention";
import { HomeSection } from "./HomeSection";
import { ConnectGoogleCard } from "./HomeToday";
import {
  activeSessions,
  attentionSummary,
  firstNameFrom,
  GROUP_TITLES,
  greetingFor,
  newThreadHref,
} from "./homeLogic";

const dateFormat = new Intl.DateTimeFormat("en-US", {
  weekday: "long",
  month: "long",
  day: "numeric",
});

const SUGGESTIONS = [
  {
    label: "Summarize my inbox",
    Icon: MailIcon,
    prompt: "Summarize my unread email and tell me what needs a reply today.",
  },
  {
    label: "Prep my next meeting",
    Icon: CalendarClockIcon,
    prompt:
      "Prep me for my next meeting today: who is attending, what we last discussed, and open items.",
  },
  {
    label: "Customer update",
    Icon: NewspaperIcon,
    prompt: "Draft a short status update for a customer. Ask me which customer first.",
  },
] as const;

export function HomePage() {
  const view = useSearch({ from: "/_chat/home", select: (search) => search.view });
  const now = new Date(`${useNowMinute()}Z`);
  const connections = useTitlecatQuery("home-connections", fetchConnections);
  const attention = useHomeAttention();
  const refresh = () => {
    connections.reload();
    reloadHome();
  };

  const name =
    connections.status === "ready"
      ? (firstNameFrom(connections.data.employee) ?? firstNameFrom(connections.data.google.email))
      : null;
  const greeting = `${greetingFor(now)}${name ? `, ${name}` : ""}`;
  const reason = "Your tasks, drafts and follow-ups come from TitleCat.";

  return (
    <PantherPage
      title={view === undefined ? "Home" : GROUP_TITLES[view]}
      actions={
        <>
          <Button size="icon-sm" variant="ghost" aria-label="Refresh" onClick={refresh}>
            <RefreshIcon size="md" />
          </Button>
          {attention.status === "ready" ? <SignOutButton onSignedOut={refresh} /> : null}
        </>
      }
    >
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
        {view === undefined ? (
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-8 px-4 pt-10 pb-12 sm:px-8">
            <div className="flex flex-col gap-1.5">
              <h2 className="text-balance font-medium text-3xl tracking-tight">{greeting}</h2>
              <p className="text-muted-foreground text-sm">
                {dateFormat.format(now)}.
                {attention.status === "ready" ? ` ${attentionSummary(attention.data)}` : null}
              </p>
            </div>

            <HomeComposer />
            <YourSessions />

            {connections.status === "ready" && !connections.data.google.connected ? (
              <ConnectGoogleCard onRefresh={refresh} />
            ) : null}

            <TeamLiveSlot />

            <HomeSection title="Needs your attention" description="From TitleCat">
              <TitlecatQueryView state={attention} reason={reason}>
                {(groups) => <AttentionGroups groups={groups} now={now} />}
              </TitlecatQueryView>
            </HomeSection>
          </div>
        ) : (
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 pt-8 pb-12 sm:px-8">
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

function HomeComposer() {
  const navigate = useNavigate();
  const [prompt, setPrompt] = useState("");
  const start = (text: string) => void navigate({ href: newThreadHref(text) });
  return (
    <div className="flex flex-col gap-3">
      <form
        className="flex items-center gap-2 rounded-full border bg-card py-1.5 ps-4 pe-1.5 text-base shadow-md/5 focus-within:border-ring sm:text-sm"
        onSubmit={(event) => {
          event.preventDefault();
          if (prompt.trim().length > 0) start(prompt.trim());
        }}
      >
        <Input
          unstyled
          nativeInput
          className="min-w-0 flex-1"
          aria-label="Ask an agent"
          placeholder="Ask anything, or start from a skill"
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
        />
        <Button
          type="submit"
          size="icon-sm-pill"
          aria-label="Start a thread"
          disabled={prompt.trim().length === 0}
        >
          <ArrowUpIcon />
        </Button>
      </form>
      <div className="flex flex-wrap gap-1.5">
        {SUGGESTIONS.map(({ label, Icon, prompt: suggestion }) => (
          <Button key={label} size="sm-pill" variant="outline" onClick={() => start(suggestion)}>
            <Icon />
            {label}
          </Button>
        ))}
      </div>
    </div>
  );
}

function YourSessions() {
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
            render={
              <Link
                to="/$environmentId/$threadId"
                params={buildThreadRouteParams(scopeThreadRef(thread.environmentId, thread.id))}
              />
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

/**
 * Reserved for "Team, live now": teammates' running sessions linked to TitleCat work, watchable
 * read-only. Renders nothing until that feed exists.
 */
function TeamLiveSlot() {
  return null;
}
