import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { MessageSquarePlusIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { KitProposalList } from "../crm/KitProposals";
import { PantherLink } from "../panel/pantherRouter";
import { TitlecatQueryView, TitlecatSignInButton } from "../PantherPage";
import { useOpenPantherDraft } from "../sessions/newThread";
import { useTitlecatSignedIn } from "../useTitlecatQuery";
import { AttentionGroups, ResolvedIssues } from "./HomeAttention";
import {
  reloadHomeAttention,
  reloadHomeProposals,
  useHomeAttention,
  useHomeCalendarEvents,
  useHomeKitSuggestions,
  useHomeRecentIssues,
} from "./homeData";
import { attentionForView, matchesFilter, nextMeeting, type AttentionGroupId } from "./homeLogic";
import { NextUpCard } from "./HomeNextUp";
import {
  HomeEmpty,
  LoadingHome,
  PageControls,
  RetryNotice,
  SourceError,
  useCursorPage,
} from "./HomeParts";
import { HomeSessions, useHomeSessions } from "./HomeSessions";
import { SupportCases } from "./HomeSupport";
import { HomeTeamRequests, useTeamRequests } from "./HomeTeamRequests";
import type { WorkView } from "./workApi";
import { useHomeWork, useKitClock } from "./workData";
import { linkSupportCases, visibleCases } from "./workLogic";

interface HomeFilter {
  readonly now: Date;
  readonly query: string;
}

function useSupportQueue(view: WorkView, query: string) {
  const [page, onPage] = useState(1);
  const state = useHomeWork(view, page);
  const data = state.status === "ready" ? state.data : null;
  const currentTime = useKitClock(data?.cases);
  const items = visibleCases(data, query, currentTime);
  const hasMore = data?.hasMore === true;
  return {
    state,
    automatedCount: data?.supportEnabled && !query.trim() ? data.cases.length - items.length : 0,
    hasItems: items.length > 0 || hasMore || page > 1,
    props: {
      view,
      items,
      page,
      hasMore,
      onPage,
      onReload: () => {
        if (page > 1) state.reload();
      },
    },
  };
}

function useCrmQueue(view: "needs" | AttentionGroupId, now: Date, query: string) {
  const { cursor, controls } = useCursorPage();
  const waiting = view === "waiting";
  const state = useHomeAttention(waiting, cursor);
  const data = state.status === "ready" ? state.data : null;
  const next = waiting ? data?.waitingCursor : data?.openCursor;
  const pagination = controls(waiting ? "Follow-ups" : "CRM", next);
  const groups = attentionForView(data?.groups ?? [], view, now, query);
  return {
    state,
    groups,
    onChanged: () => {
      reloadHomeAttention();
      if (cursor > 0) state.reload();
    },
    incomplete: data?.incomplete === true,
    pagination,
  };
}

function usePersonalQueue(view: "needs" | "waiting", now: Date, query: string) {
  const crm = useCrmQueue(view, now, "");
  const support = useSupportQueue(view === "needs" ? "attention" : "waiting", "");
  const { groups, byIssue, separate } = linkSupportCases(crm.groups, support.props.items, query);
  return {
    crm,
    support,
    groups,
    linkedSupport: { byIssue, onChanged: support.props.onReload },
    caseProps: { ...support.props, items: separate, hasLinked: byIssue.size > 0 },
    hasItems:
      groups.length > 0 ||
      separate.length > 0 ||
      crm.pagination.hasMore ||
      crm.pagination.page > 1 ||
      support.props.hasMore ||
      support.props.page > 1,
  };
}

function CrmQueueFooter({ queue }: { readonly queue: ReturnType<typeof useCrmQueue> }) {
  return (
    <>
      {queue.incomplete ? (
        <RetryNotice label="Some CRM items couldn’t be loaded." reload={queue.state.reload} />
      ) : null}
      <PageControls {...queue.pagination} />
    </>
  );
}

export function HomeNeeds({ now, query }: HomeFilter) {
  const signedIn = useTitlecatSignedIn();
  const sessions = useHomeSessions("needs", now, query);
  return (
    <>
      <HomeSessions rows={sessions} view="needs" now={now} />
      {signedIn ? (
        <CompanyNeeds now={now} query={query} hasRequests={sessions.length > 0} />
      ) : (
        <LocalHome now={now} query={query} requests={sessions} />
      )}
    </>
  );
}

function LocalHome({
  now,
  query,
  requests,
}: HomeFilter & { readonly requests: ReturnType<typeof useHomeSessions> }) {
  const openDraft = useOpenPantherDraft();
  const [opening, setOpening] = useState(false);
  const pending = new Set(requests.map((row) => scopedThreadKey(row.ref)));
  const recent = useHomeSessions("activity", now, query).filter(
    (row) => !pending.has(scopedThreadKey(row.ref)),
  );
  return (
    <>
      <section
        aria-label="Get started"
        className="flex flex-col divide-y rounded-xl border bg-card px-4"
      >
        <div className="flex flex-col items-start gap-3 py-4 @lg:flex-row @lg:items-center">
          <div className="min-w-0 flex-1">
            <h3 className="font-semibold text-sm">Work with an agent</h3>
            <p className="mt-1 text-muted-foreground text-sm">
              Start a thread to ask a question or work on a project. Requests for your approval
              appear here.
            </p>
          </div>
          <Button
            size="sm"
            disabled={opening}
            onClick={() => {
              setOpening(true);
              void openDraft().finally(() => setOpening(false));
            }}
          >
            <MessageSquarePlusIcon />
            Start a thread
          </Button>
        </div>
        <div className="flex flex-col items-start gap-3 py-4 @lg:flex-row @lg:items-center">
          <div className="min-w-0 flex-1">
            <h3 className="font-semibold text-sm">Company workspace</h3>
            <p className="mt-1 text-muted-foreground text-sm">
              Sign in to review drafts, support cases and handovers from teammates.
            </p>
          </div>
          <TitlecatSignInButton variant="outline" />
        </div>
      </section>
      <HomeSessions rows={recent} view="activity" now={now} />
    </>
  );
}

function CompanyNeeds({ now, query, hasRequests }: HomeFilter & { readonly hasRequests: boolean }) {
  const { crm, support, groups, linkedSupport, caseProps, hasItems } = usePersonalQueue(
    "needs",
    now,
    query,
  );
  const team = useTeamRequests(query);
  const kit = useHomeKitSuggestions();
  const events = useHomeCalendarEvents();
  const next =
    !query.trim() && events.status === "ready" && events.data.connected
      ? nextMeeting(events.data.data, now)
      : null;
  const imminent = next?.start && next.start.getTime() <= now.getTime() + 15 * 60_000;
  const proposals =
    kit.status === "ready"
      ? kit.data.proposals.filter((item) =>
          matchesFilter(query, item.title, item.body, item.companyName),
        )
      : [];
  const decisions = groups.filter((group) => group.id === "decision" || group.id === "replies");
  const due = groups.filter((group) => group.id === "tasks" || group.id === "waiting");
  const states = [crm.state, support.state, kit, team.handovers, team.questions];
  const empty =
    !hasRequests &&
    !team.hasItems &&
    !hasItems &&
    !proposals.length &&
    !crm.incomplete &&
    states.every((state) => state.status === "ready");

  return (
    <>
      {next && imminent ? <NextUpCard event={next} now={now} /> : null}
      <HomeTeamRequests team={team} />
      <AttentionGroups
        groups={
          decisions.length > 1
            ? [
                {
                  id: "decision",
                  title: "Questions and drafts",
                  items: decisions.flatMap((group) => group.items),
                },
              ]
            : decisions
        }
        now={now}
        compact
        linkedSupport={linkedSupport}
        onReload={crm.onChanged}
      />
      <SupportCases {...caseProps} now={now} />
      <AttentionGroups
        groups={due}
        now={now}
        compact
        linkedSupport={linkedSupport}
        onReload={crm.onChanged}
      />
      <CrmQueueFooter queue={crm} />
      {kit.status === "ready" && proposals.length ? (
        <KitProposalList proposals={proposals} showCompany onDecided={reloadHomeProposals} />
      ) : null}
      <SourceError state={crm.state} label="CRM decisions" />
      <SourceError state={support.state} label="support cases" />
      <SourceError state={team.handovers} label="incoming handovers" />
      <SourceError state={team.questions} label="session questions" />
      <SourceError state={kit} label="Kit’s suggestions" />
      {states.some((state) => state.status === "loading") ? <LoadingHome /> : null}
      {empty ? (
        <HomeEmpty query={query}>
          <span>
            No decisions due right now.{" "}
            <PantherLink
              to="/home"
              search={{ view: support.automatedCount ? "running" : "tasks" }}
              className="font-medium text-foreground outline-ring hover:underline"
            >
              {support.automatedCount
                ? support.automatedCount === 1
                  ? "Kit is checking a support case"
                  : `Kit is checking ${support.automatedCount} support cases`
                : "View open tasks"}
            </PantherLink>
          </span>
        </HomeEmpty>
      ) : null}
      {next && !imminent ? <NextUpCard event={next} now={now} /> : null}
    </>
  );
}

export function HomeTasks({
  view,
  now,
  query,
}: HomeFilter & { readonly view: Exclude<AttentionGroupId, "waiting"> }) {
  const crm = useCrmQueue(view, now, query);
  return (
    <>
      {view === "tasks" ? (
        <div>
          <Button size="sm" variant="outline" render={<PantherLink to="/crm" />}>
            Open CRM
          </Button>
        </div>
      ) : null}
      {crm.state.status === "error" ? (
        <SourceError state={crm.state} label="your tasks" />
      ) : (
        <TitlecatQueryView state={crm.state} reason="Sign in to see your tasks and drafts.">
          {() => (
            <>
              <AttentionGroups groups={crm.groups} now={now} onReload={crm.onChanged} />
              {crm.groups.length === 0 && !crm.incomplete ? (
                <HomeEmpty query={query}>
                  {view === "tasks"
                    ? "No open tasks on this page."
                    : view === "decision"
                      ? "No questions on this page."
                      : "No drafts to review on this page."}
                </HomeEmpty>
              ) : null}
            </>
          )}
        </TitlecatQueryView>
      )}
      <CrmQueueFooter queue={crm} />
    </>
  );
}

export function HomeWaiting({ now, query }: HomeFilter) {
  const { crm, support, groups, linkedSupport, caseProps, hasItems } = usePersonalQueue(
    "waiting",
    now,
    query,
  );
  if (crm.state.status === "signed-out") {
    return (
      <TitlecatQueryView state={crm.state} reason="Sign in to see your follow-ups.">
        {() => null}
      </TitlecatQueryView>
    );
  }
  const empty =
    !hasItems &&
    !crm.incomplete &&
    crm.state.status === "ready" &&
    support.state.status === "ready";
  return (
    <>
      <AttentionGroups
        groups={groups}
        now={now}
        linkedSupport={linkedSupport}
        onReload={crm.onChanged}
      />
      <CrmQueueFooter queue={crm} />
      <SupportCases {...caseProps} now={now} />
      <SourceError state={crm.state} label="CRM follow-ups" />
      <SourceError state={support.state} label="support follow-ups" />
      {crm.state.status === "loading" || support.state.status === "loading" ? (
        <LoadingHome />
      ) : null}
      {empty ? (
        <HomeEmpty query={query}>Nothing is waiting on a reply or a follow-up.</HomeEmpty>
      ) : null}
    </>
  );
}

export function HomeActivity({ now, query }: HomeFilter) {
  const sessions = useHomeSessions("activity", now, query);
  const support = useSupportQueue("activity", query);
  const recent = useHomeRecentIssues();
  const issues =
    recent.status === "ready"
      ? recent.data.items.filter((item) =>
          matchesFilter(query, item.title, item.identifier, item.status),
        )
      : [];
  const empty =
    !issues.length &&
    !sessions.length &&
    !support.hasItems &&
    recent.status === "ready" &&
    support.state.status === "ready";
  return (
    <>
      <HomeSessions rows={sessions} view="activity" now={now} />
      {recent.status === "signed-out" ? (
        <TitlecatQueryView state={recent} reason="Sign in to see support and CRM activity.">
          {() => null}
        </TitlecatQueryView>
      ) : (
        <>
          <ResolvedIssues items={issues} now={now} />
          <SupportCases {...support.props} now={now} />
          <SourceError state={support.state} label="support activity" />
          <SourceError state={recent} label="closed issues" />
          {recent.status === "loading" || support.state.status === "loading" ? (
            <LoadingHome />
          ) : null}
          {empty ? <HomeEmpty query={query}>No recent activity.</HomeEmpty> : null}
        </>
      )}
    </>
  );
}
