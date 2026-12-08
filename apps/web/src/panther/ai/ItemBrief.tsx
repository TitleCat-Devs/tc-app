import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  ChevronDownIcon,
  MessageSquareTextIcon,
  NotebookTextIcon,
  RotateCwIcon,
} from "lucide-react";
import { type ReactNode, useEffect, useEffectEvent, useState } from "react";

import { Button } from "../../components/ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../../components/ui/collapsible";
import { Skeleton } from "../../components/ui/skeleton";
import { Spinner } from "../../components/ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { cn } from "../../lib/utils";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentScope } from "../../state/session";
import { buildThreadRouteParams } from "../../threadRoutes";
import { type BriefItem, briefKey, holdBrief, regenerateBrief, useBriefEntry } from "./briefStore";
import { adoptBriefSession, type BriefSession } from "./briefThread";

function BriefList({
  title,
  entries,
}: {
  readonly title: string;
  readonly entries: readonly string[];
}) {
  if (entries.length === 0) return null;
  return (
    <div className="flex flex-col gap-1">
      <h4 className="font-medium text-muted-foreground text-xs">{title}</h4>
      <ul className="flex list-disc flex-col gap-0.5 ps-4 text-sm marker:text-muted-foreground">
        {entries.map((entry) => (
          <li key={entry}>{entry}</li>
        ))}
      </ul>
    </div>
  );
}

function BriefSkeleton() {
  return (
    <div aria-busy className="flex flex-col gap-2 py-1">
      <span className="sr-only">Writing a brief…</span>
      <Skeleton className="h-3.5 w-full" />
      <Skeleton className="h-3.5 w-11/12" />
      <Skeleton className="h-3.5 w-2/3" />
    </div>
  );
}

/**
 * A short brief of the open item, written by the user's own agent and saved per item version, so
 * coming back shows the same brief until the item changes; `onUseReply` turns suggested replies into chips that fill a draft.
 * Renders nothing while `item` is null or the connection may not run agents.
 */
export function ItemBrief({
  item,
  label = "Brief",
  collapsible = false,
  onUseReply,
  className,
}: {
  readonly item: BriefItem | null;
  readonly label?: string;
  readonly collapsible?: boolean;
  readonly onUseReply?: ((text: string) => void) | undefined;
  readonly className?: string;
}) {
  const environmentId = usePrimaryEnvironmentId();
  // A brief starts a thread, so a session that may not run agents gets none.
  const canBrief = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const key = item === null ? "" : briefKey(item);
  const entry = useBriefEntry(key);
  const [open, setOpen] = useState(true);
  const navigate = useNavigate();
  const active = item !== null && environmentId !== null && canBrief;

  const hold = useEffectEvent(() =>
    item !== null && environmentId !== null ? holdBrief(item, environmentId) : undefined,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts the open item's brief thread and stops it when the item closes
  useEffect(() => (active && key !== "" ? hold() : undefined), [active, key]);

  if (item === null || environmentId === null || !canBrief) return null;

  const regenerate = () => regenerateBrief(item, environmentId);
  const openSession = async (session: BriefSession) => {
    if (!(await adoptBriefSession(session))) return;
    await navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(session.environmentId, session.threadId)),
    });
  };
  const replies = entry?.status === "ready" && onUseReply ? entry.brief.suggestedReplies : [];

  let body: ReactNode;
  if (entry === undefined || entry.status === "loading") {
    body = <BriefSkeleton />;
  } else if (entry.status === "unavailable") {
    body = (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-muted-foreground text-sm">
        <span>Sign in to a provider to get briefs from your own agent.</span>
        <Button size="xs" variant="outline" render={<Link to="/settings/providers" />}>
          Open providers
        </Button>
      </div>
    );
  } else if (entry.status === "error") {
    body = (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-muted-foreground text-sm">
        <span>Your agent couldn't write a brief for this.</span>
        <Button size="xs" variant="outline" onClick={regenerate}>
          Try again
        </Button>
      </div>
    );
  } else {
    const { brief } = entry;
    body = (
      <div className="flex flex-col gap-3">
        {brief.summary ? <p className="text-pretty text-sm">{brief.summary}</p> : null}
        <BriefList title="Asked of you" entries={brief.asks} />
        <BriefList title="Next steps" entries={brief.nextSteps} />
        {replies.length > 0 ? (
          <div className="flex flex-col gap-1.5">
            <h4 className="font-medium text-muted-foreground text-xs">Start a reply</h4>
            <div className="flex flex-wrap gap-1.5">
              {replies.map((reply) => (
                <Tooltip key={reply.label}>
                  <TooltipTrigger
                    render={
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() => onUseReply?.(reply.text)}
                      />
                    }
                  >
                    {reply.label}
                  </TooltipTrigger>
                  <TooltipPopup className="max-w-sm">{reply.text}</TooltipPopup>
                </Tooltip>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    );
  }

  const session = entry?.status === "ready" ? entry.session : null;
  const header = (
    <div className="flex h-8 items-center gap-2 ps-4 pe-1.5">
      <NotebookTextIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      <h3 className="font-medium text-muted-foreground text-xs">{label}</h3>
      <span className="flex-1" />
      {entry?.status === "ready" && entry.updating ? (
        <Tooltip>
          <TooltipTrigger render={<span className="flex size-6 items-center justify-center" />}>
            <Spinner size="sm" tone="muted" />
          </TooltipTrigger>
          <TooltipPopup>This changed since the brief was written; writing a new one</TooltipPopup>
        </Tooltip>
      ) : entry?.status === "ready" ? (
        <>
          {session ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label="Open the session that wrote this"
                    onClick={() => void openSession(session)}
                  />
                }
              >
                <MessageSquareTextIcon />
              </TooltipTrigger>
              <TooltipPopup>Open the session that wrote this</TooltipPopup>
            </Tooltip>
          ) : null}
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label="Write again"
                  onClick={regenerate}
                />
              }
            >
              <RotateCwIcon />
            </TooltipTrigger>
            <TooltipPopup>Write again</TooltipPopup>
          </Tooltip>
        </>
      ) : null}
      {collapsible ? (
        <CollapsibleTrigger
          render={
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={open ? "Collapse" : "Expand"}
            />
          }
        >
          <ChevronDownIcon className={cn("transition-transform", !open && "-rotate-90")} />
        </CollapsibleTrigger>
      ) : null}
    </div>
  );

  const surface = "rounded-xl border bg-muted/40";
  if (!collapsible) {
    return (
      <section aria-label={label} className={cn(surface, "pb-3", className)}>
        {header}
        <div className="px-4">{body}</div>
      </section>
    );
  }
  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      render={<section aria-label={label} className={cn(surface, className)} />}
    >
      {header}
      <CollapsiblePanel>
        <div className="px-4 pb-3">{body}</div>
      </CollapsiblePanel>
    </Collapsible>
  );
}
