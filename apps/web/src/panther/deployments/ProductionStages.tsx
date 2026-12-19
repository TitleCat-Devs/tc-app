import type { PantherDeploymentResult } from "@t3tools/contracts";
import { CheckIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import { productionText, targetStatus, type ProductionTone } from "./productionStatus";

type Workflow = NonNullable<PantherDeploymentResult["workflows"]>[number];
type Stage = Workflow["stages"][number];
type Target = PantherDeploymentResult["targets"][number];

const stageStatus: Record<Stage["state"], { tone: ProductionTone; word: string }> = {
  passed: { tone: "unknown", word: "Passed" },
  queued: { tone: "pending", word: "Queued" },
  running: { tone: "pending", word: "Running" },
  skipped: { tone: "unknown", word: "Skipped" },
  failed: { tone: "failed", word: "Failed" },
  unknown: { tone: "unknown", word: "Unknown" },
};

function observedStages(workflow: Workflow) {
  const relevant = new Set(workflow.stages.filter(({ target }) => target).map(({ id }) => id));
  if (relevant.size === 0) return workflow.stages;
  const byId = new Map(workflow.stages.map((stage) => [stage.id, stage]));
  for (const id of relevant) {
    for (const need of byId.get(id)?.needs ?? []) relevant.add(need);
  }
  return workflow.stages.filter(({ id }) => relevant.has(id));
}

function stageLayout(stages: readonly Stage[]) {
  const ids = new Set(stages.map(({ id }) => id));
  const pending = new Map(stages.map((stage) => [stage.id, stage]));
  const positions = new Map<string, { column: number; row: number }>();
  const occupied = new Map<number, Set<number>>();

  while (pending.size > 0) {
    let placed = false;
    for (const [id, stage] of pending) {
      if (stage.needs.some((need) => ids.has(need) && !positions.has(need))) continue;
      const parents = stage.needs.flatMap((need) => {
        const parent = positions.get(need);
        return parent ? [parent] : [];
      });
      const column = 1 + Math.max(-1, ...parents.map((parent) => parent.column));
      const rows = occupied.get(column) ?? new Set<number>();
      let row = parents[0]?.row ?? 0;
      while (rows.has(row)) row++;
      rows.add(row);
      occupied.set(column, rows);
      positions.set(id, { column, row });
      pending.delete(id);
      placed = true;
    }
    if (!placed) return null;
  }

  return {
    positions,
    columns: occupied.size,
    rows: 1 + Math.max(0, ...[...positions.values()].map(({ row }) => row)),
  };
}

function StageChip({
  name,
  status,
  url,
  passed = false,
}: {
  readonly name: string;
  readonly status: { tone: ProductionTone; word: string };
  readonly url: string | null;
  readonly passed?: boolean;
}) {
  const label = (
    <>
      <span className="flex min-w-0 items-center gap-1">
        {passed && <CheckIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />}
        <span className="line-clamp-2 font-medium">{name}</span>
      </span>
      <span className={passed ? "sr-only" : cn("truncate text-3xs", productionText[status.tone])}>
        {status.word}
      </span>
    </>
  );
  const classes =
    "flex h-10 min-w-0 flex-col justify-center rounded-md border bg-popover px-1.5 leading-tight";
  return url ? (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      className={cn(
        classes,
        "hover:border-muted-foreground/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
      )}
    >
      {label}
    </a>
  ) : (
    <span className={classes}>{label}</span>
  );
}

function WorkflowStages({
  workflow,
  targets,
}: {
  readonly workflow: Workflow;
  readonly targets: readonly Target[];
}) {
  const stages = observedStages(workflow);
  const graph = stages.some(({ needs }) => needs.length > 0) ? stageLayout(stages) : null;
  function chip(stage: Stage) {
    const target =
      stage.target === undefined
        ? undefined
        : targets.find(({ name, url }) => name === stage.target && url === workflow.url);
    return (
      <StageChip
        name={stage.name}
        url={stage.url}
        status={target ? targetStatus[target.state] : stageStatus[stage.state]}
        passed={!target && stage.state === "passed"}
      />
    );
  }
  return (
    <div className="space-y-1.5">
      <a
        href={workflow.url}
        target="_blank"
        rel="noreferrer"
        className="font-medium hover:underline"
      >
        {workflow.name}
      </a>
      {graph ? (
        <div className="overflow-x-auto">
          <div
            className="relative grid w-full auto-rows-12"
            style={{
              gridTemplateColumns: `repeat(${graph.columns}, minmax(0, 1fr))`,
              minWidth: `${graph.columns * 4.875}rem`,
            }}
          >
            <svg
              aria-hidden
              className="pointer-events-none absolute inset-0 size-full text-border"
              viewBox={`0 0 ${100 * graph.columns} ${48 * graph.rows}`}
              preserveAspectRatio="none"
            >
              {stages.flatMap(({ id, needs }) => {
                const end = graph.positions.get(id);
                if (!end) return [];
                return needs.flatMap((need) => {
                  const start = graph.positions.get(need);
                  if (!start) return [];
                  const x1 = start.column * 100 + 93;
                  const x2 = end.column * 100 + 7;
                  const y1 = start.row * 48 + 24;
                  const y2 = end.row * 48 + 24;
                  const mid = x1 + 7;
                  return (
                    <path
                      key={`${need}:${id}`}
                      d={`M${x1} ${y1} H${mid} V${y2} H${x2}`}
                      fill="none"
                      stroke="currentColor"
                      vectorEffect="non-scaling-stroke"
                    />
                  );
                });
              })}
            </svg>
            {stages.map((stage) => {
              const point = graph.positions.get(stage.id);
              if (!point) return null;
              return (
                <div
                  key={stage.id}
                  className="relative mx-[7%] grid min-w-0 items-center"
                  style={{ gridColumn: point.column + 1, gridRow: point.row + 1 }}
                >
                  {chip(stage)}
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(5.5rem,1fr))] gap-1.5">
          {stages.map((stage) => (
            <div key={stage.id} className="min-w-0">
              {chip(stage)}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function ProductionStages({
  evidence,
  loadingWorkflows,
}: {
  readonly evidence: PantherDeploymentResult;
  readonly loadingWorkflows: boolean;
}) {
  const { workflows = [], targets, checks, commitUrl } = evidence;
  const observed = targets.filter(
    (target) =>
      !workflows.some(
        (workflow) =>
          workflow.url === target.url &&
          workflow.stages.some(({ target: name }) => name === target.name),
      ),
  );
  const showChecks = !workflows.length && checks !== "unknown" && commitUrl;
  return (
    <div className="space-y-2.5">
      {workflows.map((workflow) => (
        <WorkflowStages key={workflow.url} workflow={workflow} targets={targets} />
      ))}
      {(observed.length > 0 || showChecks) && (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(5.5rem,1fr))] gap-1.5">
          {showChecks && (
            <StageChip
              name="Checks"
              status={stageStatus[checks === "checking" ? "running" : checks]}
              url={`${commitUrl}/checks`}
              passed={checks === "passed"}
            />
          )}
          {observed.map((target) => (
            <StageChip
              key={`${target.name}:${target.url}:${target.revision}`}
              name={target.name}
              status={targetStatus[target.state]}
              url={target.url}
            />
          ))}
        </div>
      )}
      {loadingWorkflows ? (
        <p role="status" className="text-muted-foreground">
          Loading stages…
        </p>
      ) : (
        !workflows.length &&
        !observed.length &&
        !showChecks && <p className="text-muted-foreground">No stages reported</p>
      )}
    </div>
  );
}
