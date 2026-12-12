import type { ScopedThreadRef } from "@t3tools/contracts";
import { HandshakeIcon } from "lucide-react";
import { LinkedItemsButton } from "../links/PantherThreadLinkedItems";

import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { useRightPanelStore } from "../../rightPanelStore";

import { ThreadVisibility } from "./ThreadVisibility";

export function ShareSessionButton({
  threadRef,
  draft,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly draft: boolean;
}) {
  const label = "Share a checkpoint or hand over work";
  return (
    <>
      {!draft && (
        <LinkedItemsButton
          key={JSON.stringify([threadRef.environmentId, threadRef.threadId])}
          threadRef={threadRef}
        />
      )}
      <ThreadVisibility threadRef={threadRef} header draft={draft} />
      {!draft ? (
        <SharedTooltipTrigger
          label={label}
          render={
            <Button
              aria-label={label}
              className="[-webkit-app-region:no-drag]"
              variant="ghost-muted"
              size="icon-sm"
              onClick={() =>
                useRightPanelStore.getState().openPanther(threadRef, {
                  section: "sessions",
                  href: "/sessions?share=1",
                })
              }
            >
              <HandshakeIcon />
            </Button>
          }
        />
      ) : null}
    </>
  );
}
