import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import { ChevronDownIcon, CloudOffIcon, LockIcon, MonitorIcon, UsersRoundIcon } from "lucide-react";
import { useState } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../../components/ui/alert-dialog";
import { Button } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../components/ui/menu";
import { useQuietThreadShell } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { isPrivateMarker } from "../capture/capturePrivacy";
import { requestPublication, usePublication } from "../capture/publicThreads";
import {
  isPrivateWithdrawalPending,
  makeItemSessionPrivate,
  retryPrivateMarkers,
  useMySessions,
} from "../links/itemSessionsStore";
import { usePrivateDraft } from "../panel/pantherComposerContextStore";
import { useTitlecatSignedIn } from "../useTitlecatQuery";
import { useSessionEpoch } from "./useSessionQuery";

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
  const shell = useQuietThreadShell(threadRef);
  const mine = useMySessions();
  const publication = usePublication(threadRef);
  const hidden =
    mine.get(scopedThreadKey(threadRef))?.private || isPrivateMarker(shell?.title ?? "");
  const pending = isPrivateWithdrawalPending(threadRef);
  const privateDraft = usePrivateDraft(header ? threadRef : null);
  const [dialog, setDialog] = useState<"publish" | "hide" | null>(null);
  const onlyHere = !draft && !publication;
  const withheld = publication?.status === "withheld";
  const failed = publication?.status === "retry";
  const Icon =
    hidden || privateDraft
      ? LockIcon
      : withheld || failed
        ? CloudOffIcon
        : onlyHere
          ? MonitorIcon
          : UsersRoundIcon;
  const label = pending
    ? "Hiding…"
    : hidden
      ? "Private"
      : privateDraft
        ? "Private on send"
        : onlyHere
          ? "Only here"
          : withheld
            ? "Limited"
            : failed
              ? "Sync failed"
              : publication?.status === "pending"
                ? "Syncing…"
                : "Team";

  function markDraft() {
    const store = useComposerDraftStore.getState();
    const id = store.getDraftIdByRef(threadRef);
    if (!id) return;
    const prompt = store.getComposerDraft(id)?.prompt ?? "";
    if (!isPrivateMarker(prompt)) store.setPrompt(id, "[private] " + prompt);
  }

  return (
    <>
      <Menu>
        <MenuTrigger
          aria-label={"Thread visibility, " + label}
          render={
            <Button size="xs" variant="ghost-muted" className="[-webkit-app-region:no-drag]" />
          }
        >
          <Icon /> {label} <ChevronDownIcon />
        </MenuTrigger>
        <MenuPopup align="end" className="max-w-72">
          <div className="px-2 py-1.5 text-xs leading-relaxed text-muted-foreground">
            {pending
              ? "Waiting for TitleCat to confirm. Earlier messages may still be visible."
              : hidden
                ? "This thread stays private in Panther. Start a new thread to share with the team."
                : privateDraft
                  ? "Sending this message will make the whole thread private, including earlier replies."
                  : onlyHere
                    ? "This conversation hasn’t been shared in Panther. The separate archive may have a copy."
                    : failed || withheld
                      ? "Panther couldn’t share the latest messages. Earlier messages may still be visible."
                      : "Your TitleCat teammates can read your messages and final replies. Type [private] anywhere in a message to hide the whole thread."}
          </div>
          {pending ? <MenuItem onClick={retryPrivateMarkers}>Retry hiding</MenuItem> : null}
          {!hidden && !(draft && privateDraft) ? (
            <>
              <MenuSeparator />
              {!privateDraft && (onlyHere || failed || withheld) ? (
                <MenuItem onClick={() => setDialog("publish")}>
                  <UsersRoundIcon /> {onlyHere ? "Share thread with team" : "Retry sharing"}
                </MenuItem>
              ) : null}
              <MenuItem onClick={() => (draft ? markDraft() : setDialog("hide"))}>
                <LockIcon /> Make private
              </MenuItem>
            </>
          ) : null}
        </MenuPopup>
      </Menu>
      <AlertDialog
        open={dialog !== null}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {dialog === "publish"
                ? "Share the conversation with TitleCat?"
                : "Make this thread private?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {dialog === "publish"
                ? "Your teammates will be able to read earlier messages and future replies. Tool calls and attachment contents stay out of the team view."
                : "This permanently hides this thread and its linked checkpoints from teammates. Panther also requests removal of matching archive copies. Copies others already saved will remain."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>Cancel</AlertDialogClose>
            <Button
              onClick={() => {
                if (dialog === "publish") requestPublication(threadRef);
                else makeItemSessionPrivate(threadRef);
                setDialog(null);
              }}
            >
              {dialog === "publish" ? "Share with team" : "Make private"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
