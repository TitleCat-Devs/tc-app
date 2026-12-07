import { MessageCircleIcon } from "lucide-react";
import { use, type ReactNode } from "react";

import { cn } from "~/lib/utils";

import type { InlineNode } from "./blockKit";
import { parseMrkdwn } from "./mrkdwn";
import { SlackEmoji } from "./SlackEmoji";
import { SearchHighlightContext, highlightText } from "./SlackSearchHighlight";
import { useSlack } from "./slackContext";
import { conversationName, parseSlackPermalink, userDisplayName, userLabel } from "./slackLogic";

function MentionChip({
  highlighted,
  children,
  onClick,
}: {
  readonly highlighted: boolean;
  readonly children: ReactNode;
  readonly onClick?: () => void;
}) {
  const className = cn(
    "rounded-sm px-0.5 font-medium",
    highlighted ? "bg-warning/16 text-warning-foreground" : "bg-info/10 text-info-foreground",
    onClick && "cursor-pointer hover:underline",
  );
  return onClick ? (
    <button type="button" className={className} onClick={onClick}>
      {children}
    </button>
  ) : (
    <span className={className}>{children}</span>
  );
}

/** Inline nodes from mrkdwn, rich text or Markdown as React elements. */
export function renderNodes(nodes: ReadonlyArray<InlineNode>): ReactNode[] {
  // Slack draws a blank line between paragraphs as a short gap, not a full line.
  const parts = nodes.flatMap((node): Array<InlineNode | null> =>
    node.type === "text" && node.text.includes("\n\n")
      ? node.text
          .split("\n\n")
          .flatMap((text, part) => [...(part > 0 ? [null] : []), { type: "text" as const, text }])
      : [node],
  );
  return parts.map((node, index) =>
    node === null ? (
      // oxlint-disable-next-line react/no-array-index-key -- parsed nodes have no identity besides position and never reorder
      <span key={index} className="block h-2" />
    ) : (
      // oxlint-disable-next-line react/no-array-index-key -- parsed nodes have no identity besides position and never reorder
      <MrkdwnPart key={index} node={node} />
    ),
  );
}

/** Opens Slack conversation and message links inside Panther; other links in the browser. */
function SlackLink({
  url,
  className,
  children,
}: {
  readonly url: string;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  const { openConversation } = useSlack();
  const permalink = parseSlackPermalink(url);
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer noopener"
      className={className}
      onClick={(event) => {
        if (permalink === null || event.metaKey || event.ctrlKey || event.shiftKey) return;
        event.preventDefault();
        openConversation(
          permalink.channel,
          permalink.threadTs === null ? permalink.ts : permalink.threadTs,
          permalink.threadTs === null
            ? null
            : { threadTs: permalink.threadTs, focusTs: permalink.ts },
        );
      }}
    >
      {children}
    </a>
  );
}

function MrkdwnPart({ node }: { readonly node: InlineNode }) {
  const { directory, openConversation, openProfile } = useSlack();
  const highlight = use(SearchHighlightContext);
  switch (node.type) {
    case "messageLink": {
      const conversation = directory.conversationsById.get(node.channel);
      const me = directory.identity.user_id;
      const label =
        conversation === undefined
          ? "a conversation"
          : conversation.is_im
            ? `${userLabel(me, directory.users)} with ${userLabel(conversation.user, directory.users)}`
            : conversation.is_mpim
              ? conversationName(conversation, directory.users, me)
              : `#${conversation.name ?? "channel"}`;
      return (
        <MentionChip highlighted={false} onClick={() => openConversation(node.channel, node.ts)}>
          <MessageCircleIcon className="mr-0.5 inline size-3.5 align-text-bottom" />
          {label}
        </MentionChip>
      );
    }
    case "entity":
      return (
        <SlackLink
          url={node.url}
          className="inline-flex max-w-full items-baseline gap-1 rounded-sm bg-info/10 px-0.5 text-info-foreground hover:underline"
        >
          {node.icon ? (
            <img src={node.icon} alt="" className="size-4 shrink-0 self-center rounded-xs" />
          ) : null}
          <span className="min-w-0 truncate">{node.label}</span>
        </SlackLink>
      );
    case "text":
      return highlightText(node.text, highlight);
    case "bold":
      return <strong className="font-semibold">{renderNodes(node.children)}</strong>;
    case "italic":
      return <em>{renderNodes(node.children)}</em>;
    case "strike":
      return <s>{renderNodes(node.children)}</s>;
    case "code":
      return (
        <code className="rounded-sm border bg-muted px-1 py-px font-mono text-xs text-destructive-foreground dark:text-warning-foreground">
          {node.text}
        </code>
      );
    case "pre":
      return (
        <pre className="my-1.5 max-h-96 overflow-y-auto rounded-lg border bg-muted px-3 py-2.5 font-mono text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere text-foreground">
          {node.text}
        </pre>
      );
    case "quote":
      return (
        <blockquote className="my-0.5 border-muted-foreground/35 border-l-2 pl-3 text-foreground/80">
          {renderNodes(node.children)}
        </blockquote>
      );
    case "link":
      return (
        <SlackLink
          url={node.url}
          className="text-info-foreground underline-offset-2 hover:underline"
        >
          {/* Bots label links with inline code, as in "<url|`b69ec51`>". */}
          {node.label && /^`[^`]+`$/.test(node.label) ? (
            <code className="rounded-sm border bg-muted px-1 py-px font-mono text-xs text-destructive-foreground dark:text-warning-foreground">
              {node.label.slice(1, -1)}
            </code>
          ) : (
            highlightText(node.label ?? node.url, highlight)
          )}
        </SlackLink>
      );
    case "user": {
      const name =
        userDisplayName(directory.users.get(node.id)) ??
        node.label ??
        userLabel(node.id, directory.users);
      return (
        <MentionChip
          highlighted={node.id === directory.identity.user_id}
          onClick={() => openProfile(node.id)}
        >
          @{name}
        </MentionChip>
      );
    }
    case "channel": {
      const known = directory.conversationsById.get(node.id);
      const name = known?.name ?? node.label ?? "private channel";
      return (
        <MentionChip
          highlighted={false}
          {...(known ? { onClick: () => openConversation(node.id) } : {})}
        >
          #{name}
        </MentionChip>
      );
    }
    case "usergroup":
      return <MentionChip highlighted={false}>{node.label ?? "@group"}</MentionChip>;
    case "broadcast":
      return <MentionChip highlighted>@{node.name}</MentionChip>;
    case "emoji":
      return <SlackEmoji name={node.name} size="text" />;
  }
}

export function SlackMrkdwn({
  text,
  className,
  trailing,
}: {
  readonly text: string;
  readonly className?: string;
  /** Inline content after the text, like Slack's "(edited)". */
  readonly trailing?: ReactNode;
}) {
  return (
    <div className={cn("wrap-anywhere whitespace-pre-wrap", className)}>
      {renderNodes(parseMrkdwn(text))}
      {trailing}
    </div>
  );
}
