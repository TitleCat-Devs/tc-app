import type { ScopedThreadRef } from "@t3tools/contracts";
import { PuzzleIcon } from "lucide-react";
import { IconAction } from "../ui/IconAction";
import { visitWorkSite } from "../panel/openWorkspaceTab";
import { supportsWorkBrowser } from "../panel/pantherSurface";
import { useActiveThreadRef } from "../panel/useActiveThreadRef";
import { isWorkspaceOwner } from "../panel/workspaceBrowser";
import { workSite } from "./workSite";

export function OpenWorkSite({ url, threadRef }: { url: string; threadRef: ScopedThreadRef }) {
  const thread = useActiveThreadRef();
  const site = workSite(url);
  if (!site || !supportsWorkBrowser()) return null;
  const ref = isWorkspaceOwner(threadRef) && thread ? thread : threadRef;
  const label = "Open " + new URL(site).host + " in Persistent browser with 1Password";
  return (
    <IconAction toolbar label={label} onClick={() => visitWorkSite(ref, site)}>
      <PuzzleIcon />
    </IconAction>
  );
}
