import type { Editor, EditorOptions, JSONContent } from "@tiptap/core";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import {
  AlertCircleIcon,
  AtSignIcon,
  BoldIcon,
  ChevronDownIcon,
  CodeIcon,
  CodeXmlIcon,
  FileIcon,
  FileTextIcon,
  HashIcon,
  ItalicIcon,
  LinkIcon,
  ListIcon,
  ListOrderedIcon,
  LockIcon,
  PlusIcon,
  RotateCwIcon,
  SendHorizontalIcon,
  SmileIcon,
  StrikethroughIcon,
  TextQuoteIcon,
  TypeIcon,
  UnderlineIcon,
  UploadIcon,
  UsersIcon,
  XIcon,
  type LucideIcon,
} from "lucide-react";
import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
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
import { Label } from "~/components/ui/label";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemDetail,
  MenuPopup,
  MenuSeparator,
  MenuShortcut,
  MenuTrigger,
} from "~/components/ui/menu";
import { Textarea } from "~/components/ui/textarea";
import { toastManager } from "~/components/ui/toast";
import { Toggle } from "~/components/ui/toggle";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useStableCallback } from "~/hooks/useStableCallback";
import { cn, isMacPlatform } from "~/lib/utils";

import { customEmojiImage, emojiFor, useSlackEmoji } from "./emoji";
import { MAX_UPLOAD_BYTES, scheduleMessage, uploadToSlack, type SlackMessage } from "./slackApi";
import { setShowFormatting, useComposerPrefs } from "./slackComposerPrefs";
import { useSlack } from "./slackContext";
import { slackComposerExtensions } from "./slackEditorExtensions";
import { autocompleteAt, formatFileSize, userDisplayName } from "./slackLogic";
import {
  docToDraft,
  docToOutgoing,
  draftToDoc,
  messageRichText,
  mrkdwnToDoc,
  richTextToDoc,
  type MentionAttrs,
  type MentionResolver,
} from "./slackRichTextCompose";
import { readSlackSidebarPrefs, updateSlackSidebar, useSlackSidebar } from "./slackSidebarStore";
import { editMessage, listKey, sendMessage, type ListTarget } from "./slackStore";
import { useSlackUserGroups } from "./slackUserGroups";
import { SlackAvatar } from "./SlackAvatar";
import { SlackEmojiPopover } from "./SlackEmojiPicker";
import { reportFailure } from "./SlackSidebarMenus";

// Unsent content per conversation and thread, kept while the page stays loaded: the editor
// document, or seeded mrkdwn not yet opened. A readable copy is saved to the synced sidebar
// preference once typing pauses, for Drafts & sent on any device.
const drafts = new Map<string, JSONContent | string>();
const persistTimers = new Map<string, number>();
const PERSIST_DELAY_MS = 800;

/** Replaces a composer's unsent text; a composer mounted after this starts with it. */
export function seedComposerDraft(target: ListTarget, text: string) {
  drafts.set(listKey(target), text);
}

function persistDraft(key: string, doc: JSONContent, isEmoji: (name: string) => boolean) {
  window.clearTimeout(persistTimers.get(key));
  persistTimers.set(
    key,
    window.setTimeout(() => {
      persistTimers.delete(key);
      const { text, tokens } = docToDraft(doc, { isEmoji });
      updateSlackSidebar({ type: "setDraft", key, text, tokens, updatedAt: Date.now() });
    }, PERSIST_DELAY_MS),
  );
}

/** Forgets a composer's unsent text here and in the synced drafts, as after sending. */
export function discardComposerDraft(key: string) {
  window.clearTimeout(persistTimers.get(key));
  persistTimers.delete(key);
  drafts.delete(key);
  if (key in readSlackSidebarPrefs().drafts) {
    updateSlackSidebar({ type: "setDraft", key, text: "", tokens: [], updatedAt: Date.now() });
  }
}

/** Slack caps scheduling at 120 days ahead. */
const MAX_SCHEDULE_MS = 120 * 86_400_000;

const atNine = (from: Date, days: number) =>
  new Date(from.getFullYear(), from.getMonth(), from.getDate() + days, 9);

/** Slack's quick picks: tomorrow at 9, and next Monday at 9 unless that's tomorrow. */
function schedulePresets(now: Date) {
  const toMonday = (8 - now.getDay()) % 7 || 7;
  return [
    { label: "Tomorrow", date: atNine(now, 1) },
    ...(toMonday === 1 ? [] : [{ label: "Monday", date: atNine(now, toMonday) }]),
  ];
}

const scheduleLabel = (date: Date) =>
  date.toLocaleString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

const MOD = typeof navigator !== "undefined" && isMacPlatform(navigator.platform) ? "⌘" : "Ctrl+";
const SHIFT = MOD === "⌘" ? "⇧" : "Shift+";
const ALT = MOD === "⌘" ? "⌥" : "Alt+";

