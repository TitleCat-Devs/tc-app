import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import { CloudOffIcon, LaptopIcon, LockIcon, UsersRoundIcon } from "lucide-react";
import type { ReactNode } from "react";

import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { Switch } from "../../components/ui/switch";
import { useEnvironmentScope } from "../../state/session";
import { usePublication } from "../capture/publicThreads";
import { retryPrivateWithdrawal, useVisibilityIntent } from "../capture/threadVisibility";
import { usePrivateDraft } from "../panel/pantherComposerContextStore";
import { IconAction } from "../ui/IconAction";
import { useTitlecatSignedIn } from "../useTitlecatQuery";
import { CopyTeamLink } from "./CopyTeamLink";
import { useSessionEpoch } from "./useSessionQuery";
import { setThreadVisibility } from "./visibilityCommands";

export type ThreadHeaderLayout = "inline" | "menu" | "icons";

interface VisibilityProps {
  readonly threadRef: ScopedThreadRef;
  readonly draft?: boolean;
  readonly layout?: ThreadHeaderLayout;
  readonly renderActions?: (action: ReactNode, warning?: string) => ReactNode;
}

export function ThreadVisibility(props: VisibilityProps) {
  const { threadRef } = props;
  const signedIn = useTitlecatSignedIn();
  const canOperate = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const epoch = useSessionEpoch();
  if (!signedIn || !canOperate) return null;
  return <VisibilityControl key={JSON.stringify([epoch, scopedThreadKey(threadRef)])} {...props} />;
}

function VisibilityControl({ threadRef, draft = false, layout, renderActions }: VisibilityProps) {
  const intent = useVisibilityIntent(threadRef);
  const publication = usePublication(threadRef);
  const privateDraft = usePrivateDraft(draft ? threadRef : null);
  const hidden = draft ? privateDraft : intent === "private" || intent === "retry-private";
  const sharing = intent === "sharing" || intent === "retry-public";
  const isPublic = sharing || (!hidden && (draft || !!publication));
  const label = isPublic ? "Public" : hidden ? "Private" : "Only here";
  const StatusIcon = isPublic ? UsersRoundIcon : hidden ? LockIcon : LaptopIcon;
  const failed =
    !draft &&
    (intent === "retry-private" ||
      intent === "retry-public" ||
      (!intent && publication?.status === "retry"));
  const warning = hidden
    ? "TitleCat couldn’t confirm privacy. Earlier messages may still be visible."
    : "The latest messages haven’t synced to TitleCat.";
  const toolbar = layout === "inline";
  const action = failed ? (
    <IconAction
      toolbar={toolbar}
      label={warning + " Retry now."}
      onClick={() =>
        hidden
          ? retryPrivateWithdrawal(threadRef)
          : void setThreadVisibility(threadRef, false, "public")
      }
    >
      <CloudOffIcon />
    </IconAction>
  ) : !draft && !hidden && !sharing && publication?.id ? (
    <CopyTeamLink id={publication.id} toolbar={toolbar} />
  ) : null;
  const toggleLabel = "Thread visibility, " + label;
  const hint = isPublic
    ? "Make private (/private)"
    : "Share this thread and its history with your TitleCat team (/public)";
  const toggle = (checked: boolean) =>
    void setThreadVisibility(threadRef, draft, checked ? "public" : "private");

  return (
    <span className="inline-flex shrink-0 items-center gap-1 [-webkit-app-region:no-drag]">
      {renderActions ? renderActions(action, failed ? warning : undefined) : action}
      {layout === "icons" ? (
        <IconAction
          toolbar
          label={toggleLabel}
          tooltip={label + " · " + hint}
          role="switch"
          aria-checked={isPublic}
          onClick={() => toggle(!isPublic)}
        >
          <StatusIcon />
        </IconAction>
      ) : (
        <SharedTooltipTrigger
          label={hint}
          render={
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground">
              <Switch
                size="sm"
                checked={isPublic}
                aria-label={toggleLabel}
                onCheckedChange={toggle}
              />
              <span className="min-w-14">{label}</span>
            </label>
          }
        />
      )}
    </span>
  );
}
