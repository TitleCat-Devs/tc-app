import {
  ChevronDownIcon,
  DownloadIcon,
  EllipsisIcon,
  ForwardIcon,
  PaperclipIcon,
  ReplyAllIcon,
  ReplyIcon,
} from "lucide-react";
import { type ReactNode, useContext, useEffect, useEffectEvent, useState } from "react";

import { formatBytes } from "@t3tools/shared/formatBytes";

import { mapLimit } from "../mapLimit";
import { PersonAvatar } from "../people/PersonAvatar";
import { usePerson } from "../people/peopleDirectory";
import { MessageRecordLinks } from "../records/MessageRecordLinks";

import { Button } from "../../components/ui/button";
import { Group, GroupSeparator } from "../../components/ui/group";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { cn } from "../../lib/utils";
import { formatMailDate, replyEnvelope, type ReplyMode } from "./compose";
import { getAttachment } from "./gmailApi";
import { AddMailFile, downloadAttachment, MailAttachmentViewer } from "./MailAttachmentViewer";
import { mailLinks, prepareMailHtml } from "./mailHtml";
import { MailHtmlFrame } from "./MailHtmlFrame";
import { MailImageContext, ShowMailImages } from "./MailReaderLayout";
import { useMailto } from "./NewMailDialog";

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

export type MailImage = string | ((signal: AbortSignal) => Promise<string>);

interface LoadedParts {
  readonly messageId: string;
  readonly text: string | null;
  readonly html: string | null;
}

export function SenderAvatar({ address }: { readonly address: MailAddress | null }) {
  const photo = usePerson(address?.email)?.photo;
  return <PersonAvatar name={address ? displayName(address) : "?"} photo={photo} />;
}

function recipientLine(message: ParsedMessage, myEmail: string) {
  const name = (address: MailAddress) =>
    address.email.toLowerCase() === myEmail.toLowerCase() ? "me" : displayName(address);
  const to = message.to.map(name).join(", ");
  const cc = message.cc.map(name).join(", ");
  return [to && `To ${to}`, cc && `Cc ${cc}`].filter(Boolean).join(" · ");
}

function gmailImages(message: ParsedMessage) {
  const images = new Map<string, MailImage>();
  for (const { contentId, mimeType, attachmentId, data } of message.content.attachments) {
    if (!contentId || !mimeType.startsWith("image/")) continue;
    const url = (value: string) => `data:${mimeType};base64,${base64UrlToBase64(value)}`;
    if (data) images.set(contentId, url(data));
    else if (attachmentId)
      images.set(contentId, async (signal) =>
        url(await getAttachment(message.id, attachmentId, signal)),
      );
  }
  return images;
}

async function loadBody(message: ParsedMessage, signal: AbortSignal): Promise<LoadedParts> {
  let text = message.content.text;
  let html = message.content.html;
  for (const pending of message.content.pendingBodies) {
    if (html !== null || (pending.mimeType === "text/plain" && text !== null)) continue;
    const data = await getAttachment(message.id, pending.attachmentId, signal);
    const decoded = decodeBytes(base64UrlToBytes(data), pending.charset);
    if (pending.mimeType === "text/html") html ??= decoded;
    else text ??= decoded;
    signal.throwIfAborted();
  }
  return { messageId: message.id, text, html };
}

const briefDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });

