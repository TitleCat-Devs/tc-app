import {
  DownloadIcon,
  EllipsisIcon,
  ForwardIcon,
  PaperclipIcon,
  ReplyAllIcon,
  ReplyIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import { formatBytes } from "@t3tools/shared/formatBytes";

import { usePerson } from "../people/peopleDirectory";

import { Button } from "../../components/ui/button";
import { Group, GroupSeparator } from "../../components/ui/group";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import { cn } from "../../lib/utils";
import { formatMailDate, type ReplyMode } from "./compose";
import { getAttachment } from "./gmailApi";
import { downloadAttachment, MailAttachmentViewer } from "./MailAttachmentViewer";
import { prepareMailHtml } from "./mailHtml";
import { MailHtmlFrame } from "./MailHtmlFrame";

import {
  base64UrlToBase64,
  base64UrlToBytes,
  decodeBytes,
  displayName,
  type MailAddress,
  type MailAttachment,
  type ParsedMessage,
  splitQuotedText,
} from "./mime";
import { errorMessage } from "../errorMessage";
import type { ItemRef } from "../links/itemRef";
import { mailMessageItem, mailMessageKey } from "../selection/items";
import { SELECTED_ROW_CLASS, SelectMenuItem, useSelectable } from "../selection/useSelectable";

const NO_INLINE_IMAGES: ReadonlyMap<string, string> = new Map();

interface LoadedParts {
  readonly messageId: string;
  readonly inlineImages: ReadonlyMap<string, string>;
  readonly text: string | null;
  readonly html: string | null;
}

function initials(address: MailAddress | null) {
  const source = address ? displayName(address) : "?";
  const words = source
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .trim()
    .split(/\s+/);
  return (
    (words[0]?.[0] ?? "?") + (words.length > 1 ? (words.at(-1)?.[0] ?? "") : "")
  ).toUpperCase();
}

export function SenderAvatar({ address }: { readonly address: MailAddress | null }) {
  const photo = usePerson(address?.email)?.photo;
  const [failedPhoto, setFailedPhoto] = useState<string | null>(null);
  if (photo && photo !== failedPhoto) {
    return (
      <img
        aria-hidden
        alt=""
        src={photo}
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setFailedPhoto(photo)}
        className="size-8 shrink-0 rounded-full bg-primary/12 object-cover"
      />
    );
  }
  return (
    <span
      aria-hidden
      className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary/12 font-semibold text-primary text-xs"
    >
      {initials(address)}
    </span>
  );
}

function recipientLine(message: ParsedMessage, myEmail: string) {
  const name = (address: MailAddress) =>
    address.email.toLowerCase() === myEmail.toLowerCase() ? "me" : displayName(address);
  const to = message.to.map(name).join(", ");
  const cc = message.cc.map(name).join(", ");
  return [to && `to ${to}`, cc && `cc ${cc}`].filter(Boolean).join(" · ");
}

function needsFetch(message: ParsedMessage) {
  const html = message.content.html ?? "";
  return (
    message.content.pendingBodies.length > 0 ||
    message.content.attachments.some(
      (attachment) => attachment.contentId && html.includes(`cid:${attachment.contentId}`),
    )
  );
}

async function loadParts(message: ParsedMessage, signal: AbortSignal): Promise<LoadedParts> {
  let text = message.content.text;
  let html = message.content.html;
  for (const pending of message.content.pendingBodies) {
    const data = await getAttachment(message.id, pending.attachmentId, signal);
    const decoded = decodeBytes(base64UrlToBytes(data), pending.charset);
    if (pending.mimeType === "text/html") html ??= decoded;
    else text ??= decoded;
  }
  const inlineImages = new Map<string, string>();
  for (const attachment of message.content.attachments) {
    if (!attachment.contentId || !(html ?? "").includes(`cid:${attachment.contentId}`)) continue;
    const data =
      attachment.data ??
      (attachment.attachmentId
        ? await getAttachment(message.id, attachment.attachmentId, signal)
        : null);
    if (data) {
      inlineImages.set(
        attachment.contentId,
        `data:${attachment.mimeType};base64,${base64UrlToBase64(data)}`,
      );
    }
  }
  return { messageId: message.id, inlineImages, text, html };
}

