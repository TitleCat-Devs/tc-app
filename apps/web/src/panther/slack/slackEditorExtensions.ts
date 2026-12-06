import { Extension, Node, markInputRule, mergeAttributes, type AnyExtension } from "@tiptap/core";
import { Bold } from "@tiptap/extension-bold";
import { Italic } from "@tiptap/extension-italic";
import { Strike } from "@tiptap/extension-strike";
import StarterKit from "@tiptap/starter-kit";

import { mentionLabel, type EmojiAttrs, type MentionAttrs } from "./slackRichTextCompose";

/** People, channels, user groups and @here, kept as one token so they send as references. */
const SlackMention = Node.create({
  name: "slackMention",
  group: "inline",
  inline: true,
  atom: true,
  selectable: false,
  addAttributes() {
    return {
      kind: {
        default: "user",
        parseHTML: (element) => element.getAttribute("data-kind"),
        renderHTML: (attrs) => ({ "data-kind": attrs.kind }),
      },
      id: {
        default: "",
        parseHTML: (element) => element.getAttribute("data-id"),
        renderHTML: (attrs) => ({ "data-id": attrs.id }),
      },
      label: {
        default: "",
        parseHTML: (element) => element.getAttribute("data-label"),
        renderHTML: (attrs) => ({ "data-label": attrs.label }),
      },
    };
  },
  parseHTML() {
    return [{ tag: "span[data-slack-mention]" }];
  },
  renderHTML({ node, HTMLAttributes }) {
    return [
      "span",
      mergeAttributes(HTMLAttributes, {
        "data-slack-mention": "",
        class: "rounded-sm bg-info/10 px-0.5 font-medium text-info-foreground",
      }),
      mentionLabel(node.attrs as MentionAttrs),
    ];
  },
  renderText({ node }) {
    return mentionLabel(node.attrs as MentionAttrs);
  },
});

/** An emoji picked from the picker or autocomplete: Unicode, or a workspace image. */
const SlackEmojiNode = Node.create({
  name: "slackEmoji",
  group: "inline",
  inline: true,
  atom: true,
  addAttributes() {
    return {
      name: {
        default: "",
        parseHTML: (element) => element.getAttribute("data-name"),
        renderHTML: (attrs) => ({ "data-name": attrs.name }),
      },
      glyph: { default: null, rendered: false },
      url: { default: null, rendered: false },
    };
  },
  parseHTML() {
    return [{ tag: "[data-slack-emoji]" }];
  },
  renderHTML({ node, HTMLAttributes }) {
    const attrs = node.attrs as EmojiAttrs;
    const base = mergeAttributes(HTMLAttributes, {
      "data-slack-emoji": "",
      "aria-label": `:${attrs.name}:`,
    });
    if (attrs.glyph === null && attrs.url !== null) {
      return [
        "img",
        mergeAttributes(base, {
          src: attrs.url,
          alt: `:${attrs.name}:`,
          class: "inline-block size-5 align-text-bottom",
        }),
      ];
    }
    return ["span", mergeAttributes(base, { role: "img" }), attrs.glyph ?? `:${attrs.name}:`];
  },
  renderText({ node }) {
    const attrs = node.attrs as EmojiAttrs;
    return attrs.glyph ?? `:${attrs.name}:`;
  },
});

// Slack's markup: one `*` is bold, `_` italic, one `~` strike (Tiptap defaults to Markdown's).
const markup = (marker: string) => {
  const m = marker === "*" ? "\\*" : marker;
  return new RegExp(`(?:^|\\s)(${m}(?!\\s+${m})((?:[^${m}]+))${m}(?!\\s+${m}))$`);
};

const SlackBold = Bold.extend({
  addInputRules() {
    return [markInputRule({ find: markup("*"), type: this.type })];
  },
  addPasteRules() {
    return [];
  },
});

const SlackItalic = Italic.extend({
  addInputRules() {
    return [markInputRule({ find: markup("_"), type: this.type })];
  },
  addPasteRules() {
    return [];
  },
});

const SlackStrike = Strike.extend({
  addInputRules() {
    return [markInputRule({ find: markup("~"), type: this.type })];
  },
  addPasteRules() {
    return [];
  },
});

/** Slack's formatting shortcuts where they differ from Tiptap's defaults. */
const SlackFormatKeys = Extension.create({
  name: "slackFormatKeys",
  addKeyboardShortcuts() {
    return {
      "Mod-Shift-x": () => this.editor.commands.toggleStrike(),
      "Mod-Shift-9": () => this.editor.commands.toggleBlockquote(),
      "Mod-Shift-c": () => this.editor.commands.toggleCode(),
      "Mod-Alt-Shift-c": () => this.editor.commands.toggleCodeBlock(),
    };
  },
});

export function slackComposerExtensions(): AnyExtension[] {
  return [
    StarterKit.configure({
      bold: false,
      italic: false,
      strike: false,
      heading: false,
      horizontalRule: false,
      dropcursor: false,
      gapcursor: false,
      trailingNode: false,
      link: {
        openOnClick: false,
        autolink: true,
        linkOnPaste: true,
        defaultProtocol: "https",
        HTMLAttributes: { class: "text-info-foreground underline underline-offset-2" },
      },
      code: {
        HTMLAttributes: {
          class:
            "rounded-sm border bg-muted px-1 py-px font-mono text-xs text-destructive-foreground",
        },
      },
      codeBlock: {
        HTMLAttributes: {
          class: "my-1 rounded-md border bg-muted px-3 py-2 font-mono text-xs whitespace-pre-wrap",
        },
      },
      blockquote: { HTMLAttributes: { class: "border-muted-foreground/35 border-l-2 pl-3" } },
      bulletList: { HTMLAttributes: { class: "list-disc pl-6" } },
      orderedList: { HTMLAttributes: { class: "list-decimal pl-6" } },
    }),
    SlackBold,
    SlackItalic,
    SlackStrike,
    SlackMention,
    SlackEmojiNode,
    SlackFormatKeys,
  ];
}
