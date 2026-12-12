import {
  scopedProjectKey,
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import {
  effectiveSnoozed,
  hasUnseenRunFailure,
} from "@t3tools/client-runtime/state/thread-settled";
import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowUpRightIcon, CircleAlertIcon, MessageSquareIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import { useRightPanelStore } from "../../rightPanelStore";
import { useDelegatedUnderParent, useProjects, useQuietThreadShells } from "../../state/entities";
import { buildThreadRouteParams } from "../../threadRoutes";
import { revealPantherThread } from "../panel/usePromotePageToPanel";
import { matchesFilter, sessionActivity } from "./homeLogic";
import { QueueRows } from "./HomeParts";
import { HomeSection } from "./HomeSection";
import { workTime } from "./workLogic";

type SessionView = "needs" | "running" | "activity";

export function useHomeSessions(view: SessionView, now: Date, query: string) {
  const shells = useQuietThreadShells();
  const delegatedUnderParent = useDelegatedUnderParent();
  const projects = useProjects();
  const names = new Map(
    projects.map((project) => [
      scopedProjectKey(scopeProjectRef(project.environmentId, project.id)),
      project.title,
    ]),
  );
  const nowIso = now.toISOString();
  const rows = [];
  for (const thread of filterVisibleThreadListThreads(shells, { delegatedUnderParent })) {
    if (thread.deletedAt !== null || effectiveSnoozed(thread, { now: nowIso })) continue;
    const label = sessionLabel(thread, view);
    if (label === null) continue;
    const project = names.get(
      scopedProjectKey(scopeProjectRef(thread.environmentId, thread.projectId)),
    );
    if (!matchesFilter(query, label, thread.title, project, thread.runtime?.providerName)) continue;
    const at =
      view === "activity"
        ? thread.latestRun?.completedAt
        : view === "running"
          ? thread.latestRun?.startedAt
          : thread.pendingUserInputAt;
    rows.push({
      ref: scopeThreadRef(thread.environmentId, thread.id),
      title: thread.title,
      detail: [project, thread.runtime?.providerName].filter(Boolean).join(" · "),
      at: at ?? thread.updatedAt,
      label,
      failed: thread.latestRun?.status === "failed",
    });
  }
  rows.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  return view === "activity" ? rows.slice(0, 20) : rows;
}

function sessionLabel(thread: EnvironmentThreadShell, view: SessionView) {
  const activity = sessionActivity(thread);
  if (view === "activity") {
    const status = thread.latestRun?.status;
    if (status === "completed") return "Completed";
    if (status === "failed") return "Failed";
    if (status === "interrupted" || status === "cancelled") return "Stopped";
    return null;
  }
  if (thread.settledOverride === "settled") return null;
  if (view === "running") {
    if (activity?.state === "working") return activity.label;
    return thread.blockedOnThreadWait && thread.runtime?.status === "running"
      ? "Waiting on a thread"
      : null;
  }
  if (activity?.state === "needs-you") return activity.label;
  if (activity !== undefined) return null;
  if (thread.hasActionableProposedPlan && thread.latestRun?.status === "completed")
    return "Review plan";
  if (hasUnseenRunFailure(thread) && !thread.limitRecovery) return "Review failure";
  return null;
}

const HEADINGS = {
  needs: "Agent requests",
  running: "Your running threads",
  activity: "Recent threads",
};

export function HomeSessions({
  rows,
  view,
  now,
}: {
  readonly rows: ReturnType<typeof useHomeSessions>;
  readonly view: SessionView;
  readonly now: Date;
}) {
  const navigate = useNavigate();
  if (!rows.length) return null;
  return (
    <HomeSection title={HEADINGS[view]} description={rows.length}>
      <QueueRows
        items={rows}
        limit={view === "running" ? undefined : 5}
        renderRow={(row) => {
          const params = buildThreadRouteParams(row.ref);
          const Icon = row.failed ? CircleAlertIcon : MessageSquareIcon;
          return (
            <li key={scopedThreadKey(row.ref)}>
              <Link
                to="/$environmentId/$threadId"
                params={params}
                data-home-row=""
                onClick={(event) => {
                  if (
                    event.defaultPrevented ||
                    event.metaKey ||
                    event.ctrlKey ||
                    event.altKey ||
                    event.shiftKey ||
                    event.button !== 0
                  )
                    return;
                  event.preventDefault();
                  void navigate({ to: "/$environmentId/$threadId", params }).then(() => {
                    useRightPanelStore.getState().setMaximized(row.ref, false);
                    revealPantherThread(row.ref);
                  });
                }}
                className="group flex items-center gap-3 px-3 py-3 outline-ring hover:bg-accent/40 focus-visible:-outline-offset-2 focus-visible:outline-2 @md:px-4"
              >
                <Icon
                  aria-hidden
                  className={cn(
                    "hidden size-4 shrink-0 @sm:block",
                    row.failed ? "text-destructive-foreground" : "text-muted-foreground",
                  )}
                />
                <div className="min-w-0 flex-1">
                  <p className="line-clamp-2 font-medium text-sm text-pretty wrap-anywhere">
                    {row.title || "Untitled thread"}
                  </p>
                  <div className="mt-0.5 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-muted-foreground text-xs">
                    <span
                      className={cn(
                        row.failed
                          ? "text-destructive-foreground"
                          : view === "needs" && "font-medium text-info-foreground",
                      )}
                    >
                      {row.label}
                    </span>
                    {row.detail ? <span className="max-w-full truncate">{row.detail}</span> : null}
                    <time
                      className="tabular-nums"
                      dateTime={row.at}
                      aria-label={new Date(row.at).toLocaleString()}
                    >
                      {workTime(row.at, now)}
                    </time>
                  </div>
                </div>
                <ArrowUpRightIcon
                  aria-hidden
                  className="size-4 shrink-0 text-muted-foreground group-hover:text-foreground"
                />
              </Link>
            </li>
          );
        }}
      />
    </HomeSection>
  );
}
