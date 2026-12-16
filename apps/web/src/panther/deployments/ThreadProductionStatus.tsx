import { executeConnectedEnvironmentHttpRequest } from "@t3tools/client-runtime/state/environmentHttpAuth";
import { createEnvironmentQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationReadScope,
  parsePantherDeploymentReference,
  type PantherDeploymentResult,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { visibleThreadPullRequests } from "@t3tools/shared/threadPullRequests";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/react/collapsible";
import { ChevronDownIcon, RadioTowerIcon, RefreshCwIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { connectionAtomRuntime } from "../../connection/runtime";
import { useQuietThreadProjection, useQuietThreadShell } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { IconAction } from "../ui/IconAction";

const production = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "panther:production",
  execute: ({
    threadId,
    reference,
    fallbackReference,
  }: {
    readonly threadId: ThreadId;
    readonly reference?: string;
    readonly fallbackReference?: string;
    readonly gitActivity?: string;
  }) =>
    executeConnectedEnvironmentHttpRequest({
      group: "pullRequests",
      method: "POST",
      timeoutMs: 35_000,
      url: (urls) => urls.production(),
      request: ({ client, headers }) =>
        client.production({
          headers,
          payload: {
            threadId,
            ...(reference ? { reference } : {}),
            ...(fallbackReference ? { fallbackReference } : {}),
          },
        }),
    }),
});

const stateText: Record<PantherDeploymentResult["targets"][number]["state"], string> = {
  unknown: "Unconfirmed",
  queued: "Queued",
  deploying: "Deploying",
  live: "Live",
  verified: "Rollout verified",
  failed: "Failed",
  rolled_back: "Rolled back",
};

const checkText: Record<PantherDeploymentResult["checks"], string> = {
  unknown: "Checks unconfirmed",
  checking: "Checking",
  passed: "Checks passed",
  failed: "Checks failed",
};

