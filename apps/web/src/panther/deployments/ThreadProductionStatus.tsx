import { executeConnectedEnvironmentHttpRequest } from "@t3tools/client-runtime/state/environmentHttpAuth";
import {
  createEnvironmentCommand,
  createEnvironmentQueryAtomFamily,
  environmentSessionGenerationAtom,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationReadScope,
  type PantherDeploymentResult,
  type PantherThreadProduction,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import {
  createPopoverController,
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from "@ui-sdk/react/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@ui-sdk/react/tooltip";
import { RefreshCwIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { Button } from "../../components/ui/button";
import { OpenPopupRegistration, PopupActionsProvider } from "../../components/ui/open-popups";
import { usePortalContainer } from "../../components/ui/portal-container";
import { connectionAtomRuntime } from "../../connection/runtime";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useQuietThreadShell } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { IconAction } from "../ui/IconAction";

const production = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "panther:production",
  execute: ({
    threadId,
  }: {
    readonly threadId: ThreadId;
    readonly linkedRevision?: string | undefined;
  }) =>
    executeConnectedEnvironmentHttpRequest({
      group: "pantherProduction",
      method: "POST",
      timeoutMs: 65_000,
      url: (urls) => urls.read(),
      request: ({ client, headers }) => client.read({ headers, payload: { threadId } }),
    }),
});

