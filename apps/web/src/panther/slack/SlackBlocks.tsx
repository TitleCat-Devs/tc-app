import { ChevronDownIcon, EllipsisIcon, PlayIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Button, type ButtonVariant } from "~/components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";

import {
  plainTextNodes,
  richTextBlocks,
  tableBlock,
  textOf,
  type SlackBlock,
  type SlackElement,
  type SlackTextObject,
} from "./blockKit";
import { parseMarkdown } from "./markdown";
import { useSlackFileUrl } from "./fileProxy";
import { isSafeUrl } from "./mrkdwn";
import { renderNodes, SlackMrkdwn } from "./SlackMrkdwn";
import { RichBlocks } from "./SlackRichText";

function BlockText({
  text,
  className,
}: {
  readonly text: SlackTextObject | string | undefined;
  readonly className?: string;
}) {
  if (text === undefined || textOf(text) === "") return null;
  if (typeof text !== "string" && text.type === "plain_text") {
    return (
      <p className={cn("wrap-anywhere whitespace-pre-wrap", className)}>
        {renderNodes(plainTextNodes(text.text))}
      </p>
    );
  }
  return <SlackMrkdwn text={textOf(text)} {...(className ? { className } : {})} />;
}

const buttonVariant = (element: SlackElement): ButtonVariant =>
  element.style === "primary" ? "default" : element.style === "danger" ? "destructive" : "outline";

/**
 * A Block Kit control. Link buttons open their URL; anything that would call back into the app
 * (buttons with a value, menus, pickers) only works inside Slack, so it shows disabled.
 */
export function BlockControl({
  element,
  size = "sm",
}: {
  readonly element: SlackElement;
  readonly size?: "sm" | "default";
}) {
  const label =
    textOf(element.text) ||
    textOf(element.placeholder) ||
    (element.type === "overflow" ? "" : "Options");
  if (element.type === "button" && element.url !== undefined && isSafeUrl(element.url)) {
    return (
      <Button
        size={size}
        variant={buttonVariant(element)}
        render={<a href={element.url} target="_blank" rel="noreferrer noopener" />}
      >
        {label}
      </Button>
    );
  }
  if (element.type === "image") return null;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size={element.type === "overflow" ? "icon-sm" : size}
            variant={element.type === "button" ? buttonVariant(element) : "outline"}
            aria-disabled
            aria-label={element.type === "overflow" ? "More options" : undefined}
          />
        }
      >
        {element.type === "overflow" ? <EllipsisIcon /> : label}
        {element.type !== "button" && element.type !== "overflow" ? <ChevronDownIcon /> : null}
      </TooltipTrigger>
      <TooltipPopup side="top">App actions only work in Slack</TooltipPopup>
    </Tooltip>
  );
}

function BlockImage({ block }: { readonly block: SlackBlock }) {
  const privateUrl = block.slack_file?.url ?? null;
  const proxied = useSlackFileUrl(block.image_url === undefined ? privateUrl : null);
  const src = block.image_url ?? (proxied.status === "ready" ? proxied.url : undefined);
  return (
    <figure className="flex flex-col gap-1">
      {block.title ? (
        <figcaption className="text-muted-foreground text-xs">{textOf(block.title)}</figcaption>
      ) : null}
      {src ? (
        <img
          src={src}
          alt={block.alt_text ?? ""}
          loading="lazy"
          className="max-h-80 max-w-full self-start rounded-lg border object-contain sm:max-w-md"
        />
      ) : (
        <span className="text-muted-foreground text-xs italic">
          {block.alt_text || "Image"}
          {proxied.status === "error" ? " (only visible in Slack)" : ""}
        </span>
      )}
    </figure>
  );
}

