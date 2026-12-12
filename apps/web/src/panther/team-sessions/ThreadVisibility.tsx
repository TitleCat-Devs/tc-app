import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import { ChevronDownIcon, CloudOffIcon, LockIcon, MonitorIcon, UsersRoundIcon } from "lucide-react";

import { Button } from "../../components/ui/button";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
  MenuTrigger,
} from "../../components/ui/menu";
import { useEnvironmentScope } from "../../state/session";
import { usePublication } from "../capture/publicThreads";
import {
  isPrivateWithdrawalPending,
  retryPrivateMarkers,
  useMySessions,
} from "../links/itemSessionsStore";
import { usePrivateDraft } from "../panel/pantherComposerContextStore";
import { useTitlecatSignedIn } from "../useTitlecatQuery";
import { CopyTeamLink } from "./CopyTeamLink";
import { useSessionEpoch } from "./useSessionQuery";
import {
  setThreadVisibility,
  useSharingThread,
  type ThreadVisibilityCommand,
} from "./visibilityCommands";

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
  const mine = useMySessions();
  const publication = usePublication(threadRef);
  const privateDraft = usePrivateDraft(draft ? threadRef : null);
  const hidden = draft ? privateDraft : mine.get(scopedThreadKey(threadRef))?.private === true;
  const sharing = useSharingThread(threadRef);
  const pending = !sharing && !draft && isPrivateWithdrawalPending(threadRef);
  const onlyHere = !hidden && !draft && !publication;
  const failed = !hidden && publication?.status === "retry";
  const { Icon, label } = sharing
    ? { Icon: UsersRoundIcon, label: "Sharing…" }
    : hidden
      ? { Icon: LockIcon, label: pending ? "Hiding…" : "Private" }
      : onlyHere
        ? { Icon: MonitorIcon, label: "Only here" }
        : failed
          ? { Icon: CloudOffIcon, label: "Sync failed" }
          : {
              Icon: UsersRoundIcon,
              label: publication?.status === "pending" ? "Syncing…" : "Public",
            };

  function change(visibility: ThreadVisibilityCommand) {
    void setThreadVisibility(threadRef, draft, visibility);
  }

  return (
    <Menu>
      <MenuTrigger
        aria-label={"Thread visibility, " + label}
        render={<Button size="xs" variant="ghost-muted" className="[-webkit-app-region:no-drag]" />}
      >
        <Icon /> {label} <ChevronDownIcon />
      </MenuTrigger>
      <MenuPopup align="end" className="max-w-72">
        <MenuRadioGroup
          value={sharing ? "public" : hidden ? "private" : onlyHere ? null : "public"}
          onValueChange={change}
        >
          <MenuRadioItem value="public" disabled={sharing} closeOnClick>
            <span className="flex items-center gap-2">
              <UsersRoundIcon /> Public{" "}
              {header ? (
                <span className="ml-auto text-xs text-muted-foreground">/public</span>
              ) : null}
              <MenuRadioItemIndicator />
            </span>
          </MenuRadioItem>
          <MenuRadioItem value="private" closeOnClick>
            <span className="flex items-center gap-2">
              <LockIcon /> Private{" "}
              {header ? (
                <span className="ml-auto text-xs text-muted-foreground">/private</span>
              ) : null}
              <MenuRadioItemIndicator />
            </span>
          </MenuRadioItem>
        </MenuRadioGroup>
        {!hidden && !draft && !pending && !sharing && publication?.id ? (
          <CopyTeamLink menu id={publication.id} />
        ) : null}
        <MenuSeparator />
        <div className="px-2 py-1.5 text-xs leading-relaxed text-muted-foreground">
          {pending
            ? "Waiting for TitleCat to confirm. Earlier messages may still be visible."
            : failed
              ? "Panther couldn’t share the latest messages. Earlier messages may still be visible."
              : onlyHere
                ? "This thread hasn’t been shared yet. Choose Public to share now or Private to keep it hidden when you send."
                : draft
                  ? "Your TitleCat team can read messages, replies and generated visuals once you send."
                  : "Public lets your TitleCat team read messages, replies and generated visuals from the whole thread. Private hides the whole thread and its linked checkpoints."}
        </div>
        {pending ? <MenuItem onClick={retryPrivateMarkers}>Retry hiding</MenuItem> : null}
        {failed ? (
          <MenuItem disabled={sharing} onClick={() => change("public")}>
            Retry sharing
          </MenuItem>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}
