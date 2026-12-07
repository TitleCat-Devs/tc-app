import type { EditorOptions } from "@tiptap/core";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import {
  BoldIcon,
  ItalicIcon,
  LinkIcon,
  ListIcon,
  ListOrderedIcon,
  type LucideIcon,
  RemoveFormattingIcon,
  UnderlineIcon,
} from "lucide-react";
import { useState } from "react";

import { Toggle } from "~/components/ui/toggle";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useStableCallback } from "~/hooks/useStableCallback";
import { isMacPlatform } from "~/lib/utils";

import { LinkDialog } from "../slack/SlackComposerDialogs";
import { descriptionHtml, editorDescription } from "./eventText";

const MOD = typeof navigator !== "undefined" && isMacPlatform(navigator.platform) ? "⌘" : "Ctrl+";
const SHIFT = MOD === "⌘" ? "⇧" : "Shift+";

function FormatButton({
  label,
  shortcut,
  icon: Icon,
  pressed,
  onPress,
}: {
  readonly label: string;
  readonly shortcut?: string;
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
        {label}
        {shortcut ? <span className="text-muted-foreground"> {shortcut}</span> : null}
      </TooltipPopup>
    </Tooltip>
  );
}

/**
 * The event description with Google Calendar's formatting toolbar. It saves the limited HTML
 * Google's own editor writes, and loads plain-text descriptions with their links live.
 */
export function DescriptionEditor({
  defaultValue,
  onChange,
  autoFocus = false,
  minLines,
}: {
  readonly defaultValue: string;
  readonly onChange: (description: string) => void;
  readonly autoFocus?: boolean;
  readonly minLines: number;
}) {
  const [linkOpen, setLinkOpen] = useState(false);
  const emit = useStableCallback((html: string) => onChange(editorDescription(html)));
  // Created once: useEditor pushes changed options into the editor on every render otherwise.
  const [options] = useState<Partial<EditorOptions>>(() => ({
    extensions: [
      StarterKit.configure({
        heading: false,
        code: false,
        codeBlock: false,
        blockquote: false,
        horizontalRule: false,
        strike: false,
        dropcursor: false,
        gapcursor: false,
        trailingNode: false,
        link: { openOnClick: false, autolink: true, linkOnPaste: true, defaultProtocol: "https" },
      }),
    ],
    content: defaultValue === "" ? "" : descriptionHtml(defaultValue),
    autofocus: autoFocus ? "end" : false,
    shouldRerenderOnTransaction: false,
    editorProps: {
      attributes: {
        "aria-label": "Description",
        "aria-multiline": "true",
        role: "textbox",
        class:
          "max-h-80 overflow-y-auto wrap-anywhere px-3 py-2 text-base outline-none sm:text-sm [&_a]:text-info-foreground [&_a]:underline [&_ol]:list-decimal [&_ol]:ps-6 [&_ul]:list-disc [&_ul]:ps-6",
        style: `min-height: calc(${minLines}lh + 1rem)`,
      },
      handleKeyDown: (_view, event) => {
        if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "k") return false;
        setLinkOpen(true);
        return true;
      },
    },
    onUpdate: ({ editor: updated }) => emit(updated.getHTML()),
  }));
  const editor = useEditor(options);
  const state = useEditorState({
    editor,
    selector: ({ editor: current }) => ({
      empty: current?.isEmpty ?? true,
      bold: current?.isActive("bold") ?? false,
      italic: current?.isActive("italic") ?? false,
      underline: current?.isActive("underline") ?? false,
      link: current?.isActive("link") ?? false,
      orderedList: current?.isActive("orderedList") ?? false,
      bulletList: current?.isActive("bulletList") ?? false,
    }),
  });

  return (
    <div className="rounded-lg border border-input bg-background shadow-xs/5 not-dark:bg-clip-padding focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/24 focus-within:ring-inset dark:bg-input/32">
      {editor === null ? null : (
        <div
          role="toolbar"
          aria-label="Formatting"
          className="flex flex-wrap items-center gap-0.5 border-b px-1.5 py-1"
        >
          <FormatButton
            label="Bold"
            shortcut={`${MOD}B`}
            icon={BoldIcon}
            pressed={state.bold}
            onPress={() => editor.chain().focus().toggleBold().run()}
          />
          <FormatButton
            label="Italic"
            shortcut={`${MOD}I`}
            icon={ItalicIcon}
            pressed={state.italic}
            onPress={() => editor.chain().focus().toggleItalic().run()}
          />
          <FormatButton
            label="Underline"
            shortcut={`${MOD}U`}
            icon={UnderlineIcon}
            pressed={state.underline}
            onPress={() => editor.chain().focus().toggleUnderline().run()}
          />
          <FormatButton
            label="Numbered list"
            shortcut={`${MOD}${SHIFT}7`}
            icon={ListOrderedIcon}
            pressed={state.orderedList}
            onPress={() => editor.chain().focus().toggleOrderedList().run()}
          />
          <FormatButton
            label="Bulleted list"
            shortcut={`${MOD}${SHIFT}8`}
            icon={ListIcon}
            pressed={state.bulletList}
            onPress={() => editor.chain().focus().toggleBulletList().run()}
          />
          <FormatButton
            label="Link"
            shortcut={`${MOD}K`}
            icon={LinkIcon}
            pressed={state.link}
            onPress={() => setLinkOpen(true)}
          />
          <FormatButton
            label="Remove formatting"
            icon={RemoveFormattingIcon}
            pressed={false}
            onPress={() => editor.chain().focus().unsetAllMarks().clearNodes().run()}
          />
        </div>
      )}
      <div className="relative">
        {state.empty ? (
          <span
            aria-hidden
            className="pointer-events-none absolute inset-x-3 top-2 truncate text-base text-muted-foreground sm:text-sm"
          >
            Add description
          </span>
        ) : null}
        <EditorContent editor={editor} />
      </div>
      {linkOpen && editor !== null ? (
        // The dialog is portalled but its submit still bubbles through React to the event form.
        <div className="contents" onSubmit={(event) => event.stopPropagation()}>
          <LinkDialog
            editor={editor}
            onClose={() => {
              setLinkOpen(false);
              editor.commands.focus();
            }}
          />
        </div>
      ) : null}
    </div>
  );
}
