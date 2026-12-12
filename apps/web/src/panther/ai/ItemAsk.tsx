import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { MessageSquarePlusIcon, Unlink2Icon } from "lucide-react";
import { useState } from "react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Spinner } from "../../components/ui/spinner";
import { cn } from "../../lib/utils";
import { toastManager } from "../../components/ui/toast";
import { titlecatSessionEpoch } from "../titlecat/titlecatSession";
import { ItemPresence } from "../links/ItemPresence";
import type { ItemRef } from "../links/itemRef";
import { unlinkItemsFromSession, useMySessions } from "../links/itemSessionsStore";
import { isPrivateWorkItem, type WorkObject } from "../objects/workObject";
import { usePantherPanelHost } from "../panel/pantherRouter";
import { useAddItemsToThread } from "../panel/useAddItemsToThread";

/**
 * Adds the open item's `WorkObject` chip to the open thread (or a new draft thread, without
 * auto-running), manages session links when beside a thread, and shows active session presence.
 */
export function ItemAsk({
  noun,
  links = [],
  loadObjects,
  disabled = false,
  className,
}: {
  readonly noun: string;
  readonly links?: ReadonlyArray<ItemRef>;
  readonly loadObjects: () => Promise<ReadonlyArray<WorkObject>>;
  readonly disabled?: boolean;
  readonly className?: string;
}) {
  const panelHost = usePantherPanelHost();
  const addToThread = useAddItemsToThread();
  const mySessions = useMySessions();
  const [busy, setBusy] = useState(false);

  const activeSession =
    panelHost !== null ? mySessions.get(scopedThreadKey(panelHost.threadRef)) : undefined;
  const linkedIds = new Set(activeSession?.items.map((item) => item.id) ?? []);
  const isLinkedToThread = links.some((link) => linkedIds.has(link.id));

  const visibleLinks = links.filter((link) => !isPrivateWorkItem(link));
  const attach = async () => {
    if (disabled || busy) return;
    const epoch = titlecatSessionEpoch();
    setBusy(true);
    try {
      const objects = await loadObjects();
      if (epoch === titlecatSessionEpoch()) await addToThread({ objects, links });
    } catch {
      if (epoch === titlecatSessionEpoch()) {
        toastManager.add({
          type: "error",
          title: "Couldn’t add this item",
          description: "Refresh the item and try again.",
        });
      }
    }
    setBusy(false);
  };

  return (
    <div className={cn("flex flex-wrap items-center gap-2", className)}>
      <Button
        size="xs"
        variant="outline"
        disabled={disabled || busy}
        onClick={() => void attach()}
        title={
          visibleLinks.length && !activeSession?.private
            ? "Review in your draft. After you send, teammates can see activity on this item."
            : "Review in your draft before sending to the agent."
        }
      >
        {busy ? <Spinner size="sm" tone="muted" /> : <MessageSquarePlusIcon />}
        Add {noun} to thread
      </Button>
      {panelHost !== null && isLinkedToThread ? (
        <div className="flex items-center gap-1">
          <Badge variant="secondary" size="sm">
            Linked to thread
          </Badge>
          <Button
            size="xs"
            variant="ghost-muted"
            onClick={() =>
              unlinkItemsFromSession(
                panelHost.threadRef,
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