function Block({ block, trailing }: { readonly block: SlackBlock; readonly trailing?: ReactNode }) {
  switch (block.type) {
    case "section":
      return (
        <div className="flex min-w-0 gap-3">
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <BlockText text={block.text} />
            {block.fields && block.fields.length > 0 ? (
              <div className="grid max-w-xl grid-cols-2 gap-x-6 gap-y-2">
                {block.fields.map((field, index) => (
                  // oxlint-disable-next-line react/no-array-index-key -- fields have no identity besides position
                  <BlockText key={index} text={field} />
                ))}
              </div>
            ) : null}
          </div>
          {block.accessory?.type === "image" && block.accessory.image_url ? (
            <img
              src={block.accessory.image_url}
              alt={block.accessory.alt_text ?? ""}
              loading="lazy"
              className="size-22 shrink-0 rounded-md object-cover"
            />
          ) : block.accessory ? (
            <div className="shrink-0">
              <BlockControl element={block.accessory} />
            </div>
          ) : null}
        </div>
      );
    case "header":
      return (
        <p role="heading" aria-level={2} className="font-bold text-lg leading-snug">
          {renderNodes(plainTextNodes(textOf(block.text)))}
        </p>
      );
    case "context":
      return (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground text-xs">
          {(block.elements ?? []).map((element, index) =>
            element.type === "image" ? (
              <img
                // oxlint-disable-next-line react/no-array-index-key -- context items have no identity besides position
                key={index}
                src={element.image_url}
                alt={element.alt_text ?? ""}
                loading="lazy"
                className="size-4 rounded-xs"
              />
            ) : (
              <BlockText
                // oxlint-disable-next-line react/no-array-index-key -- context items have no identity besides position
                key={index}
                text={
                  element.type === "plain_text" || element.type === "mrkdwn"
                    ? { type: element.type, text: textOf(element.text) }
                    : element.text
                }
              />
            ),
          )}
        </div>
      );
    case "divider":
      return <hr className="border-border" />;
    case "image":
      return <BlockImage block={block} />;
    case "actions":
      return (
        <div className="flex flex-wrap gap-2">
          {(block.elements ?? []).map((element, index) => (
            // oxlint-disable-next-line react/no-array-index-key -- controls have no identity besides position
            <BlockControl key={index} element={element} />
          ))}
        </div>
      );
    case "rich_text":
      return <RichBlocks blocks={richTextBlocks(block.elements)} trailing={trailing} />;
    case "markdown":
      return <RichBlocks blocks={parseMarkdown(textOf(block.text))} trailing={trailing} />;
    case "table":
      return <RichBlocks blocks={[tableBlock(block)]} />;
    case "video": {
      const url = block.title_url;
      return (
        <a
          href={url && isSafeUrl(url) ? url : undefined}
          target="_blank"
          rel="noreferrer noopener"
          className="flex max-w-md flex-col gap-1.5 hover:underline"
        >
          <span className="font-semibold text-info-foreground">{textOf(block.title)}</span>
          {block.thumbnail_url ? (
            <span className="relative block">
              <img
                src={block.thumbnail_url}
                alt={block.alt_text ?? ""}
                loading="lazy"
                className="max-h-64 rounded-lg border object-cover"
              />
              <span className="absolute inset-0 grid place-items-center">
                <PlayIcon className="size-10 fill-background text-background drop-shadow" />
              </span>
            </span>
          ) : null}
        </a>
      );
    }
    default:
      return null;
  }
}

/** A message's or attachment's Block Kit layout; unknown block types are skipped. */
export function SlackBlocks({
  blocks,
  className,
  trailing,
}: {
  readonly blocks: ReadonlyArray<SlackBlock>;
  readonly className?: string;
  /** Inline content after the last line of text, like Slack's "(edited)". */
  readonly trailing?: ReactNode;
}) {
  const last = blocks.at(-1);
  const inline = last?.type === "rich_text" || last?.type === "markdown";
  return (
    <div className={cn("flex min-w-0 flex-col gap-2", className)}>
      {blocks.map((block, index) => (
        <Block
          key={block.block_id ?? index}
          block={block}
          trailing={inline && index === blocks.length - 1 ? trailing : undefined}
        />
      ))}
      {inline ? null : trailing}
    </div>
  );
}
