import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import { CloudOffIcon } from "lucide-react";

import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { Switch } from "../../components/ui/switch";
import { useEnvironmentScope } from "../../state/session";
import { usePublication } from "../capture/publicThreads";
import { retryPrivateWithdrawal, useVisibilityIntent } from "../capture/threadVisibility";
import { usePrivateDraft } from "../panel/pantherComposerContextStore";
import { useTitlecatSignedIn } from "../useTitlecatQuery";
import { CopyTeamLink } from "./CopyTeamLink";
import { useSessionEpoch } from "./useSessionQuery";
import { setThreadVisibility } from "./visibilityCommands";

export function ThreadVisibility({
  threadRef,
  draft = false,
  header = false,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly draft?: boolean;
  readonly header?: boolean;
}) {
  const signedIn = useTitlecatSignedIn();
  const canOperate = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const epoch = useSessionEpoch();
  if (!signedIn || !canOperate) return null;
  return (
    <VisibilityControl
      key={JSON.stringify([epoch, scopedThreadKey(threadRef)])}
      threadRef={threadRef}
      draft={draft}
      header={header}
    />
  );
}

function VisibilityControl({
  threadRef,
  draft,
  header,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly draft: boolean;
  readonly header: boolean;
}) {
  const intent = useVisibilityIntent(threadRef);
  const publication = usePublication(threadRef);
  const privateDraft = usePrivateDraft(draft ? threadRef : null);
  const hidden = draft ? privateDraft : intent === "private" || intent === "retry-private";
  const sharing = intent === "sharing" || intent === "retry-public";
  const isPublic = sharing || (!hidden && (draft || !!publication));
  const label = isPublic ? "Public" : hidden ? "Private" : "Only here";
  const failed =
    !draft &&
    (intent === "retry-private" ||
      intent === "retry-public" ||
      (!intent && publication?.status === "retry"));
  const retryLabel = hidden
    ? "TitleCat couldn’t confirm privacy. Earlier messages may still be visible. Retry now."
    : "The latest messages haven’t synced to TitleCat. Retry now.";

  return (
    <span className="inline-flex shrink-0 items-center gap-1 [-webkit-app-region:no-drag]">
      {failed ? (
        <SharedTooltipTrigger
          label={retryLabel}
          render={
            <Button
              size="icon-sm"
              variant="ghost-muted"
              aria-label={retryLabel}
              onClick={() =>
                hidden
                  ? retryPrivateWithdrawal(threadRef)
                  : void setThreadVisibility(threadRef, false, "public")
              }
            >
              <CloudOffIcon />
            </Button>
          }
        />
      ) : !draft && !hidden && !sharing && publication?.id ? (
        <CopyTeamLink compact id={publication.id} />
      ) : null}
      <SharedTooltipTrigger
        label={
          isPublic
            ? "Make private (/private)"
            : "Share this thread and its history with your TitleCat team (/public)"
        }
        render={
          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground">
            <Switch
              size="sm"
              checked={isPublic}
              aria-label={"Thread visibility, " + label}
              onCheckedChange={(checked) =>
                void setThreadVisibility(threadRef, draft, checked ? "public" : "private")
              }
            />
            <span className={header ? "min-w-[3.5em]" : undefined}>{label}</span>
          </label>
        }
      />
    </span>
  );
}
