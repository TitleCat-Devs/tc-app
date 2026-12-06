import type { ReactNode } from "react";

import { cn } from "~/lib/utils";

import type { InlineNode } from "./blockKit";
import { parseMrkdwn } from "./mrkdwn";
import { SlackEmoji } from "./SlackEmoji";
import { useSlack } from "./slackContext";
import { userDisplayName, userLabel } from "./slackLogic";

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
  // oxlint-disable-next-line react/no-array-index-key -- parsed nodes have no identity besides position and never reorder
  return nodes.map((node, index) => <MrkdwnPart key={index} node={node} />);
}

function MrkdwnPart({ node }: { readonly node: InlineNode }) {
  const { directory, openConversation, openProfile } = useSlack();
  switch (node.type) {
    case "entity":
      return (
        <a
          href={node.url}
          target="_blank"
          rel="noreferrer noopener"
          className="inline-flex max-w-full items-baseline gap-1 rounded-sm bg-info/10 px-0.5 text-info-foreground hover:underline"
        >
          {node.icon ? (
            <img src={node.icon} alt="" className="size-4 shrink-0 self-center rounded-xs" />
          ) : null}
          <span className="min-w-0 truncate">{node.label}</span>
        </a>
      );
    case "text":
      return node.text;
    case "bold":
      return <strong className="font-semibold">{renderNodes(node.children)}</strong>;
    case "italic":
      return <em>{renderNodes(node.children)}</em>;
    case "strike":
      return <s>{renderNodes(node.children)}</s>;
    case "code":
      return (
        <code className="rounded-sm border bg-muted px-1 py-px font-mono text-xs text-destructive-foreground">
          {node.text}
        </code>
      );
    case "pre":
      return (
        <pre className="my-1.5 max-h-96 overflow-auto rounded-lg border bg-muted px-3 py-2.5 font-mono text-xs leading-relaxed whitespace-pre text-foreground">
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
        <a
          href={node.url}
          target="_blank"
          rel="noreferrer noopener"
          className="text-info-foreground underline-offset-2 hover:underline"
        >
          {node.label ?? node.url}
        </a>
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
      return <SlackEmoji name={node.name} />;
  }
}

export function SlackMrkdwn({
  text,
  className,
}: {
  readonly text: string;
  readonly className?: string;
}) {
  return (
    <div className={cn("wrap-anywhere whitespace-pre-wrap", className)}>
      {renderNodes(parseMrkdwn(text))}
    </div>
  );
}
