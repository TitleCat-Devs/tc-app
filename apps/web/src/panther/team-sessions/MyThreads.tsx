import {
  scopedProjectKey,
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import { resolveThreadActivityTimestamp } from "@t3tools/client-runtime/state/thread-sort";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { useRightPanelStore } from "../../rightPanelStore";
import { useDelegatedUnderParent, useProjects, useQuietThreadShells } from "../../state/entities";
import { useEnvironmentIdentities } from "../../state/environments";
import { buildThreadRouteParams } from "../../threadRoutes";
import { matchesFilter, sessionActivity } from "../home/homeLogic";
import { revealPantherThread } from "../panel/usePromotePageToPanel";
import { SessionTime } from "./SessionParts";
import type { SessionFilters } from "./teamSessions";
import { ThreadVisibility } from "./ThreadVisibility";

const PAGE_SIZE = 10;

const badgeVariants = {
  "Needs you": "warning",
  Running: "info",
  Failed: "error",
  Stopped: "secondary",
  Completed: "secondary",
  Idle: "secondary",
} as const;

function threadStatus(thread: EnvironmentThreadShell) {
  const activity = sessionActivity(thread);
  if (activity?.state === "needs-you") return "Needs you";
  if (activity?.state === "working") return "Running";
  const status = thread.latestRun?.status;
  if (status === "failed") return "Failed";
  if (status === "interrupted" || status === "cancelled") return "Stopped";
  return status === "completed" ? "Completed" : "Idle";
}

export function useMyThreads(filters: SessionFilters, search: string, viewer: string | undefined) {
  const shells = useQuietThreadShells();
  const delegatedUnderParent = useDelegatedUnderParent();
  const projects = useProjects();
  const environments = useEnvironmentIdentities();
  if (
    filters.source !== "panther" ||
    filters.view === "following" ||
    filters.view === "handovers" ||
    (filters.owner && filters.owner !== viewer)
  ) {
    return [];
  }

  const projectNames = new Map(
    projects.map((project) => [
      scopedProjectKey(scopeProjectRef(project.environmentId, project.id)),
      project.title,
    ]),
  );
  const machineNames = new Map(environments.map((env) => [env.environmentId, env.label]));
  const rows = [];
  const threads = shells.filter((thread) => thread.deletedAt === null);
  for (const thread of filterVisibleThreadListThreads(threads, { delegatedUnderParent })) {
    const status = threadStatus(thread);
    if (filters.view === "live" && status !== "Running" && status !== "Needs you") continue;
    const project = projectNames.get(
      scopedProjectKey(scopeProjectRef(thread.environmentId, thread.projectId)),
    );
    const machine = machineNames.size > 1 ? machineNames.get(thread.environmentId) : null;
    const detail = [project, machine, thread.runtime?.providerName].filter(Boolean).join(" · ");
    const title = thread.title.trim() || "Untitled thread";
    if (!matchesFilter(search, title, detail, status)) continue;
    const ref = scopeThreadRef(thread.environmentId, thread.id);
    const at = resolveThreadActivityTimestamp(thread) ?? thread.createdAt;
    rows.push({
      key: scopedThreadKey(ref),
      ref,
      title,
      detail,
      status,
      at,
      time: Date.parse(at),
    } as const);
  }
  return rows.sort((a, b) => b.time - a.time);
}

export function MyThreads({ rows }: { readonly rows: ReturnType<typeof useMyThreads> }) {
  const navigate = useNavigate();
  const [limit, setLimit] = useState(PAGE_SIZE);
  return (
    <ul className="divide-y">
      {rows.slice(0, limit).map((row) => {
        const params = buildThreadRouteParams(row.ref);
        return (
          <li
            key={row.key}
            className="flex items-center pe-3 hover:bg-accent/50 has-aria-[current=page]:bg-accent/50 @lg/sessions:pe-4"
          >
            <Link
              to="/$environmentId/$threadId"
              params={params}
              preload={false}
              activeOptions={{ exact: true, includeSearch: false }}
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
              className="flex min-w-0 flex-1 flex-col gap-1.5 px-3 py-3 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring @lg/sessions:flex-row @lg/sessions:items-start @lg/sessions:gap-3 @lg/sessions:px-4"
            >
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <span className="line-clamp-2 text-sm font-medium wrap-anywhere" dir="auto">
                  {row.title}
                </span>
                {row.detail ? (
                  <span className="truncate text-muted-foreground text-xs">{row.detail}</span>
                ) : null}
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-1.5 text-muted-foreground text-xs @lg/sessions:flex-col @lg/sessions:items-end">
                <Badge variant={badgeVariants[row.status]}>{row.status}</Badge>
                <SessionTime value={row.at} />
              </div>
            </Link>
            <ThreadVisibility threadRef={row.ref} />
          </li>
        );
      })}
      {rows.length > limit ? (
        <li className="flex justify-center py-2">
          <Button size="sm" variant="ghost-muted" onClick={() => setLimit((n) => n + PAGE_SIZE)}>
            Show more
          </Button>
        </li>
      ) : null}
    </ul>
  );
}
