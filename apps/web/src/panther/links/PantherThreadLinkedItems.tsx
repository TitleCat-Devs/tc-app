import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { Link2Icon } from "lucide-react";
import { useId, useState } from "react";

import { ThreadDetailsSection } from "../../components/chat/ThreadDetailsSection";
import { Button } from "../../components/ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../../components/ui/popover";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { LinkedItemRow } from "./ItemPresence";
import { unlinkItemsFromSession, useMySessions } from "./itemSessionsStore";
import type { ItemRef } from "./itemRef";
import { distinctSessionItems } from "./sessionItems";

type ThreadProps = { readonly threadRef: ScopedThreadRef };

function LinkedItems({
  threadRef,
  items,
  onOpen,
}: ThreadProps & {
  readonly items: readonly ItemRef[];
  readonly onOpen?: () => void;
}) {
  return (
    <ul className="flex max-h-[45vh] flex-col gap-0.5 overflow-y-auto">
      {items.map((item) => (
        <LinkedItemRow
          key={item.id}
          item={item}
          ownerThread={threadRef}
          onOpen={onOpen}
          onUnlink={() => unlinkItemsFromSession(threadRef, [item.id])}
        />
      ))}
    </ul>
  );
}

export function LinkedItemsButton({ threadRef }: ThreadProps) {
  const [open, setOpen] = useState(false);
  const items = distinctSessionItems(useMySessions().get(scopedThreadKey(threadRef))?.items ?? []);
  if (!items.length) return null;
  const label = items.length === 1 ? "1 linked item" : items.length + " linked items";
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <SharedTooltipTrigger
        label={label}
        render={
          <PopoverTrigger
            render={
              <Button
                size="xs"
                variant="ghost-muted"
                className="[-webkit-app-region:no-drag]"
                aria-label={label}
              />
            }
          >
            <Link2Icon /> {items.length}
          </PopoverTrigger>
        }
      />
      <PopoverPopup align="end" width="md">
        <PopoverTitle>Linked items</PopoverTitle>
        <p className="mt-1 mb-3 text-muted-foreground text-xs leading-relaxed">
          Teammates who can access an item can find this thread there. Unlinking keeps the
          conversation intact.
        </p>
        <LinkedItems threadRef={threadRef} items={items} onOpen={() => setOpen(false)} />
      </PopoverPopup>
    </Popover>
  );
}

/**
 * Lists Panther items linked to `threadRef` inside T3's Thread Details card with one-click unlinking.
 */
export function PantherThreadLinkedItems({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const headingId = useId();
  const mySessions = useMySessions();
  const session = mySessions.get(scopedThreadKey(threadRef));
  const items = distinctSessionItems(session?.items ?? []);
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
        <LinkedItems threadRef={threadRef} items={items} />
      </ThreadDetailsSection>
    </div>
  );
}
