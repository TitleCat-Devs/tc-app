import { ArrowUpIcon, FileIcon, HashIcon, LockIcon, PaperclipIcon, XIcon } from "lucide-react";
import { useRef, useState, type KeyboardEvent } from "react";

import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Label } from "~/components/ui/label";
import { cn } from "~/lib/utils";

import { searchEmoji } from "./emoji";
import { useSlack } from "./slackContext";
import {
  autocompleteAt,
  encodeOutgoing,
  formatFileSize,
  userDisplayName,
  type ComposerToken,
} from "./slackLogic";
import { listKey, sendMessage, type ListTarget } from "./slackStore";
import { SlackAvatar } from "./SlackAvatar";

interface Draft {
  readonly text: string;
  readonly tokens: ReadonlyArray<ComposerToken>;
}

// Unsent text per conversation and thread, kept while the page stays loaded.
const drafts = new Map<string, Draft>();

/** Replaces a composer's unsent text; a composer mounted after this starts with it. */
export function seedComposerDraft(target: ListTarget, text: string) {
  drafts.set(listKey(target), { text, tokens: [] });
}

interface Attachment {
  readonly id: number;
  readonly file: File;
}

let attachmentSequence = 0;
const nextAttachmentId = () => ++attachmentSequence;

interface Candidate {
  readonly key: string;
  readonly insert: string;
  readonly token: string | null;
  readonly label: string;
  readonly detail: string | null;
  readonly icon:
    | { readonly kind: "user"; readonly image: string | undefined }
    | { readonly kind: "channel"; readonly isPrivate: boolean }
    | { readonly kind: "emoji"; readonly glyph: string };
}

const MAX_CANDIDATES = 8;

