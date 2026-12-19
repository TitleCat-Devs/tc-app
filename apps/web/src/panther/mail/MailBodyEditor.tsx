import { Toolbar } from "@ui-sdk/react/toolbar";
import { ImageIcon, Link2Icon, PaperclipIcon, QuoteIcon } from "lucide-react";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";

import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Textarea } from "../../components/ui/textarea";
import { useStableCallback } from "../../hooks/useStableCallback";
import { cn, randomUUID } from "../../lib/utils";
import { mapLimit } from "../mapLimit";
import { PHOTO_TYPES } from "./compose";
import {
  changeQuote,
  changeSignature,
  editedBody,
  hasMailSignature,
  inlinePhotoIds,
  mailLink,
  previewMailHtml,
  splitDraftQuote,
  textFragment,
  writingText,
} from "./mailBody";
import { WritingTool } from "./MailComposerFields";
import { QuotedText } from "./QuotedText";
import { MailDriveButton, MailSignatureButton } from "./MailWritingActions";
import {
  type ComposeAttachment,
  type ComposeRequest,
  MAX_ATTACHMENT_BYTES,
  type PersonalFields,
} from "./personalDraft";

interface Props {
  readonly fields: PersonalFields;
  readonly readOnly: boolean;
  readonly autoFocus: boolean;
  readonly placement: ComposeRequest["placement"];
  readonly quote?: string | undefined;
  readonly onChange: (change: Partial<PersonalFields>) => void;
  readonly onError?: ((message: string) => void) | undefined;
  readonly readAttachment?: ((file: ComposeAttachment) => Promise<Uint8Array>) | undefined;
  readonly plainTextLimit?: number | undefined;
  readonly children: (tools: ReactNode, editing: boolean) => ReactNode;
}

interface LinkEdit {
  readonly label: string;
  readonly url: string;
  readonly existing?: HTMLAnchorElement;
}

function LinkForm({
  link,
  onApply,
  onCancel,
}: {
  readonly link: LinkEdit;
  readonly onApply: (label: string, url: string | null) => void;
  readonly onCancel: () => void;
}) {
  const [label, setLabel] = useState(link.label);
  const [url, setUrl] = useState(link.url);
  const href = mailLink(url);
  return (
    <form
      aria-label={link.existing ? "Edit link" : "Insert link"}
      className="mx-3 flex flex-wrap items-end gap-2 rounded-lg border p-2 text-xs"
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape") {
          event.preventDefault();
          onCancel();
        }
      }}
      onSubmit={(event) => {
        event.preventDefault();
        if (href) onApply(label.trim(), href);
      }}
    >
      <label className="flex min-w-32 flex-1 flex-col gap-1">
        Text to display
        <Input
          size="sm"
          autoFocus={!link.label}
          value={label}
          onChange={(event) => setLabel(event.currentTarget.value)}
        />
      </label>
      <label className="flex min-w-40 flex-1 flex-col gap-1">
        Web address
        <Input
          size="sm"
          placeholder="https://"
          autoFocus={!!link.label}
          autoComplete="off"
          value={url}
          spellCheck={false}
          aria-invalid={!!url && !href}
          onChange={(event) => setUrl(event.currentTarget.value)}
        />
      </label>
      <div className="ms-auto flex items-center gap-1">
        {link.existing ? (
          <Button
            size="sm"
            variant="ghost"
            type="button"
            onClick={() => onApply(label || link.label, null)}
          >
            Remove link
          </Button>
        ) : null}
        <Button size="sm" variant="ghost" type="button" onClick={onCancel}>
          Cancel
        </Button>
        <Button size="sm" type="submit" disabled={!href}>
          Apply
        </Button>
      </div>
      {url && !href ? (
        <p className="w-full text-destructive-foreground">Use an http, https or mailto address.</p>
      ) : null}
    </form>
  );
}

function selectedRange(editor: HTMLElement | null) {
  const selection = editor?.ownerDocument.getSelection();
  if (!editor || !selection?.rangeCount) return null;
  const range = selection.getRangeAt(0);
  return editor.contains(range.commonAncestorContainer) ? range.cloneRange() : null;
}

