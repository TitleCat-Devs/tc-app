import { executeConnectedEnvironmentHttpRequest } from "@t3tools/client-runtime/state/environmentHttpAuth";
import {
  createEnvironmentCommand,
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
import { useIntentTarget } from "../../hooks/useIntentTarget";
import { useQuietThreadShell } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { IconAction } from "../ui/IconAction";
import { ProductionCommitCard } from "./ProductionCommitCard";
import { productionQuery } from "./productionQuery";
import { groupProductionCommits, productionDot, productionSummary } from "./productionStatus";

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
  const result = useEnvironmentQuery(allowed ? productionQuery(query) : null);
  const commits = result.data?.commits ?? [];
  const { tone, text } = productionSummary(commits);
  const refreshInterval =
    !popoverOpen || tone === "live" ? 60_000 : tone === "pending" ? 15_000 : 30_000;
  const [intended, intend] = useIntentTarget<string>(
    (url) => popoverOpen && commits.some((commit) => commit.url === url),
  );
  const refresh = useEffectEvent(result.refresh);
  const refreshIfIdle = useEffectEvent(() => {
    if (document.visibilityState === "visible" && !result.isPending) result.refresh();
  });
  const sessionGeneration = useAtomValue(
    environmentSessionGenerationAtom(connectionAtomRuntime, threadRef.environmentId),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- production may roll out independently of thread updates
  useEffect(() => {
    if (!allowed) return;
    const interval = window.setInterval(refreshIfIdle, refreshInterval);
    document.addEventListener("visibilitychange", refreshIfIdle);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", refreshIfIdle);
    };
  }, [allowed, refreshInterval]);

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

  if (!allowed || (!gitRepository && commits.length === 0)) return null;
  const status =
    result.error && !result.data
      ? "Production status is unavailable"
      : result.isPending && !result.data
        ? "Checking production…"
        : text;

  return (
    <Popover
      controller={controller}
      onOpenChange={(open) => {
        setPopoverOpen(open);
        if (open && !result.isPending && Date.now() - result.dataUpdatedAt >= 15_000)
          result.refresh();
        if (!open) intend(null);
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
            onClick={result.refresh}
            disabled={result.isPending}
          >
            <RefreshCwIcon aria-hidden />
          </IconAction>
        </div>
        <PopoverDescription className="text-xs text-muted-foreground">{status}</PopoverDescription>
        <ul className="@container/production mt-1.5 divide-y divide-border border-y text-xs">
          {groupProductionCommits(commits).map(({ commit, history }) => (
            <ProductionCommitCard
              key={commit.url}
              threadRef={threadRef}
              commit={commit}
              history={history}
              intended={intended === commit.url}
              intend={intend}
            />
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
