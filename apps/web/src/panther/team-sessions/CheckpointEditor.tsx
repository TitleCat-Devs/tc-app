import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import { ArrowRightLeftIcon, ShieldCheckIcon } from "lucide-react";
import { useId, useState } from "react";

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
import { Checkbox } from "../../components/ui/checkbox";
import { Input } from "../../components/ui/input";
import { Textarea } from "../../components/ui/textarea";
import { toastManager } from "../../components/ui/toast";
import { randomUUID } from "../../lib/utils";
import { useQuietThreadProjection } from "../../state/entities";
import { readEnvironmentScope } from "../../state/session";
import { RefreshButton, TitlecatQueryView } from "../PantherPage";
import { CheckpointExcerpts } from "../capture/CheckpointExcerpts";
import { refreshPantherSessionCapture } from "../capture/usePantherSessionCapture";
import { canSharePantherThread, usePrivatePantherThread } from "../capture/usePrivatePantherThread";
import { useConnections } from "../connections/connections";
import { HANDOVERS_KEY, QUESTIONS_KEY } from "../home/workApi";
import { PantherLink, usePantherNavigate } from "../panel/pantherRouter";
import { usePeople } from "../people/peopleDirectory";
import { reloadSharedTitlecatQueries, useTitlecatQuery } from "../useTitlecatQuery";
import { SessionBackLink, SIGN_IN_REASON } from "./SessionParts";
import {
  handoverSource,
  handoverTemplate,
  sessionTitle,
  withHandoverTemplate,
  withoutHandoverTemplate,
  type SessionFilters,
} from "./teamSessions";
import {
  currentTeamSession,
  MAX_CHECKPOINT,
  MAX_TITLE,
  publishCheckpoint,
  readTeamSession,
  revokeTeamSession,
  sensitiveCheckpoint,
  sessionActionError,
  type TeamSession,
} from "./teamSessionsApi";

export function ShareCheckpoint({
  threadRef,
  filters,
}: {
  readonly threadRef: ScopedThreadRef | null;
  readonly filters: SessionFilters;
}) {
  const privateThread = usePrivatePantherThread(threadRef);
  const detail = useQuietThreadProjection(threadRef);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
      <div className="mx-auto flex max-w-2xl flex-col gap-4 px-4 py-4 @lg/sessions:px-6">
        <div>
          <SessionBackLink filters={filters} />
        </div>
        {threadRef && !privateThread && !detail ? (
          <p className="text-sm text-muted-foreground" role="status">
            Waiting for this thread to sync before checking its sharing status.
          </p>
        ) : threadRef && !privateThread ? (
          <CurrentCheckpoint target={threadRef} filters={filters} />
        ) : (
          <ManualHandover threadRef={threadRef} filters={filters} />
        )}
      </div>
    </div>
  );
}