export function MailMessageView({
  message,
  myEmail,
  expanded,
  showImages,
  onToggle,
  onReply,
  onBlockedImages,
  threadItem,
}: {
  readonly message: ParsedMessage;
  readonly myEmail: string;
  readonly expanded: boolean;
  /** The thread's one decision about remote images. */
  readonly showImages: boolean;
  readonly onToggle: () => void;
  readonly onReply: (mode: ReplyMode) => void;
  readonly onBlockedImages: (messageId: string, blocked: boolean) => void;
  /** The thread as a work item; a selected message links its session to it. */
  readonly threadItem: ItemRef | null;
}) {
  const date = formatMailDate(message.date);
  const selectKey = mailMessageKey(message.id);
  const buildSelection = () => mailMessageItem(message, { ref: threadItem });
  const selectable = useSelectable(selectKey, buildSelection);
  if (!expanded) {
    return (
      <button
        type="button"
        onClick={onToggle}
        onClickCapture={selectable.onClickCapture}
        data-selected={selectable.selected ? "" : undefined}
        className={cn(
          "flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-accent/60",
          selectable.selected && SELECTED_ROW_CLASS,
        )}
      >
        <SenderAvatar address={message.from} />
        <span className="min-w-0 truncate font-medium text-sm max-sm:flex-1 sm:w-40 sm:shrink-0">
          {message.from ? displayName(message.from) : "Unknown sender"}
        </span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground text-sm max-sm:hidden">
          {message.snippet}
        </span>
        <span className="shrink-0 text-muted-foreground text-xs tabular-nums">{date}</span>
      </button>
    );
  }
  return (
    <article
      onClickCapture={selectable.onClickCapture}
      data-selected={selectable.selected ? "" : undefined}
      className={cn("px-4 py-3", selectable.selected && SELECTED_ROW_CLASS)}
    >
      <header className="flex items-start gap-3">
        <SenderAvatar address={message.from} />
        <button type="button" onClick={onToggle} className="min-w-0 flex-1 text-left">
          <span className="block truncate text-sm">
            <span className="font-semibold">
              {message.from ? displayName(message.from) : "Unknown sender"}
            </span>
            {message.from?.name ? (
              <span className="text-muted-foreground"> &lt;{message.from.email}&gt;</span>
            ) : null}
          </span>
          <span className="block truncate text-muted-foreground text-xs">
            {recipientLine(message, myEmail)}
          </span>
        </button>
        <span className="shrink-0 pt-0.5 text-muted-foreground text-xs tabular-nums">{date}</span>
        <Button size="icon-xs" variant="ghost" aria-label="Reply" onClick={() => onReply("reply")}>
          <ReplyIcon />
        </Button>
        <Menu>
          <MenuTrigger render={<Button size="icon-xs" variant="ghost" aria-label="More actions" />}>
            <EllipsisIcon />
          </MenuTrigger>
          <MenuPopup align="end">
            <MenuItem onClick={() => onReply("reply")}>
              <ReplyIcon />
              Reply
            </MenuItem>
            <MenuItem onClick={() => onReply("replyAll")}>
              <ReplyAllIcon />
              Reply all
            </MenuItem>
            <MenuItem onClick={() => onReply("forward")}>
              <ForwardIcon />
              Forward
            </MenuItem>
            <SelectMenuItem itemKey={selectKey} build={buildSelection} />
          </MenuPopup>
        </Menu>
      </header>
      <div className="mt-3 sm:ps-11">
        <MessageBody message={message} showImages={showImages} onBlockedImages={onBlockedImages} />
        <AttachmentList message={message} myEmail={myEmail} />
      </div>
    </article>
  );
}

