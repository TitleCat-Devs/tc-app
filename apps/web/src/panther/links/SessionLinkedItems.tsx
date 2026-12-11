import { useNavigate } from "@tanstack/react-router";
import { LockIcon, LockOpenIcon, XIcon } from "lucide-react";

import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { externalItemUrl, itemHref } from "./itemRef";
import { setSessionPrivate, unlinkItemsFromSession, useMySession } from "./itemSessionsStore";
import { ItemKindIcon } from "./ItemPresence";

const CHIP_CLASS =
  "flex min-w-0 items-center gap-1.5 self-stretch rounded-md pr-0.5 pl-1.5 outline-ring hover:bg-accent focus-visible:outline-2 disabled:hover:bg-transparent";

/**
 * The work items the panel's session is linked to, as chips that open each item, with whether
 * teammates see what the session is. Nothing shows for a session linked to nothing.
 */
export function SessionLinkedItems({ sessionKey }: { readonly sessionKey: string }) {
  const navigate = useNavigate();
  const session = useMySession(sessionKey);
  if (session === null || session.items.length === 0) return null;
  const privacyLabel = session.private
    ? "Private: others only see that you're on it"
    : "Shared: teammates see the title and linked items";
  return (
    <div className="flex shrink-0 items-center gap-1 border-b px-2 py-1">
      <ul
        aria-label="Linked items"
        className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none]"
      >
        {session.items.map((item) => {
          const href = itemHref(item);
          const external = externalItemUrl(item);
          const title = item.title || "Untitled";
          const label = (
            <>
              <ItemKindIcon kind={item.kind} className="size-3 text-muted-foreground" />
              <span className="truncate">{title}</span>
            </>
          );
          return (
            <li
              key={item.id}
              className="group/chip flex h-6 max-w-56 shrink-0 items-center rounded-md border bg-background text-xs"
            >
              {external === null ? (
                <button
                  type="button"
                  disabled={href === null}
                  className={CHIP_CLASS}
                  onClick={() => {
                    if (href !== null) void navigate({ href });
                  }}
                >
                  {label}
                </button>
              ) : (
                <a href={external} target="_blank" rel="noopener noreferrer" className={CHIP_CLASS}>
                  {label}
                </a>
              )}
              <button
                type="button"
                aria-label={`Unlink ${title}`}
                className="mr-0.5 flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground opacity-0 outline-ring hover:bg-accent hover:text-foreground focus-visible:opacity-100 focus-visible:outline-2 group-hover/chip:opacity-100 *:size-3"
                onClick={() => unlinkItemsFromSession(sessionKey, [item.id])}
              >
                <XIcon />
              </button>
            </li>
          );
        })}
      </ul>
      <SharedTooltipTrigger
        label={privacyLabel}
        side="bottom"
        render={
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={session.private ? "Private session" : "Shared session"}
            aria-pressed={session.private}
            onClick={() => setSessionPrivate(sessionKey, !session.private)}
          />
        }
      >
        {session.private ? <LockIcon /> : <LockOpenIcon />}
      </SharedTooltipTrigger>
    </div>
  );
}
