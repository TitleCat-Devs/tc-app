import { Link, useNavigate } from "@tanstack/react-router";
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
import { fetchAttention, fetchConnections } from "../titlecat/workspaceApi";
import { useTitlecatQuery } from "../useTitlecatQuery";
import { AttentionGroups } from "./HomeAttention";
import { HomeSection } from "./HomeSection";
import { HomeToday } from "./HomeToday";
import {
  activeSessions,
  attentionSummary,
  firstNameFrom,
  greetingFor,
  groupAttention,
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
  const [refreshKey, setRefreshKey] = useState(0);
  const now = new Date(`${useNowMinute()}Z`);
  const connections = useTitlecatQuery(`home-connections#${refreshKey}`, fetchConnections);
  const attention = useTitlecatQuery(`home-attention#${refreshKey}`, (signal) =>
    Promise.all([
      fetchAttention({ limit: 50 }, signal),
      fetchAttention({ filterBy: "waiting", limit: 20 }, signal),
    ]).then(([open, waiting]) => groupAttention(open.items, waiting.items)),
  );
  const refresh = () => setRefreshKey((value) => value + 1);

  const name =
    connections.status === "ready"
      ? (firstNameFrom(connections.data.employee) ?? firstNameFrom(connections.data.google.email))
      : null;
  const greeting = `${greetingFor(now)}${name ? `, ${name}` : ""}`;

  return (
    <PantherPage
      title="Home"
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

          {connections.status === "ready" ? (
            <HomeToday
              googleConnected={connections.data.google.connected}
              now={now}
              refreshKey={refreshKey}
              onRefresh={refresh}
            />
          ) : null}

          <TeamLiveSlot />

          <HomeSection title="Needs your attention" description="From TitleCat">
            <TitlecatQueryView
              state={attention}
              reason="Your tasks, drafts and follow-ups come from TitleCat."
            >
              {(groups) => <AttentionGroups groups={groups} now={now} />}
            </TitlecatQueryView>
          </HomeSection>
        </div>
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
