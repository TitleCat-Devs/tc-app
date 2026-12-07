import {
  DownloadIcon,
  EllipsisVerticalIcon,
  FileIcon,
  FileTextIcon,
  ImageIcon,
  Maximize2Icon,
  PlayIcon,
  TriangleIcon,
} from "lucide-react";
import { useState, type MouseEvent, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import { Menu, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { Skeleton } from "~/components/ui/skeleton";
import { Spinner } from "~/components/ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";

import type { SlackFile } from "./slackApi";
import {
  downloadSlackFile,
  fitsProxy,
  slackFileName,
  thumbnailUrl,
  useSlackFileUrl,
} from "./fileProxy";
import { formatFileSize, imageBox, isImageFile } from "./slackLogic";
import { SlackDocumentViewer } from "./SlackDocumentViewer";
import { FileMenuItems, useFileDialogs, type FileAction } from "./SlackFileMenu";
import { SlackFileViewer } from "./SlackFileViewer";
import type { MenuAnchor } from "./SlackSidebarMenus";

const pointAnchor = (event: MouseEvent): MenuAnchor => {
  const point = DOMRect.fromRect({ x: event.clientX, y: event.clientY });
  return { getBoundingClientRect: () => point };
};

/** A file's menu, from its ⋮ button or a right-click anywhere on it. */
function useFileMenu(file: SlackFile, onAction: (kind: FileAction, file: SlackFile) => void) {
  const [pointMenu, setPointMenu] = useState<MenuAnchor | null>(null);
  const [buttonMenuOpen, setButtonMenuOpen] = useState(false);
  const run = (kind: FileAction) => onAction(kind, file);
  const button = (
    <Menu open={buttonMenuOpen} onOpenChange={setButtonMenuOpen}>
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              render={<Button size="icon-xs" variant="outline" aria-label="More actions" />}
            />
          }
        >
          <EllipsisVerticalIcon />
        </TooltipTrigger>
        <TooltipPopup side="top">More actions</TooltipPopup>
      </Tooltip>
      <MenuPopup align="start" side="right">
        <FileMenuItems file={file} onAction={run} />
      </MenuPopup>
    </Menu>
  );
  const atPoint =
    pointMenu === null ? null : (
      <Menu open modal={false} onOpenChange={(open) => !open && setPointMenu(null)}>
        <MenuPopup anchor={pointMenu} align="start" aria-label={`${file.name ?? "File"} options`}>
          <FileMenuItems file={file} onAction={run} />
        </MenuPopup>
      </Menu>
    );
  return {
    button,
    atPoint,
    open: buttonMenuOpen || pointMenu !== null,
    onContextMenu: (event: MouseEvent) => {
      event.preventDefault();
      setPointMenu(pointAnchor(event));
    },
  };
}

function HoverActions({
  open,
  children,
}: {
  readonly open: boolean;
  readonly children: ReactNode;
}) {
  return (
    <div
      data-open={open ? "" : undefined}
      className="absolute top-2 right-2 hidden gap-1 group-hover/file:flex group-has-focus-visible/file:flex data-open:flex"
    >
      {children}
    </div>
  );
}

function HoverButton({
  label,
  onClick,
  children,
}: {
  readonly label: string;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={<Button size="icon-xs" variant="outline" aria-label={label} onClick={onClick} />}
      >
        {children}
      </TooltipTrigger>
      <TooltipPopup side="top">{label}</TooltipPopup>
    </Tooltip>
  );
}

function DownloadButton({ file }: { readonly file: SlackFile }) {
  return (
    <HoverButton label="Download" onClick={() => void downloadSlackFile(file)}>
      <DownloadIcon />
    </HoverButton>
  );
}

/** Slack's red PDF tile with its looped ribbon mark, drawn here since lucide has none. */
export function PdfTile({ className }: { readonly className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "grid size-9 shrink-0 place-items-center rounded-lg bg-destructive text-white",
        className,
      )}
    >
      <svg viewBox="0 0 24 24" className="size-[55%]" fill="none" stroke="currentColor">
        <path
          strokeWidth="2"
          strokeLinejoin="round"
          d="M11.6 3.8c-1.4 0-1.2 3 .4 6.6 1.8 3.9 4.7 6.8 7 6.8 1.4 0 1.5-1.6-.2-1.9-3.4-.7-9.6.9-12.4 3.5-1.5 1.4-1.2 2.7 0 2.3 1.8-.6 4.6-6.3 6.2-11.6.7-2.5.4-5.7-1-5.7Z"
        />
      </svg>
    </span>
  );
}

