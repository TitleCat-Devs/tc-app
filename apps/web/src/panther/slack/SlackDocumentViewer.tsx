import {
  DownloadIcon,
  EllipsisIcon,
  ExternalLinkIcon,
  ForwardIcon,
  PanelRightCloseIcon,
  PanelRightOpenIcon,
} from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { Menu, MenuPopup, MenuTrigger } from "~/components/ui/menu";

import { FileViewer, ViewerButton, type FileViewerSource } from "../files/FileViewer";
import { downloadSlackFile, fitsProxy, useSlackFileUrl } from "./fileProxy";
import { decodeEntities } from "./mrkdwn";
import type { SlackFile } from "./slackApi";
import { formatFileSize } from "./slackLogic";
import { SlackFileContext } from "./SlackFileContext";
import { FileMenuItems, type FileAction } from "./SlackFileMenu";
import { SlackFileByline } from "./SlackFileViewer";

/**
 * Slack's viewer for anything that isn't an image: videos, documents and other files, with the
 * Thread / Details panel beside them.
 */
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
  const [showContext, setShowContext] = useState(true);
  const tooLarge = !fitsProxy(file);
  const loaded = useSlackFileUrl(tooLarge ? null : (file.url_private ?? null));
  const source: FileViewerSource = tooLarge
    ? {
        status: "error",
        message: `This file is ${formatFileSize(file.size)}, too large to preview here. Download it or open it in Slack.`,
      }
    : file.url_private === undefined
      ? { status: "error", message: "Slack didn't share this file's contents." }
      : loaded;
  const act = (kind: FileAction) => {
    onClose();
    onAction(kind, file);
  };
  return (
    <FileViewer
      // The file name carries the extension the previewer picks a viewer by.
      name={decodeEntities(file.name ?? file.title ?? "File")}
      mimeType={file.mimetype ?? ""}
      sizeBytes={file.size ?? 0}
      source={source}
      byline={<SlackFileByline file={file} channel={channel} />}
      actions={
        <>
          <ViewerButton
            label="Share file"
            disabled={file.permalink === undefined}
            onClick={() => act("share")}
          >
            <ForwardIcon />
          </ViewerButton>
          <Menu>
            <MenuTrigger
              render={<Button size="icon-sm" variant="ghost" aria-label="More actions" />}
            >
              <EllipsisIcon />
            </MenuTrigger>
            <MenuPopup align="end">
              <FileMenuItems file={file} onAction={act} />
            </MenuPopup>
          </Menu>
        </>
      }
      onDownload={() => void downloadSlackFile(file)}
      aside={
        showContext ? (
          <SlackFileContext file={file} channel={channel} onCloseViewer={onClose} />
        ) : null
      }
      footerActions={
        <span className="max-lg:hidden">
          <ViewerButton
            label={showContext ? "Hide thread and details" : "Show thread and details"}
            side="top"
            onClick={() => setShowContext(!showContext)}
          >
            {showContext ? <PanelRightCloseIcon /> : <PanelRightOpenIcon />}
          </ViewerButton>
        </span>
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
