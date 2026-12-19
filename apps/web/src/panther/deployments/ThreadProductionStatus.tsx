import { executeConnectedEnvironmentHttpRequest } from "@t3tools/client-runtime/state/environmentHttpAuth";
import {
  createEnvironmentCommand,
  createEnvironmentQueryAtomFamily,
  environmentSessionGenerationAtom,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationReadScope,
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
import { ProductionCommitCard } from "./ProductionCommitCard";
import { groupProductionCommits, productionDot, productionSummary } from "./productionStatus";

const production = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "panther:production",
  execute: ({
    threadId,
    includeWorkflows,
  }: {
    readonly threadId: ThreadId;
    readonly linkedRevision?: string | undefined;
    readonly includeWorkflows?: boolean;
  }) =>
    executeConnectedEnvironmentHttpRequest({
      group: "pantherProduction",
      method: "POST",
      timeoutMs: 65_000,
      url: (urls) => urls.read(),
      request: ({ client, headers }) =>
        client.read({
          headers,
          payload: includeWorkflows ? { threadId, includeWorkflows } : { threadId },
        }),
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
  const query = {
    environmentId: threadRef.environmentId,
    input: {
      threadId: threadRef.threadId,
      linkedRevision: [
        thread?.linkedPullRequest?.url,
        ...(thread?.pullRequests?.map(({ url }) => url) ?? []),
      ].join("|"),
    },
  };
  const result = useEnvironmentQuery(allowed ? production(query) : null);
  const expandedResult = useEnvironmentQuery(
    allowed && popoverOpen
      ? production({ ...query, input: { ...query.input, includeWorkflows: true } })
      : null,
  );
  function refreshProduction() {
    if (popoverOpen) expandedResult.refresh();
    else result.refresh();
  }
  const refresh = useEffectEvent(refreshProduction);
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

  const visibleResult = expandedResult.data ? expandedResult : result;
  const commits = visibleResult.data?.commits ?? [];
  if (!allowed || (!gitRepository && commits.length === 0)) return null;
  const { tone, text } = productionSummary(commits);
  const status = visibleResult.error
    ? "Production status is unavailable"
    : result.isPending && !result.data
      ? "Checking production…"
      : text;

  return (
    <Popover
      controller={controller}
      onOpenChange={(open) => {
        setPopoverOpen(open);
        if (!open) result.refresh();
      }}
      container={container ?? null}
    >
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
          <span aria-hidden className={`size-2 rounded-full ${productionDot[tone]}`} />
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
        className="dropdown-glass max-h-(--available-height) w-[41rem] max-w-(--available-width) overflow-y-auto rounded-lg px-3 py-2 text-popover-foreground shadow-lg outline-none [-webkit-app-region:no-drag]"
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
            onClick={refreshProduction}
            disabled={visibleResult.isPending}
          >
            <RefreshCwIcon aria-hidden />
          </IconAction>
        </div>
        <PopoverDescription className="text-xs text-muted-foreground">{status}</PopoverDescription>
        <ul className="@container/production mt-1.5 divide-y divide-border border-y text-xs">
          {groupProductionCommits(commits).map(({ commit, history }) => (
            <ProductionCommitCard
              key={commit.url}
              commit={commit}
              history={history}
              loadingWorkflows={expandedResult.isPending && !commit.evidence.workflows}
            />
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
