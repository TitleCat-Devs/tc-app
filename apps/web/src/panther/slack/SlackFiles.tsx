import {
  DownloadIcon,
  EllipsisVerticalIcon,
  FileIcon,
  ImageIcon,
  TriangleIcon,
} from "lucide-react";
import { useState, type MouseEvent, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import { Menu, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { Skeleton } from "~/components/ui/skeleton";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";

import type { SlackFile } from "./slackApi";
import { downloadSlackFile, thumbnailUrl, useSlackFileUrl } from "./fileProxy";
import { formatFileSize, imageBox, isImageFile } from "./slackLogic";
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

function DownloadButton({ file }: { readonly file: SlackFile }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-xs"
            variant="outline"
            aria-label="Download"
            onClick={() => void downloadSlackFile(file)}
          />
        }
      >
        <DownloadIcon />
      </TooltipTrigger>
      <TooltipPopup side="top">Download</TooltipPopup>
    </Tooltip>
  );
}

function FileCard({
  file,
  onAction,
}: {
  readonly file: SlackFile;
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
  return (
    <div className="group/file relative w-80 max-w-full" onContextMenu={menu.onContextMenu}>
      <a
        href={file.permalink}
        target="_blank"
        rel="noreferrer noopener"
        className="flex items-center gap-3 rounded-lg border bg-card px-3 py-2 pe-20 hover:bg-accent"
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
  onAction,
}: {
  readonly file: SlackFile;
  readonly compact: boolean;
  readonly onOpen: () => void;
  readonly onAction: (kind: FileAction, file: SlackFile) => void;
}) {
  const thumb = useSlackFileUrl(thumbnailUrl(file, "list"));
  const [hidden, setHidden] = useState(false);
  const menu = useFileMenu(file, onAction);
  const box = compact ? imageBox(file, 240, 240) : imageBox(file);
  if (thumb.status === "error") return <FileCard file={file} onAction={onAction} />;
  const name = file.title ?? file.name ?? "Image";
  return (
    <div className="flex max-w-full flex-col gap-1">
      {compact ? null : (
        <button
          type="button"
          aria-expanded={!hidden}
          onClick={() => setHidden(!hidden)}
          className="flex w-fit max-w-full cursor-pointer items-center gap-1 rounded-sm text-muted-foreground text-xs outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          <span className="truncate">{name}</span>
          <TriangleIcon
            className={cn("size-2 shrink-0 fill-current", hidden ? "rotate-90" : "rotate-180")}
          />
        </button>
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

export function MessageFiles({
  files,
  channel,
}: {
  readonly files: ReadonlyArray<SlackFile>;
  readonly channel: string;
}) {
  const dialogs = useFileDialogs();
  const [viewing, setViewing] = useState<number | null>(null);
  const images = files.filter(isImageFile);
  const others = files.filter((file) => !isImageFile(file));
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
              onAction={dialogs.run}
            />
          ))}
        </div>
      ) : null}
      {others.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {others.map((file) => (
            <FileCard key={file.id} file={file} onAction={dialogs.run} />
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
  const name = file.title ?? file.name ?? "Image";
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
