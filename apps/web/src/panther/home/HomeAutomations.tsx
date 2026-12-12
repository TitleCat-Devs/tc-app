import { Link } from "@tanstack/react-router";
import { CalendarClockIcon, UsersIcon, WorkflowIcon } from "lucide-react";

import { Button } from "../../components/ui/button";
import { useWorkflowEnvironmentIds } from "../../components/workflows/useWorkflowEnvironmentIds";
import { PantherLink } from "../panel/pantherRouter";
import { TitlecatQueryView } from "../PantherPage";
import { HomeEmpty, QueueRows, SourceError } from "./HomeParts";
import { HomeDetails, HomeSection } from "./HomeSection";
import { HomeSessions, useHomeSessions } from "./HomeSessions";
import { SupportCaseRow } from "./HomeSupport";
import type { Automation, AutomationCase } from "./workApi";
import { useHomeAutomation, useKitClock } from "./workData";
import { kitHasCurrentVersion, matchesCase, workTime } from "./workLogic";

const KIT_STATES = {
  disabled: "Disabled",
  unavailable: "Unavailable",
  idle: "Idle",
  running: "Scheduler running",
  queued: "Queued",
  backoff: "Waiting to retry",
};

const CASE_STATES = {
  running: "Checking now",
  queued: "Queued",
  pending: "Pending",
  backoff: "Waiting to retry",
  waiting: "Waiting",
  assessed: "Checked",
};

function kitDetail(item: AutomationCase, now: Date) {
  if (item.state === "held") return null;
  const last = workTime(item.lastCheckAt, now);
  const next = workTime(item.nextCheckAt, now);
  return [
    `Kit · ${CASE_STATES[item.state]}`,
    item.state === "backoff" &&
      item.attempts > 0 &&
      `${item.attempts} ${item.attempts === 1 ? "attempt" : "attempts"}`,
    last && `Last check ${last}`,
    next && `Next check ${next}`,
  ]
    .filter(Boolean)
    .join(" · ");
}

