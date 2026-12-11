import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { Link2Icon, MessageSquarePlusIcon, Unlink2Icon } from "lucide-react";
import { useState } from "react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Spinner } from "../../components/ui/spinner";
import { cn } from "../../lib/utils";
import { readThreadShell } from "../../state/entities";
import { ItemPresence } from "../links/ItemPresence";
import type { ItemRef } from "../links/itemRef";
import {
  linkItemsToSession,
  unlinkItemsFromSession,
  useMySessions,
} from "../links/itemSessionsStore";
import type { WorkObject } from "../objects/workObject";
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

  const attach = () => {
    if (disabled || busy) return;
    setBusy(true);
    void loadObjects()
      .then((objects) => addToThread({ objects, links }))
      .finally(() => setBusy(false));
  };

  const toggleLink = () => {
    if (panelHost === null || links.length === 0) return;
    if (isLinkedToThread) {
      unlinkItemsFromSession(
        panelHost.threadRef,
        links.map((link) => link.id),
      );
    } else {
      const title = readThreadShell(panelHost.threadRef)?.title || links[0]?.title || "Thread";
      linkItemsToSession(panelHost.threadRef, links, { title, status: "idle" });
    }
  };

  return (
    <div className={cn("flex flex-wrap items-center gap-2", className)}>
      <Button size="xs" variant="outline" disabled={disabled || busy} onClick={attach}>
        {busy ? <Spinner size="sm" tone="muted" /> : <MessageSquarePlusIcon />}
        Add {noun} to thread
      </Button>
      {panelHost !== null && links.length > 0 ? (
        isLinkedToThread ? (
          <div className="flex items-center gap-1">
            <Badge variant="secondary" size="sm">
              Linked to thread
            </Badge>
            <Button size="xs" variant="ghost-muted" onClick={toggleLink}>
              <Unlink2Icon />
              Unlink
            </Button>
          </div>
        ) : (
          <Button size="xs" variant="ghost-muted" onClick={toggleLink}>
            <Link2Icon />
            Link to thread
          </Button>
        )
      ) : null}
      {links.map((link) => (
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
