import type { GranolaNote } from "@t3tools/contracts";
import { Link2Icon, PaperclipIcon, PlusIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "../../components/ui/button";
import { Spinner } from "../../components/ui/spinner";
import { toastManager } from "../../components/ui/toast";
import { NEW_THREAD_HINT } from "../keybindingLabels";
import type { WorkObject } from "../objects/workObject";
import { useAddItemsToThread } from "../panel/useAddItemsToThread";
import { captureGranolaConnection, granolaMessage, type meetingTranscript } from "./granola";
import { granolaExcerpt, granolaReference } from "./granolaExcerpt";

export function AddToThread({
  item,
  noun,
}: {
  readonly item: WorkObject;
  readonly noun: "summary" | "excerpt" | "meeting reference";
}) {
  const add = useAddItemsToThread();
  const [busy, setBusy] = useState(false);
  const reference = noun === "meeting reference";
  return (
    <Button
      size={reference ? "default" : "sm"}
      variant={reference ? "outline" : noun === "excerpt" ? "secondary" : "ghost-muted"}
      disabled={busy || (!item.body && !item.url)}
      aria-label={`Add ${noun} to thread`}
      aria-busy={busy}
      title={
        reference
          ? `Add only the meeting title, date and Panther link. ${NEW_THREAD_HINT}`
          : NEW_THREAD_HINT
      }
      onClick={(event) => {
        setBusy(true);
        void add({
          objects: [item],
          isCurrent: captureGranolaConnection(),
          newThread: event.shiftKey,
        })
          .catch(() => {
            toastManager.add({ type: "error", title: "Couldn’t add this to your thread" });
          })
          .finally(() => setBusy(false));
      }}
    >
      {busy ? <Spinner /> : reference ? <Link2Icon /> : <PlusIcon />}
      {reference ? "Link only" : `Add ${noun}`}
    </Button>
  );
}

export type TranscriptSource = ReturnType<typeof meetingTranscript>;

export function MeetingActions({
  note,
  source,
}: {
  readonly note: GranolaNote;
  readonly source: TranscriptSource;
}) {
  const add = useAddItemsToThread();
  const request = useRef<AbortController | null>(null);
  const [count, setCount] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const cancel = () => {
    request.current?.abort();
    request.current = null;
    setCount(null);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- This control unmounts on a change of meeting, destination or account.
  useEffect(() => () => request.current?.abort(), []);
  const attachFullTranscript = (newThread: boolean) => {
    if (request.current) return;
    const controller = new AbortController();
    const isCurrent = captureGranolaConnection();
    request.current = controller;
    setCount(0);
    setError(null);
    void source
      .full(controller.signal, setCount)
      .then(async (items) => {
        if (controller.signal.aborted || !isCurrent()) return;
        if (!items.some((item) => item.text.trim())) {
          setError("There’s no transcript for this meeting.");
          return;
        }
        const item = granolaExcerpt(note, { type: "transcript", selected: items, full: true });
        await add({ objects: [item], isCurrent, newThread });
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted || !isCurrent()) return;
        const message =
          reason instanceof Error && reason.cause === "oversize"
            ? reason.message
            : granolaMessage(reason);
        setError(message + " Nothing was attached.");
      })
      .finally(() => {
        if (request.current === controller && !controller.signal.aborted) {
          request.current = null;
          setCount(null);
        }
      });
  };
  return (
    <footer className="shrink-0 border-t px-4 py-3 @xl/reader:px-7">
      <div className="mx-auto flex min-h-9 max-w-[72ch] flex-wrap items-center gap-2 text-sm">
        {count === null ? (
          <>
            <Button
              className="flex-1 @md/reader:flex-none"
              aria-label="Add full transcript to thread"
              title={`Your agent gets the entire transcript, even if you selected a passage. ${NEW_THREAD_HINT}`}
              onClick={(event) => attachFullTranscript(event.shiftKey)}
            >
              <PaperclipIcon className="hidden @sm/reader:block sm:block" />
              <span>
                Add full transcript<span className="hidden @md/reader:inline"> to thread</span>
              </span>
            </Button>
            <AddToThread item={granolaReference(note)} noun="meeting reference" />
            <p className="ml-auto hidden text-muted-foreground text-xs @2xl/reader:block">
              {NEW_THREAD_HINT}
            </p>
          </>
        ) : (
          <>
            <span
              role="status"
              className="inline-flex flex-1 items-center gap-2 text-muted-foreground text-sm tabular-nums"
            >
              <Spinner size="sm" />
              {count ? count.toLocaleString() + " passages loaded" : "Loading transcript…"}
            </span>
            <Button size="sm" variant="ghost" onClick={cancel}>
              Cancel
            </Button>
          </>
        )}
        {error && (
          <p role="alert" className="basis-full text-destructive-foreground text-xs">
            {error}
          </p>
        )}
      </div>
    </footer>
  );
}
