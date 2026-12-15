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
import { usePeople } from "../people/peopleDirectory";
import { scratchLabel } from "../project/scratchLabel";
import {
  SESSION_LINK,
  SessionAvatar,
  sessionName,
  SessionRow,
  SessionRowContent,
  ThreadActivity,
} from "./SessionParts";
import type { SessionFilters } from "./teamSessions";
import { ThreadVisibility } from "./ThreadVisibility";

const PAGE_SIZE = 10;

function threadStatus(thread: EnvironmentThreadShell) {
  const activity = sessionActivity(thread);
  if (activity?.state === "needs-you") return "Needs you";
  if (activity?.state === "working") return "Working";
  if (thread.settledOverride === "settled") return "Done";
  const status = thread.latestRun?.status;
  if (status === "failed") return "Failed";
  if (status === "interrupted" || status === "cancelled") return "Stopped";
  return "";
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
    if (filters.view === "live" && status !== "Working" && status !== "Needs you") continue;
    const project = projectNames.get(
      scopedProjectKey(scopeProjectRef(thread.environmentId, thread.projectId)),
    );
    const machine = machineNames.size > 1 ? machineNames.get(thread.environmentId) : null;
    const detail = [project, machine, thread.runtime?.providerName].filter(Boolean).join(" · ");
    const title = thread.title.trim() || "Untitled thread";
    if (!matchesFilter(search, title, detail, status, status === "Working" ? "Live" : "")) continue;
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
  viewer,
}: {
  readonly rows: ReturnType<typeof useMyThreads>;
  readonly preview: boolean;
  readonly viewer: string | undefined;
}) {
  const navigate = useNavigate();
  const people = usePeople();
  const name = viewer ? sessionName(viewer, people) : "You";
  const photo = viewer ? people?.get(viewer.toLowerCase())?.photo : undefined;
  const [extra, setExtra] = useState(0);
  const limit = (preview ? 3 : PAGE_SIZE) + extra;
  return (
    <ul className="divide-y divide-border/70 border-t border-border/70">
      {rows.slice(0, limit).map((row) => {
        const params = buildThreadRouteParams(row.ref);
        return (
          <SessionRow
            key={row.key}
            updatedAt={row.at}
            trailing={<ThreadVisibility threadRef={row.ref} />}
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
              className={SESSION_LINK}
            >
              <SessionRowContent
                avatar={<SessionAvatar name={name} photo={photo} mine />}
                title={row.title}
                status={<ThreadActivity status={row.status} compact />}
              >
                <span className="shrink-0">You</span>
                {row.detail ? (
                  <>
                    <span aria-hidden>·</span>
                    <SharedTooltipTrigger
                      label={row.detail}
                      render={<span className="truncate">{row.detail}</span>}
                    />
                  </>
                ) : null}
              </SessionRowContent>
            </Link>
          </SessionRow>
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
