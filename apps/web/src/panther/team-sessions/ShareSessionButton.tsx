import type { ScopedThreadRef } from "@t3tools/contracts";
import { HandshakeIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { PopoverClose } from "../../components/ui/popover";
import { observeResize } from "../../lib/observeResize";
import { useRightPanelStore } from "../../rightPanelStore";
import { LinkedItemsButton } from "../links/PantherThreadLinkedItems";
import { IconAction } from "../ui/IconAction";
import { ThreadVisibility, type ThreadHeaderLayout } from "./ThreadVisibility";

export function ShareSessionButton({
  threadRef,
  draft,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly draft: boolean;
}) {
  const [layout, setLayout] = useState<ThreadHeaderLayout>("inline");
  const measure = (element: HTMLDivElement | null) => {
    // The title and actions share the space left after the window controls.
    if (!element?.parentElement) return;
    return observeResize(element.parentElement, ([entry]) => {
      if (!entry) return;
      const { width } = entry.contentRect;
      setLayout(width < 232 ? "icons" : width < 440 ? "menu" : "inline");
    });
  };

  const actions = (action: ReactNode, warning?: string) => {
    if (draft) return null;
    const share = (
      <IconAction
        toolbar={layout === "inline"}
        label="Share a checkpoint or hand over work"
        onClick={() =>
          useRightPanelStore.getState().openPanther(threadRef, {
            section: "sessions",
            href: "/sessions?share=1",
          })
        }
      >
        <HandshakeIcon />
      </IconAction>
    );
    return layout !== "inline" ? (
      <LinkedItemsButton threadRef={threadRef} warning={warning}>
        {action}
        <PopoverClose render={share} />
      </LinkedItemsButton>
    ) : (
      <>
        <LinkedItemsButton threadRef={threadRef} />
        {action}
        {share}
      </>
    );
  };
  return (
    <div ref={measure} className="me-3.5 shrink-0 empty:hidden sm:me-0">
      <ThreadVisibility
        threadRef={threadRef}
        draft={draft}
        layout={layout}
        renderActions={actions}
      />
    </div>
  );
}
