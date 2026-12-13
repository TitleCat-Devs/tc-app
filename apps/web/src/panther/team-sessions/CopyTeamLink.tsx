import { teamThreadLink } from "@t3tools/shared/forkBrand";
import { CheckIcon, LinkIcon } from "lucide-react";

import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { toastManager } from "../../components/ui/toast";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";

export function CopyTeamLink({
  id,
  compact = false,
}: {
  readonly id: string;
  readonly compact?: boolean;
}) {
  const url = teamThreadLink(id);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onCopy: () => {
      if (compact) toastManager.add({ type: "success", title: "Team link copied" });
    },
    onError: () => toastManager.add({ type: "error", title: "Couldn’t copy the team link" }),
  });
  if (!url) return null;
  const copy = () => copyToClipboard(url);
  const label = isCopied ? "Link copied" : "Copy team link";
  const Icon = isCopied ? CheckIcon : LinkIcon;
  return compact ? (
    <SharedTooltipTrigger
      label={label}
      render={
        <Button size="icon-sm" variant="ghost-muted" aria-label={label} onClick={copy}>
          <Icon />
        </Button>
      }
    />
  ) : (
    <Button size="sm" variant="outline" onClick={copy}>
      <Icon /> {label}
    </Button>
  );
}
