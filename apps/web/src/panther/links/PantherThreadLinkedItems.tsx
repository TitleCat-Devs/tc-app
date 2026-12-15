import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { CloudOffIcon, EllipsisIcon, Link2Icon } from "lucide-react";
import { type ReactNode, useId, useState } from "react";

import { ThreadDetailsSection } from "../../components/chat/ThreadDetailsSection";
import { Button } from "../../components/ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../../components/ui/popover";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { IconAction } from "../ui/IconAction";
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
    <ul className="flex max-h-[45dvh] flex-col gap-0.5 overflow-y-auto overscroll-contain">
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

export function LinkedItemsButton({
  threadRef,
  children,
  warning,
}: ThreadProps & { readonly children?: ReactNode; readonly warning?: string | undefined }) {
  const [open, setOpen] = useState(false);
  const items = distinctSessionItems(useMySessions().get(scopedThreadKey(threadRef))?.items ?? []);
  if (!items.length && !children) return null;
  const label = items.length === 1 ? "1 linked item" : items.length + " linked items";
  return (
    <Popover open={open} onOpenChange={setOpen}>
      {children ? (
        <PopoverTrigger
          render={
            <IconAction
              toolbar
              label="Thread links and sharing"
              aria-description={warning}
              tooltip={warning}
            />
          }
        >
          {warning ? <CloudOffIcon /> : <EllipsisIcon />}
        </PopoverTrigger>
      ) : (
        <SharedTooltipTrigger
          label={label}
          render={
            <PopoverTrigger
              render={
                <Button
                  size="sm"
                  variant="ghost-muted"
                  className="[-webkit-app-region:no-drag]"
                  aria-label={label}
                />
              }
            >
              <Link2Icon /> <span className="tabular-nums">{items.length}</span>
            </PopoverTrigger>
          }
        />
      )}
      <PopoverPopup align="end" width="md" touchBackdrop>
        <div className="flex items-center gap-1 pointer-coarse:gap-3">
          <PopoverTitle className="me-auto">
            {children ? "Thread links and sharing" : "Linked items"}
          </PopoverTitle>
          {children}
        </div>
        {warning && (
          <p role="status" className="mt-1 text-warning-foreground text-xs leading-relaxed">
            {warning}
          </p>
        )}
        {items.length > 0 && (
          <>
            <p className="mt-1 mb-3 text-muted-foreground text-xs leading-relaxed">
              Teammates with access can find this thread from each item. Unlinking keeps the
              conversation intact.
            </p>
            <LinkedItems threadRef={threadRef} items={items} onOpen={() => setOpen(false)} />
          </>
        )}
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
