import type { LinkedThreadView } from "@t3tools/client-runtime/linked-thread";
import type { ThreadId } from "@t3tools/contracts";
import { filePreviewKind } from "@t3tools/shared/filePreview";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";

import { ExpandedImageDialog } from "../../components/chat/ExpandedImageDialog";
import type { ExpandedImagePreview } from "../../components/chat/ExpandedImagePreview";
import { ReadOnlyThreadTimeline } from "../../components/chat/ReadOnlyThreadTimeline";
import { AttachmentFilePreview } from "../../components/files/AttachmentFilePreview";
import { GuestHtmlRender } from "../../components/guest/GuestHtmlRender";
import { Button } from "../../components/ui/button";
import { Dialog, DialogPopup, DialogTitle } from "../../components/ui/dialog";
import { RefreshIcon } from "../../components/ui/refresh-icon";
import { ReadOnlySubagentContext } from "../../hooks/useSideThreadTrigger";
import type { ChatFileAttachment } from "../../types";
import { generatedImagePath } from "../capture/threadPresentation";
import { onTitlecatSessionReset } from "../titlecat/titlecatSession";
import { IconAction } from "../ui/IconAction";
import { readTeamThread, type TeamReader } from "./readLiveThread";
import type { TeamSession } from "./teamSessionsApi";
import { isSharedSubagentId, MAX_SUBAGENT_DEPTH } from "./threadReadNotice";
import { TeamVisual, teamDocumentHeader } from "./TeamVisual";
import { TeamTranscriptContext } from "./threadAuthor";

const noAttachments: ReadonlyMap<string, string> = new Map();
const attachmentUrls = () => noAttachments;
const empty = new Set<string>();
const none = () => null;

function SentFile({
  reader,
  file,
  close,
}: {
  readonly reader: TeamReader;
  readonly file: ChatFileAttachment;
  readonly close: () => void;
}) {
  const [source, setSource] = useState<{ bytes: Blob; html?: string } | null>();
  const kind = filePreviewKind(file);
  const [attempt, setAttempt] = useState(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hold the original bytes only while this authorized preview is open
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void reader
      .attachment(
        file.id,
        AbortSignal.any([signal, AbortSignal.timeout(attempt ? 600_000 : 300_000)]),
      )
      .then(async (blob) => {
        if (blob.size !== file.sizeBytes) throw new Error("Incomplete file");
        const bytes = blob.slice(0, blob.size, kind === "pdf" ? "application/pdf" : file.mimeType);
        const html =
          kind === "html" && bytes.size <= 25 * 1024 * 1024
            ? teamDocumentHeader + (await bytes.text())
            : null;
        if (!signal.aborted) setSource(html ? { bytes, html } : { bytes });
      })
      .catch(() => {
        if (!signal.aborted) setSource(null);
      });
    return () => controller.abort();
  }, [reader, file.id, file.mimeType, file.sizeBytes, kind, attempt]);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="flex h-[80vh] min-w-0 flex-col sm:max-w-[min(94vw,1176px)]">
        <DialogTitle className="sr-only">{file.name}</DialogTitle>
        {source ? (
          <AttachmentFilePreview
            name={file.name}
            mimeType={file.mimeType}
            sizeBytes={source.bytes.size}
            file={source.bytes}
            sourceOnly={kind === "html" && !source.html}
            htmlPreview={
              source.html ? (
                <div className="min-h-0 flex-1 overflow-y-auto">
                  <GuestHtmlRender
                    document={source.html}
                    reference={{ attachmentId: file.id, title: file.name, height: 580 }}
                  />
                </div>
              ) : null
            }
            onClose={close}
          />
        ) : (
          <div
            className="m-auto flex flex-col items-center gap-3 text-sm text-muted-foreground"
            role="status"
          >
            {source === undefined ? (
              "Loading attachment…"
            ) : (
              <>
                Couldn’t read this attachment.
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setSource(undefined);
                    setAttempt((n) => n + 1);
                  }}
                >
                  Retry
                </Button>
              </>
            )}
          </div>
        )}
      </DialogPopup>
    </Dialog>
  );
}

interface Connection {
  readonly reader: TeamReader;
  readonly view: LinkedThreadView;
}

type Preview =
  | { readId: string; file: ChatFileAttachment }
  | { readId: string; image: ExpandedImagePreview };

