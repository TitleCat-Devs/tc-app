import { DownloadIcon, ExternalLinkIcon, FileIcon, ImageIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { Dialog, DialogPopup, DialogTitle } from "~/components/ui/dialog";
import { Skeleton } from "~/components/ui/skeleton";
import { Spinner } from "~/components/ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";

import type { SlackFile } from "./slackApi";
import { downloadSlackFile, thumbnailUrl, useSlackFileUrl } from "./fileProxy";
import { formatFileSize, imageBox, isImageFile } from "./slackLogic";

function FileCard({ file }: { readonly file: SlackFile }) {
  const isImage = file.mimetype?.startsWith("image/") === true;
  const Icon = isImage ? ImageIcon : FileIcon;
  const details = [file.pretty_type ?? file.filetype?.toUpperCase(), formatFileSize(file.size)]
    .filter(Boolean)
    .join(" · ");
  if (file.mode === "tombstone") {
    return <p className="text-muted-foreground text-xs italic">This file was deleted.</p>;
  }
  return (
    <a
      href={file.permalink}
      target="_blank"
      rel="noreferrer noopener"
      className="flex w-72 max-w-full items-center gap-3 rounded-lg border bg-card px-3 py-2 hover:bg-accent"
    >
      <span className="grid size-8 shrink-0 place-items-center rounded-md bg-primary/10 text-primary">
        <Icon className="size-4" />
      </span>
      <span className="min-w-0">
        <span className="block truncate font-medium text-sm">
          {file.title ?? file.name ?? "File"}
        </span>
        <span className="block truncate text-muted-foreground text-xs">
          {details || "Open in Slack"}
        </span>
      </span>
    </a>
  );
}

function ImageLightbox({
  file,
  open,
  onOpenChange,
}: {
  readonly file: SlackFile;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const full = useSlackFileUrl(open ? thumbnailUrl(file, "full") : null);
  const preview = useSlackFileUrl(open ? thumbnailUrl(file, "list") : null);
  const src =
    full.status === "ready" ? full.url : preview.status === "ready" ? preview.url : undefined;
  const [downloading, setDownloading] = useState(false);
  const name = file.title ?? file.name ?? "Image";
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup
        variant="media"
        mediaControlsPlacement="inside"
        showCloseButton={false}
        bottomStickOnMobile={false}
      >
        <DialogTitle className="sr-only">{name}</DialogTitle>
        <div className="flex flex-col items-center gap-3">
          <div className="flex w-full max-w-4xl items-center gap-2 text-white">
            <p className="min-w-0 flex-1 truncate font-semibold text-sm">{name}</p>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="icon-sm"
                    variant="media-close"
                    aria-label="Download"
                    disabled={downloading}
                    onClick={() => {
                      setDownloading(true);
                      void downloadSlackFile(file).then(() => setDownloading(false));
                    }}
                  />
                }
              >
                {downloading ? <Spinner size="xs" /> : <DownloadIcon />}
              </TooltipTrigger>
              <TooltipPopup side="bottom">Download</TooltipPopup>
            </Tooltip>
            {file.permalink ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      size="icon-sm"
                      variant="media-close"
                      aria-label="Open in Slack"
                      render={<a href={file.permalink} target="_blank" rel="noreferrer noopener" />}
                    />
                  }
                >
                  <ExternalLinkIcon />
                </TooltipTrigger>
                <TooltipPopup side="bottom">Open in Slack</TooltipPopup>
              </Tooltip>
            ) : null}
            <Button
              size="icon-sm"
              variant="media-close"
              aria-label="Close"
              onClick={() => onOpenChange(false)}
            >
              <XIcon />
            </Button>
          </div>
          {src ? (
            <img
              src={src}
              alt={name}
              className="max-h-[80vh] max-w-[90vw] rounded-lg object-contain shadow-2xl"
            />
          ) : full.status === "error" ? (
            <p className="text-sm text-white">Couldn't load this image.</p>
          ) : (
            <Spinner size="sm" />
          )}
        </div>
      </DialogPopup>
    </Dialog>
  );
}

/** An image file shown inline at Slack's size; falls back to the file card if it can't load. */
function ImageFile({ file, compact }: { readonly file: SlackFile; readonly compact: boolean }) {
  const thumb = useSlackFileUrl(thumbnailUrl(file, "list"));
  const [open, setOpen] = useState(false);
  const box = imageBox(file, compact ? 240 : 360);
  if (thumb.status === "error") return <FileCard file={file} />;
  const name = file.title ?? file.name ?? "Image";
  return (
    <>
      <button
        type="button"
        aria-label={`Open ${name}`}
        onClick={() => setOpen(true)}
        className="block max-w-full cursor-zoom-in overflow-hidden rounded-lg border bg-muted outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        style={{ width: box.width, aspectRatio: `${box.width} / ${box.height}` }}
      >
        {thumb.status === "ready" ? (
          <img src={thumb.url} alt={name} className="size-full object-cover" />
        ) : (
          <Skeleton className="size-full" />
        )}
      </button>
      <ImageLightbox file={file} open={open} onOpenChange={setOpen} />
    </>
  );
}

export function MessageFiles({ files }: { readonly files: ReadonlyArray<SlackFile> }) {
  const images = files.filter(isImageFile);
  const others = files.filter((file) => !isImageFile(file));
  return (
    <div className="mt-1.5 flex flex-col gap-2">
      {images.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {images.map((file) => (
            <ImageFile key={file.id} file={file} compact={images.length > 1} />
          ))}
        </div>
      ) : null}
      {others.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {others.map((file) => (
            <FileCard key={file.id} file={file} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** A square thumbnail for the Files tab grid. */
export function FileThumbnail({ file }: { readonly file: SlackFile }) {
  const thumb = useSlackFileUrl(thumbnailUrl(file, "list"));
  const [open, setOpen] = useState(false);
  const name = file.title ?? file.name ?? "Image";
  return (
    <>
      <button
        type="button"
        aria-label={`Open ${name}`}
        onClick={() => setOpen(true)}
        className="aspect-square w-full cursor-zoom-in overflow-hidden rounded-lg border bg-muted outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        {thumb.status === "ready" ? (
          <img src={thumb.url} alt={name} className="size-full object-cover" />
        ) : thumb.status === "error" ? (
          <span className="grid size-full place-items-center text-muted-foreground">
            <ImageIcon className="size-6" />
          </span>
        ) : (
          <Skeleton className="size-full" />
        )}
      </button>
      <ImageLightbox file={file} open={open} onOpenChange={setOpen} />
    </>
  );
}