/** Videos Slack transcoded for playback, small enough to stream through the proxy. */
function isVideoFile(file: SlackFile): boolean {
  return (
    file.mode !== "tombstone" &&
    file.mimetype?.startsWith("video/") === true &&
    file.url_private !== undefined &&
    fitsProxy(file)
  );
}

function formatDuration(ms: number) {
  const seconds = Math.round(ms / 1000);
  const hours = Math.floor(seconds / 3600);
  const clock = `${Math.floor((seconds % 3600) / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  return hours > 0 ? `${hours}:${clock.padStart(5, "0")}` : clock;
}

/** The file name above inline media, with Slack's show/hide toggle. */
function MediaName({
  name,
  hidden,
  onToggle,
}: {
  readonly name: string;
  readonly hidden: boolean;
  readonly onToggle: () => void;
}) {
  return (
    <button
      type="button"
      aria-expanded={!hidden}
      onClick={onToggle}
      className="flex w-fit max-w-full cursor-pointer items-center gap-1 rounded-sm text-muted-foreground text-xs outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      <span className="truncate">{name}</span>
      <TriangleIcon
        className={cn("size-2 shrink-0 fill-current", hidden ? "rotate-90" : "rotate-180")}
      />
    </button>
  );
}

function FileCard({
  file,
  onOpen,
  onAction,
}: {
  readonly file: SlackFile;
  readonly onOpen: () => void;
  readonly onAction: (kind: FileAction, file: SlackFile) => void;
}) {
  const menu = useFileMenu(file, onAction);
  const isImage = file.mimetype?.startsWith("image/") === true;
  const Icon = isImage ? ImageIcon : FileIcon;
  const details = [file.pretty_type ?? file.filetype?.toUpperCase(), formatFileSize(file.size)]
    .filter(Boolean)
    .join(" · ");
  if (file.mode === "tombstone") {
    return <p className="text-muted-foreground text-xs italic">This file was deleted.</p>;
  }
  if (file.thumb_pdf !== undefined) {
    return <DocumentCard file={file} onOpen={onOpen} onAction={onAction} />;
  }
  return (
    <div className="group/file relative w-80 max-w-full" onContextMenu={menu.onContextMenu}>
      <button
        type="button"
        onClick={onOpen}
        className="flex w-full cursor-pointer items-center gap-3 rounded-lg border bg-card px-3 py-2 pe-20 text-start outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <span className="grid size-8 shrink-0 place-items-center rounded-md bg-primary/10 text-primary">
          <Icon className="size-4" />
        </span>
        <span className="min-w-0">
          <span className="block truncate font-medium text-sm">{slackFileName(file, "File")}</span>
          <span className="block truncate text-muted-foreground text-xs">{details || "File"}</span>
        </span>
      </button>
      <HoverActions open={menu.open}>
        <DownloadButton file={file} />
        {menu.button}
      </HoverActions>
      {menu.atPoint}
    </div>
  );
}

/** Slack's document card: a header with the file's name and type over its first page. */
function DocumentCard({
  file,
  onOpen,
  onAction,
}: {
  readonly file: SlackFile;
  readonly onOpen: () => void;
  readonly onAction: (kind: FileAction, file: SlackFile) => void;
}) {
  const menu = useFileMenu(file, onAction);
  const page = useSlackFileUrl(file.thumb_pdf ?? null);
  const pdf = file.filetype === "pdf";
  return (
    <div className="group/file relative w-xl max-w-full" onContextMenu={menu.onContextMenu}>
      <button
        type="button"
        onClick={onOpen}
        className="flex w-full cursor-pointer flex-col overflow-hidden rounded-lg border bg-card text-start outline-none hover:border-foreground/25 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <span className="flex w-full items-center gap-3 px-3 py-2.5">
          {pdf ? (
            <PdfTile />
          ) : (
            <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
              <FileTextIcon className="size-5" />
            </span>
          )}
          <span className="min-w-0">
            <span className="line-clamp-2 font-semibold text-sm [overflow-wrap:anywhere]">
              {slackFileName(file, "File")}
            </span>
            <span className="block truncate text-muted-foreground text-xs">
              {file.pretty_type ?? file.filetype?.toUpperCase() ?? "File"}
            </span>
          </span>
        </span>
        <span className="block h-72 w-full overflow-hidden border-t bg-white">
          {page.status === "ready" ? (
            <img src={page.url} alt="" className="w-full object-cover object-top" />
          ) : page.status === "error" ? null : (
            <Skeleton className="size-full" />
          )}
        </span>
      </button>
      <HoverActions open={menu.open}>
        <DownloadButton file={file} />
        {menu.button}
      </HoverActions>
      {menu.atPoint}
    </div>
  );
}

/** An inline image at Slack's size, under its name with Slack's show/hide toggle. */
function ImageFile({
  file,
  compact,
  onOpen,
  onOpenFile,
  onAction,
}: {
  readonly file: SlackFile;
  readonly compact: boolean;
  readonly onOpen: () => void;
  /** Opens the file viewer when the thumbnail can't load. */
  readonly onOpenFile: () => void;
  readonly onAction: (kind: FileAction, file: SlackFile) => void;
}) {
  const thumb = useSlackFileUrl(thumbnailUrl(file, "list"));
  const [hidden, setHidden] = useState(false);
  const menu = useFileMenu(file, onAction);
  const box = compact ? imageBox(file, 240, 240) : imageBox(file);
  if (thumb.status === "error") {
    return <FileCard file={file} onOpen={onOpenFile} onAction={onAction} />;
  }
  const name = slackFileName(file, "Image");
  return (
    <div className="flex max-w-full flex-col gap-1">
      {compact ? null : (
        <MediaName name={name} hidden={hidden} onToggle={() => setHidden(!hidden)} />
      )}
      {hidden ? null : (
        <div
          className="group/file relative max-w-full"
          style={{ width: box.width, aspectRatio: `${box.width} / ${box.height}` }}
          onContextMenu={menu.onContextMenu}
        >
          <button
            type="button"
            aria-label={`Open ${name}`}
            onClick={onOpen}
            className="block size-full cursor-zoom-in overflow-hidden rounded-lg border bg-muted outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          >
            {thumb.status === "ready" ? (
              <img src={thumb.url} alt={name} className="size-full object-cover" />
            ) : (
              <Skeleton className="size-full" />
            )}
          </button>
          <HoverActions open={menu.open}>
            <DownloadButton file={file} />
            {menu.button}
          </HoverActions>
          {menu.atPoint}
        </div>
      )}
    </div>
  );
}

/** Slack's inline player: the poster until clicked, then the video with native controls. */
function VideoFile({
  file,
  onExpand,
  onAction,
}: {
  readonly file: SlackFile;
  readonly onExpand: () => void;
  readonly onAction: (kind: FileAction, file: SlackFile) => void;
}) {
  const [playing, setPlaying] = useState(false);
  const [hidden, setHidden] = useState(false);
  const poster = useSlackFileUrl(file.thumb_video ?? null);
  const video = useSlackFileUrl(playing ? (file.url_private ?? null) : null);
  const menu = useFileMenu(file, onAction);
  const box = imageBox(
    file.thumb_video_w && file.thumb_video_h
      ? { id: file.id, original_w: file.thumb_video_w, original_h: file.thumb_video_h }
      : { id: file.id, original_w: 16, original_h: 9 },
  );
  if (video.status === "error")
    return <FileCard file={file} onOpen={onExpand} onAction={onAction} />;
  const name = slackFileName(file, "Video");
  const posterUrl = poster.status === "ready" ? poster.url : undefined;
  return (
    <div className="flex max-w-full flex-col gap-1">
      <MediaName name="Video" hidden={hidden} onToggle={() => setHidden(!hidden)} />
      {hidden ? null : (
        <div
          className="group/file relative max-w-full overflow-hidden rounded-lg border bg-black"
          style={{ width: box.width, aspectRatio: `${box.width} / ${box.height}` }}
          onContextMenu={menu.onContextMenu}
        >
          {video.status === "ready" ? (
            <video
              src={video.url}
              poster={posterUrl}
              aria-label={name}
              controls
              autoPlay
              playsInline
              className="size-full"
            />
          ) : (
            <button
              type="button"
              aria-label={`Play ${name}`}
              aria-busy={playing}
              onClick={() => setPlaying(true)}
              className="relative block size-full cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            >
              {posterUrl ? (
                <img src={posterUrl} alt="" className="size-full object-cover" />
              ) : poster.status === "loading" && file.thumb_video ? (
                <Skeleton className="size-full" />
              ) : null}
              <span className="absolute bottom-3 left-3 flex h-8 items-center gap-1.5 rounded-lg bg-black/70 px-2.5 font-semibold text-sm text-white tabular-nums">
                {playing ? <Spinner size="sm" /> : <PlayIcon className="size-4 fill-current" />}
                {file.duration_ms ? formatDuration(file.duration_ms) : null}
              </span>
            </button>
          )}
          <HoverActions open={menu.open}>
            <HoverButton label="Open in viewer" onClick={onExpand}>
              <Maximize2Icon />
            </HoverButton>
            <DownloadButton file={file} />
            {menu.button}
          </HoverActions>
          {menu.atPoint}
        </div>
      )}
    </div>
  );
}

export function MessageFiles({
  files,
  channel,
}: {
  readonly files: ReadonlyArray<SlackFile>;
  readonly channel: string;
}) {
  const dialogs = useFileDialogs();
  const [viewing, setViewing] = useState<number | null>(null);
  const [opened, setOpened] = useState<SlackFile | null>(null);
  const images = files.filter(isImageFile);
  const videos = files.filter(isVideoFile);
  const others = files.filter((file) => !isImageFile(file) && !isVideoFile(file));
  return (
    <div className="mt-1.5 flex flex-col gap-2">
      {images.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {images.map((file, index) => (
            <ImageFile
              key={file.id}
              file={file}
              compact={images.length > 1}
              onOpen={() => setViewing(index)}
              onOpenFile={() => setOpened(file)}
              onAction={dialogs.run}
            />
          ))}
        </div>
      ) : null}
      {videos.map((file) => (
        <VideoFile
          key={file.id}
          file={file}
          onExpand={() => setOpened(file)}
          onAction={dialogs.run}
        />
      ))}
      {others.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {others.map((file) => (
            <FileCard
              key={file.id}
              file={file}
              onOpen={() => setOpened(file)}
              onAction={dialogs.run}
            />
          ))}
        </div>
      ) : null}
      {viewing === null ? null : (
        <SlackFileViewer
          files={images}
          index={viewing}
          channel={channel}
          onIndexChange={setViewing}
          onClose={() => setViewing(null)}
          onAction={dialogs.run}
        />
      )}
      {opened === null ? null : (
        <SlackDocumentViewer
          file={opened}
          channel={channel}
          onClose={() => setOpened(null)}
          onAction={dialogs.run}
        />
      )}
      {dialogs.node}
    </div>
  );
}

/** A square thumbnail for the Files tab grid; opens the viewer across the whole gallery. */
export function FileThumbnail({
  file,
  gallery,
  channel,
}: {
  readonly file: SlackFile;
  readonly gallery: ReadonlyArray<SlackFile>;
  readonly channel: string;
}) {
  const thumb = useSlackFileUrl(thumbnailUrl(file, "list"));
  const dialogs = useFileDialogs();
  const menu = useFileMenu(file, dialogs.run);
  const [viewing, setViewing] = useState<number | null>(null);
  const name = slackFileName(file, "Image");
  return (
    <div className="group/file relative" onContextMenu={menu.onContextMenu}>
      <button
        type="button"
        aria-label={`Open ${name}`}
        onClick={() => setViewing(Math.max(0, gallery.indexOf(file)))}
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
      <HoverActions open={menu.open}>{menu.button}</HoverActions>
      {menu.atPoint}
      {viewing === null ? null : (
        <SlackFileViewer
          files={gallery}
          index={viewing}
          channel={channel}
          onIndexChange={setViewing}
          onClose={() => setViewing(null)}
          onAction={dialogs.run}
        />
      )}
      {dialogs.node}
    </div>
  );
}

/** A Files tab tile for a video or other media without an image thumbnail. */
export function MediaTile({
  file,
  onOpen,
}: {
  readonly file: SlackFile;
  readonly onOpen: () => void;
}) {
  const poster = useSlackFileUrl(file.thumb_video ?? null);
  const name = slackFileName(file, "File");
  return (
    <button
      type="button"
      aria-label={`Open ${name}`}
      onClick={onOpen}
      className="relative grid aspect-square w-full cursor-pointer place-items-center overflow-hidden rounded-lg border bg-muted text-muted-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      {poster.status === "ready" ? (
        <img src={poster.url} alt="" className="absolute inset-0 size-full object-cover" />
      ) : null}
      {file.mimetype?.startsWith("video/") ? (
        <span className="relative grid size-9 place-items-center rounded-full bg-black/60 text-white">
          <PlayIcon className="ms-0.5 size-4 fill-current" />
        </span>
      ) : (
        <FileIcon className="size-6" />
      )}
    </button>
  );
}