function KitStatus({
  automation,
  now,
  paused,
}: {
  readonly automation: Automation;
  readonly now: Date;
  readonly paused: number;
}) {
  const last = workTime(automation.lastCheckAt, now);
  const next = workTime(automation.nextCheckAt, now);
  return (
    <HomeSection title="Kit support triage" description={KIT_STATES[automation.state]}>
      <HomeDetails>
        <div className="flex flex-col gap-1">
          <p className="text-sm">
            {automation.state === "unavailable"
              ? "Kit’s current status is unavailable. You can still review cases in the support inbox."
              : automation.enabled
                ? "Kit checks incoming support mail and flags cases for review."
                : "Automatic checks are off. Review incoming mail in the support inbox."}
          </p>
          {automation.enabled && automation.state !== "unavailable" ? (
            <p className="text-muted-foreground text-xs leading-relaxed tabular-nums">
              {[
                paused > 0
                  ? `${automation.pendingCount} pending (${paused} paused)`
                  : `${automation.pendingCount} pending`,
                `${automation.readyCount} ready`,
                `${automation.retryingCount} retrying`,
                last && `Last check ${last}`,
                next && `Next scheduled check ${next}`,
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
          ) : null}
        </div>
        <div>
          <Button
            size="compact"
            variant="secondary"
            render={<PantherLink to="/mail" search={{ mailbox: "support" }} />}
          >
            Open support inbox
          </Button>
        </div>
      </HomeDetails>
    </HomeSection>
  );
}

export function HomeAutomations({
  running,
  now,
  query,
}: {
  readonly running: boolean;
  readonly now: Date;
  readonly query: string;
}) {
  const state = useHomeAutomation();
  const workflowsEnabled = useWorkflowEnvironmentIds().length > 0;
  const kit = state.status === "ready" && state.data?.supportEnabled ? state.data.automation : null;
  const currentTime = useKitClock(kit?.cases);
  const checking = kit?.enabled && (kit.state === "running" || kit.state === "queued");
  const verified =
    kit?.cases.filter((item) => {
      if (item.state === "held") {
        return (
          !running && kit.enabled && item.holdReason && kitHasCurrentVersion(item, currentTime)
        );
      }
      if (item.holdReason) return false;
      const active = item.state === "running" || item.state === "queued";
      if (active && (!checking || !kitHasCurrentVersion(item, currentTime))) return false;
      return !running || active;
    }) ?? [];
  const paused = Math.min(
    kit?.heldCount ?? verified.length,
    verified.filter((item) => item.state === "held").length,
  );
  const cases = verified
    .filter((item) => matchesCase(item, query))
    .toSorted((a, b) => Number(b.state === "held") - Number(a.state === "held"));
  return (
    <>
      {running ? (
        <div>
          <Button
            size="compact"
            variant="ghost-muted"
            render={<PantherLink to="/sessions" search={{ view: "live" }} />}
          >
            <UsersIcon className="size-4" />
            Team sessions
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button
            size="compact"
            variant="ghost-muted"
            render={<Link to="/settings/scheduled-tasks" />}
          >
            <CalendarClockIcon className="size-4" />
            Scheduled tasks
          </Button>
          {workflowsEnabled ? (
            <Button size="compact" variant="ghost-muted" render={<Link to="/workflows" />}>
              <WorkflowIcon className="size-4" />
              Workflows
            </Button>
          ) : null}
        </div>
      )}
      {running ? (
        <RunningThreads
          now={now}
          query={query}
          showEmpty={state.status !== "loading" && !cases.length}
        />
      ) : null}
      {state.status === "error" ? (
        <SourceError state={state} label="Kit’s status" />
      ) : (
        <TitlecatQueryView state={state} reason="Sign in to see Kit’s support checks.">
          {(data) => {
            if (!data?.supportEnabled) {
              return running ? null : (
                <p className="text-muted-foreground text-sm">
                  {data === null
                    ? "This server doesn’t report Kit’s status yet."
                    : "Support triage isn’t available for this account."}
                </p>
              );
            }
            const { automation } = data;
            if (automation === null)
              return (
                <p className="text-muted-foreground text-sm">
                  Kit’s current status is unavailable.
                </p>
              );
            if (running && !cases.length) {
              if (automation.state === "unavailable")
                return (
                  <p className="text-muted-foreground text-sm">
                    Kit’s current status is unavailable.
                  </p>
                );
              return null;
            }
            return (
              <>
                {!running ? <KitStatus automation={automation} now={now} paused={paused} /> : null}
                {data.hasMore ? (
                  <p className="text-muted-foreground text-xs">
                    Kit status covers 100 open cases, starting with overdue follow-ups and delivery
                    issues.
                  </p>
                ) : null}
                {cases.length > 0 ? (
                  <HomeSection
                    title={running ? "Kit support checks" : "Open support cases"}
                    description={cases.length}
                  >
                    <QueueRows
                      items={cases}
                      limit={10}
                      renderRow={(item) => (
                        <SupportCaseRow
                          item={item}
                          key={item.id}
                          now={now}
                          detail={kitDetail(item, now)}
                        />
                      )}
                    />
                  </HomeSection>
                ) : (
                  <HomeEmpty query={query}>No current case checks to show.</HomeEmpty>
                )}
              </>
            );
          }}
        </TitlecatQueryView>
      )}
    </>
  );
}

function RunningThreads({
  now,
  query,
  showEmpty,
}: {
  readonly now: Date;
  readonly query: string;
  readonly showEmpty: boolean;
}) {
  const rows = useHomeSessions("running", now, query);
  return rows.length > 0 ? (
    <HomeSessions rows={rows} view="running" now={now} />
  ) : showEmpty ? (
    <HomeEmpty query={query}>None of your threads are running.</HomeEmpty>
  ) : null;
}