function ProductionEvidence({ data }: { readonly data: PantherDeploymentResult }) {
  if (!data.revision || !data.commitUrl) {
    return <p className="text-muted-foreground">Couldn’t resolve the exact revision on GitHub.</p>;
  }
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-1 text-muted-foreground">
        <a
          href={data.commitUrl}
          target="_blank"
          rel="noreferrer"
          className="font-mono underline underline-offset-2"
        >
          {data.revision.slice(0, 8)}
        </a>
        <a
          href={`${data.commitUrl}/checks`}
          target="_blank"
          rel="noreferrer"
          className="hover:underline"
        >
          {checkText[data.checks]}
        </a>
      </div>
      {data.targets.length ? (
        <ul className="divide-y divide-border">
          {data.targets.map(({ name, state, revision, url }) => (
            <li
              key={`${name}:${url}`}
              className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 py-1.5"
            >
              {url ? (
                <a
                  href={url}
                  target="_blank"
                  rel="noreferrer"
                  className="min-w-0 break-words hover:underline"
                >
                  {name}
                </a>
              ) : (
                <span>{name}</span>
              )}
              <span
                className={
                  state === "live" || state === "verified"
                    ? "text-success-foreground"
                    : state === "failed"
                      ? "text-destructive"
                      : "text-muted-foreground"
                }
              >
                {stateText[state]}
                {revision && (
                  <span className="ms-1 font-mono text-muted-foreground">
                    {revision.slice(0, 8)}
                  </span>
                )}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-muted-foreground">No production evidence is available.</p>
      )}
    </div>
  );
}

function ThreadProductionPanel({
  threadRef,
  linked,
  gitActivity,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly linked: string | undefined;
  readonly gitActivity: string | undefined;
}) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<string>();
  const items = useQuietThreadProjection(open ? threadRef : null)?.projection.visibleTurnItems;
  const lastChange = items?.findLast(
    ({ item }) =>
      item.completedAt !== null &&
      ((item.type === "command_execution" && /\bgit\s+(?:commit|push)\b/.test(item.input)) ||
        (item.type === "dynamic_tool" && /(?:^|[.:_/-])link_commits$/.test(item.toolName ?? ""))),
  );
  const input = {
    threadId: threadRef.threadId,
    gitActivity: `${gitActivity ?? ""}:${lastChange?.item.id ?? ""}`,
  };
  const revisions = useEnvironmentQuery(
    open
      ? production({
          environmentId: threadRef.environmentId,
          input: { ...input, ...(linked ? { fallbackReference: linked } : {}) },
        })
      : null,
  );
  const commits = revisions.data?.recordedCommits ?? [];
  const latest = commits[0] ?? linked;
  const other =
    selected && selected !== latest && (commits.includes(selected) || selected === linked)
      ? selected
      : undefined;
  const details = useEnvironmentQuery(
    open && other
      ? production({
          environmentId: threadRef.environmentId,
          input: { ...input, reference: other },
        })
      : null,
  );
  const reference = other ?? latest;
  const query = other ? details : revisions;
  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className="border-t border-border/60"
      data-thread-details-block
    >
      <CollapsibleTrigger className="group flex w-full items-center gap-2 rounded-sm px-2.5 py-2 text-start text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
        <RadioTowerIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="flex-1">Production status</span>
        <ChevronDownIcon aria-hidden className="size-3.5 shrink-0 group-aria-expanded:rotate-180" />
      </CollapsibleTrigger>
      <CollapsiblePanel
        data-thread-production-panel
        className="max-h-80 space-y-2.5 overflow-y-auto overscroll-contain px-2.5 pb-2.5 text-xs"
      >
        <div className="flex items-start justify-between gap-1">
          <div className="flex flex-wrap gap-1">
            {commits.map((url) => {
              const sha = url.slice(url.lastIndexOf("/") + 1);
              return (
                <Button
                  key={url}
                  size="xs"
                  variant="ghost-muted"
                  aria-label={`Commit ${sha}`}
                  aria-pressed={url === reference}
                  title={url}
                  onClick={() => setSelected(url)}
                >
                  <code>{sha.slice(0, 8)}</code>
                </Button>
              );
            })}
            {linked && (
              <Button
                size="xs"
                variant="ghost-muted"
                aria-pressed={linked === reference}
                onClick={() => setSelected(linked)}
              >
                Pull request #{linked.split("/").at(-1)}
              </Button>
            )}
          </div>
          <IconAction
            label="Refresh production status"
            toolbar
            onClick={() => {
              revisions.refresh();
              if (other) details.refresh();
            }}
            disabled={query.isPending}
          >
            <RefreshCwIcon aria-hidden />
          </IconAction>
        </div>
        {query.isPending && !query.data ? (
          <p role="status" className="text-muted-foreground">
            Checking production…
          </p>
        ) : query.error ? (
          <p role="status" className="text-muted-foreground">
            Production status is unavailable.
          </p>
        ) : reference && query.data ? (
          <ProductionEvidence data={query.data} />
        ) : (
          <p className="text-muted-foreground">No commits or pull requests linked yet.</p>
        )}
      </CollapsiblePanel>
    </Collapsible>
  );
}

export function ThreadProductionStatus({
  threadRef,
  gitRepository,
  gitActivity,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly gitRepository: boolean;
  readonly gitActivity?: string | null;
}) {
  const thread = useQuietThreadShell(threadRef);
  const allowed = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationReadScope);
  if (!allowed || !thread) return null;
  const linked =
    visibleThreadPullRequests(thread.pullRequests ?? [])
      .map(({ url }) => parsePantherDeploymentReference(url)?.url)
      .findLast((url) => url !== undefined) ??
    parsePantherDeploymentReference(thread.linkedPullRequest?.url ?? "")?.url;
  const key = `panther:production:${threadRef.environmentId}:${threadRef.threadId}`;
  if (!gitRepository && !linked) return null;
  return (
    <ThreadProductionPanel
      key={key}
      threadRef={threadRef}
      linked={linked}
      gitActivity={gitActivity ?? undefined}
    />
  );
}
