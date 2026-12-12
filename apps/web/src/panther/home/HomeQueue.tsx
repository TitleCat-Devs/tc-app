import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { MessageSquarePlusIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { cn } from "../../lib/utils";
import { KitProposalList } from "../crm/KitProposals";
import { PantherLink } from "../panel/pantherRouter";
import { useAddItemsToThread } from "../panel/useAddItemsToThread";
import { TitlecatQueryView, TitlecatSignInButton } from "../PantherPage";
import { useOpenPantherDraft } from "../sessions/newThread";
import { useTitlecatSignedIn } from "../useTitlecatQuery";
import { AttentionEntry, AttentionGroups, ResolvedIssues } from "./HomeAttention";
import {
  reloadHomeAttention,
  reloadHomeProposals,
  useHomeAttention,
  useHomeCalendarEvents,
  useHomeKitSuggestions,
  useHomeRecentIssues,
} from "./homeData";
import {
  attentionForView,
  matchesFilter,
  upcomingMeetings,
  type AttentionGroupId,
} from "./homeLogic";
import { AgendaPreview } from "./HomeNextUp";
import { HomeSection } from "./HomeSection";
import { issuePriority, supportPriority, PRIORITY } from "./inbox";
import {
  HomeEmpty,
  LoadingHome,
  PageControls,
  QueueRows,
  RetryNotice,
  SourceError,
  useCursorPage,
} from "./HomeParts";
import { HomeSessions, SessionRow, useHomeSessions } from "./HomeSessions";
import { SupportCaseRow, SupportCases } from "./HomeSupport";
import { Handovers, SessionQuestionRow, useTeamRequests } from "./HomeTeamRequests";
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
  return signedIn ? (
    <CompanyNeeds now={now} query={query} requests={sessions} />
  ) : (
    <LocalHome now={now} query={query} requests={sessions} />
  );
}

type NeedsProps = HomeFilter & { readonly requests: ReturnType<typeof useHomeSessions> };

function LocalHome({ now, query, requests }: NeedsProps) {
  const openDraft = useOpenPantherDraft();
  const [opening, setOpening] = useState(false);
  const pending = new Set(requests.map((row) => scopedThreadKey(row.ref)));
  const recent = useHomeSessions("activity", now, query).filter(
    (row) => !pending.has(scopedThreadKey(row.ref)),
  );
  return (
    <>
      <HomeSessions rows={requests} view="needs" now={now} />
      <section aria-label="Get started" className="flex flex-col divide-y divide-border">
        <div className="flex flex-col items-start gap-3 py-4 @xl/home:flex-row @xl/home:items-center">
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
        <div className="flex flex-col items-start gap-3 py-4 @xl/home:flex-row @xl/home:items-center">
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

function CompanyNeeds({ now, query, requests }: NeedsProps) {
  const { crm, support, groups, linkedSupport, caseProps, hasItems } = usePersonalQueue(
    "needs",
    now,
    query,
  );
  const addToThread = useAddItemsToThread();
  const team = useTeamRequests(query);
  const kit = useHomeKitSuggestions();
  const events = useHomeCalendarEvents();
  const meetings =
    !query.trim() && events.status === "ready" && events.data.connected
      ? upcomingMeetings(events.data.data, now).slice(0, 3)
      : [];
  const proposals =
    kit.status === "ready"
      ? kit.data.proposals.filter((item) =>
          matchesFilter(query, item.title, item.body, item.companyName),
        )
      : [];

  const rows = [
    ...groups.flatMap((group) =>
      group.items.map((item) => ({
        kind: "issue" as const,
        item,
        priority: issuePriority(item, linkedSupport.byIssue.get(item.id), now),
      })),
    ),
    ...requests.map((item) => ({ kind: "thread" as const, item, priority: PRIORITY.decision })),
    ...team.items.map((item) => ({
      kind: "question" as const,
      item,
      priority: item.status === "open" ? PRIORITY.decision : PRIORITY.review,
    })),
    ...caseProps.items.map((item) => ({
      kind: "case" as const,
      item,
      priority: supportPriority(item, now),
    })),
  ].toSorted((a, b) => a.priority - b.priority);
  const states = [crm.state, support.state, kit, team.handovers, team.questions];
  const empty =
    !requests.length &&
    !team.hasItems &&
    !hasItems &&
    !proposals.length &&
    !crm.incomplete &&
    states.every((state) => state.status === "ready");
  const paged = caseProps.page > 1 || crm.pagination.page > 1 || team.pagination.page > 1;
  const handovers = team.incoming > 0 || team.offers.length > 0;
  const secondary = meetings.length > 0 || handovers;
  const split = secondary && (rows.length > 0 || proposals.length > 0 || paged);
  return (
    <div
      className={cn(
        "grid min-w-0 grid-cols-1 items-start gap-5",
        split && "@4xl/home:grid-cols-[minmax(0,1fr)_minmax(17rem,31%)] @4xl/home:gap-8",
      )}
    >
      <div className="flex min-w-0 flex-col gap-4 empty:hidden">
        {rows.length ? (
          <HomeSection
            title="Inbox"
            headline
            description={rows.length}
            action={
              support.props.items.length > 0 ? (
                <Button
                  size="compact"
                  variant="ghost-muted"
                  render={<PantherLink to="/mail" search={{ mailbox: "support" }} />}
                >
                  Support inbox
                </Button>
              ) : null
            }
          >
            <QueueRows
              items={rows}
              limit={paged ? undefined : 8}
              renderRow={(row) => {
                switch (row.kind) {
                  case "issue":
                    return (
                      <AttentionEntry
                        key={`issue:${row.item.id}`}
                        item={row.item}
                        now={now}
                        linkedSupport={linkedSupport}
                        onReload={crm.onChanged}
                        addToThread={addToThread}
                      />
                    );
                  case "case":
                    return (
                      <SupportCaseRow
                        key={`case:${row.item.id}`}
                        item={row.item}
                        now={now}
                        onChanged={caseProps.onReload}
                      />
                    );
                  case "thread":
                    return (
                      <SessionRow
                        key={scopedThreadKey(row.item.ref)}
                        row={row.item}
                        view="needs"
                        now={now}
                      />
                    );
                  case "question":
                    return <SessionQuestionRow key={row.item.id} item={row.item} now={now} />;
                }
              }}
            />
          </HomeSection>
        ) : null}
        <CrmQueueFooter queue={crm} />
        {!caseProps.items.length &&
        !caseProps.hasLinked &&
        (caseProps.page > 1 || caseProps.hasMore) &&
        support.state.status === "ready" ? (
          <p className="text-muted-foreground text-sm">No matching cases on this page.</p>
        ) : null}
        <PageControls
          label="Support"
          page={caseProps.page}
          hasMore={caseProps.hasMore}
          onPage={caseProps.onPage}
        />
        <PageControls {...team.pagination} />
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
                className="font-medium text-info-foreground outline-ring hover:underline"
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
      </div>
      {secondary ? (
        <aside
          aria-label="Agenda and handovers"
          className={cn(
            "contents min-w-0 flex-col gap-5 @4xl/home:flex",
            split && "@4xl/home:border-s @4xl/home:ps-6",
          )}
        >
          {meetings.length ? <AgendaPreview events={meetings} now={now} /> : null}
          <Handovers team={team} now={now} />
        </aside>
      ) : null}
    </div>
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
          <Button size="compact" variant="ghost-muted" render={<PantherLink to="/crm" />}>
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
      <SupportCases view="waiting" {...caseProps} now={now} />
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
          <SupportCases view="activity" {...support.props} now={now} />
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
