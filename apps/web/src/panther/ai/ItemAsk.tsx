import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { Unlink2Icon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { Spinner } from "../../components/ui/spinner";
import { cn } from "../../lib/utils";
import { toastManager } from "../../components/ui/toast";
import { ADD_TO_THREAD_TOOLTIP } from "@t3tools/shared/panther/addToThread";
import { AddToThreadIcon } from "../AddToThreadIcon";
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
  primary = false,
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
  readonly primary?: boolean;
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

  return (
    <div className={cn("flex flex-wrap items-center gap-2", className)}>
      <SharedTooltipTrigger
        label={ADD_TO_THREAD_TOOLTIP}
        render={
          <Button
            size={primary ? "default" : "xs"}
            variant={primary ? "default" : "outline"}
            disabled={disabled || busy}
            onClick={(event) => void attach(event.shiftKey)}
            aria-description={description}
          />
        }
      >
        {busy ? <Spinner size="sm" tone="muted" /> : <AddToThreadIcon />}
        Add {noun} to thread
      </SharedTooltipTrigger>
      {thread && isLinkedToThread ? (
        <div className="flex items-center gap-1">
          <Badge variant="secondary" size="sm">
            Linked to thread
          </Badge>
          <Button
            size="xs"
            variant="ghost-muted"
            onClick={() =>
              unlinkItemsFromSession(
                thread,
                links.map((link) => link.id),
              )
            }
          >
            <Unlink2Icon />
            Unlink
          </Button>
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
