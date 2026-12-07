import { filePreviewKind } from "@t3tools/shared/filePreview";
import { DownloadIcon, XIcon } from "lucide-react";
import {
  lazy,
  Suspense,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import { AttachmentFilePreview } from "~/components/files/AttachmentFilePreview";
import { Button } from "~/components/ui/button";
import { Dialog, DialogPopup, DialogTitle } from "~/components/ui/dialog";
import { Spinner } from "~/components/ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";

import { formatFileSize } from "../slack/slackLogic";

const PdfPagesViewer = lazy(() => import("./PdfPagesViewer"));

export type FileViewerSource =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly blob: Blob; readonly url: string }
  | { readonly status: "error"; readonly message: string };

/**
 * Light-on-black theme tokens for the viewer's chrome, so upstream's ghost actions rendered into
 * the header read on the black frame. The document stage keeps the app's own theme.
 */
const ON_BLACK =
  "text-white [--contrast-foreground:var(--color-white)] [--contrast-muted-foreground:rgb(255_255_255/0.7)] [--contrast-accent:rgb(255_255_255/0.12)]";

export function ViewerButton({
  label,
  onClick,
  disabled,
  side = "bottom",
  children,
}: {
  readonly label: string;
  readonly onClick: () => void;
  readonly disabled?: boolean;
  readonly side?: "top" | "bottom";
  readonly children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={label}
            disabled={disabled}
            onClick={onClick}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipPopup side={side}>{label}</TooltipPopup>
    </Tooltip>
  );
}

/**
 * Slack's full-window file viewer frame, the same for every kind of file: who shared it and the
 * actions on top, the file filling the stage, and a bottom bar.
 */
export function FileViewerFrame({
  title,
  byline,
  actions,
  footer,
  aside,
  overlayChrome = false,
  onClose,
  onKeyDown,
  children,
}: {
  readonly title: string;
  readonly byline: ReactNode;
  readonly actions?: ReactNode;
  readonly footer?: ReactNode;
  /** A side panel beside the stage, full height like Slack's Thread / Details. */
  readonly aside?: ReactNode;
  /** The header and footer float over the stage, so an image can use the whole height. */
  readonly overlayChrome?: boolean;
  readonly onClose: () => void;
  readonly onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
  readonly children: ReactNode;
}) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup
        variant="media"
        mediaControlsPlacement="inside"
        showCloseButton={false}
        bottomStickOnMobile={false}
        className="row-start-1 size-full max-h-none max-w-none"
      >
        <div
          className="flex size-full overflow-hidden rounded-xl bg-black shadow-2xl ring-1 ring-white/10"
          onKeyDown={onKeyDown}
        >
          <div className="relative flex min-w-0 flex-1 flex-col">
            <DialogTitle className="sr-only">{title}</DialogTitle>
            <header
              className={cn(
                "flex h-16 shrink-0 items-center gap-3 px-4",
                overlayChrome
                  ? "pointer-events-none absolute inset-x-0 top-0 z-10 bg-linear-to-b from-black/70 to-transparent *:pointer-events-auto"
                  : "bg-linear-to-b from-white/8 to-transparent",
                ON_BLACK,
              )}
            >
              {byline}
              <div className="flex shrink-0 items-center gap-0.5">
                {actions}
                <ViewerButton label="Close" onClick={onClose}>
                  <XIcon />
                </ViewerButton>
              </div>
            </header>
            {children}
            <footer
              className={cn(
                "flex h-14 shrink-0 items-center gap-2 px-4",
                overlayChrome
                  ? "pointer-events-none absolute inset-x-0 bottom-0 z-10 bg-linear-to-t from-black/70 to-transparent *:pointer-events-auto"
                  : "bg-linear-to-t from-white/8 to-transparent",
                ON_BLACK,
              )}
            >
              {footer}
            </footer>
          </div>
          {aside}
        </div>
      </DialogPopup>
    </Dialog>
  );
}

