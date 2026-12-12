import { useAtomValue } from "@effect/atom-react";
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

import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { useRightPanelStore } from "../../rightPanelStore";
import { useDelegatedUnderParent, useProjects, useQuietThreadShells } from "../../state/entities";
import { useEnvironmentIdentities } from "../../state/environments";
import { liveShellEnvironmentIdsAtom } from "../../state/shell";
import { buildThreadRouteParams } from "../../threadRoutes";
import { matchesFilter, sessionActivity } from "../home/homeLogic";
import { revealPantherThread } from "../panel/usePromotePageToPanel";
import { scratchLabel } from "../project/scratchLabel";
import { SessionTime, ThreadActivity } from "./SessionParts";
import type { SessionFilters } from "./teamSessions";
import { ThreadVisibility } from "./ThreadVisibility";

const PAGE_SIZE = 10;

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
  const liveEnvironments = useAtomValue(liveShellEnvironmentIdsAtom);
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
      scratchLabel(project.title),
    ]),
  );
  const machineNames = new Map(environments.map((env) => [env.environmentId, env.label]));
  const rows = [];
  const threads = shells.filter((thread) => thread.deletedAt === null);
  for (const thread of filterVisibleThreadListThreads(threads, { delegatedUnderParent })) {
    const status = liveEnvironments.has(thread.environmentId)
      ? threadStatus(thread)
      : "Status unavailable";
    if (filters.view === "live" && status !== "Running" && status !== "Needs you") continue;
    const project = projectNames.get(
      scopedProjectKey(scopeProjectRef(thread.environmentId, thread.projectId)),
    );
    const machine = machineNames.size > 1 ? machineNames.get(thread.environmentId) : null;
    const detail = [project, machine, thread.runtime?.providerName].filter(Boolean).join(" · ");
    const title = thread.title.trim() || "Untitled thread";
    if (!matchesFilter(search, title, detail, status, status === "Running" ? "Live" : "")) continue;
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

export function MyThreads({
  rows,
  preview,
}: {
  readonly rows: ReturnType<typeof useMyThreads>;
  readonly preview: boolean;
}) {
  const navigate = useNavigate();
  const [extra, setExtra] = useState(0);
  const limit = (preview ? 3 : PAGE_SIZE) + extra;
  return (
    <ul className="divide-y divide-border border-t border-border">
      {rows.slice(0, limit).map((row) => {
        const params = buildThreadRouteParams(row.ref);
        return (
          <li
            key={row.key}
            className="flex min-h-14 items-center gap-1 hover:bg-accent has-aria-[current=page]:bg-accent"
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
              className="flex min-w-0 flex-1 flex-col gap-1 py-2.5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
            >
              <span className="line-clamp-2 text-sm font-medium wrap-anywhere" dir="auto">
                {row.title}
              </span>
              <div className="flex items-center gap-1.5 text-muted-foreground text-xs">
                <ThreadActivity status={row.status} compact />
                {row.detail ? (
                  <SharedTooltipTrigger
                    label={row.detail}
                    render={<span className="truncate">{row.detail}</span>}
                  />
                ) : null}
                <span className="ms-auto shrink-0">
                  <SessionTime value={row.at} />
                </span>
              </div>
            </Link>
            <ThreadVisibility threadRef={row.ref} />
          </li>
        );
      })}
      {rows.length > limit ? (
        <li className="flex justify-center py-2">
          <Button size="sm" variant="ghost-muted" onClick={() => setExtra((n) => n + PAGE_SIZE)}>
            Show more threads
          </Button>
        </li>
      ) : null}
    </ul>
  );
}
