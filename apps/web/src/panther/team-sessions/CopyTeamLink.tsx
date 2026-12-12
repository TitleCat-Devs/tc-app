import { teamThreadLink } from "@t3tools/shared/forkBrand";
import { CheckIcon, LinkIcon } from "lucide-react";

import { Button } from "../../components/ui/button";
import { MenuItem } from "../../components/ui/menu";
import { toastManager } from "../../components/ui/toast";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";

export function CopyTeamLink({
  id,
  menu = false,
}: {
  readonly id: string;
  readonly menu?: boolean;
}) {
  const url = teamThreadLink(id);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onCopy: () => {
      if (menu) toastManager.add({ type: "success", title: "Team link copied" });
    },
    onError: () => toastManager.add({ type: "error", title: "Couldn’t copy the team link" }),
  });
  if (!url) return null;
  const copy = () => copyToClipboard(url);
  const label = isCopied ? (
    <>
      <CheckIcon /> Link copied
    </>
  ) : (
    <>
      <LinkIcon /> Copy team link
    </>
  );
  return menu ? (
    <MenuItem onClick={copy}>{label}</MenuItem>
  ) : (
    <Button size="sm" variant="outline" onClick={copy}>
      {label}
    </Button>
  );
}