interface Upload {
  readonly id: number;
  readonly file: File;
  readonly title: string;
  readonly snippet: boolean;
  readonly status: "uploading" | "ready" | "failed";
  readonly progress: number;
  readonly fileId: string | null;
  readonly error: string | null;
  readonly controller: AbortController;
}

let uploadSequence = 0;
const nextUploadId = () => ++uploadSequence;

interface Suggestion {
  readonly trigger: "@" | "#" | ":";
  readonly query: string;
  /** Document range of the trigger and query, replaced by the pick. */
  readonly from: number;
  readonly to: number;
}

interface Candidate {
  readonly key: string;
  readonly label: string;
  readonly detail: string | null;
  readonly node: JSONContent;
  readonly icon:
    | { readonly kind: "user"; readonly image: string | undefined }
    | { readonly kind: "group" }
    | { readonly kind: "channel"; readonly isPrivate: boolean }
    | { readonly kind: "emoji"; readonly glyph: string | null; readonly url: string | null };
}

const MAX_CANDIDATES = 8;

/** The `@name`, `#channel` or `:emoji` being typed at the caret, outside code. */
function suggestionAt(editor: Editor): Suggestion | null {
  const { selection } = editor.state;
  if (!selection.empty) return null;
  const { $from } = selection;
  if ($from.parent.type.spec.code || editor.isActive("code")) return null;
  // Atoms count as one placeholder character, so offsets line up with document positions.
  const before = $from.parent.textBetween(0, $from.parentOffset, undefined, "￼");
  const match = autocompleteAt(before, before.length);
  if (match === null) return null;
  return {
    trigger: match.trigger,
    query: match.query,
    from: $from.start() + match.start,
    to: $from.pos,
  };
}

function hasContent(editor: Editor) {
  if (editor.state.doc.textContent.trim() !== "") return true;
  let atom = false;
  editor.state.doc.descendants((node) => {
    if (node.isInline && node.isAtom) atom = true;
    return !atom;
  });
  return atom;
}

type ComposerKey =
  | "enter"
  | "shift-enter"
  | "up"
  | "down"
  | "tab"
  | "escape"
  | "link"
  | "snippet"
  | "upload";

function composerKey(event: KeyboardEvent): ComposerKey | null {
  const mod = event.metaKey || event.ctrlKey;
  const letter = event.key.toLowerCase();
  if (mod && event.shiftKey && event.key === "Enter") return "snippet";
  if (mod && event.shiftKey && !event.altKey && letter === "u") return "link";
  if (mod && !event.shiftKey && !event.altKey && letter === "o") return "upload";
  if (mod || event.altKey) return null;
  switch (event.key) {
    case "Enter":
      return event.shiftKey ? "shift-enter" : "enter";
    case "ArrowUp":
      return event.shiftKey ? null : "up";
    case "ArrowDown":
      return event.shiftKey ? null : "down";
    case "Tab":
      return event.shiftKey ? null : "tab";
    case "Escape":
      return "escape";
    default:
      return null;
  }
}

const mentionNode = (attrs: MentionAttrs): JSONContent => ({ type: "slackMention", attrs });

