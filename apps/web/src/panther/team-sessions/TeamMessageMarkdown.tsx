import type { AssistantCitation } from "@t3tools/contracts";
import {
  findAssistantCitationText,
  parseAssistantCitationHref,
} from "@t3tools/shared/assistantCitations";
import { parseComposerContextHref } from "@t3tools/shared/composerContextReferences";
import { markdownDestinationHostPath } from "@t3tools/shared/markdownLinks";
import { slackWorkspaceUrl } from "@t3tools/shared/panther/workspaceLink";
import { searchableMessageSegments } from "@t3tools/shared/threadFindText";
import type { Nodes } from "hast";
import type { Components } from "hast-util-to-jsx-runtime";

import { use } from "react";
import { TeamVisual } from "./TeamVisual";
import { TeamTranscriptContext } from "./threadAuthor";
import { createMarkdownRenderer } from "../../components/chat/markdownRenderer";
import { openContextMenuFromKeyboard } from "../../contextMenuSource";
import { publicTranscriptText } from "../capture/publicTranscriptText";
import {
  handleSlackMessageLinkClick,
  handleSlackMessageLinkMenu,
} from "../slack/slackMessageLinks";

function readable(node: Nodes): boolean {
  if (node.type === "text") return node.value.trim().length > 0;
  if (node.type === "element" && ["img", "hr", "input"].includes(node.tagName)) return true;
  return "children" in node && node.children.some(readable);
}

const noAttachments: ReadonlySet<string> = new Set();

function TeamQuote({ citation }: { readonly citation: AssistantCitation }) {
  const sources = use(TeamTranscriptContext)?.quoteSources;
  const source = sources?.threadId === citation.threadId && sources.replies.get(citation.messageId);
  const segments = source
    ? searchableMessageSegments({ role: "assistant", text: source, streaming: false })
    : null;
  const quote =
    segments && findAssistantCitationText(segments.join(" "), citation)
      ? publicTranscriptText(citation.text, noAttachments)
      : "";
  const comment = publicTranscriptText(citation.comment ?? "", noAttachments);
  return (
    <span className="block">
      <span
        className="block rounded-lg bg-background/40 px-2.5 py-1.5 text-muted-foreground"
        dir="auto"
      >
        {quote || "Quoted an assistant reply"}
      </span>
      {comment && (
        <span className="mt-1.5 block whitespace-pre-wrap" dir="auto">
          {comment}
        </span>
      )}
    </span>
  );
}

function teamMedia({ a: Anchor, img: Image }: Partial<Components>) {
  return {
    img: function TeamImage(props) {
      const { alt, src } = props;
      const transcript = use(TeamTranscriptContext);
      const path = typeof src === "string" ? markdownDestinationHostPath(src) : null;
      const id =
        (path && transcript?.generated?.get(path)) ||
        (typeof src === "string" && /^panther-visual-([a-f0-9]{32})$/.exec(src)?.[1]);
      if (typeof Image === "function" && typeof src === "string" && parseComposerContextHref(src))
        return <Image {...props} />;
      return id && transcript?.images.has(id) ? (
        <TeamVisual key={id} attachmentId={id} />
      ) : (
        <span className="text-muted-foreground">[{alt || "Image"}]</span>
      );
    },
    a: (props) => {
      const { href, children } = props;
      const citation = href ? parseAssistantCitationHref(href) : null;
      if (citation) return <TeamQuote citation={citation} />;
      if (typeof Anchor === "function" && href && parseComposerContextHref(href))
        return <Anchor {...props} />;
      const slack =
        href &&
        typeof window !== "undefined" &&
        window.desktopBridge?.workBrowser?.openSlackLink &&
        slackWorkspaceUrl(href);
      return href ? (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          onClick={slack ? (event) => handleSlackMessageLinkClick(event, href) : undefined}
          onContextMenu={slack ? (event) => handleSlackMessageLinkMenu(event, href) : undefined}
          onKeyDown={slack ? openContextMenuFromKeyboard : undefined}
        >
          {children}
        </a>
      ) : (
        <>{children}</>
      );
    },
  } satisfies Partial<Components>;
}

// Shared transcripts are untrusted. Keep T3's Markdown, headings and code blocks without
// loading media, resolving local files or activating the author's app-specific links.
export function TeamMessageMarkdown({
  text,
  breaks,
  components,
}: {
  readonly text: string;
  readonly breaks: boolean;
  readonly components: Partial<Components>;
}) {
  const transcript = use(TeamTranscriptContext);
  const media = teamMedia(components);
  const renderer = createMarkdownRenderer({
    markdown: { math: true, breaks, escapeHtml: true, insights: false, extensions: {} },
    components: {
      pre: components.pre,
      h1: components.h1,
      h2: components.h2,
      h3: components.h3,
      h4: components.h4,
      h5: components.h5,
      h6: components.h6,
      ...media,
    },
    urlTransform: (value, key) =>
      (transcript?.reader &&
        (parseComposerContextHref(value) ||
          (key === "src" &&
            transcript.generated?.has(markdownDestinationHostPath(value) ?? "")))) ||
      (key === "href" && (/^https?:\/\//i.test(value) || parseAssistantCitationHref(value))) ||
      (key === "src" && /^panther-visual-[a-f0-9]{32}$/.test(value))
        ? value
        : "",
  });
  const entry = renderer.parse(text);
  return readable(entry.tree) ? (
    renderer.element(entry)
  ) : (
    <span className="whitespace-pre-wrap">{text}</span>
  );
}