export function MessageHeader({
  sender,
  fallback,
  date,
  recipients,
  snippet,
  sources,
  expanded,
  onToggle,
  children,
}: {
  readonly sender: MailAddress | null;
  readonly fallback?: string;
  readonly date: Date;
  readonly recipients: string;
  readonly snippet: string;
  readonly sources?: readonly string[] | undefined;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly children?: ReactNode;
}) {
  const name = sender ? displayName(sender) : fallback || "Unknown sender";
  const timestamp = formatMailDate(date);
  return (
    <header className="flex items-start gap-1">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={onToggle}
        className="group/message flex min-h-11 min-w-0 flex-1 cursor-pointer items-start gap-1.5 @sm/reader:gap-2.5 rounded-md text-start outline-ring hover:bg-accent/40 focus-visible:outline-2 @lg/reader:gap-3"
      >
        <span className="pt-0.5">
          <SenderAvatar address={sender} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex flex-wrap items-baseline gap-x-1.5">
            <span className={cn("text-sm font-semibold", expanded ? "wrap-anywhere" : "truncate")}>
              {name}
            </span>
            {expanded && sender?.name && (
              <span className="text-muted-foreground text-xs wrap-anywhere">{sender.email}</span>
            )}
          </span>
          {expanded ? (
            recipients && (
              <span className="text-muted-foreground text-xs wrap-anywhere">{recipients}</span>
            )
          ) : (
            <span className="truncate text-muted-foreground text-xs">{snippet}</span>
          )}
          {sources?.length ? (
            <span className="text-muted-foreground text-xs wrap-anywhere">
              Shared by {sources.join(", ")}
            </span>
          ) : null}
          {expanded && (
            <span className="text-balance text-muted-foreground text-xs tabular-nums @xl/reader:hidden">
              {timestamp}
            </span>
          )}
        </span>
        <span
          className={cn(
            "shrink-0 pt-0.5 text-muted-foreground text-xs tabular-nums",
            expanded && "hidden @xl/reader:block",
          )}
        >
          <span className="hidden @xl/reader:inline">{timestamp}</span>
          <span className="@xl/reader:hidden">{briefDate.format(date)}</span>
        </span>
        <ChevronDownIcon
          aria-hidden
          className="mt-0.5 size-4 shrink-0 text-muted-foreground group-aria-expanded/message:rotate-180 group-hover/message:text-foreground"
        />
      </button>
      {children}
    </header>
  );
}

export function MailMessageView({
  children,
  message,
  myEmail,
  myEmails,
  expanded,
  onToggle,
  onReply,
}: {
  readonly children?: ReactNode;
  readonly message: ParsedMessage;
  readonly myEmail: string;
  readonly myEmails: readonly string[];
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly onReply: (mode: ReplyMode) => void;
}) {
  const canReplyAll = expanded && replyEnvelope(message, "replyAll", myEmails).cc.length > 0;
  return (
    <article className="py-3 @lg/reader:py-4">
      <MessageHeader
        sender={message.from}
        date={message.date}
        recipients={recipientLine(message, myEmail)}
        snippet={message.snippet}
        expanded={expanded}
        onToggle={onToggle}
      >
        {expanded && (
          <div className="-mt-1 flex items-center">
            <SharedTooltipTrigger
              label="Reply to this message"
              render={
                <Button
                  size="icon-sm"
                  variant="ghost-muted"
                  aria-label="Reply"
                  onClick={() => onReply("reply")}
                />
              }
            >
              <ReplyIcon />
            </SharedTooltipTrigger>
            <Menu>
              <SharedTooltipTrigger
                label={canReplyAll ? "Reply all or forward" : "Forward"}
                render={
                  <MenuTrigger
                    render={
                      <Button size="icon-sm" variant="ghost-muted" aria-label="More actions" />
                    }
                  />
                }
              >
                <EllipsisIcon />
              </SharedTooltipTrigger>
              <MenuPopup align="end">
                {canReplyAll && (
                  <MenuItem onClick={() => onReply("replyAll")}>
                    <ReplyAllIcon />
                    Reply all
                  </MenuItem>
                )}
                <MenuItem onClick={() => onReply("forward")}>
                  <ForwardIcon />
                  Forward
                </MenuItem>
              </MenuPopup>
            </Menu>
          </div>
        )}
      </MessageHeader>
      {expanded && (
        <div className="mt-3 @lg/reader:ps-11">
          <MessageBody message={message} myEmail={myEmail} />
          {children}
        </div>
      )}
    </article>
  );
}

