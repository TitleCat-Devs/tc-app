import type { LinkedThreadView } from "@t3tools/client-runtime/linked-thread";
import { filePreviewKind } from "@t3tools/shared/filePreview";
import { useEffect, useEffectEvent, useState, type ReactNode } from "react";

import { ExpandedImageDialog } from "../../components/chat/ExpandedImageDialog";
import type { ExpandedImagePreview } from "../../components/chat/ExpandedImagePreview";
import { ReadOnlyThreadTimeline } from "../../components/chat/ReadOnlyThreadTimeline";
import { AttachmentFilePreview } from "../../components/files/AttachmentFilePreview";
import { GuestHtmlRender } from "../../components/guest/GuestHtmlRender";
import { Button } from "../../components/ui/button";
import { Dialog, DialogPopup, DialogTitle } from "../../components/ui/dialog";
import type { ChatFileAttachment } from "../../types";
import { generatedImagePath } from "../capture/threadPresentation";
import { onTitlecatSessionReset } from "../titlecat/titlecatSession";
import { readLiveThread, type TeamReader } from "./readLiveThread";
import type { TeamSession } from "./teamSessionsApi";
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

export function ConnectedTeamThread({
  session,
  onChanged,
  children,
}: {
  readonly session: TeamSession;
  readonly onChanged: () => void;
  readonly children: ReactNode;
}) {
  const { id } = session;
  const [connection, setConnection] = useState<Connection | null>();
  const [file, setFile] = useState<ChatFileAttachment | null>(null);
  const [image, setImage] = useState<ExpandedImagePreview | null>(null);
  const [attempt, setAttempt] = useState(0);
  const changed = useEffectEvent(onChanged);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribe to the original T3 thread only while its authorized session is on screen
  useEffect(() => {
    const page = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let previous: LinkedThreadView | null = null;
    const stop = () => {
      page.abort();
      clearTimeout(timer);
    };
    const off = onTitlecatSessionReset(stop);
    const open = async () => {
      if (page.signal.aborted) return;
      const lifetime = new AbortController();
      const signal = AbortSignal.any([page.signal, lifetime.signal]);
      const reader = readLiveThread(id, signal, () => {
        stop();
        setConnection(null);
        changed();
      });
      try {
        await reader.follow((view) => {
          previous = view;
          setConnection({ reader, view });
        }, previous);
        // Ending a live subscription can mean that the author withdrew it.
        if (!signal.aborted) changed();
      } catch {
        // A sleeping host or a host on an older release can still have a saved conversation.
      }
      lifetime.abort();
      if (page.signal.aborted) return;
      setConnection(null);
      setImage(null);
      setFile(null);
      timer = setTimeout(() => void open(), previous ? 5_000 : attempt ? 30_000 : 60_000);
    };
    void open();
    return () => {
      off();
      stop();
    };
  }, [id, attempt]);

  const projection = connection?.view.thread.projection;
  if (!connection || !projection) {
    return (
      <>
        {connection === null ? (
          <div className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
            <span>
              Showing a saved copy. Tools and attachments need the owner’s Panther to be online.
            </span>
            <Button
              size="xs"
              variant="ghost"
              onClick={() => {
                setConnection(undefined);
                setAttempt((n) => n + 1);
              }}
            >
              Retry
            </Button>
          </div>
        ) : null}
        {children}
      </>
    );
  }
  const { reader, view } = connection;
  const generated = new Map<string, string>();
  for (const { item } of projection.visibleTurnItems) {
    if (item.type !== "dynamic_tool") continue;
    const image = generatedImagePath(item);
    if (image) generated.set(image.path, image.key);
  }

  return (
    <div
      data-chat-canvas
      className="flex min-h-0 min-w-0 flex-1 flex-col [--chat-lane-inset-end:0px] [--chat-lane-inset-start:0px] [--chat-timeline-gutter:0px]"
    >
      <TeamTranscriptContext
        value={{
          sessionId: id,
          author: session.mine ? null : session.author || session.owner,
          ready: empty,
          untimed: empty,
          images: new Set(generated.values()),
          generated,
          reader,
        }}
      >
        <ReadOnlyThreadTimeline
          threadKey={"team-" + encodeURIComponent(id)}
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
          onImageExpand={setImage}
          onFileOpen={setFile}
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
        {file && <SentFile key={file.id} reader={reader} file={file} close={() => setFile(null)} />}
        {image && <ExpandedImageDialog preview={image} onClose={() => setImage(null)} />}
      </TeamTranscriptContext>
    </div>
  );
}
