import { XIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { AttachmentFilePreview } from "~/components/files/AttachmentFilePreview";
import { FileSurfaceAction, FileSurfaceLoading } from "~/components/files/fileSurfaceChrome";
import { Dialog, DialogPopup, DialogTitle } from "~/components/ui/dialog";

export type FileViewerSource =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly blob: Blob }
  | { readonly status: "error"; readonly message: string };

/**
 * The full-window viewer for a Slack file or mail attachment. Upstream's attachment preview
 * renders the loaded bytes (PDF, Office, tables, Markdown, media, text) and saves them locally;
 * the host supplies who sent the file and its own actions.
 */
export function FileViewer({
  name,
  mimeType,
  sizeBytes,
  source,
  byline,
  actions,
  unavailable,
  onClose,
}: {
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly source: FileViewerSource;
  readonly byline: ReactNode;
  readonly actions?: ReactNode;
  /** Ways to reach the file when it can't be loaded here, such as opening it in Slack. */
  readonly unavailable?: ReactNode;
  readonly onClose: () => void;
}) {
  const [actionsSlot, setActionsSlot] = useState<HTMLElement | null>(null);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup
        showCloseButton={false}
        bottomStickOnMobile={false}
        className="h-[92dvh] max-w-6xl overflow-hidden"
      >
        <DialogTitle className="sr-only">{name}</DialogTitle>
        <header className="flex shrink-0 items-center gap-3 border-b px-4 py-2.5">
          {byline}
          <div ref={setActionsSlot} className="flex shrink-0 items-center gap-0.5" />
          {actions}
          <FileSurfaceAction label="Close" onPress={onClose}>
            <XIcon className="size-3.5" />
          </FileSurfaceAction>
        </header>
        {source.status === "ready" ? (
          <AttachmentFilePreview
            name={name}
            mimeType={mimeType}
            sizeBytes={sizeBytes}
            file={source.blob}
            actionsTarget={actionsSlot}
          />
        ) : source.status === "error" ? (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1 px-6 text-center">
            <p className="font-medium text-sm">Can't show this file here</p>
            <p className="max-w-sm text-muted-foreground text-xs leading-relaxed">
              {source.message}
            </p>
            {unavailable ? <div className="mt-3 flex gap-2">{unavailable}</div> : null}
          </div>
        ) : (
          <FileSurfaceLoading />
        )}
      </DialogPopup>
    </Dialog>
  );
}