export function SlackComposer({
  target,
  placeholder,
  broadcastLabel,
  autoFocus = false,
  edit,
}: {
  readonly target: ListTarget;
  readonly placeholder: string;
  readonly autoFocus?: boolean;
  /** Shown for thread replies; defaults to "Also send to #channel" or "Also send as direct message". */
  readonly broadcastLabel?: string;
  /** Edits this message of the user's instead of sending a new one. */
  readonly edit?: { readonly message: SlackMessage; readonly onDone: () => void };
}) {
  const { directory } = useSlack();
  const emoji = useSlackEmoji();
  const groups = useSlackUserGroups();
  const prefs = useComposerPrefs();
  const key = listKey(target);
  const saved = useSlackSidebar((state) => state.prefs.drafts[key]);
  const [uploads, setUploads] = useState<ReadonlyArray<Upload>>([]);
  const [broadcast, setBroadcast] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const [scheduleNow, setScheduleNow] = useState<Date | null>(null);
  const [dialog, setDialog] = useState<"schedule" | "snippet" | "link" | null>(null);
  const [plusOpen, setPlusOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const conversation = directory.conversationsById.get(target.channel);
  const isDirect = conversation?.is_im === true || conversation?.is_mpim === true;
  const threadBroadcastLabel =
    target.threadTs === null || edit !== undefined
      ? undefined
      : (broadcastLabel ??
        (isDirect
          ? "Also send as direct message"
          : `Also send to #${conversation?.name ?? "channel"}`));

  const isEmoji = (name: string) =>
    emoji.glyph(name) !== undefined || emoji.imageUrl(name) !== undefined;
  const names: MentionResolver = {
    user: (id) => userDisplayName(directory.users.get(id)),
    channel: (id) => directory.conversationsById.get(id)?.name,
    usergroup: (id) => groups.find((group) => group.id === id)?.handle,
    emoji: (name) => ({ glyph: emojiFor(name) ?? null, url: customEmojiImage(name) ?? null }),
  };

  const initialDoc = (): JSONContent | string => {
    if (edit !== undefined) {
      const rich = messageRichText(edit.message);
      return rich ? richTextToDoc(rich, names) : mrkdwnToDoc(edit.message.text ?? "", names);
    }
    const kept = drafts.get(key);
    if (kept !== undefined) return typeof kept === "string" ? mrkdwnToDoc(kept, names) : kept;
    return saved ? draftToDoc(saved, names) : "";
  };

  const onDocChange = useStableCallback((doc: JSONContent) => {
    setDismissedAt(null);
    setHighlight(0);
    if (edit !== undefined) return;
    drafts.set(key, doc);
    persistDraft(key, doc, isEmoji);
  });

  // Created once: useEditor pushes changed options into the editor on every render otherwise.
  const [editorOptions] = useState<Partial<EditorOptions>>(() => ({
    extensions: slackComposerExtensions(),
    content: initialDoc(),
    autofocus: autoFocus || edit !== undefined ? "end" : false,
    shouldRerenderOnTransaction: false,
    editorProps: {
      attributes: {
        "aria-label": placeholder,
        "aria-multiline": "true",
        role: "textbox",
        class:
          "max-h-60 min-h-6 overflow-y-auto whitespace-pre-wrap break-words px-3.5 py-2 text-sm outline-none",
      },
    },
    onUpdate: ({ editor: updated }) => onDocChange(updated.getJSON()),
  }));
  const editor = useEditor(editorOptions);

  const state = useEditorState({
    editor,
    selector: ({ editor: current }) => ({
      empty: current?.isEmpty ?? true,
      hasContent: current !== null && hasContent(current),
      suggestion: current === null ? null : suggestionAt(current),
      bold: current?.isActive("bold") ?? false,
      italic: current?.isActive("italic") ?? false,
      underline: current?.isActive("underline") ?? false,
      strike: current?.isActive("strike") ?? false,
      link: current?.isActive("link") ?? false,
      orderedList: current?.isActive("orderedList") ?? false,
      bulletList: current?.isActive("bulletList") ?? false,
      blockquote: current?.isActive("blockquote") ?? false,
      code: current?.isActive("code") ?? false,
      codeBlock: current?.isActive("codeBlock") ?? false,
    }),
  });

  const findCandidates = ({ trigger, query }: Suggestion): Candidate[] => {
    const needle = query.toLowerCase();
    if (trigger === ":") {
      return emoji.search(needle, MAX_CANDIDATES).map((match) => ({
        key: match.name,
        label: `:${match.name}:`,
        detail: null,
        node: { type: "slackEmoji", attrs: { ...match } },
        icon: { kind: "emoji", glyph: match.glyph, url: match.url },
      }));
    }
    if (trigger === "#") {
      return directory.conversations
        .filter(
          (channel) =>
            !channel.is_im && !channel.is_mpim && channel.name?.toLowerCase().includes(needle),
        )
        .slice(0, MAX_CANDIDATES)
        .map((channel) => ({
          key: channel.id,
          label: channel.name ?? channel.id,
          detail: null,
          node: mentionNode({ kind: "channel", id: channel.id, label: channel.name ?? channel.id }),
          icon: { kind: "channel", isPrivate: channel.is_private === true },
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
        label: name,
        detail: user.real_name && user.real_name !== name ? user.real_name : null,
        node: mentionNode({ kind: "user", id: user.id, label: name }),
        icon: { kind: "user", image: user.profile?.image_48 },
      });
      if (matches.length === MAX_CANDIDATES) break;
    }
    for (const group of groups) {
      if (matches.length >= MAX_CANDIDATES + 3) break;
      if (!`${group.handle} ${group.name}`.toLowerCase().includes(needle)) continue;
      matches.push({
        key: group.id,
        label: group.handle,
        detail: group.name,
        node: mentionNode({ kind: "usergroup", id: group.id, label: group.handle }),
        icon: { kind: "group" },
      });
    }
    if (!isDirect) {
      for (const [range, detail] of [
        ["here", "Notify every online member in this channel"],
        ["channel", "Notify everyone in this channel"],
        ["everyone", "Notify everyone in the workspace"],
      ] as const) {
        if (!range.startsWith(needle)) continue;
        matches.push({
          key: range,
          label: range,
          detail,
          node: mentionNode({ kind: "broadcast", id: range, label: range }),
          icon: { kind: "group" },
        });
      }
    }
    return matches;
  };

  const suggestion =
    state.suggestion !== null && state.suggestion.from !== dismissedAt ? state.suggestion : null;
  const candidates = suggestion === null ? [] : findCandidates(suggestion);
  const open = candidates.length > 0;

  const pick = (candidate: Candidate) => {
    if (editor === null || suggestion === null) return;
    editor
      .chain()
      .focus()
      .insertContentAt({ from: suggestion.from, to: suggestion.to }, [
        candidate.node,
        { type: "text", text: " " },
      ])
      .run();
    setHighlight(0);
  };

  const resetComposer = () => {
    editor?.commands.clearContent(true);
    discardComposerDraft(key);
    setUploads([]);
    setBroadcast(false);
  };

  const uploading = uploads.some((upload) => upload.status === "uploading");
  const failed = uploads.some((upload) => upload.status === "failed");
  const canSend = (state.hasContent || uploads.length > 0) && !uploading && !failed;

  const send = () => {
    if (editor === null || !canSend) return;
    const outgoing = docToOutgoing(editor.getJSON(), { isEmoji });
    if (edit !== undefined) {
      if (outgoing.text === "") return;
      edit.onDone();
      editMessage(target.channel, edit.message.ts, outgoing.text, outgoing.blocks).catch(
        (error: unknown) => reportFailure("Couldn't edit the message", error),
      );
      return;
    }
    const ready = uploads.flatMap((upload) =>
      upload.fileId === null ? [] : [{ id: upload.fileId, title: upload.title }],
    );
    if (ready.length > 0) {
      sendMessage(target, {
        text: outgoing.text,
        ...(outgoing.text === "" ? {} : { blocks: outgoing.blocks }),
        uploads: ready,
      });
    } else if (outgoing.text !== "") {
      sendMessage(target, { text: outgoing.text, blocks: outgoing.blocks, broadcast });
    } else {
      return;
    }
    resetComposer();
  };

  const schedule = async (date: Date) => {
    if (editor === null || !state.hasContent) return;
    const unsent = editor.getJSON();
    const outgoing = docToOutgoing(unsent, { isEmoji });
    const sentBroadcast = broadcast;
    resetComposer();
    const scheduled = await scheduleMessage({
      channel: target.channel,
      text: outgoing.text,
      blocks: outgoing.blocks,
      postAt: Math.floor(date.getTime() / 1000),
      ...(target.threadTs ? { threadTs: target.threadTs, broadcast: sentBroadcast } : {}),
    }).then(
      () => true,
      (error: unknown) => {
        reportFailure("Couldn't schedule the message", error);
        return false;
      },
    );
    if (!scheduled) {
      editor.commands.setContent(unsent, { emitUpdate: true });
      return;
    }
    toastManager.add({
      type: "success",
      title: `Scheduled for ${scheduleLabel(date)}`,
      description: "Find it under Drafts & sent, in Scheduled.",
    });
  };

  const handleKey = (pressed: ComposerKey): boolean => {
    if (editor === null) return false;
    if (open) {
      if (pressed === "up" || pressed === "down") {
        const step = pressed === "down" ? 1 : -1;
        setHighlight((highlight + step + candidates.length) % candidates.length);
        return true;
      }
      if (pressed === "enter" || pressed === "tab") {
        pick(candidates[Math.min(highlight, candidates.length - 1)]!);
        return true;
      }
      if (pressed === "escape") {
        setDismissedAt(suggestion?.from ?? null);
        return true;
      }
    }
    if (pressed === "escape" && edit !== undefined) {
      edit.onDone();
      return true;
    }
    if (pressed === "enter") {
      send();
      return true;
    }
    if (pressed === "shift-enter") {
      return editor.commands.first(({ commands }) => [
        () => commands.newlineInCode(),
        () => commands.splitListItem("listItem"),
        () => commands.liftEmptyBlock(),
        () => commands.splitBlock(),
      ]);
    }
    if (pressed === "link") setDialog("link");
    if (edit === undefined && pressed === "snippet") setDialog("snippet");
    if (edit === undefined && pressed === "upload") fileInputRef.current?.click();
    return pressed === "link" || pressed === "snippet" || pressed === "upload";
  };

  // Runs in the capture phase, before ProseMirror's own key handling, so a handled key never
  // reaches the editor (Enter sends instead of splitting the paragraph).
  const onEditorKeyDownCapture = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return;
    const pressed = composerKey(event);
    if (pressed !== null && handleKey(pressed)) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  const patchUpload = (id: number, patch: Partial<Upload>) => {
    setUploads((current) =>
      current.map((upload) => (upload.id === id ? { ...upload, ...patch } : upload)),
    );
  };

  const startUpload = (upload: Upload) => {
    uploadToSlack(upload.file, {
      ...(upload.snippet ? { snippetType: "text" } : {}),
      onProgress: (progress) => patchUpload(upload.id, { progress }),
      signal: upload.controller.signal,
    }).then(
      (fileId) => patchUpload(upload.id, { status: "ready", progress: 1, fileId }),
      (error: unknown) => {
        if (upload.controller.signal.aborted) return;
        patchUpload(upload.id, {
          status: "failed",
          error: error instanceof Error ? error.message : String(error),
        });
      },
    );
  };

  const addFiles = (files: ReadonlyArray<File>, snippet?: string) => {
    if (edit !== undefined) return;
    for (const file of files.filter((candidate) => candidate.size > MAX_UPLOAD_BYTES)) {
      toastManager.add({
        type: "error",
        title: `${file.name} is too large`,
        description: "Panther uploads files up to 25 MB. Share larger files from Slack.",
      });
    }
    const added = files
      .filter((file) => file.size <= MAX_UPLOAD_BYTES)
      .map((file): Upload => ({
        id: nextUploadId(),
        file,
        title: snippet ?? file.name,
        snippet: snippet !== undefined,
        status: "uploading",
        progress: 0,
        fileId: null,
        error: null,
        controller: new AbortController(),
      }));
    if (added.length === 0) return;
    setUploads((current) => [...current, ...added]);
    added.forEach(startUpload);
    editor?.commands.focus();
  };

  const retryUpload = (upload: Upload) => {
    const retried: Upload = {
      ...upload,
      status: "uploading",
      progress: 0,
      error: null,
      controller: new AbortController(),
    };
    setUploads((current) => current.map((item) => (item.id === upload.id ? retried : item)));
    startUpload(retried);
  };

  const removeUpload = (upload: Upload) => {
    upload.controller.abort();
    setUploads((current) => current.filter((item) => item.id !== upload.id));
  };

  const insertMentionTrigger = () => {
    if (editor === null) return;
    const { $from } = editor.state.selection;
    const before = $from.parent.textBetween(0, $from.parentOffset, undefined, "￼");
    editor
      .chain()
      .focus()
      .insertContent(before === "" || /\s$/.test(before) ? "@" : " @")
      .run();
  };

  const insertEmoji = (name: string) => {
    editor
      ?.chain()
      .focus()
      .insertContent([
        { type: "slackEmoji", attrs: { name, ...names.emoji(name) } },
        { type: "text", text: " " },
      ])
      .run();
  };

  const showFormatting = prefs.showFormatting;

  return (
    <div
      className="relative rounded-xl border bg-card shadow-xs focus-within:border-ring"
      onDragOver={(event) => {
        if (edit === undefined && event.dataTransfer.types.includes("Files")) {
          event.preventDefault();
        }
      }}
      onDropCapture={(event) => {
        if (edit !== undefined || event.dataTransfer.files.length === 0) return;
        event.preventDefault();
        event.stopPropagation();
        addFiles(Array.from(event.dataTransfer.files));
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
              <CandidateIcon candidate={candidate} />
              <span className="truncate font-medium">{candidate.label}</span>
              {candidate.detail ? (
                <span className="truncate text-muted-foreground text-xs">{candidate.detail}</span>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
      {showFormatting && editor !== null ? (
        <div
          role="toolbar"
          aria-label="Formatting"
          className="flex flex-wrap items-center gap-0.5 px-2 pt-1.5"
        >
          <FormatToggle
            label="Bold"
            shortcut={`${MOD}B`}
            icon={BoldIcon}
            pressed={state.bold}
            onPress={() => editor.chain().focus().toggleBold().run()}
          />
          <FormatToggle
            label="Italic"
            shortcut={`${MOD}I`}
            icon={ItalicIcon}
            pressed={state.italic}
            onPress={() => editor.chain().focus().toggleItalic().run()}
          />
          <FormatToggle
            label="Underline"
            shortcut={`${MOD}U`}
            icon={UnderlineIcon}
            pressed={state.underline}
            onPress={() => editor.chain().focus().toggleUnderline().run()}
          />
          <FormatToggle
            label="Strikethrough"
            shortcut={`${MOD}${SHIFT}X`}
            icon={StrikethroughIcon}
            pressed={state.strike}
            onPress={() => editor.chain().focus().toggleStrike().run()}
          />
          <ToolbarDivider />
          <FormatToggle
            label="Link"
            shortcut={`${MOD}${SHIFT}U`}
            icon={LinkIcon}
            pressed={state.link}
            onPress={() => setDialog("link")}
          />
          <FormatToggle
            label="Numbered list"
            shortcut={`${MOD}${SHIFT}7`}
            icon={ListOrderedIcon}
            pressed={state.orderedList}
            onPress={() => editor.chain().focus().toggleOrderedList().run()}
          />
          <FormatToggle
            label="Bulleted list"
            shortcut={`${MOD}${SHIFT}8`}
            icon={ListIcon}
            pressed={state.bulletList}
            onPress={() => editor.chain().focus().toggleBulletList().run()}
          />
          <ToolbarDivider />
          <FormatToggle
            label="Blockquote"
            shortcut={`${MOD}${SHIFT}9`}
            icon={TextQuoteIcon}
            pressed={state.blockquote}
            onPress={() => editor.chain().focus().toggleBlockquote().run()}
          />
          <FormatToggle
            label="Code"
            shortcut={`${MOD}${SHIFT}C`}
            icon={CodeIcon}
            pressed={state.code}
            onPress={() => editor.chain().focus().toggleCode().run()}
          />
          <FormatToggle
            label="Code block"
            shortcut={`${MOD}${ALT}${SHIFT}C`}
            icon={CodeXmlIcon}
            pressed={state.codeBlock}
            onPress={() => editor.chain().focus().toggleCodeBlock().run()}
          />
        </div>
      ) : null}
      {uploads.length > 0 ? (
        <div className="flex flex-wrap gap-2 px-3 pt-2">
          {uploads.map((upload) => (
            <UploadChip
              key={upload.id}
              upload={upload}
              onRemove={() => removeUpload(upload)}
              onRetry={() => retryUpload(upload)}
            />
          ))}
        </div>
      ) : null}
      <div className="relative">
        {state.empty ? (
          <span
            aria-hidden
            className="pointer-events-none absolute inset-x-3.5 top-2 truncate text-muted-foreground text-sm"
          >
            {placeholder}
          </span>
        ) : null}
        <EditorContent
          editor={editor}
          onKeyDownCapture={onEditorKeyDownCapture}
          onPasteCapture={(event) => {
            if (event.clipboardData.files.length === 0) return;
            event.preventDefault();
            event.stopPropagation();
            addFiles(Array.from(event.clipboardData.files));
          }}
        />
      </div>
      {threadBroadcastLabel !== undefined && uploads.length === 0 ? (
        <div className="px-3.5 pb-1">
          <Label>
            <Checkbox checked={broadcast} onCheckedChange={(checked) => setBroadcast(checked)} />
            {threadBroadcastLabel}
          </Label>
        </div>
      ) : null}
      <div className="flex items-center gap-0.5 px-2 pb-2">
        {edit === undefined ? (
          <>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              hidden
              onChange={(event) => {
                addFiles(Array.from(event.currentTarget.files ?? []));
                event.currentTarget.value = "";
              }}
            />
            <Menu open={plusOpen} onOpenChange={setPlusOpen}>
              <MenuTrigger
                render={
                  <Button
                    size="icon-xs-pill"
                    variant="ghost-muted"
                    aria-label={plusOpen ? "Close attach menu" : "Attach"}
                  />
                }
              >
                {plusOpen ? <XIcon /> : <PlusIcon />}
              </MenuTrigger>
              <MenuPopup side="top" align="start">
                <MenuItem onClick={() => setDialog("snippet")}>
                  <FileTextIcon />
                  Text snippet
                  <MenuShortcut>{`${MOD}${SHIFT}Enter`}</MenuShortcut>
                </MenuItem>
                <MenuItem onClick={() => fileInputRef.current?.click()}>
                  <UploadIcon />
                  Upload from your computer
                  <MenuShortcut>{`${MOD}O`}</MenuShortcut>
                </MenuItem>
              </MenuPopup>
            </Menu>
          </>
        ) : null}
        <BarTooltip label={showFormatting ? "Hide formatting" : "Show formatting"}>
          <Toggle
            size="xs"
            variant="ghost"
            aria-label="Formatting"
            pressed={showFormatting}
            onPressedChange={setShowFormatting}
          >
            <TypeIcon />
          </Toggle>
        </BarTooltip>
        <SlackEmojiPopover
          onPick={insertEmoji}
          trigger={<Button size="icon-xs" variant="ghost-muted" aria-label="Emoji" />}
        >
          <SmileIcon />
        </SlackEmojiPopover>
        <BarTooltip label="Mention someone">
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label="Mention someone"
            onClick={insertMentionTrigger}
          >
            <AtSignIcon />
          </Button>
        </BarTooltip>
        <span className="flex-1" />
        {edit !== undefined ? (
          <>
            <Button size="xs" variant="outline" onClick={edit.onDone}>
              Cancel
            </Button>
            <Button size="xs" disabled={!state.hasContent} onClick={send}>
              Save
            </Button>
          </>
        ) : (
          <div className="flex items-center">
            <Button size="icon-xs" aria-label="Send now" disabled={!canSend} onClick={send}>
              <SendHorizontalIcon />
            </Button>
            <Menu onOpenChange={(menuOpen) => setScheduleNow(menuOpen ? new Date() : null)}>
              <MenuTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label="Schedule for later"
                    disabled={!state.hasContent || uploads.length > 0}
                  />
                }
              >
                <ChevronDownIcon />
              </MenuTrigger>
              <MenuPopup align="end" side="top">
                <MenuGroup>
                  <MenuGroupLabel>Schedule for later</MenuGroupLabel>
                  {scheduleNow === null
                    ? null
                    : schedulePresets(scheduleNow).map((preset) => (
                        <MenuItem key={preset.label} onClick={() => void schedule(preset.date)}>
                          {preset.label}
                          <MenuItemDetail>{scheduleLabel(preset.date)}</MenuItemDetail>
                        </MenuItem>
                      ))}
                </MenuGroup>
                <MenuSeparator />
                <MenuItem onClick={() => setDialog("schedule")}>Custom time…</MenuItem>
              </MenuPopup>
            </Menu>
          </div>
        )}
      </div>
      {dialog === "schedule" ? (
        <ScheduleDialog onSubmit={(date) => void schedule(date)} onClose={() => setDialog(null)} />
      ) : null}
      {dialog === "snippet" ? (
        <SnippetDialog
          onSubmit={(title, text) => {
            const name = `${title.trim() || "Untitled"}.txt`;
            addFiles([new File([text], name, { type: "text/plain" })], title.trim() || "Untitled");
          }}
          onClose={() => {
            setDialog(null);
            editor?.commands.focus();
          }}
        />
      ) : null}
      {dialog === "link" && editor !== null ? (
        <LinkDialog
          editor={editor}
          onClose={() => {
            setDialog(null);
            editor.commands.focus();
          }}
        />
      ) : null}
    </div>
  );
}

function CandidateIcon({ candidate }: { readonly candidate: Candidate }) {
  const icon = candidate.icon;
  switch (icon.kind) {
    case "user":
      return <SlackAvatar size="sm" name={candidate.label} image={icon.image} />;
    case "group":
      return <UsersIcon className="size-4 text-muted-foreground" />;
    case "channel":
      return icon.isPrivate ? (
        <LockIcon className="size-4 text-muted-foreground" />
      ) : (
        <HashIcon className="size-4 text-muted-foreground" />
      );
    case "emoji":
      return icon.url !== null ? (
        <img src={icon.url} alt="" className="size-5 object-contain" />
      ) : (
        <span className="w-5 text-center">{icon.glyph}</span>
      );
  }
}

function BarTooltip({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="inline-flex" />}>{children}</TooltipTrigger>
      <TooltipPopup side="top">{label}</TooltipPopup>
    </Tooltip>
  );
}

function ToolbarDivider() {
  return <span aria-hidden className="mx-1 h-4 w-px bg-border" />;
}

function FormatToggle({
  label,
  shortcut,
  icon: Icon,
  pressed,
  onPress,
}: {
  readonly label: string;
  readonly shortcut: string;
  readonly icon: LucideIcon;
  readonly pressed: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Toggle
            size="xs"
            variant="ghost"
            aria-label={label}
            pressed={pressed}
            onPressedChange={onPress}
            // Keeps the editor's selection, so the format applies to the selected text.
            onMouseDown={(event) => event.preventDefault()}
          />
        }
      >
        <Icon />
      </TooltipTrigger>
      <TooltipPopup side="top">
        {label} <span className="text-muted-foreground">{shortcut}</span>
      </TooltipPopup>
    </Tooltip>
  );
}

function UploadChip({
  upload,
  onRemove,
  onRetry,
}: {
  readonly upload: Upload;
  readonly onRemove: () => void;
  readonly onRetry: () => void;
}) {
  const percent = Math.round(upload.progress * 100);
  return (
    <span
      className={cn(
        "relative flex max-w-64 items-center gap-2 overflow-hidden rounded-lg border bg-muted py-1 pr-1 pl-2 text-xs",
        upload.status === "failed" && "border-destructive/40",
      )}
    >
      {upload.status === "uploading" ? (
        <span
          role="progressbar"
          aria-label={`Uploading ${upload.title}`}
          aria-valuenow={percent}
          aria-valuemin={0}
          aria-valuemax={100}
          className="absolute inset-y-0 left-0 bg-info/15 transition-[width]"
          style={{ width: `${percent}%` }}
        />
      ) : null}
      {upload.status === "failed" ? (
        <Tooltip>
          <TooltipTrigger
            render={<span className="relative inline-flex" aria-label={upload.error ?? "Failed"} />}
          >
            <AlertCircleIcon className="size-3.5 shrink-0 text-destructive-foreground" />
          </TooltipTrigger>
          <TooltipPopup side="top">{upload.error ?? "The upload failed."}</TooltipPopup>
        </Tooltip>
      ) : upload.snippet ? (
        <FileTextIcon className="relative size-3.5 shrink-0 text-muted-foreground" />
      ) : (
        <FileIcon className="relative size-3.5 shrink-0 text-muted-foreground" />
      )}
      <span className="relative truncate">{upload.title}</span>
      <span className="relative shrink-0 text-muted-foreground">
        {upload.status === "uploading"
          ? `${percent}%`
          : upload.status === "failed"
            ? "Failed"
            : formatFileSize(upload.file.size)}
      </span>
      {upload.status === "failed" ? (
        <Button
          size="icon-micro"
          variant="ghost-muted"
          aria-label={`Retry ${upload.title}`}
          onClick={onRetry}
        >
          <RotateCwIcon />
        </Button>
      ) : null}
      <Button
        size="icon-micro"
        variant="ghost-muted"
        aria-label={`Remove ${upload.title}`}
        onClick={onRemove}
      >
        <XIcon />
      </Button>
    </span>
  );
}

function SnippetDialog({
  onSubmit,
  onClose,
}: {
  readonly onSubmit: (title: string, text: string) => void;
  readonly onClose: () => void;
}) {
  const id = useId();
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  return (
    <Dialog open onOpenChange={(dialogOpen) => !dialogOpen && onClose()}>
      <DialogPopup className="sm:max-w-lg">
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault();
            if (text.trim() === "") return;
            onSubmit(title, text);
            onClose();
          }}
        >
          <DialogHeader>
            <DialogTitle>Create a text snippet</DialogTitle>
            <DialogDescription>It's shared as a file with your message.</DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-3">
              <Field label="Title (optional)" id={`${id}-title`}>
                <Input
                  id={`${id}-title`}
                  autoFocus
                  value={title}
                  onChange={(event) => setTitle(event.currentTarget.value)}
                />
              </Field>
              <Field label="Content" id={`${id}-content`}>
                <Textarea
                  id={`${id}-content`}
                  rows={10}
                  spellCheck={false}
                  value={text}
                  onChange={(event) => setText(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                      event.preventDefault();
                      event.currentTarget.form?.requestSubmit();
                    }
                  }}
                />
              </Field>
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={text.trim() === ""}>
              Add snippet
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

function Field({
  label,
  id,
  children,
}: {
  readonly label: string;
  readonly id: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
    </div>
  );
}

const withProtocol = (url: string) =>
  /^[a-z][a-z0-9+.-]*:/i.test(url) ? url : `https://${url.replace(/^\/+/, "")}`;

function LinkDialog({
  editor,
  onClose,
}: {
  readonly editor: Editor;
  readonly onClose: () => void;
}) {
  const [initial] = useState(() => {
    if (editor.isActive("link")) editor.chain().extendMarkRange("link").run();
    const { from, to, empty } = editor.state.selection;
    return {
      href: (editor.getAttributes("link").href as string | undefined) ?? "",
      text: empty ? "" : editor.state.doc.textBetween(from, to, " "),
      empty,
      linked: editor.isActive("link"),
    };
  });
  const id = useId();
  const [text, setText] = useState(initial.text);
  const [url, setUrl] = useState(initial.href);
  const valid = url.trim() !== "" && (!initial.empty || text.trim() !== "");
  return (
    <Dialog open onOpenChange={(dialogOpen) => !dialogOpen && onClose()}>
      <DialogPopup className="sm:max-w-md">
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault();
            if (!valid) return;
            const href = withProtocol(url.trim());
            if (initial.empty) {
              editor
                .chain()
                .focus()
                .insertContent({
                  type: "text",
                  text: text.trim(),
                  marks: [{ type: "link", attrs: { href } }],
                })
                .unsetMark("link")
                .insertContent(" ")
                .run();
            } else {
              editor.chain().focus().extendMarkRange("link").setLink({ href }).run();
            }
            onClose();
          }}
        >
          <DialogHeader>
            <DialogTitle>{initial.linked ? "Edit link" : "Add link"}</DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-3">
              {initial.empty ? (
                <Field label="Text" id={`${id}-text`}>
                  <Input
                    id={`${id}-text`}
                    autoFocus
                    value={text}
                    onChange={(event) => setText(event.currentTarget.value)}
                  />
                </Field>
              ) : null}
              <Field label="Link" id={`${id}-url`}>
                <Input
                  id={`${id}-url`}
                  autoFocus={!initial.empty}
                  type="url"
                  nativeInput
                  placeholder="https://"
                  value={url}
                  onChange={(event) => setUrl(event.currentTarget.value)}
                />
              </Field>
            </div>
          </DialogPanel>
          <DialogFooter>
            {initial.linked ? (
              <Button
                type="button"
                variant="ghost-destructive"
                onClick={() => {
                  editor.chain().focus().extendMarkRange("link").unsetLink().run();
                  onClose();
                }}
              >
                Remove link
              </Button>
            ) : null}
            <span className="flex-1" />
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!valid}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

const localInputValue = (date: Date) => {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

function ScheduleDialog({
  onSubmit,
  onClose,
}: {
  readonly onSubmit: (date: Date) => void;
  readonly onClose: () => void;
}) {
  const [opened] = useState(() => new Date());
  const [value, setValue] = useState(() => {
    const start = new Date(opened);
    start.setHours(start.getHours() + 1, 0, 0, 0);
    return localInputValue(start);
  });
  const date = value === "" ? null : new Date(value);
  const valid =
    date !== null &&
    !Number.isNaN(date.getTime()) &&
    date.getTime() > opened.getTime() + 60_000 &&
    date.getTime() < opened.getTime() + MAX_SCHEDULE_MS;
  return (
    <Dialog open onOpenChange={(dialogOpen) => !dialogOpen && onClose()}>
      <DialogPopup className="sm:max-w-sm">
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault();
            if (!valid || date === null) return;
            onSubmit(date);
            onClose();
          }}
        >
          <DialogHeader>
            <DialogTitle>Schedule message</DialogTitle>
            <DialogDescription>
              Slack sends it at this time, up to 120 days ahead.
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <Input
              autoFocus
              type="datetime-local"
              nativeInput
              aria-label="Send at"
              min={localInputValue(opened)}
              value={value}
              onChange={(event) => setValue(event.currentTarget.value)}
            />
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!valid}>
              Schedule
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