function ManualHandover({
  threadRef,
  filters,
}: {
  readonly threadRef: ScopedThreadRef | null;
  readonly filters: SessionFilters;
}) {
  const navigate = usePantherNavigate();
  const connections = useConnections();
  const detail = useQuietThreadProjection(threadRef);
  const [selected, setSelected] = useState<string | null>(null);
  return (
    <TitlecatQueryView state={connections} reason={SIGN_IN_REASON}>
      {({ employee }) => {
        const source = detail ? handoverSource(detail.projection, employee) : null;
        return (
          <>
            {threadRef ? (
              <p className="text-sm text-muted-foreground">
                This thread stays private. Its title, messages, attachments and live status won’t be
                shared.
              </p>
            ) : null}
            {selected && selected === source ? (
              <CurrentCheckpoint target={selected} filters={filters} />
            ) : threadRef ? (
              <div className="flex flex-wrap gap-2">
                {source ? (
                  <Button size="sm" onClick={() => setSelected(source)}>
                    Update handover
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant={source ? "outline" : "default"}
                  render={<PantherLink to="/sessions" search={{ ...filters, share: "handover" }} />}
                >
                  Write a separate handover
                </Button>
                {!source ? (
                  <Button
                    size="sm"
                    variant="outline"
                    render={
                      <PantherLink to="/sessions" search={{ source: "panther", view: "mine" }} />
                    }
                  >
                    Find a session I own
                  </Button>
                ) : null}
              </div>
            ) : (
              <>
                <h2 className="font-semibold text-lg leading-snug">New handover</h2>
                <CheckpointEditor
                  threadRef={null}
                  session={null}
                  checkpoint={null}
                  viewer={employee}
                  onCancel={() => void navigate({ to: "/sessions", search: { ...filters } })}
                  onSaved={(saved) =>
                    void navigate({
                      to: "/sessions",
                      search: { source: "panther", session: saved.id },
                      replace: true,
                    })
                  }
                />
              </>
            )}
          </>
        );
      }}
    </TitlecatQueryView>
  );
}

function CurrentCheckpoint({
  target,
  filters,
}: {
  readonly target: ScopedThreadRef | string;
  readonly filters: SessionFilters;
}) {
  const navigate = usePantherNavigate();
  const threadRef = typeof target === "string" ? null : target;
  const current = useTitlecatQuery(JSON.stringify(["team-session", target]), (signal) =>
    typeof target === "string"
      ? readTeamSession(target, 0, signal)
      : currentTeamSession(target, signal),
  );
  const close = () => void navigate({ to: "/sessions", search: { ...filters } });

  return (
    <>
      {current.status === "error" ? (
        <div>
          <RefreshButton onClick={current.reload} />
        </div>
      ) : null}
      <TitlecatQueryView state={current} reason={SIGN_IN_REASON}>
        {({ session, checkpoint, viewer }) => (
          <>
            <h2 className="font-semibold text-lg leading-snug wrap-anywhere">
              {session ? sessionTitle(session) : "Share a checkpoint"}
            </h2>
            {session && (!session.mine || session.owner !== viewer) ? (
              <p className="text-sm text-muted-foreground wrap-anywhere">
                {session.owner} now owns this session. Only the current owner can update it.
              </p>
            ) : (
              <CheckpointEditor
                threadRef={threadRef}
                session={session}
                checkpoint={checkpoint}
                viewer={viewer}
                onCancel={close}
                onSaved={(saved) =>
                  void navigate({
                    to: "/sessions",
                    search: { source: "panther", session: saved.id },
                    replace: true,
                  })
                }
              />
            )}
            {session ? (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
                <Button
                  variant="ghost"
                  size="sm"
                  render={<PantherLink to="/sessions" search={{ session: session.id }} />}
                >
                  View shared session
                </Button>
                {session.canRevoke ? <StopSharing session={session} onRevoked={close} /> : null}
              </div>
            ) : null}
          </>
        )}
      </TitlecatQueryView>
    </>
  );
}

interface EditorProps {
  readonly threadRef: ScopedThreadRef | null;
  readonly session: TeamSession | null;
  readonly checkpoint: string | null;
  readonly viewer: string;
  readonly onCancel: () => void;
  readonly onSaved: (session: TeamSession) => void;
  readonly onBusyChange?: (busy: boolean) => void;
}

export function CheckpointEditor({
  threadRef,
  session,
  checkpoint,
  viewer,
  onCancel,
  onSaved,
  onBusyChange,
}: EditorProps) {
  const separate = !threadRef && !session;
  const [title, setTitle] = useState(session?.title ?? "");
  const [body, setBody] = useState(separate ? "" : (checkpoint ?? ""));
  const [beforeTemplate, setBeforeTemplate] = useState<string | null>(null);
  const [offer, setOffer] = useState(separate || !!session?.offeredTo);
  const [recipient, setRecipient] = useState(session?.offeredTo ?? "");
  const [reviewed, setReviewed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [requestId] = useState(randomUUID);
  const titleId = useId();
  const bodyId = useId();
  const offerId = useId();
  const consentId = useId();
  const offerTo = offer ? recipient.trim().toLowerCase() : null;
  const privateText = sensitiveCheckpoint(title, body);
  const samePerson = offerTo === viewer.toLowerCase();
  const changed = !session || body.trim() !== checkpoint || offerTo !== session.offeredTo;
  const withdrawing = !!session?.offeredTo && !offer;
  const saveLabel = withdrawing
    ? body.trim() === checkpoint
      ? "Withdraw offer"
      : "Save and withdraw offer"
    : offer
      ? "Share and offer"
      : session
        ? "Save changes"
        : "Share checkpoint";
  const blankTemplate =
    beforeTemplate !== null && body.trimEnd().endsWith(handoverTemplate.trimEnd());
  const canSubmit =
    !busy &&
    changed &&
    reviewed &&
    !!title.trim() &&
    !!body.trim() &&
    !blankTemplate &&
    !privateText &&
    body.length <= MAX_CHECKPOINT &&
    !samePerson &&
    (!offer || !!offerTo);

  const changedText = () => {
    setReviewed(false);
    setError(null);
  };
  const submit = () => {
    if (!canSubmit) return;
    if (
      threadRef &&
      (!readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope) ||
        !canSharePantherThread(threadRef))
    ) {
      setError(
        "This thread is private or still syncing. Reopen it and check its privacy before sharing.",
      );
      return;
    }
    const target = session ? { session } : { threadRef, title, requestId };
    setBusy(true);
    onBusyChange?.(true);
    setError(null);
    void publishCheckpoint(target, { checkpoint: body, offerTo, reviewed }).then(
      (saved) => {
        if (!separate && !saved.detached) refreshPantherSessionCapture();
        onBusyChange?.(false);
        toastManager.add({
          type: "success",
          title: withdrawing
            ? "Handover offer withdrawn"
            : saved.offeredTo
              ? "Handover offered"
              : session
                ? "Checkpoint updated"
                : "Checkpoint shared",
        });
        onSaved(saved);
        setBusy(false);
      },
      (failure: unknown) => {
        setError(sessionActionError(failure));
        onBusyChange?.(false);
        setBusy(false);
      },
    );
  };

  return (
    <form
      className="flex min-w-0 flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <p className="text-sm leading-relaxed text-muted-foreground">
        {session
          ? "Everyone at TitleCat can read the checkpoint history. A new checkpoint keeps previous versions visible."
          : separate
            ? "Everyone at TitleCat can read the title, checkpoint and recipient you enter here. No thread is linked and no live status is shared."
            : "Everyone at TitleCat will see this title, your checkpoint and live status until you stop sharing or someone accepts the handover. This doesn’t share the thread transcript or change the separate archive."}
      </p>
      {!session ? (
        <div className="flex flex-col gap-1.5">
          <label className="text-sm font-medium" htmlFor={titleId}>
            Shared title
          </label>
          <Input
            id={titleId}
            value={title}
            autoComplete="off"
            disabled={busy}
            maxLength={MAX_TITLE}
            placeholder="What are you working on?"
            onChange={(event) => {
              changedText();
              setTitle(event.currentTarget.value);
            }}
          />
        </div>
      ) : null}
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-3">
          <label className="text-sm font-medium" htmlFor={bodyId}>
            Checkpoint
          </label>
          <span className="text-xs text-muted-foreground tabular-nums">
            {body.length.toLocaleString()} / {MAX_CHECKPOINT.toLocaleString()}
          </span>
        </div>
        <Textarea
          id={bodyId}
          value={body}
          rows={7}
          maxLength={MAX_CHECKPOINT}
          disabled={busy}
          placeholder="Describe the goal, what’s done, key decisions and the next step. Leave out personal details and credentials."
          onChange={(event) => {
            changedText();
            setBody(event.currentTarget.value);
          }}
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="xs"
            type="button"
            variant="ghost-muted"
            disabled={
              busy ||
              (beforeTemplate === null && withHandoverTemplate(body).length > MAX_CHECKPOINT)
            }
            onClick={() => {
              changedText();
              if (beforeTemplate === null) {
                setBeforeTemplate(body);
                setBody(withHandoverTemplate(body));
              } else {
                setBody(withoutHandoverTemplate(body, beforeTemplate));
                setBeforeTemplate(null);
              }
            }}
          >
            {beforeTemplate === null ? "Add handover template" : "Remove template"}
          </Button>
          {blankTemplate ? (
            <span className="text-xs text-muted-foreground">
              Fill in or remove the template before sharing.
            </span>
          ) : null}
        </div>
        {threadRef && !busy ? (
          <CheckpointExcerpts
            threadRef={threadRef}
            maxLength={Math.max(0, MAX_CHECKPOINT - body.length - (body ? 2 : 0))}
            onAdd={(text) => {
              const next = body ? `${body}\n\n${text}` : text;
              if (next.length > MAX_CHECKPOINT) {
                setError("Shorten the checkpoint before adding this excerpt.");
                return;
              }
              changedText();
              setBody(next);
            }}
          />
        ) : null}
      </div>
      <div className="flex flex-col gap-2">
        {separate ? (
          <p className="text-sm font-medium">Offer to</p>
        ) : (
          <div className="flex items-center gap-2">
            <Checkbox
              id={offerId}
              checked={offer}
              disabled={busy}
              onCheckedChange={(checked) => {
                changedText();
                setOffer(checked);
              }}
            />
            <label htmlFor={offerId} className="text-sm font-medium">
              Offer a handover
            </label>
          </div>
        )}
        {offer ? (
          <RecipientField
            value={recipient}
            viewer={viewer}
            disabled={busy}
            onChange={(email) => {
              changedText();
              setRecipient(email);
            }}
          />
        ) : session?.offeredTo ? (
          <p className="text-xs text-muted-foreground wrap-anywhere">
            Saving will withdraw the offer to {session.offeredTo}.
          </p>
        ) : null}
        {samePerson ? (
          <p role="alert" className="text-destructive-foreground text-xs">
            Choose a teammate other than yourself.
          </p>
        ) : null}
      </div>
      <div className="flex items-start gap-2 border-t pt-4">
        <Checkbox
          id={consentId}
          checked={reviewed}
          disabled={busy || privateText || blankTemplate || !changed}
          onCheckedChange={setReviewed}
        />
        <label htmlFor={consentId} className="text-sm leading-snug">
          I reviewed this checkpoint and it’s safe to share with everyone at TitleCat.
        </label>
      </div>
      {privateText || error ? (
        <p role="alert" className="text-sm text-destructive-foreground">
          {privateText ? "Remove private material and possible credentials before sharing." : error}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button size="sm" variant="ghost" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        <Button size="sm" type="submit" disabled={!canSubmit}>
          {offer ? <ArrowRightLeftIcon /> : <ShieldCheckIcon />}
          {busy ? "Saving…" : saveLabel}
        </Button>
      </div>
    </form>
  );
}

function RecipientField({
  value,
  viewer,
  disabled,
  onChange,
}: {
  readonly value: string;
  readonly viewer: string;
  readonly disabled: boolean;
  readonly onChange: (email: string) => void;
}) {
  const people = usePeople();
  const id = useId();
  return (
    <>
      <Input
        nativeInput
        type="email"
        autoComplete="off"
        required
        maxLength={200}
        value={value}
        aria-label="Teammate email"
        placeholder="Teammate’s work email"
        disabled={disabled}
        list={id}
        onChange={(event) => onChange(event.currentTarget.value)}
      />
      <datalist id={id}>
        {people
          ? Array.from(people, ([email, person]) =>
              email === viewer ? null : (
                <option key={email} value={email}>
                  {person.name}
                </option>
              ),
            )
          : null}
      </datalist>
      <p className="text-xs leading-relaxed text-muted-foreground">
        The team sees the recipient. Only this teammate can accept. Accepting clears private
        questions and replies. Context they send in a new thread counts as fresh input on their
        account.
      </p>
    </>
  );
}

export function StopSharing({
  session,
  onRevoked,
}: {
  readonly session: TeamSession;
  readonly onRevoked: () => void;
}) {
  const [pending, setPending] = useState<TeamSession | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const revoke = () => {
    if (busy || !pending) return;
    setBusy(true);
    void revokeTeamSession(pending).then(
      () => {
        if (!session.detached) refreshPantherSessionCapture();
        reloadSharedTitlecatQueries(HANDOVERS_KEY, QUESTIONS_KEY);
        toastManager.add({ type: "success", title: "Removed from Team sessions" });
        setPending(null);
        setBusy(false);
        onRevoked();
      },
      (failure: unknown) => {
        setError(sessionActionError(failure));
        setBusy(false);
      },
    );
  };
  return (
    <>
      <Button
        variant="ghost-destructive"
        size="sm"
        onClick={() => {
          setError(null);
          setPending(session);
        }}
      >
        Stop sharing
      </Button>
      <AlertDialog
        open={pending !== null}
        onOpenChange={(next) => {
          if (!busy && !next) setPending(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>Stop sharing this session?</AlertDialogTitle>
            <AlertDialogDescription>
              This deletes shared checkpoints, private questions and replies, follows and pending
              handovers. Any live updates stop. Other drafts, threads and the separate archive are
              unaffected.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {error ? (
            <p role="alert" className="text-sm text-destructive-foreground">
              {error}
            </p>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogClose render={<Button disabled={busy} variant="outline" />}>
              Cancel
            </AlertDialogClose>
            <Button variant="destructive" disabled={busy} onClick={revoke}>
              {busy ? "Removing…" : "Stop sharing"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
