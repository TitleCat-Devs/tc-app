import { teamThreadLink } from "@t3tools/shared/forkBrand";
import { CheckIcon, LinkIcon } from "lucide-react";

import { toastManager } from "../../components/ui/toast";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { IconAction } from "../ui/IconAction";

export function CopyTeamLink({
  id,
  toolbar = false,
}: {
  readonly id: string;
  readonly toolbar?: boolean;
}) {
  const url = teamThreadLink(id);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onCopy: () => toastManager.add({ type: "success", title: "Team link copied" }),
    onError: () => toastManager.add({ type: "error", title: "Couldn’t copy the team link" }),
  });
  if (!url) return null;
  const label = isCopied ? "Link copied" : "Copy team link";
  const Icon = isCopied ? CheckIcon : LinkIcon;
  return (
    <IconAction toolbar={toolbar} label={label} onClick={() => copyToClipboard(url)}>
      <Icon />
    </IconAction>
  );
}