const watchLinks = createEnvironmentCommand(connectionAtomRuntime, {
  label: "panther:production-links",
  execute: (threadId: ThreadId) => {
    const params = { threadId };
    return executeConnectedEnvironmentHttpRequest({
      group: "pantherProduction",
      method: "GET",
      timeoutMs: 35_000,
      url: (urls) => urls.changes({ params }),
      request: ({ client, headers }) => client.changes({ params, headers }),
    });
  },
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
      <a
        href={`${data.commitUrl}/checks`}
        target="_blank"
        rel="noreferrer"
        className="text-muted-foreground hover:underline"
      >
        {checkText[data.checks]}
      </a>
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

type Tone = "live" | "pending" | "failed" | "unknown";

function commitTone(evidence: PantherDeploymentResult): Tone {
  const states = evidence.targets.map(({ state }) => state);
  if (states.some((state) => state === "failed" || state === "rolled_back")) return "failed";
  const live = states.filter((state) => state === "verified" || state === "live").length;
  if (states.length > 0 && live === states.length) return "live";
  if (
    live > 0 ||
    evidence.checks === "checking" ||
    states.some((state) => state === "queued" || state === "deploying")
  )
    return "pending";
  return "unknown";
}

function productionSummary(commits: PantherThreadProduction["commits"]) {
  const current = commits.filter(({ replacedBy }) => !replacedBy);
  const counts = { live: 0, pending: 0, failed: 0, unknown: 0 };
  let partiallyLiveTargets = 0;
  for (const { evidence } of current) {
    const tone = commitTone(evidence);
    counts[tone]++;
    if (tone !== "live") {
      partiallyLiveTargets += evidence.targets.filter(
        ({ state }) => state === "live" || state === "verified",
      ).length;
    }
  }
  const tone: Tone = counts.failed
    ? "failed"
    : counts.pending || (counts.live && counts.unknown)
      ? "pending"
      : counts.live
        ? "live"
        : "unknown";
  const text = [
    counts.live && `${counts.live} live`,
    counts.pending && `${counts.pending} waiting or deploying`,
    counts.failed && `${counts.failed} failed or rolled back`,
    counts.unknown && `${counts.unknown} unconfirmed`,
    partiallyLiveTargets &&
      `${partiallyLiveTargets} ${partiallyLiveTargets === 1 ? "target" : "targets"} live on remaining commits`,
  ]
    .filter(Boolean)
    .join(" · ");
  return { tone, text: text || "No commits linked yet" };
}

const toneClass: Record<Tone, string> = {
  live: "bg-success-foreground",
  pending: "bg-warning-foreground",
  failed: "bg-destructive",
  unknown: "bg-muted-foreground",
};

const shortSha = (url: string) => url.split("/").at(-1)?.slice(0, 8);

export function ThreadProductionStatus({
  threadRef,
  gitRepository,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly gitRepository: boolean;
}) {
  const [controller] = useState(() => createPopoverController());
  const [popoverOpen, setPopoverOpen] = useState(false);
  const popupActions = useRef(controller);
  const container = usePortalContainer();
  const thread = useQuietThreadShell(threadRef);
  const allowed = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationReadScope);
  const result = useEnvironmentQuery(
    allowed
      ? production({
          environmentId: threadRef.environmentId,
          input: {
            threadId: threadRef.threadId,
            linkedRevision: [
              thread?.linkedPullRequest?.url,
              ...(thread?.pullRequests?.map(({ url }) => url) ?? []),
            ].join("|"),
          },
        })
      : null,
  );
  const refresh = useEffectEvent(result.refresh);
  const sessionGeneration = useAtomValue(
    environmentSessionGenerationAtom(connectionAtomRuntime, threadRef.environmentId),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- production may roll out independently of thread updates
  useEffect(() => {
    if (!allowed) return;
    const interval = window.setInterval(() => {
      if (document.visibilityState === "visible") refresh();
    }, 60_000);
    return () => window.clearInterval(interval);
  }, [allowed]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribe to committed link changes from this thread's environment
  useEffect(() => {
    if (!allowed || sessionGeneration === 0) return;
    const controller = new AbortController();
    void (async () => {
      while (!controller.signal.aborted) {
        const event = await runAtomCommand(
          appAtomRegistry,
          watchLinks,
          {
            environmentId: threadRef.environmentId,
            input: threadRef.threadId,
          },
          { signal: controller.signal, reportFailure: false, reportDefect: false },
        );
        if (event._tag !== "Success") return;
        if (event.value?.type === "production-links.updated") refresh();
      }
    })();
    return () => controller.abort();
  }, [allowed, sessionGeneration, threadRef.environmentId, threadRef.threadId]);

  const commits = result.data?.commits ?? [];
  if (!allowed || (!gitRepository && commits.length === 0)) return null;
  const { tone, text } = productionSummary(commits);
  const status = result.error
    ? "Production status is unavailable"
    : result.isPending && !result.data
      ? "Checking production…"
      : text;

  return (
    <Popover controller={controller} onOpenChange={setPopoverOpen} container={container ?? null}>
      <Tooltip disabled={popoverOpen}>
        <TooltipTrigger
          render={
            <PopoverTrigger
              aria-label={`Production status. ${status}`}
              render={
                <Button
                  size="icon-sm"
                  variant="ghost-muted"
                  className="shrink-0 [-webkit-app-region:no-drag]"
                />
              }
            />
          }
        >
          <span aria-hidden className={`size-2 rounded-full ${toneClass[tone]}`} />
        </TooltipTrigger>
        <TooltipContent
          side="bottom"
          className="rounded-md border bg-popover px-2 py-1 text-xs text-popover-foreground shadow-sm"
        >
          {status}
        </TooltipContent>
      </Tooltip>
      <PopoverContent
        align="start"
        sideOffset={4}
        collisionPadding={8}
        className="dropdown-glass max-h-(--available-height) w-80 max-w-(--available-width) overflow-y-auto rounded-lg px-3 py-2 text-popover-foreground shadow-lg outline-none [-webkit-app-region:no-drag]"
      >
        <PopupActionsProvider value={popupActions}>
          <OpenPopupRegistration />
        </PopupActionsProvider>
        <div className="flex items-center justify-between gap-2">
          <PopoverTitle className="text-sm leading-none font-semibold">
            Production status
          </PopoverTitle>
          <IconAction
            toolbar
            label="Refresh production status"
            onClick={result.refresh}
            disabled={result.isPending}
          >
            <RefreshCwIcon aria-hidden />
          </IconAction>
        </div>
        <PopoverDescription className="text-xs text-muted-foreground">{status}</PopoverDescription>
        <ul className="max-h-80 divide-y divide-border overflow-y-auto text-xs">
          {commits.map(({ url, replacedBy, evidence }) => (
            <li key={url} className="space-y-2 py-2">
              <div className="flex items-center gap-2">
                <span
                  aria-hidden
                  className={`size-2 rounded-full ${toneClass[commitTone(evidence)]}`}
                />
                <a
                  href={url}
                  target="_blank"
                  rel="noreferrer"
                  className="font-mono hover:underline"
                >
                  {shortSha(url)}
                </a>
                {replacedBy && (
                  <span className="text-muted-foreground">
                    →{" "}
                    <a
                      href={replacedBy}
                      target="_blank"
                      rel="noreferrer"
                      className="font-mono hover:underline"
                    >
                      {shortSha(replacedBy)}
                    </a>
                  </span>
                )}
                <span className="ms-auto text-muted-foreground">
                  {url.split("/").slice(3, 5).join("/")}
                </span>
              </div>
              <ProductionEvidence data={evidence} />
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
