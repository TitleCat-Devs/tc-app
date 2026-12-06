import { Children, type ReactNode } from "react";

import { cn } from "~/lib/utils";

import { parseMrkdwn, type MrkdwnNode } from "./mrkdwn";
import { useSlack } from "./slackContext";
import { userDisplayName } from "./slackLogic";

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
    highlighted ? "bg-warning/16 text-warning-foreground" : "bg-primary/10 text-primary",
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

// Parsed nodes have no identity beyond their position and never reorder, so toArray's keys fit.
function renderNodes(nodes: ReadonlyArray<MrkdwnNode>): ReactNode[] {
  return Children.toArray(nodes.map((node) => <MrkdwnPart node={node} />));
}

function MrkdwnPart({ node }: { readonly node: MrkdwnNode }) {
  const { directory, openConversation } = useSlack();
  switch (node.type) {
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
        <code className="rounded-sm border bg-muted px-1 font-mono text-xs text-destructive-foreground">
          {node.text}
        </code>
      );
    case "pre":
      return (
        <pre className="my-1 overflow-x-auto rounded-md border bg-muted px-3 py-2 font-mono text-xs whitespace-pre">
          {node.text}
        </pre>
      );
    case "quote":
      return (
        <blockquote className="my-0.5 border-l-4 border-border pl-3 text-foreground/80">
          {renderNodes(node.children)}
        </blockquote>
      );
    case "link":
      return (
        <a
          href={node.url}
          target="_blank"
          rel="noreferrer noopener"
          className="text-primary hover:underline"
        >
          {node.label ?? node.url}
        </a>
      );
    case "user": {
      const name = userDisplayName(directory.users.get(node.id)) ?? node.label ?? node.id;
      return (
        <MentionChip highlighted={node.id === directory.identity.user_id}>@{name}</MentionChip>
      );
    }
    case "channel": {
      const known = directory.conversationsById.get(node.id);
      const name = known?.name ?? node.label ?? node.id;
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
      return <MentionChip highlighted={false}>{node.label ?? `@${node.id}`}</MentionChip>;
    case "broadcast":
      return <MentionChip highlighted>@{node.name}</MentionChip>;
    case "emoji":
      return node.glyph === null ? (
        <span className="text-muted-foreground">:{node.name}:</span>
      ) : (
        <span role="img" aria-label={node.name}>
          {node.glyph}
        </span>
      );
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
