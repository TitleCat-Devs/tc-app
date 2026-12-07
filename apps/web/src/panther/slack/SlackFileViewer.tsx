import {
  ChevronLeftIcon,
  ChevronRightIcon,
  DownloadIcon,
  EllipsisIcon,
  ForwardIcon,
  MinusIcon,
  PlusIcon,
  RotateCwIcon,
  XIcon,
} from "lucide-react";
import { useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import { Dialog, DialogPopup, DialogTitle } from "~/components/ui/dialog";
import { Menu, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { Spinner } from "~/components/ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";

import { downloadSlackFile, fitsProxy, thumbnailUrl, useSlackFileUrl } from "./fileProxy";
import type { SlackFile } from "./slackApi";
import { useSlack } from "./slackContext";
import { conversationName, userLabel } from "./slackLogic";
import { SlackAvatar } from "./SlackAvatar";
import { FileMenuItems, type FileAction } from "./SlackFileMenu";

const MIN_ZOOM = 1;
const MAX_ZOOM = 5;
const ZOOM_STEP = 0.5;
const clampZoom = (zoom: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));

const RELATIVE_UNITS: ReadonlyArray<[Intl.RelativeTimeFormatUnit, number]> = [
  ["year", 365 * 86_400],
  ["month", 30 * 86_400],
  ["week", 7 * 86_400],
  ["day", 86_400],
  ["hour", 3_600],
  ["minute", 60],
];

/** "1 day ago", the way Slack's viewer labels when a file was shared. */
function sharedAgo(seconds: number) {
  const elapsed = Date.now() / 1000 - seconds;
  const format = new Intl.RelativeTimeFormat(undefined, { numeric: "always" });
  for (const [unit, size] of RELATIVE_UNITS) {
    if (elapsed >= size) return format.format(-Math.floor(elapsed / size), unit);
  }
  return "just now";
}

function ViewerButton({
  label,
  onClick,
  disabled,
  children,
}: {
  readonly label: string;
  readonly onClick: () => void;
  readonly disabled?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-sm"
            variant="media-close"
            aria-label={label}
            disabled={disabled}
            onClick={onClick}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipPopup side="top">{label}</TooltipPopup>
    </Tooltip>
  );
}

/**
 * The image's rendered size: as large as fits the stage (rotation included), never past its
 * original size. Pure CSS against the stage's container units, so the small preview and the
 * full image occupy the same box and nothing jumps when the full one arrives.
 */
function fittedSize(file: SlackFile, rotation: number): CSSProperties {
  const width = file.original_w ?? 1024;
  const height = file.original_h ?? 768;
  const sideways = rotation % 180 !== 0;
  const boxWidth = sideways ? height : width;
  const boxHeight = sideways ? width : height;
  return {
    width: `min(${width}px, calc(100cqw * ${width / boxWidth}), calc(100cqh * ${width / boxHeight}))`,
    aspectRatio: `${width} / ${height}`,
  };
}

function ViewerImage({
  file,
  zoom,
  rotation,
  pan,
}: {
  readonly file: SlackFile;
  readonly zoom: number;
  readonly rotation: number;
  readonly pan: { readonly x: number; readonly y: number };
}) {
  const [undecodable, setUndecodable] = useState(false);
  const originalUrl = fitsProxy(file) && !undecodable ? (file.url_private ?? null) : null;
  const original = useSlackFileUrl(originalUrl);
  // The largest thumbnail stands in when the original is too big, missing, or won't load.
  const fallback = useSlackFileUrl(
    originalUrl === null || original.status === "error" ? thumbnailUrl(file, "full") : null,
  );
  const preview = useSlackFileUrl(thumbnailUrl(file, "list"));
  const shown = [original, fallback, preview].find((state) => state.status === "ready");
  const name = file.title ?? file.name ?? "Image";
  const style: CSSProperties = {
    ...fittedSize(file, rotation),
    transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom}) rotate(${rotation}deg)`,
  };
  if (shown === undefined && fallback.status === "error" && preview.status === "error") {
    return <p className="text-sm text-white/80">Couldn't load this image.</p>;
  }
  return shown?.status === "ready" ? (
    <img
      src={shown.url}
      alt={name}
      draggable={false}
      onError={() => shown === original && setUndecodable(true)}
      className="max-w-none select-none transition-transform duration-150 ease-out motion-reduce:transition-none"
      style={style}
    />
  ) : (
    <div className="grid place-items-center bg-white/5" style={style}>
      <Spinner size="sm" />
    </div>
  );
}

/** Who shared a file, and when and where, the way Slack's viewers caption it. */
export function SlackFileByline({
  file,
  channel,
  position,
}: {
  readonly file: SlackFile;
  readonly channel: string;
  /** "(2 of 5)" when the viewer pages through several files. */
  readonly position?: string | undefined;
}) {
  const { directory } = useSlack();
  const sharer = file.user === undefined ? undefined : directory.users.get(file.user);
  const sharerName = file.user === undefined ? "Someone" : userLabel(file.user, directory.users);
  const conversation = directory.conversationsById.get(channel);
  const where =
    conversation === undefined
      ? null
      : conversation.is_im || conversation.is_mpim
        ? conversationName(conversation, directory.users, directory.identity.user_id)
        : `#${conversation.name ?? "channel"}`;
  const meta = [
    file.created === undefined ? null : sharedAgo(file.created),
    where === null ? null : `in ${where}`,
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <>
      <SlackAvatar name={sharerName} image={sharer?.profile?.image_72} />
      <div className="min-w-0 flex-1">
        <p className="truncate font-semibold text-sm">{sharerName}</p>
        <p className="truncate text-xs opacity-70">
          {meta}
          {meta ? " – " : null}
          {file.title ?? file.name ?? "File"}
          {position ? ` ${position}` : null}
        </p>
      </div>
    </>
  );
}

