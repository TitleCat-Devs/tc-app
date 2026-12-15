import type { HtmlRenderReference } from "@t3tools/shared/htmlRender";
import { ExpandIcon, ImageIcon } from "lucide-react";
import { use, useEffect, useState } from "react";

import { ExpandedImageDialog } from "../../components/chat/ExpandedImageDialog";
import { GuestHtmlRender } from "../../components/guest/GuestHtmlRender";
import { Button } from "../../components/ui/button";
import { Dialog, DialogPopup, DialogTitle } from "../../components/ui/dialog";
import { RefreshIcon } from "../../components/ui/refresh-icon";
import { onTitlecatSessionReset } from "../titlecat/titlecatSession";
import { requestTitlecatBlob } from "../titlecat/titlecatAdmin";
import { IconAction } from "../ui/IconAction";
import { TeamTranscriptContext } from "./threadAuthor";

// T3 already embeds the theme bridge, measurements and local images in the HTML.
// Apply the policy before parsing any of it. Remote media and scripts stay off.
export const teamDocumentHeader =
  "<!doctype html><meta charset=\"utf-8\"><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; base-uri 'none'; form-action 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'none'\"><meta name=\"referrer\" content=\"no-referrer\">";

type Source =
  | { kind: "html"; document: string }
  | { kind: "image"; url: string }
  | { kind: "failed" };

// An MCP app requires a live connection with the original user's authorization.
export function TeamAppNotice({ server, tool }: { server: string; tool: string }) {
  return (
    <div className="min-w-0 px-1 text-sm text-muted-foreground">
      <span className="font-medium wrap-anywhere text-foreground">
        {server} · {tool}
      </span>
      <p>The interactive app is available to the author in the original thread.</p>
    </div>
  );
}

export function TeamVisual({
  attachmentId,
  reference,
}: {
  readonly attachmentId: string;
  readonly reference?: HtmlRenderReference;
}) {
  const transcript = use(TeamTranscriptContext);
  const id = transcript?.sessionId;
  const reader = transcript?.reader;
  const ready = !!reader || !!transcript?.ready.has(attachmentId);
  const html = !!reference;
  const [attempt, setAttempt] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [result, setResult] = useState<{ key: string; source: Source }>();
  const key = JSON.stringify([
    id,
    reader?.readId,
    transcript?.visualRevision,
    attachmentId,
    html,
    attempt,
    ready,
  ]);
  const source = result?.key === key ? result.source : undefined;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- read only mounted results and release their bytes with the authorized view
  useEffect(() => {
    if (!id || !ready) return;
    const controller = new AbortController();
    const { signal } = controller;
    let url: string | undefined;
    const dispose = () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
    const stop = onTitlecatSessionReset(dispose);
    async function load() {
      const blob = reader
        ? await reader.attachment(attachmentId, signal)
        : await requestTitlecatBlob("/api/sessions/read-output", {
            method: "POST",
            read: true,
            body: { id, output: attachmentId },
            signal: AbortSignal.any([signal, AbortSignal.timeout(45_000)]),
          });
      if (!blob.size || (!reader && blob.size > 25 * 1024 * 1024))
        throw new Error("Missing visual");
      if (html) {
        const document = teamDocumentHeader + (await blob.text());
        if (!signal.aborted) setResult({ key, source: { kind: "html", document } });
      } else if (!signal.aborted) {
        const bytes = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
        if (signal.aborted) return;
        const type =
          bytes[0] === 137
            ? "image/png"
            : bytes[0] === 255
              ? "image/jpeg"
              : bytes[0] === 71
                ? "image/gif"
                : "image/webp";
        url = URL.createObjectURL(blob.slice(0, blob.size, type));
        setResult({ key, source: { kind: "image", url } });
      }
    }
    void load().catch(() => {
      if (!signal.aborted) setResult({ key, source: { kind: "failed" } });
    });
    return () => {
      stop();
      dispose();
    };
  }, [id, reader, attachmentId, html, ready, key]);

  const title = reference?.title ?? "Generated image";
  if (!source || source.kind === "failed") {
    return (
      <span
        className="flex min-h-16 min-w-0 items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm text-muted-foreground"
        role="status"
      >
        <ImageIcon className="size-4 shrink-0" />
        <span className="min-w-0 truncate">{title}</span>
        <span className="ml-auto shrink-0 text-xs">
          {!ready ? "Not synced yet" : !source ? "Loading…" : "Unavailable"}
        </span>
        {source?.kind === "failed" && (
          <IconAction label="Retry" onClick={() => setAttempt(attempt + 1)}>
            <RefreshIcon />
          </IconAction>
        )}
      </span>
    );
  }
  if (source.kind === "image") {
    return (
      <>
        <button type="button" className="block cursor-zoom-in" onClick={() => setExpanded(true)}>
          <img
            className="max-h-96 max-w-full rounded-lg object-contain"
            src={source.url}
            alt={title}
          />
        </button>
        {expanded && (
          <ExpandedImageDialog
            preview={{ images: [{ name: title, src: source.url }], index: 0 }}
            onClose={() => setExpanded(false)}
          />
        )}
      </>
    );
  }
  if (!reference) return null;
  return (
    <div className="group/visual relative min-w-0">
      <GuestHtmlRender document={source.document} reference={reference} />
      <div className="absolute top-2 right-2 opacity-0 group-hover/visual:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
        <Button
          variant="overlay"
          size="icon"
          aria-label={"Expand " + title}
          onClick={() => setExpanded(true)}
        >
          <ExpandIcon />
        </Button>
      </div>
      {expanded && (
        <Dialog open onOpenChange={setExpanded}>
          <DialogPopup className="max-h-[90vh] overflow-y-auto sm:max-w-[min(94vw,1176px)]">
            <div className="mb-3 pr-6">
              <DialogTitle>
                <span className="block truncate">{title}</span>
              </DialogTitle>
            </div>
            <GuestHtmlRender document={source.document} reference={reference} />
          </DialogPopup>
        </Dialog>
      )}
    </div>
  );
}
