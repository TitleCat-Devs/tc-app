import type { ReactNode } from "react";

import { cn } from "~/lib/utils";

import type { RichBlock, TableAlign } from "./blockKit";
import { renderNodes } from "./SlackMrkdwn";

// Slack indents nested lists with a list per level and cycles the markers like this.
const BULLETS = ["disc", "circle", "square"] as const;
const NUMBERS = ["decimal", "lower-alpha", "lower-roman"] as const;
const LIST_INDENT = ["pl-6", "pl-12", "pl-18", "pl-24", "pl-30", "pl-36"] as const;
const HEADING_SIZE = [
  "text-lg",
  "text-base",
  "text-base",
  "text-sm",
  "text-sm",
  "text-sm",
] as const;

const alignClass = (align: TableAlign | undefined) =>
  align === "right" ? "text-right" : align === "center" ? "text-center" : "text-left";

function RichBlockView({
  block,
  trailing,
}: {
  readonly block: RichBlock;
  readonly trailing?: ReactNode;
}) {
  switch (block.type) {
    case "paragraph":
      return (
        <p className="wrap-anywhere whitespace-pre-wrap">
          {renderNodes(block.children)}
          {trailing}
        </p>
      );
    case "heading":
      return (
        <p
          role="heading"
          aria-level={block.level}
          className={cn("mt-1 font-bold", HEADING_SIZE[block.level - 1] ?? "text-sm")}
        >
          {renderNodes(block.children)}
          {trailing}
        </p>
      );
    case "list": {
      const List = block.ordered ? "ol" : "ul";
      const marker = (block.ordered ? NUMBERS : BULLETS)[block.indent % 3];
      return (
        <List
          start={block.ordered ? block.start : undefined}
          className={cn("flex flex-col gap-0.5", LIST_INDENT[Math.min(block.indent, 5)])}
          style={{ listStyleType: marker }}
        >
          {block.items.map((item, index) => (
            // oxlint-disable-next-line react/no-array-index-key -- list items have no identity besides position
            <li key={index} className="pl-0.5">
              <RichBlocks blocks={item} />
            </li>
          ))}
        </List>
      );
    }
    case "quote":
      return (
        <blockquote className="border-muted-foreground/35 border-l-4 pl-3 text-foreground/85">
          <RichBlocks blocks={block.children} />
        </blockquote>
      );
    case "pre":
      return (
        <pre className="max-h-96 overflow-y-auto rounded-lg border bg-muted px-3 py-2.5 font-mono text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere text-foreground">
          {block.text}
        </pre>
      );
    case "table":
      return (
        <div className="max-w-full overflow-x-auto">
          <table className="border-collapse text-sm">
            <tbody>
              {block.rows.map((row, rowIndex) => (
                // oxlint-disable-next-line react/no-array-index-key -- table rows have no identity besides position
                <tr key={rowIndex}>
                  {row.map((cell, cellIndex) => {
                    const Cell = block.header && rowIndex === 0 ? "th" : "td";
                    return (
                      <Cell
                        // oxlint-disable-next-line react/no-array-index-key -- cells have no identity besides position
                        key={cellIndex}
                        className={cn(
                          "border px-3 py-1.5 align-top wrap-anywhere whitespace-pre-wrap",
                          alignClass(block.align[cellIndex]),
                          Cell === "th" && "font-semibold",
                        )}
                      >
                        {renderNodes(cell)}
                      </Cell>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "rule":
      return <hr className="my-1 border-border" />;
  }
}

/** Rich text, table and Markdown content laid out like Slack's message text. */
export function RichBlocks({
  blocks,
  className,
  trailing,
}: {
  readonly blocks: ReadonlyArray<RichBlock>;
  readonly className?: string;
  /** Inline content after the last paragraph, like Slack's "(edited)". */
  readonly trailing?: ReactNode;
}) {
  const last = blocks.at(-1);
  const inline = last?.type === "paragraph" || last?.type === "heading";
  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5", className)}>
      {blocks.map((block, index) => (
        <RichBlockView
          // oxlint-disable-next-line react/no-array-index-key -- parsed blocks have no identity besides position and never reorder
          key={index}
          block={block}
          trailing={inline && index === blocks.length - 1 ? trailing : undefined}
        />
      ))}
      {inline ? null : trailing}
    </div>
  );
}