function afterNode(node: Node) {
  const caret = document.createRange();
  caret.setStartAfter(node);
  caret.collapse(true);
  return caret;
}

function showPhotos(editor: HTMLElement, urls: ReadonlyMap<string, string>) {
  for (const image of editor.querySelectorAll("img")) {
    const src = image.dataset.mailImage;
    const url = src && /^cid:/i.test(src) && urls.get(src.slice(4));
    if (url && image.src !== url) image.src = url;
  }
}

function fileAttachment(file: File): ComposeAttachment {
  return {
    key: randomUUID(),
    filename: file.name,
    mimeType: file.type || "application/octet-stream",
    size: file.size,
    file,
  };
}

function photoIsValid(file: File) {
  const image = new Image();
  const url = URL.createObjectURL(file);
  image.src = url;
  return image
    .decode()
    .then(
      () => true,
      () => false,
    )
    .finally(() => URL.revokeObjectURL(url));
}

export function MailBodyEditor({
  fields,
  readOnly,
  autoFocus,
  placement,
  quote,
  onChange,
  onError,
  readAttachment,
  plainTextLimit,
  children,
}: Props) {
  const { text, attachments } = fields;
  const textOnly = plainTextLimit !== undefined;
  const html = textOnly ? undefined : fields.html;
  const [link, setLink] = useState<LinkEdit | null>(null);
  const [loadingPhoto, setLoadingPhoto] = useState(false);
  const [showInline, setShowInline] = useState(false);
  const deferredPhotos =
    !showInline &&
    html &&
    attachments.some(
      ({ contentId, mimeType, source }) =>
        contentId && source?.attachmentId && !source.data && PHOTO_TYPES.includes(mimeType),
    );
  const [removedQuote, setRemovedQuote] = useState(false);
  const plain = useRef<HTMLTextAreaElement>(null);
  const rich = useRef<HTMLDivElement>(null);
  const quotePreview = useRef<HTMLDivElement>(null);
  const firstFocus = useRef(true);
  const selection = useRef<Range | null>(null);
  const lastHtml = useRef<string | undefined>(undefined);
  const nextCaret = useRef<number | Range | null>(null);
  const files = useRef<HTMLInputElement>(null);
  const photo = useRef<HTMLInputElement>(null);
  const urls = useRef(new Map<string, string>());
  const remembered = useRef(new Map<string, ComposeAttachment>());
  const editing = link !== null || loadingPhoto;
  const disabled = readOnly || editing;
  const hasQuote = !!quote && text.endsWith(quote);
  const plainQuote = !html && hasQuote ? quote : undefined;
  const richQuote = splitDraftQuote(html);
  const editorHtml = richQuote?.body ?? html;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- update the editable DOM only on external edits so typing keeps the caret and native undo.
  useLayoutEffect(() => {
    const editor = rich.current;
    if (editor && html && lastHtml.current !== html) {
      editor.innerHTML = previewMailHtml(editorHtml ?? "");
      showPhotos(editor, urls.current);
      selection.current = null;
      if (firstFocus.current && autoFocus && nextCaret.current === null) nextCaret.current = 0;
    }
    if (editor && !disabled && nextCaret.current !== null) {
      const caret = nextCaret.current;
      const current = editor.ownerDocument.getSelection();
      editor.focus();
      if (typeof caret === "number") {
        current?.collapse(editor, Math.min(caret, editor.childNodes.length));
      } else if (editor.contains(caret.commonAncestorContainer)) {
        current?.removeAllRanges();
        current?.addRange(caret);
      }
      selection.current = selectedRange(editor);
      nextCaret.current = null;
    }
    lastHtml.current = html;
    firstFocus.current = false;
  }, [autoFocus, disabled, editorHtml, html]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- preview only the editor's local files and Gmail MIME parts, and release their blob URLs with the draft.
  useEffect(() => {
    if (textOnly) return;
    let active = true;
    const loaded = new Map<string, string>();
    urls.current = loaded;
    void mapLimit(attachments, 3, async (attachment) => {
      const { contentId, file } = attachment;
      if (!active || !contentId) return;
      remembered.current.set(contentId, attachment);
      if (
        !PHOTO_TYPES.includes(attachment.mimeType) ||
        (!file && !attachment.source?.data && !showInline)
      )
        return;
      const blob =
        file ??
        (await readAttachment?.(attachment).then(
          (bytes) => new Blob([new Uint8Array(bytes)], { type: attachment.mimeType }),
          () => null,
        ));
      if (!active || !rich.current) return;
      if (!blob) return;
      loaded.set(contentId, URL.createObjectURL(blob));
      showPhotos(rich.current, loaded);
      if (quotePreview.current) showPhotos(quotePreview.current, loaded);
    });
    return () => {
      active = false;
      for (const url of loaded.values()) URL.revokeObjectURL(url);
    };
  }, [attachments, readAttachment, showInline, textOnly]);

  const updateBody = (
    body: Partial<PersonalFields>,
    photos?: ReturnType<typeof inlinePhotoIds>,
  ) => {
    const ids = photos === undefined ? inlinePhotoIds(body.html) : photos;
    const before = inlinePhotoIds(html);
    const next = attachments.filter(
      (item) => !item.contentId || ids.has(item.contentId) || !before.has(item.contentId),
    );
    for (const id of ids) {
      if (next.some((item) => item.contentId === id)) continue;
      // Native undo can restore an image after it was removed from the draft.
      const file = remembered.current.get(id);
      // An existing unresolved CID is part of the original HTML, not a new local upload.
      if (file) next.push(file);
    }
    const changed =
      next.length !== attachments.length || next.some((file, index) => file !== attachments[index]);
    onChange({ ...body, ...(changed ? { attachments: next } : {}) });
  };

  const commit = (editor: HTMLElement, added?: ComposeAttachment) => {
    const isRich = editor === rich.current;
    const { ids, ...body } = editedBody(editor, isRich ? richQuote?.quoted : undefined);
    if (isRich) lastHtml.current = body.html;
    if (added?.contentId) remembered.current.set(added.contentId, added);
    updateBody(body, ids);
  };

  const insert = (node: Node, attachment?: ComposeAttachment) => {
    const editor = rich.current;
    const textarea = plain.current;
    if (readOnly) return;
    if (textarea) {
      const root = document.createElement("div");
      root.append(textFragment(text.slice(0, textarea.selectionStart)), node);
      nextCaret.current = root.childNodes.length;
      root.append(textFragment(text.slice(textarea.selectionEnd), quote));
      commit(root, attachment);
    } else if (editor) {
      const range = selection.current;
      if (range && editor.contains(range.commonAncestorContainer)) {
        range.deleteContents();
        range.insertNode(node);
      } else {
        const before = editor.querySelector(".gmail_signature, .gmail_quote");
        if (before) before.before(node);
        else editor.append(node);
      }
      nextCaret.current = afterNode(node);
      commit(editor, attachment);
    }
  };

  const editLink = (target?: HTMLAnchorElement) => {
    if (disabled) return;
    const range = selectedRange(rich.current) ?? selection.current;
    const parent = range?.commonAncestorContainer;
    const anchor =
      target ??
      (parent instanceof Element ? parent : parent?.parentElement)?.closest<HTMLAnchorElement>(
        "a[href]",
      );
    const element = plain.current;
    if (anchor && rich.current?.contains(anchor)) {
      setLink({
        existing: anchor,
        label: anchor.textContent ?? "",
        url: anchor.getAttribute("href") ?? "",
      });
    } else {
      selection.current = range;
      const label = element
        ? text.slice(element.selectionStart, element.selectionEnd)
        : (range?.toString() ?? "");
      setLink({ label, url: mailLink(label) ?? "" });
    }
  };

  const applyLink = (label: string, url: string | null) => {
    if (url && !mailLink(url)) return onError?.("Choose a valid link.");
    const current = link?.existing;
    if (current && rich.current?.contains(current)) {
      if (label && label !== current.textContent) {
        current.replaceChildren(label, ...current.querySelectorAll("img"));
      }
      const after = url ? current : current.lastChild;
      if (url) current.setAttribute("href", url);
      else current.replaceWith(...current.childNodes);
      if (after) nextCaret.current = afterNode(after);
      commit(rich.current);
    } else if (url) {
      const anchor = document.createElement("a");
      anchor.textContent = label || url;
      anchor.setAttribute("href", url);
      insert(anchor);
    }
    setLink(null);
  };

  const withinLimit = (added: readonly ComposeAttachment[]) => {
    if (
      [...attachments, ...added].reduce((total, item) => total + item.size, 0) <=
      MAX_ATTACHMENT_BYTES
    )
      return true;
    onError?.("Attachments and photos must total 12 MB or less.");
    return false;
  };

  const insertPhoto = useStableCallback((item: ComposeAttachment, valid: boolean) => {
    if (!plain.current && !rich.current) return;
    setLoadingPhoto(false);
    if (!valid) return onError?.("Choose a JPEG, PNG, GIF or WebP photo.");
    if (!withinLimit([item])) return;
    const image = document.createElement("img");
    image.alt = item.filename;
    const contentId = `${item.key}@panther`;
    image.dataset.mailImage = `cid:${contentId}`;
    insert(image, { ...item, contentId });
  });

  const addPhoto = (file: File) => {
    if (disabled) return;
    const item = fileAttachment(file);
    if (!withinLimit([item])) return;
    if (!PHOTO_TYPES.includes(file.type) || !file.size) return insertPhoto(item, false);
    selection.current = selectedRange(rich.current) ?? selection.current;
    setLoadingPhoto(true);
    void photoIsValid(file).then((valid) => insertPhoto(item, valid));
  };

  return (
    <>
      <div
        className={cn(
          "flex min-h-0 flex-col gap-1 py-2 text-sm leading-6",
          placement === "standalone" && "flex-1",
        )}
      >
        <div
          className="min-h-0 flex-1 overflow-y-auto rounded-lg px-0.5 focus-within:ring-2 focus-within:ring-inset focus-within:ring-ring has-[[style*='color:'],font[color]]:bg-white has-[[style*='color:'],font[color]]:text-black has-[[style*='color:'],font[color]]:scheme-light @lg/reader:px-1.5 pointer-coarse:text-base"
          onKeyDown={(event) => {
            if (editing) event.stopPropagation();
            if (!textOnly && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
              event.preventDefault();
              event.stopPropagation();
              editLink();
            }
          }}
        >
          {html ? (
            <div
              ref={rich}
              role="textbox"
              aria-label="Message"
              aria-multiline="true"
              aria-readonly={disabled}
              contentEditable={!disabled}
              spellCheck
              className={cn(
                "overflow-y-auto px-3 py-1.5 whitespace-pre-wrap outline-none wrap-anywhere [&_a]:cursor-pointer [&_a]:text-primary [&_a]:underline [&_img]:inline-block [&_img]:max-h-80 [&_img]:max-w-full [&_img]:object-contain [&_ol]:list-inside [&_ol]:list-decimal [&_ul]:list-inside [&_ul]:list-disc",
                placement === "standalone" ? "min-h-84 max-h-96" : "max-h-64 min-h-48",
              )}
              onInput={(event) => commit(event.currentTarget)}
              onBlur={(event) => {
                selection.current = selectedRange(event.currentTarget) ?? selection.current;
              }}
              onClick={(event) => {
                const anchor = event.target instanceof Element && event.target.closest("a");
                if (!anchor) return;
                event.preventDefault();
                editLink(anchor);
              }}
              onPaste={(event) => {
                event.preventDefault();
                const file = event.clipboardData.files[0];
                if (file) addPhoto(file);
                else
                  event.currentTarget.ownerDocument.execCommand(
                    "insertText",
                    false,
                    event.clipboardData.getData("text/plain"),
                  );
              }}
              onDrop={(event) => event.preventDefault()}
            />
          ) : (
            <Textarea
              ref={plain}
              unstyled
              rows={placement === "standalone" ? 14 : 8}
              value={plainQuote ? text.slice(0, -plainQuote.length) : text}
              maxLength={plainTextLimit}
              autoFocus={autoFocus}
              aria-label="Message"
              placeholder="Write a message…"
              readOnly={disabled}
              spellCheck
              onPaste={(event) => {
                const file = event.clipboardData.files[0];
                if (!file || textOnly) return;
                event.preventDefault();
                addPhoto(file);
              }}
              onChange={(event) =>
                onChange({ text: event.currentTarget.value + (plainQuote ?? "") })
              }
              onFocus={(event) => {
                if (firstFocus.current && text.startsWith("\n"))
                  event.currentTarget.setSelectionRange(0, 0);
                firstFocus.current = false;
              }}
            />
          )}
        </div>
        {plainQuote || richQuote ? (
          <div className="px-3 @lg/reader:px-4">
            <QuotedText>
              {() => (
                <div
                  className="max-h-48 overflow-auto whitespace-pre-wrap wrap-anywhere [&_a]:text-primary [&_a]:underline [&_img]:max-w-full"
                  ref={(node) => {
                    quotePreview.current = node;
                    if (node && richQuote) showPhotos(node, urls.current);
                  }}
                  {...(richQuote
                    ? { dangerouslySetInnerHTML: { __html: previewMailHtml(richQuote.quoted) } }
                    : { children: plainQuote?.trimStart() })}
                />
              )}
            </QuotedText>
          </div>
        ) : null}
        {deferredPhotos ? (
          <Button
            size="xs"
            variant="ghost"
            className="self-start"
            onClick={() => setShowInline(true)}
          >
            <ImageIcon /> Show inline images
          </Button>
        ) : null}
        {link && !readOnly ? (
          <LinkForm
            link={link}
            onApply={applyLink}
            onCancel={() => {
              setLink(null);
              if (rich.current) nextCaret.current = selection.current ?? 0;
              else plain.current?.focus();
            }}
          />
        ) : null}
      </div>
      {children(
        textOnly ? null : (
          <Toolbar
            aria-label="Writing tools"
            className="flex flex-wrap items-center gap-0.5 pointer-coarse:gap-2 sm:pointer-coarse:gap-3 @max-[27rem]/composer:order-first @max-[27rem]/composer:w-full @max-[27rem]/composer:justify-between"
          >
            <WritingTool
              label="Attach files"
              tooltip="Attach files (12 MB total)"
              disabled={disabled}
              onClick={() => files.current?.click()}
            >
              <PaperclipIcon />
            </WritingTool>
            <input
              ref={files}
              type="file"
              aria-label="Choose attachments"
              disabled={disabled}
              multiple
              hidden
              onChange={(event) => {
                const added = Array.from(event.currentTarget.files ?? [], fileAttachment);
                event.currentTarget.value = "";
                if (added.length && withinLimit(added))
                  onChange({ attachments: [...attachments, ...added] });
              }}
            />
            <WritingTool
              label="Insert link"
              tooltip="Insert or edit link (⌘ K or Ctrl K)"
              disabled={disabled}
              onClick={() => editLink()}
            >
              <Link2Icon />
            </WritingTool>
            <MailDriveButton disabled={disabled} onInsert={applyLink} />
            <WritingTool
              label="Insert photo"
              disabled={disabled}
              onClick={() => photo.current?.click()}
            >
              <ImageIcon />
            </WritingTool>
            <input
              ref={photo}
              type="file"
              aria-label="Choose a photo"
              accept={PHOTO_TYPES.join(",")}
              disabled={disabled}
              hidden
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) addPhoto(file);
              }}
            />
            <MailSignatureButton
              sender={fields.from}
              disabled={disabled}
              hasSignature={hasMailSignature(html)}
              onInsert={(signature, from) => {
                if (signature === undefined) return onChange({ from });
                if (signature && !writingText(fields, quote).trim()) nextCaret.current = 0;
                updateBody({ ...changeSignature(fields, signature, quote), from });
              }}
            />
            {quote && (removedQuote || hasQuote) ? (
              <WritingTool
                label={hasQuote ? "Remove quoted message" : "Restore quoted message"}
                pressed={hasQuote}
                disabled={disabled}
                onClick={() => {
                  updateBody(changeQuote(fields, quote, hasQuote));
                  setRemovedQuote(hasQuote);
                }}
              >
                <QuoteIcon />
              </WritingTool>
            ) : null}
          </Toolbar>
        ),
        editing,
      )}
    </>
  );
}