export function ConnectedTeamThread({
  session,
  subagents,
  openSubagent,
  onChanged,
  children,
}: {
  readonly session: Extract<TeamSession, { source: "thread" }>;
  readonly subagents: readonly ThreadId[];
  readonly openSubagent: (id: ThreadId, title: string) => void;
  readonly onChanged: () => void;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const { id, archiveVersion } = session;
  const canReadLive = session.nativeRead ?? archiveVersion === undefined;
  const [live, setLive] = useState<Connection | null | undefined>(canReadLive ? undefined : null);
  const [saved, setSaved] = useState<Connection | null>();
  const [invalidated, setInvalidated] = useState(false);
  const previous = useRef<LinkedThreadView | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [attempt, setAttempt] = useState(0);
  if (!canReadLive && live) setLive(null);
  const invalidate = useEffectEvent(() => {
    setInvalidated(true);
    onChanged();
  });
  const ended = useEffectEvent(() => {
    // A clean EOF can mean withdrawal. A saved read checks access again itself.
    if (archiveVersion === undefined) onChanged();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribe to the original T3 thread only while its authorized session is on screen
  useEffect(() => {
    if (!canReadLive || invalidated) return;
    const page = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    // Give a nearby owner a head start without waiting the full relay timeout for a sleeping host.
    const fallback = setTimeout(() => setLive(null), 1_000);
    const stop = () => {
      page.abort();
      clearTimeout(timer);
      clearTimeout(fallback);
    };
    const off = onTitlecatSessionReset(() => {
      stop();
      setInvalidated(true);
    });
    const open = async () => {
      if (page.signal.aborted) return;
      const lifetime = new AbortController();
      const signal = AbortSignal.any([page.signal, lifetime.signal]);
      const reader = readTeamThread(id, signal, invalidate, undefined, subagents);
      let connected = false;
      try {
        await reader.follow(
          (view) => {
            if (!connected) {
              connected = true;
              clearTimeout(fallback);
              setSaved(undefined);
            }
            previous.current = view;
            setLive({ reader, view });
          },
          () => previous.current,
        );
        if (!signal.aborted) ended();
      } catch {
        // A sleeping host or a host on an older release can still have a saved conversation.
      }
      lifetime.abort();
      if (page.signal.aborted) return;
      clearTimeout(fallback);
      setLive(null);
      timer = setTimeout(() => void open(), connected ? 5_000 : attempt ? 30_000 : 60_000);
    };
    void open();
    return () => {
      off();
      stop();
    };
  }, [id, subagents, attempt, canReadLive, invalidated]);

  const version = !invalidated && (!canReadLive || live === null) ? archiveVersion : undefined;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a new publication version replaces the saved snapshot and all reads scoped to it
  useEffect(() => {
    if (version === undefined) return;
    const page = new AbortController();
    const off = onTitlecatSessionReset(() => {
      page.abort();
      setInvalidated(true);
    });
    const reader = readTeamThread(id, page.signal, invalidate, version, subagents);
    void reader
      .follow(
        (view) => {
          previous.current = view;
          setSaved({ reader, view });
        },
        () => previous.current,
      )
      .catch(() => {
        if (!page.signal.aborted) setSaved(null);
      });
    return () => {
      off();
      page.abort();
    };
  }, [id, version, subagents]);

  if (invalidated) return subagents.length ? children : null;
  const connection =
    canReadLive && live ? live : saved?.reader.archiveVersion === version ? saved : undefined;
  const projection = connection?.view.thread.projection;
  if (!connection || !projection) {
    if (
      subagents.length &&
      (live === undefined || (version !== undefined && saved === undefined))
    ) {
      return (
        <p role="status" className="m-auto p-4 text-sm text-muted-foreground">
          {gt`Loading subagent thread…`}
        </p>
      );
    }
    if (subagents.length) return children;
    if (archiveVersion !== undefined && saved !== null) {
      return (
        <div role="status" className="m-auto text-sm text-muted-foreground">
          Loading thread…
        </div>
      );
    }
    return (
      <>
        {live === null || saved === null ? (
          <div className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
            <span>Showing saved messages. Some tools and attachments are unavailable.</span>
            <IconAction
              label="Retry"
              tooltip="Retry loading the thread"
              onClick={() => {
                if (!canReadLive) return onChanged();
                setLive(undefined);
                setSaved(undefined);
                setAttempt((n) => n + 1);
              }}
            >
              <RefreshIcon />
            </IconAction>
          </div>
        ) : null}
        {children}
      </>
    );
  }
  const { reader, view } = connection;
  const open = preview?.readId === reader.readId ? preview : null;
  const generated = new Map<string, string>();
  for (const { item } of projection.visibleTurnItems) {
    if (item.type !== "dynamic_tool") continue;
    const image = generatedImagePath(item);
    if (image) generated.set(image.path, image.key);
  }

  return (
    <TeamTranscriptContext
      value={{
        sessionId: id,
        visualRevision: session.visualRevision,
        author: session.mine ? null : session.author || session.owner,
        ready: empty,
        untimed: empty,
        images: new Set(generated.values()),
        generated,
        reader,
      }}
    >
      <ReadOnlySubagentContext
        value={
          subagents.length < MAX_SUBAGENT_DEPTH
            ? (child, title) => {
                if (isSharedSubagentId(child) && !subagents.includes(child))
                  openSubagent(child, title);
              }
            : null
        }
      >
        <ReadOnlyThreadTimeline
          enableFind
          earlierFind={{
            cursor: view.loadedHistory?.window.cursor ?? view.thread.historyCursor,
            scan: reader.searchHistory,
          }}
          threadKey={"team-" + encodeURIComponent(JSON.stringify([id, ...subagents]))}
          projection={projection}
          turnItemSource={reader.source}
          historyControls={
            view.thread.historyCursor === null
              ? undefined
              : {
                  hasMoreHistory: true,
                  onLoadEarlier: view.loadEarlier,
                  loading: view.history.loading,
                  error: view.history.failed ? "Couldn’t load earlier turns. Try again." : null,
                }
          }
          attachmentUrls={attachmentUrls}
          onImageExpand={(image) => setPreview({ readId: reader.readId, image })}
          onFileOpen={(file) => setPreview({ readId: reader.readId, file })}
          renderHtmlRender={({ htmlRender }) => (
            <TeamVisual
              key={htmlRender.attachmentId}
              attachmentId={htmlRender.attachmentId}
              reference={htmlRender}
            />
          )}
          renderFooter={none}
        >
          {none}
        </ReadOnlyThreadTimeline>
      </ReadOnlySubagentContext>
      {open && "file" in open && (
        <SentFile
          key={open.file.id}
          reader={reader}
          file={open.file}
          close={() => setPreview(null)}
        />
      )}
      {open && "image" in open && (
        <ExpandedImageDialog preview={open.image} onClose={() => setPreview(null)} />
      )}
    </TeamTranscriptContext>
  );
}
