import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useId } from "react";

import { ThreadDetailsSection } from "../../components/chat/ThreadDetailsSection";
import { Button } from "../../components/ui/button";
import { LinkedItemRow } from "./ItemPresence";
import { unlinkItemsFromSession, useMySessions } from "./itemSessionsStore";

/**
 * Lists Panther items linked to `threadRef` inside T3's Thread Details card with one-click unlinking.
 */
export function PantherThreadLinkedItems({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const headingId = useId();
  const mySessions = useMySessions();
  const session = mySessions.get(scopedThreadKey(threadRef));
  const items = session?.items ?? [];
  if (items.length === 0) return null;

  return (
    <div data-thread-details-block="">
      <ThreadDetailsSection
        headingId={headingId}
        title="Linked items"
        actions={
          items.length > 1 ? (
            <Button
              size="xs"
              variant="ghost-muted"
              onClick={() =>
                unlinkItemsFromSession(
                  threadRef,
                  items.map((item) => item.id),
                )
              }
            >
              Unlink all
            </Button>
          ) : undefined
        }
      >
        <ul className="flex flex-col gap-0.5">
          {items.map((item) => (
            <LinkedItemRow
              key={item.id}
              item={item}
              mine
              onUnlink={() => unlinkItemsFromSession(threadRef, [item.id])}
            />
          ))}
        </ul>
      </ThreadDetailsSection>
    </div>
  );
}