export function SlackComposer({
  target,
  placeholder,
  broadcastLabel,
  autoFocus = false,
}: {
  readonly target: ListTarget;
  readonly placeholder: string;
  readonly autoFocus?: boolean;
  /** Shown for thread replies: "Also send to #channel". */
  readonly broadcastLabel?: string;
}) {
  const { directory } = useSlack();
  const key = listKey(target);
  const [draft, setDraftState] = useState<Draft>(() => drafts.get(key) ?? { text: "", tokens: [] });
  const [caret, setCaret] = useState(draft.text.length);
  const [highlight, setHighlight] = useState(0);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const [files, setFiles] = useState<ReadonlyArray<Attachment>>([]);
  const [broadcast, setBroadcast] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const setDraft = (next: Draft) => {
    drafts.set(key, next);
    setDraftState(next);
  };

  const query = autocompleteAt(draft.text, caret);
  const activeQuery = query !== null && query.start !== dismissedAt ? query : null;
  const candidates =
    activeQuery === null ? [] : findCandidates(activeQuery.trigger, activeQuery.query);
  const open = candidates.length > 0;

  function findCandidates(trigger: "@" | "#" | ":", text: string): Candidate[] {
    const needle = text.toLowerCase();
    if (trigger === ":") {
      return searchEmoji(needle, MAX_CANDIDATES).map(([name, glyph]) => ({
        key: name,
        insert: `:${name}:`,
        token: null,
        label: `:${name}:`,
        detail: null,
        icon: { kind: "emoji", glyph },
      }));
    }
    if (trigger === "#") {
      return directory.conversations
        .filter(
          (conversation) =>
            !conversation.is_im &&
            !conversation.is_mpim &&
            conversation.name?.toLowerCase().includes(needle),
        )
        .slice(0, MAX_CANDIDATES)
        .map((conversation) => ({
          key: conversation.id,
          insert: `#${conversation.name}`,
          token: `<#${conversation.id}>`,
          label: conversation.name ?? conversation.id,
          detail: null,
          icon: { kind: "channel", isPrivate: conversation.is_private === true },
        }));
    }
    const matches: Candidate[] = [];
    for (const user of directory.users.values()) {
      if (user.deleted) continue;
      const name = userDisplayName(user) ?? user.name;
      const haystack = `${name} ${user.real_name ?? ""} ${user.name}`.toLowerCase();
      if (!haystack.includes(needle)) continue;
      matches.push({
        key: user.id,
        insert: `@${name}`,
        token: `<@${user.id}>`,
        label: name,
        detail: user.real_name && user.real_name !== name ? user.real_name : null,
        icon: { kind: "user", image: user.profile?.image_48 },
      });
      if (matches.length === MAX_CANDIDATES) break;
    }
    return matches;
  }

  const pick = (candidate: Candidate) => {
    if (activeQuery === null) return;
    const before = draft.text.slice(0, activeQuery.start);
    const after = draft.text.slice(caret);
    const inserted = `${candidate.insert} `;
    const tokens =
      candidate.token === null
        ? draft.tokens
        : [...draft.tokens, { label: candidate.insert, token: candidate.token }];
    setDraft({ text: before + inserted + after.replace(/^ /, ""), tokens });
    const position = before.length + inserted.length;
    setCaret(position);
    setHighlight(0);
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(position, position);
    });
  };

  const send = () => {
    const text = draft.text.trim();
    if (text === "" && files.length === 0) return;
    const encoded = encodeOutgoing(text, draft.tokens);
    if (files.length > 0) {
      files.forEach(({ file }, index) =>
        sendMessage(target, { text: index === 0 ? encoded : "", file }),
      );
    } else {
      sendMessage(target, { text: encoded, broadcast });
    }
    setDraft({ text: "", tokens: [] });
    setFiles([]);
    setBroadcast(false);
    setCaret(0);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (open) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        setHighlight((highlight + step + candidates.length) % candidates.length);
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        pick(candidates[Math.min(highlight, candidates.length - 1)]!);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setDismissedAt(activeQuery?.start ?? null);
        return;
      }
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      send();
    }
  };

  const addFiles = (list: FileList | null) => {
    if (list === null || list.length === 0) return;
    setFiles([...files, ...Array.from(list, (file) => ({ id: nextAttachmentId(), file }))]);
  };

  return (
    <div
      className="relative rounded-xl border bg-card shadow-xs focus-within:border-ring"
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes("Files")) event.preventDefault();
      }}
      onDrop={(event) => {
        if (event.dataTransfer.files.length === 0) return;
        event.preventDefault();
        addFiles(event.dataTransfer.files);
      }}
    >
      {open ? (
        <div
          role="listbox"
          aria-label="Suggestions"
          className="absolute inset-x-0 bottom-full z-20 mb-2 max-h-72 overflow-y-auto rounded-lg border bg-popover p-1 shadow-lg"
        >
          {candidates.map((candidate, index) => (
            <div
              key={candidate.key}
              role="option"
              aria-selected={index === highlight}
              tabIndex={-1}
              onMouseDown={(event) => {
                event.preventDefault();
                pick(candidate);
              }}
              onMouseEnter={() => setHighlight(index)}
              className={cn(
                "flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm",
                index === highlight && "bg-accent",
              )}
            >
              {candidate.icon.kind === "user" ? (
                <SlackAvatar size="sm" name={candidate.label} image={candidate.icon.image} />
              ) : candidate.icon.kind === "channel" ? (
                candidate.icon.isPrivate ? (
                  <LockIcon className="size-4 text-muted-foreground" />
                ) : (
                  <HashIcon className="size-4 text-muted-foreground" />
                )
              ) : (
                <span className="w-5 text-center">{candidate.icon.glyph}</span>
              )}
              <span className="truncate font-medium">{candidate.label}</span>
              {candidate.detail ? (
                <span className="truncate text-muted-foreground text-xs">{candidate.detail}</span>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
      {files.length > 0 ? (
        <div className="flex flex-wrap gap-2 px-3 pt-3">
          {files.map(({ id, file }) => (
            <span
              key={id}
              className="flex max-w-64 items-center gap-2 rounded-lg border bg-muted py-1 pr-1 pl-2 text-xs"
            >
              <FileIcon className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate">{file.name}</span>
              <span className="shrink-0 text-muted-foreground">{formatFileSize(file.size)}</span>
              <Button
                size="icon-micro"
                variant="ghost-muted"
                aria-label={`Remove ${file.name}`}
                onClick={() => setFiles(files.filter((attachment) => attachment.id !== id))}
              >
                <XIcon />
              </Button>
            </span>
          ))}
        </div>
      ) : null}
      <textarea
        ref={textareaRef}
        autoFocus={autoFocus}
        value={draft.text}
        rows={1}
        placeholder={placeholder}
        aria-label={placeholder}
        role="combobox"
        aria-expanded={open}
        aria-autocomplete="list"
        onChange={(event) => {
          setDraft({ text: event.currentTarget.value, tokens: draft.tokens });
          setCaret(event.currentTarget.selectionStart);
          setDismissedAt(null);
          setHighlight(0);
        }}
        onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
        onKeyDown={onKeyDown}
        onPaste={(event) => {
          if (event.clipboardData.files.length === 0) return;
          event.preventDefault();
          addFiles(event.clipboardData.files);
        }}
        className="field-sizing-content block max-h-60 min-h-11 w-full resize-none bg-transparent px-3.5 pt-3 pb-1 text-sm outline-none placeholder:text-muted-foreground"
      />
      <div className="flex items-center gap-2 px-2 pb-2">
        <input
          ref={fileInputRef}
          type="file"
          multiple
          hidden
          onChange={(event) => {
            addFiles(event.currentTarget.files);
            event.currentTarget.value = "";
          }}
        />
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label="Attach files"
          onClick={() => fileInputRef.current?.click()}
        >
          <PaperclipIcon />
        </Button>
        {broadcastLabel !== undefined && files.length === 0 ? (
          <Label>
            <Checkbox checked={broadcast} onCheckedChange={(checked) => setBroadcast(checked)} />
            {broadcastLabel}
          </Label>
        ) : null}
        <span className="flex-1" />
        {draft.text !== "" ? (
          <span className="hidden text-2xs text-muted-foreground sm:inline">
            <kbd className="font-sans font-medium">Enter</kbd> to send ·{" "}
            <kbd className="font-sans font-medium">Shift+Enter</kbd> for a new line
          </span>
        ) : null}
        <Button
          size="icon-xs"
          aria-label="Send"
          disabled={draft.text.trim() === "" && files.length === 0}
          onClick={send}
        >
          <ArrowUpIcon />
        </Button>
      </div>
    </div>
  );
}
