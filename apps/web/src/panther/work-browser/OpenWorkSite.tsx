import type { ScopedThreadRef } from "@t3tools/contracts";
import { PuzzleIcon } from "lucide-react";
import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { useRightPanelStore } from "../../rightPanelStore";
import { defaultPantherSurfaceTarget, supportsWorkBrowser } from "../panel/pantherSurface";
import { useActiveThreadRef } from "../panel/useActiveThreadRef";
import { isWorkspaceOwner } from "../panel/workspaceBrowser";
import { titlecatSessionId } from "../titlecat/titlecatAdmin";
import { requestWorkSite, workSite } from "./workSite";

export function OpenWorkSite({ url, threadRef }: { url: string; threadRef: ScopedThreadRef }) {
  const thread = useActiveThreadRef();
  const site = workSite(url);
  if (!site || !supportsWorkBrowser()) return null;
  const ref = isWorkspaceOwner(threadRef) && thread ? thread : threadRef;
  const label = "Open " + new URL(site).host + " in Persistent browser with 1Password";
  return (
    <SharedTooltipTrigger
      label={label}
      render={
        <Button
          type="button"
          size="icon-sm"
          variant="ghost-muted"
          aria-label={label}
          onClick={() => {
            requestWorkSite(ref.environmentId, titlecatSessionId(), {
              type: "visit",
              url: site,
              newTab: true,
            });
            useRightPanelStore
              .getState()
              .openPanther(ref, defaultPantherSurfaceTarget("persistent-browser"), {
                preserveExistingHref: true,
              });
          }}
        />
      }
    >
      <PuzzleIcon />
    </SharedTooltipTrigger>
  );
}
