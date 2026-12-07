import {
  CopyIcon,
  DownloadIcon,
  ExternalLinkIcon,
  ForwardIcon,
  GlobeIcon,
  InfoIcon,
  LinkIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { MenuItem, MenuSeparator } from "~/components/ui/menu";
import { Spinner } from "~/components/ui/spinner";
import { Textarea } from "~/components/ui/textarea";
import { toastManager } from "~/components/ui/toast";
import { cn } from "~/lib/utils";
import { useTitlecatQuery } from "../useTitlecatQuery";

import { copySlackImage, downloadSlackFile, slackFileName } from "./fileProxy";
import { createPublicFileLink, fetchFileInfo, postMessage, type SlackFile } from "./slackApi";
import { useSlack } from "./slackContext";
import { conversationName, formatFileSize, isImageFile, userLabel } from "./slackLogic";
import { ConversationIcon } from "./SlackAvatar";
import { reportFailure } from "./SlackSidebarMenus";

export type FileAction = "share" | "details";

const fileName = (file: SlackFile) => slackFileName(file, "File");

async function copyText(text: string, title: string) {
  try {
    await navigator.clipboard.writeText(text);
    toastManager.add({ type: "success", title });
  } catch (error) {
    reportFailure("Couldn't copy to the clipboard", error);
  }
}

async function createExternalLink(file: SlackFile) {
  try {
    const shared = await createPublicFileLink(file.id);
    if (shared.permalink_public === undefined) throw new Error("Slack didn't return a link.");
    await copyText(shared.permalink_public, "External link copied");
  } catch (error) {
    reportFailure("Couldn't create an external link", error);
  }
}

/**
 * Owns the dialogs file menus open, so they outlive the menu (and the image viewer, which sits
 * above ordinary dialogs and closes before one opens).
 */
export function useFileDialogs() {
  const [dialog, setDialog] = useState<{
    readonly kind: FileAction;
    readonly file: SlackFile;
  } | null>(null);
  const run = (kind: FileAction, file: SlackFile) => setDialog({ kind, file });
  const close = () => setDialog(null);
  const node: ReactNode =
    dialog?.kind === "share" ? (
      <ShareFileDialog file={dialog.file} onClose={close} />
    ) : dialog?.kind === "details" ? (
      <FileDetailsDialog file={dialog.file} onClose={close} />
    ) : null;
  return { run, node };
}

/** Slack's file menu, minus what its API doesn't offer (saved items, to-dos, folders, tabs). */
export function FileMenuItems({
  file,
  onAction,
}: {
  readonly file: SlackFile;
  readonly onAction: (kind: FileAction) => void;
}) {
  return (
    <>
      <MenuItem onClick={() => onAction("share")} disabled={file.permalink === undefined}>
        <ForwardIcon />
        Share file…
      </MenuItem>
      {file.permalink ? (
        <MenuItem onClick={() => void copyText(file.permalink ?? "", "Link copied")}>
          <LinkIcon />
          Copy link
        </MenuItem>
      ) : null}
      {isImageFile(file) ? (
        <MenuItem
          onClick={() =>
            void copySlackImage(file).then(
              () => toastManager.add({ type: "success", title: "Image copied" }),
              (error: unknown) => reportFailure("Couldn't copy the image", error),
            )
          }
        >
          <CopyIcon />
          Copy image
        </MenuItem>
      ) : null}
      <MenuSeparator />
      {file.permalink ? (
        <MenuItem render={<a href={file.permalink} target="_blank" rel="noreferrer noopener" />}>
          <ExternalLinkIcon />
          Open in Slack
        </MenuItem>
      ) : null}
      <MenuItem onClick={() => onAction("details")}>
        <InfoIcon />
        View file details
      </MenuItem>
      <MenuItem onClick={() => void downloadSlackFile(file)}>
        <DownloadIcon />
        Download
      </MenuItem>
      <MenuItem onClick={() => void createExternalLink(file)}>
        <GlobeIcon />
        Create external link
      </MenuItem>
    </>
  );
}

function ShareFileDialog({
  file,
  onClose,
}: {
  readonly file: SlackFile;
  readonly onClose: () => void;
}) {
  const { directory, openConversation } = useSlack();
  const [query, setQuery] = useState("");
  const [target, setTarget] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const me = directory.identity.user_id;
  const needle = query.trim().toLowerCase();
  const candidates = directory.conversations
    .filter((conversation) => !conversation.is_archived)
    .map((conversation) => ({
      conversation,
      name: conversationName(conversation, directory.users, me),
    }))
    .filter((item) => needle === "" || item.name.toLowerCase().includes(needle))
    .toSorted((a, b) => a.name.localeCompare(b.name))
    .slice(0, 100);

  const share = async () => {
    if (target === null || file.permalink === undefined) return;
    setBusy(true);
    try {
      // Slack renders a message carrying a file's permalink as that file, shared.
      const text = note.trim() === "" ? file.permalink : `${note.trim()}\n${file.permalink}`;
      const posted = await postMessage({ channel: target, text });
      onClose();
      toastManager.add({
        type: "success",
        title: "File shared",
        actionProps: {
          children: "View",
          onClick: () => openConversation(target, posted.ts),
        },
      });
    } catch (error) {
      setBusy(false);
      reportFailure("Couldn't share the file", error);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup className="sm:max-w-md">
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault();
            void share();
          }}
        >
          <DialogHeader>
            <DialogTitle>Share this file</DialogTitle>
            <DialogDescription>{fileName(file)}</DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-3">
              <Input
                autoFocus
                type="search"
                aria-label="Search for a channel or person"
                placeholder="Search for a channel or person"
                value={query}
                onChange={(event) => setQuery(event.currentTarget.value)}
              />
              <ul
                className="-mx-2 max-h-60 overflow-y-auto"
                role="listbox"
                aria-label="Conversations"
              >
                {candidates.map(({ conversation, name }) => {
                  const selected = target === conversation.id;
                  return (
                    <li key={conversation.id} role="option" aria-selected={selected}>
                      <button
                        type="button"
                        onClick={() => setTarget(conversation.id)}
                        className={cn(
                          "flex h-8 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                          selected && "bg-accent font-medium",
                        )}
                      >
                        <ConversationIcon conversation={conversation} users={directory.users} />
                        <span className="min-w-0 flex-1 truncate">{name}</span>
                      </button>
                    </li>
                  );
                })}
                {candidates.length === 0 ? (
                  <li className="px-2 py-3 text-muted-foreground text-sm">
                    No conversations match.
                  </li>
                ) : null}
              </ul>
              <Textarea
                aria-label="Message"
                placeholder="Add a message, if you'd like."
                value={note}
                onChange={(event) => setNote(event.currentTarget.value)}
                rows={2}
              />
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={target === null || busy}>
              {busy ? <Spinner /> : null}
              Share
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

function DetailRow({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="flex gap-4 py-1.5 text-sm">
      <dt className="w-28 shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 flex-1 break-words">{children}</dd>
    </div>
  );
}

function FileDetailsDialog({
  file,
  onClose,
}: {
  readonly file: SlackFile;
  readonly onClose: () => void;
}) {
  const { directory, openConversation } = useSlack();
  const info = useTitlecatQuery(`slack-file-info:${file.id}`, (signal) =>
    fetchFileInfo(file.id, signal),
  );
  const shares =
    info.status === "ready"
      ? [
          ...Object.entries(info.data.shares?.public ?? {}),
          ...Object.entries(info.data.shares?.private ?? {}),
        ]
      : [];
  const me = directory.identity.user_id;
  const dimensions =
    file.original_w && file.original_h ? `${file.original_w} × ${file.original_h}` : null;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{fileName(file)}</DialogTitle>
          <DialogDescription>File details</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <dl className="divide-y">
            {file.name && file.name !== file.title ? (
              <DetailRow label="File name">{file.name}</DetailRow>
            ) : null}
            <DetailRow label="Type">
              {file.pretty_type ?? file.filetype?.toUpperCase() ?? "Unknown"}
            </DetailRow>
            {file.size ? <DetailRow label="Size">{formatFileSize(file.size)}</DetailRow> : null}
            {dimensions ? <DetailRow label="Dimensions">{dimensions}</DetailRow> : null}
            {file.user ? (
              <DetailRow label="Shared by">{userLabel(file.user, directory.users)}</DetailRow>
            ) : null}
            {file.created ? (
              <DetailRow label="Uploaded">
                {new Date(file.created * 1000).toLocaleString(undefined, {
                  dateStyle: "medium",
                  timeStyle: "short",
                })}
              </DetailRow>
            ) : null}
            <DetailRow label="Shared in">
              {info.status === "loading" ? (
                <Spinner size="xs" tone="muted" />
              ) : shares.length === 0 ? (
                <span className="text-muted-foreground">
                  {info.status === "error" ? "Couldn't load where it's shared." : "Nowhere yet"}
                </span>
              ) : (
                <ul className="flex flex-col gap-1">
                  {shares.map(([channel, messages]) => {
                    const conversation = directory.conversationsById.get(channel);
                    const ts = messages[0]?.ts;
                    return (
                      <li key={channel}>
                        <button
                          type="button"
                          className="flex cursor-pointer items-center gap-1.5 text-left text-info-foreground hover:underline"
                          onClick={() => {
                            onClose();
                            openConversation(channel, ts ?? null);
                          }}
                        >
                          {conversation ? (
                            <ConversationIcon conversation={conversation} users={directory.users} />
                          ) : null}
                          {conversation
                            ? conversationName(conversation, directory.users, me)
                            : "A conversation you're not in"}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </DetailRow>
          </dl>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={() => void downloadSlackFile(file)}>
            <DownloadIcon />
            Download
          </Button>
          <Button onClick={onClose}>Done</Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
