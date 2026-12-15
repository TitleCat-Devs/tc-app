import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { Unlink2Icon } from "lucide-react";
import { useEffect, useRef, useState, type MouseEvent } from "react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { Spinner } from "../../components/ui/spinner";
import { cn } from "../../lib/utils";
import { toastManager } from "../../components/ui/toast";
import { ADD_TO_THREAD_TOOLTIP } from "@t3tools/shared/panther/addToThread";
import { AddToThreadIcon } from "../AddToThreadIcon";
import { IconAction } from "../ui/IconAction";
import { titlecatSessionEpoch } from "../titlecat/titlecatSession";
import { ItemPresence } from "../links/ItemPresence";
import { activityItem, type ItemRef } from "../links/itemRef";
import { unlinkItemsFromSession, useMySessions } from "../links/itemSessionsStore";
import type { WorkObject } from "../objects/workObject";
import { usePantherPanelHost } from "../panel/pantherRouter";
import { type AttachmentTarget, useAddItemsToThread } from "../panel/useAddItemsToThread";

/**
 * Adds the open item's `WorkObject` chip to the open thread (or a new draft thread, without
 * auto-running), manages session links when beside a thread, and shows active session presence.
 */
export function ItemAsk({
  noun,
  links = [],
  loadObjects,
  disabled = false,
  presentation = "action",
  composer,
  onAdded,
  className,
}: {
  readonly noun: string;
  readonly composer?: AttachmentTarget | undefined;
  readonly onAdded?: (() => void) | undefined;
  readonly links?: ReadonlyArray<ItemRef>;
  readonly loadObjects: (signal: AbortSignal) => Promise<ReadonlyArray<WorkObject>>;
  readonly disabled?: boolean;
  readonly presentation?: "action" | "choice" | "primary";
  readonly className?: string;
}) {
  const panelHost = usePantherPanelHost();
  const addToThread = useAddItemsToThread();
  const mySessions = useMySessions();
  const [busy, setBusy] = useState(false);
  const request = useRef<{ controller: AbortController; destination: string } | null>(null);
  const thread = composer?.threadRef ?? panelHost?.threadRef;
  const threadKey = thread ? scopedThreadKey(thread) : null;
  const destination = JSON.stringify([threadKey, panelHost?.active, panelHost?.href]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Cancel a pending source read when its page or destination changes.
  useEffect(() => {
    return () => {
      if (request.current?.destination === destination) request.current.controller.abort();
    };
  }, [destination]);

  const activeSession = threadKey !== null ? mySessions.get(threadKey) : undefined;
  const linkedIds = new Set(activeSession?.items.map((item) => item.id) ?? []);
  const isLinkedToThread = links.some((link) => linkedIds.has(link.id));

  const visibleLinks = links.filter(activityItem);
  const description =
    visibleLinks.length && !activeSession?.private
      ? "Review in your draft. After you send, teammates with access can see your activity here."
      : "Review in your draft before sending to the agent.";
  const attach = async (newThread: boolean) => {
    if (disabled || request.current || panelHost?.active === false) return;
    const epoch = titlecatSessionEpoch();
    const controller = new AbortController();
    request.current = { controller, destination };
    setBusy(true);
    try {
      const objects = await loadObjects(controller.signal);
      if (!controller.signal.aborted && epoch === titlecatSessionEpoch()) {
        const added = await addToThread({
          objects,
          links,
          newThread,
          ...(composer ? { composer } : {}),
        });
        if (added !== null && !controller.signal.aborted) onAdded?.();
      }
    } catch {
      if (!controller.signal.aborted && epoch === titlecatSessionEpoch()) {
        toastManager.add({
          type: "error",
          title: "Couldn’t add this item",
          description: "Refresh the item and try again.",
        });
      }
    }
    request.current = null;
    setBusy(false);
  };

  const label = `Add ${noun} to thread`;
  const props = {
    disabled: disabled || busy,
    "aria-busy": busy,
    "aria-description": description,
    onClick: (event: MouseEvent) => void attach(event.shiftKey),
  };
  const icon = busy ? <Spinner /> : <AddToThreadIcon />;
  return (
    <div className={cn("flex min-w-0 max-w-full flex-wrap items-center gap-2", className)}>
      {presentation === "action" ? (
        <IconAction {...props} label={label} tooltip={ADD_TO_THREAD_TOOLTIP}>
          {icon}
        </IconAction>
      ) : (
        <SharedTooltipTrigger
          label={ADD_TO_THREAD_TOOLTIP}
          render={
            <Button
              {...props}
              size="multiline"
              variant={presentation === "primary" ? "default" : "ghost-muted"}
              className="max-w-full"
            />
          }
        >
          {icon}
          {label}
        </SharedTooltipTrigger>
      )}
      {thread && isLinkedToThread ? (
        <div className="flex flex-wrap items-center gap-1">
          <Badge variant="secondary" size="sm">
            Linked to thread
          </Badge>
          <IconAction
            label="Unlink"
            tooltip="Unlink from thread"
            onClick={() =>
              unlinkItemsFromSession(
                thread,
                links.map((link) => link.id),
              )
            }
          >
            <Unlink2Icon />
          </IconAction>
        </div>
      ) : null}
      {visibleLinks.map((link) => (
        <ItemPresence
          key={link.id}
          itemId={link.id}
          compact={panelHost !== null}
          className="ms-auto"
        />
      ))}
    </div>
  );
}
