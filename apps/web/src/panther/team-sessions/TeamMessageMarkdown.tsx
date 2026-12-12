import type { Nodes } from "hast";
import type { Components } from "hast-util-to-jsx-runtime";

import { use } from "react";
import { TeamVisual } from "./TeamVisual";
import { TeamTranscriptContext } from "./threadAuthor";
import { createMarkdownRenderer } from "../../components/chat/markdownRenderer";

function readable(node: Nodes): boolean {
  if (node.type === "text") return node.value.trim().length > 0;
  if (node.type === "element" && ["img", "hr", "input"].includes(node.tagName)) return true;
  return "children" in node && node.children.some(readable);
}

const inertMedia = {
  img: function TeamImage({ alt, src }) {
    const id = typeof src === "string" && /^panther-visual-([a-f0-9]{32})$/.exec(src)?.[1];
    const transcript = use(TeamTranscriptContext);
    return id && transcript?.images.has(id) ? (
      <TeamVisual key={id} attachmentId={id} />
    ) : (
      <span className="text-muted-foreground">[{alt || "Image"}]</span>
    );
  },
  a: ({ href, children }) =>
    href ? (
      <a href={href} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    ) : (
      <>{children}</>
    ),
} satisfies Partial<Components>;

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
      ...inertMedia,
    },
    urlTransform: (value, key) =>
      (key === "href" && /^https?:\/\//i.test(value)) ||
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
