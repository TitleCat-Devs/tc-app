import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import { ChevronDownIcon, CloudOffIcon, LockIcon, MonitorIcon, UsersRoundIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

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
import { usePublication } from "../capture/publicThreads";
import { reviewTeamShare } from "../capture/usePublicThreads";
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
  const [review, setReview] = useState<Awaited<ReturnType<typeof reviewTeamShare>> | null>(null);
  const [busy, setBusy] = useState(false);
  const pendingReview = useRef<AbortController | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- discard consent when the thread or login changes
  useEffect(() => () => pendingReview.current?.abort(), []);
  function close() {
    pendingReview.current?.abort();
    pendingReview.current = null;
    setDialog(null);
    setReview(null);
  }
  function prepare() {
    close();
    const controller = new AbortController();
    pendingReview.current = controller;
    setDialog("publish");
    void reviewTeamShare(threadRef, controller.signal).then(
      (result) => {
        if (!controller.signal.aborted) setReview(result);
      },
      () => {
        if (!controller.signal.aborted)
          setReview({ message: "Couldn’t load the conversation. Reconnect and try again." });
      },
    );
  }
  async function share() {
    if (busy || !review?.share) return;
    setBusy(true);
    try {
      await review.share();
      close();
    } catch {
      setReview({
        message:
          "Couldn’t confirm sharing. Check your connection and review the current conversation again.",
      });
    }
    setBusy(false);
  }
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
                ? "Only you can see this thread. You can review it for sharing unless a message contains [private]."
                : privateDraft
                  ? "Sending this message will make the whole thread private, including earlier replies."
                  : onlyHere
                    ? "This conversation hasn’t been shared in Panther. The separate archive may have a copy."
                    : failed || withheld
                      ? "Panther couldn’t share the latest messages. Earlier messages may still be visible."
                      : "Your TitleCat teammates can read your messages and final replies. Type [private] anywhere in a message to hide the whole thread."}
          </div>
          {pending ? <MenuItem onClick={retryPrivateMarkers}>Retry hiding</MenuItem> : null}
          {!pending && !(draft && privateDraft) ? (
            <>
              <MenuSeparator />
              {!privateDraft && (hidden || onlyHere || failed || withheld) ? (
                <MenuItem onClick={prepare}>
                  <UsersRoundIcon />{" "}
                  {hidden || onlyHere ? "Share thread with team" : "Retry sharing"}
                </MenuItem>
              ) : null}
              {!hidden ? (
                <MenuItem onClick={() => (draft ? markDraft() : setDialog("hide"))}>
                  <LockIcon /> Make private
                </MenuItem>
              ) : null}
            </>
          ) : null}
        </MenuPopup>
      </Menu>
      <AlertDialog
        open={dialog !== null}
        onOpenChange={(open) => {
          if (!open && !busy) close();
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
                ? !review
                  ? "Checking the conversation…"
                  : (review.message ??
                    String(review.count) +
                      " messages will be visible to TitleCat, including any details quoted in replies. Future replies are also shared. Attachment contents and tool calls stay out of the team view." +
                      (review.omitted ? " Earlier messages were omitted." : ""))
                : "This hides this conversation and removes its linked checkpoints from the team view. Panther also requests removal of matching archive copies. Copies others already saved will remain."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button disabled={busy} variant="outline" />}>
              Cancel
            </AlertDialogClose>
            <Button
              disabled={busy || (dialog === "publish" && !review?.share)}
              onClick={() => {
                if (dialog === "publish") return void share();
                makeItemSessionPrivate(threadRef);
                close();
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