function MessageBody({
  message,
  myEmail,
}: {
  readonly message: ParsedMessage;
  readonly myEmail: string;
}) {
  const [loaded, setLoaded] = useState<LoadedParts | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const fetchParts = message.content.pendingBodies.length > 0 && message.content.html === null;

  const startLoad = useEffectEvent((messageId: string, signal: AbortSignal) => {
    if (message.id !== messageId) return;
    loadBody(message, signal).then(setLoaded, (cause: unknown) => {
      if (!signal.aborted) setFailed(errorMessage(cause));
    });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches separately stored message text from Gmail
  useEffect(() => {
    if (!fetchParts) return;
    const controller = new AbortController();
    startLoad(message.id, controller.signal);
    return () => controller.abort();
  }, [fetchParts, message.id]);

  const parts = loaded?.messageId === message.id ? loaded : message.content;
  if (fetchParts && failed === null && parts.html === null && parts.text === null) {
    return (
      <p className="text-muted-foreground text-sm" aria-busy="true">
        {message.snippet || "Loading message…"}
      </p>
    );
  }
  return (
    <MailContent
      messageId={message.id}
      html={parts.html}
      text={parts.text ?? message.snippet}
      inspectRecords={parts.text !== null || !!parts.html}
      images={gmailImages(message)}
    >
      {(inline) => <AttachmentList message={message} myEmail={myEmail} inline={inline} />}
    </MailContent>
  );
}

export function MailContent({
  messageId,
  html,
  text,
  images,
  inspectRecords,
  children,
}: {
  readonly messageId: string;
  readonly html: string | null | undefined;
  readonly text: string;
  readonly images: ReadonlyMap<string, MailImage>;
  readonly inspectRecords: boolean;
  readonly children: (inline: ReadonlySet<string>) => ReactNode;
}) {
  const reader = useContext(MailImageContext);
  const [showHere, setShowHere] = useState(false);
  const showImages = reader?.showImages ?? showHere;
  const [loaded, setLoaded] = useState<ReadonlyMap<string, string | null>>(() => new Map());
  const resolved = new Map<string, string>();
  for (const [cid, image] of images) {
    const src = typeof image === "string" ? image : loaded.get(cid);
    if (src) resolved.set(cid, src);
  }
  const prepared = html?.trim()
    ? prepareMailHtml(html, {
        showRemoteImages: showImages,
        inlineImages: resolved,
        inspectRecords,
      })
    : null;
  const inline = new Set<string>();
  const pending: string[] = [];
  for (const cid of prepared?.contentIds ?? []) {
    if (!images.has(cid) || loaded.get(cid) === null) continue;
    inline.add(cid);
    if (!resolved.has(cid)) pending.push(cid);
  }
  const blocked = !showImages && (!!prepared?.remoteImageCount || pending.length > 0);
  const reportBlocked = useEffectEvent((id: string, value: boolean) =>
    reader?.reportBlockedImages(id, value),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- one image control follows the expanded messages in this reader
  useEffect(() => {
    reportBlocked(messageId, blocked);
    return () => reportBlocked(messageId, false);
  }, [messageId, blocked]);

  const loadImages = useEffectEvent((signal: AbortSignal) => {
    const results = new Map<string, string | null>();
    void mapLimit(pending, 2, async (cid) => {
      const load = images.get(cid);
      if (signal.aborted || typeof load !== "function") return;
      results.set(cid, await load(signal).catch(() => null));
    }).then(() => {
      if (!signal.aborted) setLoaded((previous) => new Map([...previous, ...results]));
    });
  });
  const request = showImages && pending.length ? JSON.stringify([messageId, pending]) : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- load only images referenced by the sanitized document, on request
  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    loadImages(controller.signal);
    return () => controller.abort();
  }, [request]);

  return (
    <>
      {prepared?.hasContent ? (
        <div className="space-y-2">
          <MessageRecordLinks source="email" records={prepared.records} />
          {!reader && blocked && <ShowMailImages onClick={() => setShowHere(true)} />}
          <MailHtmlFrame prepared={prepared} />
        </div>
      ) : text ? (
        <MailText text={text} inspectRecords={inspectRecords} />
      ) : (
        <p className="text-muted-foreground text-sm">No message text</p>
      )}
      {children(inline)}
    </>
  );
}

export function LinkedText({ text }: { readonly text: string }) {
  const { openMailto, dialog } = useMailto();
  const parts: ReactNode[] = [];
  let offset = 0;
  for (const link of mailLinks(text)) {
    parts.push(
      text.slice(offset, link.start),
      <a
        key={link.start}
        href={link.href}
        onClick={(event) => {
          if (openMailto(link.href)) event.preventDefault();
        }}
        target="_blank"
        rel="noopener noreferrer"
        className="text-info-foreground underline underline-offset-2"
      >
        {link.value}
      </a>,
    );
    offset = link.end;
  }
  parts.push(text.slice(offset));
  return (
    <>
      {parts}
      {dialog}
    </>
  );
}

export function MailText({
  text,
  inspectRecords = false,
}: {
  readonly text: string;
  readonly inspectRecords?: boolean;
}) {
  const [showQuoted, setShowQuoted] = useState(false);
  const { body, quoted } = splitQuotedText(text);
  return (
    <div className="space-y-2 whitespace-pre-wrap text-sm leading-6 wrap-anywhere">
      {inspectRecords ? <MessageRecordLinks source="email" text={body} /> : null}
      <div className="max-w-[72ch]">
        <LinkedText text={body} />
      </div>
      {quoted ? (
        <>
          <div className="mt-2">
            <Button
              size="compact"
              variant="ghost-muted"
              aria-expanded={showQuoted}
              aria-label={showQuoted ? "Hide quoted text" : "Show quoted text"}
              onClick={() => setShowQuoted((value) => !value)}
            >
              <EllipsisIcon className="size-4" />
              {showQuoted ? "Hide quoted text" : "Show quoted text"}
            </Button>
          </div>
          {showQuoted ? (
            <div className="max-w-[72ch] border-s-2 ps-3 text-muted-foreground">
              <LinkedText text={quoted} />
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

function AttachmentList({
  inline,
  message,
  myEmail,
}: {
  readonly inline: ReadonlySet<string>;
  readonly message: ParsedMessage;
  readonly myEmail: string;
}) {
  const [opened, setOpened] = useState<MailAttachment | null>(null);
  const files = message.content.attachments.filter(
    (attachment) =>
      !attachment.inline || !attachment.contentId || !inline.has(attachment.contentId),
  );
  if (files.length === 0) return null;
  return (
    <>
      <ul className="mt-4 flex flex-wrap gap-2" aria-label="Attachments">
        {files.map((attachment) => (
          <Group key={`${attachment.partId}:${attachment.filename}`} role="listitem">
            <SharedTooltipTrigger
              label={`Open ${attachment.filename}`}
              render={<Button size="sm" variant="outline" onClick={() => setOpened(attachment)} />}
            >
              <PaperclipIcon />
              <span className="max-w-[min(14rem,35cqi)] truncate">{attachment.filename}</span>
              <span className="text-muted-foreground text-xs">{formatBytes(attachment.size)}</span>
            </SharedTooltipTrigger>
            <GroupSeparator />
            <AddMailFile message={message} attachment={attachment} />
            <GroupSeparator />
            <SharedTooltipTrigger
              label={`Download ${attachment.filename}`}
              render={
                <Button
                  size="icon-sm"
                  variant="outline"
                  aria-label={`Download ${attachment.filename}`}
                  onClick={() => void downloadAttachment(message.id, attachment)}
                />
              }
            >
              <DownloadIcon />
            </SharedTooltipTrigger>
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