function MessageBody({
  message,
  showImages,
  onBlockedImages,
}: {
  readonly message: ParsedMessage;
  readonly showImages: boolean;
  readonly onBlockedImages: (messageId: string, blocked: boolean) => void;
}) {
  const [loaded, setLoaded] = useState<LoadedParts | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [showQuoted, setShowQuoted] = useState(false);
  const fetchParts = needsFetch(message);

  const startLoad = useEffectEvent((messageId: string, signal: AbortSignal) => {
    if (message.id !== messageId) return;
    loadParts(message, signal).then(setLoaded, (cause: unknown) => {
      if (!signal.aborted) setFailed(errorMessage(cause));
    });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches large bodies and cid images from Gmail
  useEffect(() => {
    if (!fetchParts) return;
    const controller = new AbortController();
    startLoad(message.id, controller.signal);
    return () => controller.abort();
  }, [fetchParts, message.id]);

  const parts =
    loaded?.messageId === message.id
      ? loaded
      : fetchParts && failed === null
        ? null
        : {
            messageId: message.id,
            inlineImages: NO_INLINE_IMAGES,
            text: message.content.text,
            html: message.content.html,
          };
  const prepared =
    parts?.html != null
      ? prepareMailHtml(parts.html, {
          showRemoteImages: showImages,
          inlineImages: parts.inlineImages,
        })
      : null;
  const blocked = !showImages && (prepared?.remoteImageCount ?? 0) > 0;
  const reportBlocked = useEffectEvent(onBlockedImages);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the reader shows one Show images bar for the whole thread
  useEffect(() => {
    reportBlocked(message.id, blocked);
    return () => reportBlocked(message.id, false);
  }, [message.id, blocked]);

  if (parts === null) {
    return <p className="text-muted-foreground text-sm">Loading message…</p>;
  }
  if (prepared !== null) return <MailHtmlFrame prepared={prepared} />;
  const { body, quoted } = splitQuotedText(parts.text ?? message.snippet);
  return (
    <div className="whitespace-pre-wrap text-sm leading-relaxed wrap-anywhere">
      {body}
      {quoted ? (
        <>
          <div className="mt-2">
            <Button
              size="micro"
              variant="secondary"
              aria-expanded={showQuoted}
              aria-label={showQuoted ? "Hide quoted text" : "Show quoted text"}
              onClick={() => setShowQuoted((value) => !value)}
            >
              <EllipsisIcon />
            </Button>
          </div>
          {showQuoted ? <div className="mt-2 text-muted-foreground">{quoted}</div> : null}
        </>
      ) : null}
    </div>
  );
}

function AttachmentList({
  message,
  myEmail,
}: {
  readonly message: ParsedMessage;
  readonly myEmail: string;
}) {
  const [opened, setOpened] = useState<MailAttachment | null>(null);
  const files = message.content.attachments.filter(
    (attachment) =>
      !attachment.inline ||
      !(message.content.html ?? "").includes(`cid:${attachment.contentId ?? ""}`),
  );
  if (files.length === 0) return null;
  return (
    <>
      <ul className="mt-4 flex flex-wrap gap-2" aria-label="Attachments">
        {files.map((attachment) => (
          <Group key={`${attachment.partId}:${attachment.filename}`} role="listitem">
            <Button size="sm" variant="outline" onClick={() => setOpened(attachment)}>
              <PaperclipIcon />
              <span className="max-w-56 truncate">{attachment.filename}</span>
              <span className="text-muted-foreground">{formatBytes(attachment.size)}</span>
            </Button>
            <GroupSeparator />
            <Button
              size="icon-sm"
              variant="outline"
              aria-label={`Download ${attachment.filename}`}
              onClick={() => void downloadAttachment(message.id, attachment)}
            >
              <DownloadIcon />
            </Button>
          </Group>
        ))}
      </ul>
      {opened === null ? null : (
        <MailAttachmentViewer
          message={message}
          attachment={opened}
          myEmail={myEmail}
          avatar={<SenderAvatar address={message.from} />}
          onClose={() => setOpened(null)}
        />
      )}
    </>
  );
}
