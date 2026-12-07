import { DownloadIcon, EllipsisIcon, ExternalLinkIcon, ForwardIcon } from "lucide-react";

import { FileSurfaceAction } from "~/components/files/fileSurfaceChrome";
import { Button } from "~/components/ui/button";
import { Menu, MenuPopup, MenuTrigger } from "~/components/ui/menu";

import { FileViewer, type FileViewerSource } from "../files/FileViewer";
import { downloadSlackFile, fitsProxy, useSlackFileUrl } from "./fileProxy";
import type { SlackFile } from "./slackApi";
import { formatFileSize } from "./slackLogic";
import { FileMenuItems, type FileAction } from "./SlackFileMenu";
import { SlackFileByline } from "./SlackFileViewer";

/** Slack's file viewer for anything that isn't an image: the file previewed in-app. */
export function SlackDocumentViewer({
  file,
  channel,
  onClose,
  onAction,
}: {
  readonly file: SlackFile;
  readonly channel: string;
  readonly onClose: () => void;
  /** Runs a menu action after the viewer closes, like the image viewer. */
  readonly onAction: (kind: FileAction, file: SlackFile) => void;
}) {
  const tooLarge = !fitsProxy(file);
  const loaded = useSlackFileUrl(tooLarge ? null : (file.url_private ?? null));
  const source: FileViewerSource = tooLarge
    ? {
        status: "error",
        message: `This file is ${formatFileSize(file.size)}, too large to preview here. Download it or open it in Slack.`,
      }
    : file.url_private === undefined
      ? { status: "error", message: "Slack didn't share this file's contents." }
      : loaded.status === "ready"
        ? { status: "ready", blob: loaded.blob }
        : loaded;
  const act = (kind: FileAction) => {
    onClose();
    onAction(kind, file);
  };
  return (
    <FileViewer
      name={file.name ?? file.title ?? "File"}
      mimeType={file.mimetype ?? ""}
      sizeBytes={file.size ?? 0}
      source={source}
      byline={<SlackFileByline file={file} channel={channel} />}
      actions={
        <>
          <FileSurfaceAction
            label="Share file"
            disabled={file.permalink === undefined}
            onPress={() => act("share")}
          >
            <ForwardIcon className="size-3.5" />
          </FileSurfaceAction>
          <Menu>
            <MenuTrigger
              render={<Button size="icon-sm" variant="ghost" aria-label="More actions" />}
            >
              <EllipsisIcon className="size-3.5" />
            </MenuTrigger>
            <MenuPopup align="end">
              <FileMenuItems file={file} onAction={act} />
            </MenuPopup>
          </Menu>
        </>
      }
      unavailable={
        <>
          <Button size="sm" variant="outline" onClick={() => void downloadSlackFile(file)}>
            <DownloadIcon />
            Download
          </Button>
          {file.permalink ? (
            <Button
              size="sm"
              variant="outline"
              render={<a href={file.permalink} target="_blank" rel="noreferrer noopener" />}
            >
              <ExternalLinkIcon />
              Open in Slack
            </Button>
          ) : null}
        </>
      }
      onClose={onClose}
    />
  );
}