/** A video as large as fits the stage; a click on the stage around it closes, like Slack. */
function ViewerVideo({
  url,
  name,
  onError,
  onClose,
}: {
  readonly url: string;
  readonly name: string;
  readonly onError: () => void;
  readonly onClose: () => void;
}) {
  const [aspect, setAspect] = useState<number | null>(null);
  const style: CSSProperties =
    aspect === null
      ? { width: "100cqw", height: "100cqh" }
      : { width: `min(100cqw, calc(100cqh * ${aspect}))`, aspectRatio: `${aspect}` };
  return (
    <div
      className="grid min-h-0 flex-1 place-items-center p-4 [container-type:size]"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <video
        controls
        playsInline
        src={url}
        aria-label={name}
        className="bg-black object-contain"
        style={style}
        onLoadedMetadata={(event) => {
          const { videoWidth, videoHeight } = event.currentTarget;
          if (videoWidth > 0 && videoHeight > 0) setAspect(videoWidth / videoHeight);
        }}
        onError={onError}
      />
    </div>
  );
}

function fileType(name: string, mimeType: string) {
  const dot = name.lastIndexOf(".");
  if (dot > 0 && dot < name.length - 1) return name.slice(dot + 1).toUpperCase();
  return mimeType.split("/")[1]?.toUpperCase() ?? "File";
}

/**
 * A Slack file or mail attachment in the viewer frame. Videos play on the black stage, PDFs get
 * Slack's page rail beside upstream's PDF viewer, and other files go through upstream's attachment
 * preview (Office, tables, Markdown, text), whose actions land in the header. The host supplies
 * who sent the file and its own actions.
 */
export function FileViewer({
  name,
  mimeType,
  sizeBytes,
  source,
  byline,
  actions,
  onDownload,
  unavailable,
  aside,
  footerActions,
  onClose,
}: {
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly source: FileViewerSource;
  readonly byline: ReactNode;
  readonly actions?: ReactNode;
  /** Shown when upstream's preview, which has its own Save, isn't the one showing the file. */
  readonly onDownload?: (() => void) | undefined;
  /** Ways to reach the file when it can't be loaded here, such as opening it in Slack. */
  readonly unavailable?: ReactNode;
  readonly aside?: ReactNode;
  /** Controls at the end of the bottom bar, such as a side panel toggle. */
  readonly footerActions?: ReactNode;
  readonly onClose: () => void;
}) {
  const [actionsSlot, setActionsSlot] = useState<HTMLElement | null>(null);
  const [videoFailed, setVideoFailed] = useState(false);
  const kind = filePreviewKind({ name, mimeType });
  const video = kind === "video";
  const shown: FileViewerSource = videoFailed
    ? { status: "error", message: "This video can't be played here. Download it to watch it." }
    : source;
  const previewing = shown.status === "ready" && !video && kind !== "pdf";
  return (
    <FileViewerFrame
      title={name}
      byline={byline}
      actions={
        <>
          <div ref={setActionsSlot} className="flex items-center gap-0.5 empty:hidden" />
          {!previewing && onDownload ? (
            <ViewerButton label="Download" onClick={onDownload}>
              <DownloadIcon />
            </ViewerButton>
          ) : null}
          {actions}
        </>
      }
      footer={
        <>
          <span className="flex-1 text-xs opacity-70">
            {[fileType(name, mimeType), formatFileSize(sizeBytes || undefined)]
              .filter(Boolean)
              .join(" · ")}
          </span>
          {footerActions}
        </>
      }
      aside={aside}
      onClose={onClose}
    >
      {shown.status === "error" ? (
        <div
          className={cn(
            "flex min-h-0 flex-1 flex-col items-center justify-center gap-1 px-6 text-center",
            ON_BLACK,
          )}
        >
          <p className="font-medium text-sm">Can't show this file here</p>
          <p className="max-w-sm text-xs leading-relaxed opacity-70">{shown.message}</p>
          {unavailable ? <div className="mt-3 flex gap-2">{unavailable}</div> : null}
        </div>
      ) : shown.status === "loading" ? (
        <div className="grid min-h-0 flex-1 place-items-center text-white/70">
          <Spinner size="lg" />
        </div>
      ) : video ? (
        <ViewerVideo
          url={shown.url}
          name={name}
          onError={() => setVideoFailed(true)}
          onClose={onClose}
        />
      ) : kind === "pdf" ? (
        <Suspense
          fallback={
            <div className="grid min-h-0 flex-1 place-items-center text-white/70">
              <Spinner size="lg" />
            </div>
          }
        >
          <PdfPagesViewer url={shown.url} blob={shown.blob} title={name} />
        </Suspense>
      ) : (
        <AttachmentFilePreview
          name={name}
          mimeType={mimeType}
          sizeBytes={sizeBytes}
          file={shown.blob}
          actionsTarget={actionsSlot}
        />
      )}
    </FileViewerFrame>
  );
}