/** Slack's full-window image viewer: who shared it and where, zoom, rotate, and the file menu. */
export function SlackFileViewer({
  files,
  index,
  channel,
  onIndexChange,
  onClose,
  onAction,
}: {
  readonly files: ReadonlyArray<SlackFile>;
  readonly index: number;
  readonly channel: string;
  readonly onIndexChange: (index: number) => void;
  readonly onClose: () => void;
  /** Runs a menu action after the viewer closes, since its dialogs sit below the viewer. */
  readonly onAction: (kind: FileAction, file: SlackFile) => void;
}) {
  const [view, setView] = useState({ index, zoom: 1, rotation: 0, x: 0, y: 0 });
  const drag = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);
  // A pan that ends over the backdrop mustn't count as a click that closes the viewer.
  const panned = useRef(false);
  // A different image starts unzoomed and upright.
  if (view.index !== index) setView({ index, zoom: 1, rotation: 0, x: 0, y: 0 });
  const file = files[index];
  if (file === undefined) return null;

  const name = file.title ?? file.name ?? "Image";

  const setZoom = (zoom: number) =>
    setView((current) => {
      const next = clampZoom(zoom);
      return next === MIN_ZOOM
        ? { ...current, zoom: next, x: 0, y: 0 }
        : { ...current, zoom: next };
    });
  const go = (delta: number) => {
    const next = index + delta;
    if (next >= 0 && next < files.length) onIndexChange(next);
  };
  const act = (kind: FileAction) => {
    onClose();
    onAction(kind, file);
  };

  const startDrag = (event: PointerEvent<HTMLDivElement>) => {
    panned.current = false;
    if (view.zoom === MIN_ZOOM || event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX, y: event.clientY, panX: view.x, panY: view.y };
  };
  const moveDrag = (event: PointerEvent<HTMLDivElement>) => {
    const start = drag.current;
    if (start === null) return;
    if (Math.abs(event.clientX - start.x) + Math.abs(event.clientY - start.y) > 3) {
      panned.current = true;
    }
    setView((current) => ({
      ...current,
      x: start.panX + event.clientX - start.x,
      y: start.panY + event.clientY - start.y,
    }));
  };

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
          className="flex size-full flex-col overflow-hidden rounded-xl bg-black text-white shadow-2xl ring-1 ring-white/10"
          onKeyDown={(event) => {
            if (event.key === "ArrowLeft") go(-1);
            else if (event.key === "ArrowRight") go(1);
            else if (event.key === "+" || event.key === "=") setZoom(view.zoom + ZOOM_STEP);
            else if (event.key === "-") setZoom(view.zoom - ZOOM_STEP);
            else if (event.key === "0") setZoom(MIN_ZOOM);
            else return;
            event.preventDefault();
          }}
        >
          <DialogTitle className="sr-only">{name}</DialogTitle>
          <header className="flex shrink-0 items-center gap-3 bg-linear-to-b from-white/8 to-transparent px-4 py-3">
            <SlackFileByline
              file={file}
              channel={channel}
              position={files.length > 1 ? `(${index + 1} of ${files.length})` : undefined}
            />
            <ViewerButton label="Close" onClick={onClose}>
              <XIcon />
            </ViewerButton>
          </header>

          <div
            className="relative grid min-h-0 flex-1 touch-none place-items-center overflow-hidden p-4 [container-type:size] data-zoomed:cursor-grab data-zoomed:active:cursor-grabbing"
            data-zoomed={view.zoom > MIN_ZOOM ? "" : undefined}
            onPointerDown={startDrag}
            onPointerMove={moveDrag}
            onPointerUp={() => {
              drag.current = null;
            }}
            onPointerCancel={() => {
              drag.current = null;
            }}
            // Like Slack, a click on the backdrop around the image closes the viewer.
            onClick={(event) => {
              if (event.target === event.currentTarget && !panned.current) onClose();
            }}
            onDoubleClick={() => setZoom(view.zoom > MIN_ZOOM ? MIN_ZOOM : 2)}
            onWheel={(event) => {
              // Trackpad pinches arrive as ctrl+wheel.
              if (!event.ctrlKey && !event.metaKey) return;
              setZoom(view.zoom - event.deltaY * 0.01);
            }}
          >
            <ViewerImage
              key={file.id}
              file={file}
              zoom={view.zoom}
              rotation={view.rotation}
              pan={{ x: view.x, y: view.y }}
            />
            {files.length > 1 ? (
              <>
                <Button
                  size="icon"
                  variant="media-navigation"
                  className="left-3"
                  aria-label="Previous image"
                  disabled={index === 0}
                  onClick={() => go(-1)}
                >
                  <ChevronLeftIcon />
                </Button>
                <Button
                  size="icon"
                  variant="media-navigation"
                  className="right-3"
                  aria-label="Next image"
                  disabled={index === files.length - 1}
                  onClick={() => go(1)}
                >
                  <ChevronRightIcon />
                </Button>
              </>
            ) : null}
          </div>

          <footer className="flex shrink-0 items-center gap-2 bg-linear-to-t from-white/8 to-transparent px-4 py-3">
            <ViewerButton
              label="Rotate"
              onClick={() =>
                setView((current) => ({ ...current, rotation: (current.rotation + 90) % 360 }))
              }
            >
              <RotateCwIcon />
            </ViewerButton>
            <ViewerButton
              label="Zoom out"
              disabled={view.zoom <= MIN_ZOOM}
              onClick={() => setZoom(view.zoom - ZOOM_STEP)}
            >
              <MinusIcon />
            </ViewerButton>
            <input
              type="range"
              aria-label="Zoom"
              min={MIN_ZOOM}
              max={MAX_ZOOM}
              step={0.1}
              value={view.zoom}
              onChange={(event) => setZoom(Number(event.currentTarget.value))}
              className="w-24 accent-white"
            />
            <ViewerButton
              label="Zoom in"
              disabled={view.zoom >= MAX_ZOOM}
              onClick={() => setZoom(view.zoom + ZOOM_STEP)}
            >
              <PlusIcon />
            </ViewerButton>
            <span className="w-10 text-white/70 text-xs tabular-nums">
              {Math.round(view.zoom * 100)}%
            </span>
            <div className="flex-1" />
            <ViewerButton label="Download" onClick={() => void downloadSlackFile(file)}>
              <DownloadIcon />
            </ViewerButton>
            <ViewerButton
              label="Share file"
              disabled={file.permalink === undefined}
              onClick={() => act("share")}
            >
              <ForwardIcon />
            </ViewerButton>
            <Menu>
              <MenuTrigger
                render={<Button size="icon-sm" variant="media-close" aria-label="More actions" />}
              >
                <EllipsisIcon />
              </MenuTrigger>
              <MenuPopup side="top" align="end">
                <FileMenuItems file={file} onAction={act} />
              </MenuPopup>
            </Menu>
          </footer>
        </div>
      </DialogPopup>
    </Dialog>
  );
}
