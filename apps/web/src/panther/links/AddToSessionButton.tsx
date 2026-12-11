import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { LinkIcon, UnlinkIcon } from "lucide-react";

import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { cn } from "../../lib/utils";
import { useQuietThreadShell } from "../../state/entities";
import { sessionActivity } from "../home/homeLogic";
import { useSessionPanel } from "../sessions/sessionPanelStore";
import type { ItemRef } from "./itemRef";
import { ItemPresence } from "./ItemPresence";
import {
  linkItemsToSession,
  unlinkItemsFromSession,
  useMySession,
  usePresenceAvailable,
} from "./itemSessionsStore";

/**
 * Linking the item to the session shown in the panel, or unlinking it when it already is; null
 * while the panel has no session open.
 */
export function useSessionLinkToggle(items: ReadonlyArray<ItemRef>, noun: string) {
  const activeRef = useSessionPanel(
    (state) =>
      (state.open && state.tabs.find((tab) => scopedThreadKey(tab) === state.active)) || null,
  );
  const key = activeRef === null ? null : scopedThreadKey(activeRef);
  const shell = useQuietThreadShell(activeRef);
  const linked = useMySession(key);
  const available = usePresenceAvailable();
  if (activeRef === null || key === null || items.length === 0 || !available) return null;

  const title = shell?.title || linked?.title || "this session";
  const isLinked =
    linked !== null && items.every((item) => linked.items.some((ref) => ref.id === item.id));
  return {
    isLinked,
    label: isLinked ? `Unlink this ${noun} from “${title}”` : `Link this ${noun} to “${title}”`,
    toggle: () => {
      if (isLinked) {
        unlinkItemsFromSession(
          key,
          items.map((item) => item.id),
        );
        return;
      }
      linkItemsToSession(activeRef, items, {
        title: shell?.title ?? "",
        status: (shell ? sessionActivity(shell)?.state : undefined) ?? "idle",
      });
    },
  };
}

export function AddToSessionButton({
  items,
  noun,
  named = false,
  iconOnly = false,
}: {
  readonly items: ReadonlyArray<ItemRef>;
  /** "email", "conversation"… for the tooltip. */
  readonly noun: string;
  /** Names the item in the button, for a second item beside the page's own. */
  readonly named?: boolean;
  readonly iconOnly?: boolean;
}) {
  const link = useSessionLinkToggle(items, noun);
  if (link === null) return null;
  return (
    <SharedTooltipTrigger
      label={link.label}
      side="bottom"
      render={
        <Button
          size={iconOnly ? "icon-xs" : "xs"}
          variant="ghost"
          aria-label={link.label}
          aria-pressed={link.isLinked}
          onClick={link.toggle}
        />
      }
    >
      {link.isLinked ? <UnlinkIcon /> : <LinkIcon />}
      {iconOnly
        ? null
        : link.isLinked
          ? `Unlink ${named ? `${noun} ` : ""}from session`
          : `Add ${named ? `${noun} ` : ""}to session`}
    </SharedTooltipTrigger>
  );
}

/** Who is on the item, with the panel session's link toggle on the right; nothing when neither shows. */
export function ItemSessionsRow({
  items,
  noun,
  named = false,
  className,
}: {
  readonly items: ReadonlyArray<ItemRef>;
  readonly noun: string;
  readonly named?: boolean;
  readonly className?: string;
}) {
  if (items.length === 0) return null;
  return (
    <div className={cn("flex items-center justify-end gap-2 empty:hidden", className)}>
      <ItemPresence itemId={items[0]?.id ?? null} className="mr-auto" />
      <AddToSessionButton items={items} noun={noun} named={named} />
    </div>
  );
}
