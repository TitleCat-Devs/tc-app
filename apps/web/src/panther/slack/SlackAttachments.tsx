import { BotIcon } from "lucide-react";

import { cn } from "~/lib/utils";

import { unfurlCard, type UnfurlCard } from "./blockKit";
import { decodeEntities, parseMrkdwn } from "./mrkdwn";
import type { SlackAttachment, SlackMessage } from "./slackApi";
import { useSlack } from "./slackContext";
import { isLinkUnfurl } from "./slackLogic";
import { BlockControl, SlackBlocks } from "./SlackBlocks";
import { renderNodes, SlackMrkdwn } from "./SlackMrkdwn";

const ATTACHMENT_COLOR = /^#?([0-9a-f]{6})$/i;
const NAMED_COLOR: Readonly<Record<string, string>> = {
  good: "2eb67d",
  warning: "ecb22e",
  danger: "e01e5a",
};

const barColor = (color: string | undefined) =>
  NAMED_COLOR[color ?? ""] ?? ATTACHMENT_COLOR.exec(color ?? "")?.[1];

/** Slack escapes `&`, `<` and `>` in attachment text fields, plain ones included. */
const plain = (text: string | undefined) => (text ? decodeEntities(text) : undefined);

/** A 4px rounded rail, like Slack's, in the attachment's color or a quiet neutral. */
function Rail({ color }: { readonly color: string | undefined }) {
  return (
    <span
      aria-hidden
      className="w-1 shrink-0 self-stretch rounded-full bg-border"
      style={color ? { backgroundColor: `#${color}` } : undefined}
    />
  );
}

function hostOf(url: string | undefined) {
  if (url === undefined) return undefined;
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return undefined;
  }
}

/** A link preview Slack attached; nothing when Slack sent no title, text or image. */
function LinkUnfurl({ attachment }: { readonly attachment: SlackAttachment }) {
  const url = attachment.title_link ?? attachment.from_url ?? attachment.original_url;
  const title = plain(attachment.title);
  const text = attachment.text;
  // Slack's bare unfurls only repeat the message's own link, often as "[no preview available]".
  if (!title && !text && !attachment.image_url) return null;
  if (attachment.is_msg_unfurl) return <MessageUnfurl attachment={attachment} url={url} />;
  const source = plain(attachment.service_name) ?? hostOf(url);
  return (
    <div className="mt-1.5 flex max-w-xl flex-col overflow-hidden rounded-lg border">
      <div className="flex min-w-0">
        <div className="flex min-w-0 flex-1 flex-col gap-1 p-3">
          {title ? (
            url ? (
              <a
                href={url}
                target="_blank"
                rel="noreferrer noopener"
                className="line-clamp-2 font-bold text-foreground hover:underline"
              >
                {title}
              </a>
            ) : (
              <p className="line-clamp-2 font-bold">{title}</p>
            )
          ) : null}
          {text ? <SlackMrkdwn text={text} className="line-clamp-6 text-foreground/80" /> : null}
          {source ? (
            <div className="mt-0.5 flex items-center gap-1.5 text-muted-foreground text-xs">
              {attachment.service_icon ? (
                <img
                  src={attachment.service_icon}
                  alt=""
                  loading="lazy"
                  className="size-4 rounded-xs"
                />
              ) : null}
              <span className="truncate">{source}</span>
            </div>
          ) : null}
        </div>
        {attachment.thumb_url ? (
          <img
            src={attachment.thumb_url}
            alt=""
            loading="lazy"
            className="w-32 shrink-0 self-stretch border-l bg-muted object-cover"
          />
        ) : null}
      </div>
      {attachment.image_url && !attachment.thumb_url ? (
        <img
          src={attachment.image_url}
          alt=""
          loading="lazy"
          className="max-h-80 w-full border-t object-cover object-top"
        />
      ) : null}
    </div>
  );
}

/** A shared Slack message: its author and text beside a rail, like a quote. */
function MessageUnfurl({
  attachment,
  url,
}: {
  readonly attachment: SlackAttachment;
  readonly url: string | undefined;
}) {
  const title = plain(attachment.title);
  return (
    <div className="mt-1.5 flex max-w-xl gap-3">
      <Rail color={undefined} />
      <div className="min-w-0 flex-1">
        {attachment.author_name ? (
          <div className="flex items-center gap-1.5 font-semibold text-xs">
            {attachment.author_icon ? (
              <img
                src={attachment.author_icon}
                alt=""
                loading="lazy"
                className="size-4 rounded-xs"
              />
            ) : null}
            <span className="truncate">{plain(attachment.author_name)}</span>
          </div>
        ) : null}
        {title ? (
          url ? (
            <a
              href={url}
              target="_blank"
              rel="noreferrer noopener"
              className="line-clamp-2 font-semibold text-info-foreground hover:underline"
            >
              {title}
            </a>
          ) : (
            <p className="line-clamp-2 font-semibold">{title}</p>
          )
        ) : null}
        {attachment.text ? (
          <SlackMrkdwn text={attachment.text} className="line-clamp-4 text-foreground/80" />
        ) : null}
      </div>
    </div>
  );
}

export function CardIcon({
  icon,
  size = "md",
}: {
  readonly icon: string | null;
  readonly size?: "md" | "sm";
}) {
  const box = size === "md" ? "size-10 rounded-lg" : "size-5 rounded-sm";
  return icon ? (
    <img src={icon} alt="" loading="lazy" className={cn("shrink-0 bg-muted object-cover", box)} />
  ) : (
    <span className={cn("grid shrink-0 place-items-center bg-muted text-muted-foreground", box)}>
      <BotIcon className={size === "md" ? "size-5" : "size-3.5"} />
    </span>
  );
}

/** Inline mrkdwn without the block wrapper, for titles inside buttons. */
export const inlineMrkdwn = (text: string) => renderNodes(parseMrkdwn(text));

/** An app's unfurl, laid out like Slack's work object card. */
function UnfurlCardView({
  card,
  icon,
  source,
  onOpen,
}: {
  readonly card: UnfurlCard;
  readonly icon: string | null;
  readonly source: string | null;
  readonly onOpen: () => void;
}) {
  return (
    <div className="mt-1.5 flex max-w-xl flex-col gap-1">
      {source ? <p className="text-muted-foreground text-xs">{source}</p> : null}
      <div className="overflow-hidden rounded-xl border bg-card transition-colors hover:border-muted-foreground/40">
        <div className="relative flex gap-3 p-4">
          <CardIcon icon={icon} />
          <div className="flex min-w-0 flex-1 flex-col gap-3">
            <div className="min-w-0">
              {card.title ? (
                <button
                  type="button"
                  onClick={onOpen}
                  className="cursor-pointer text-left font-semibold text-base leading-snug outline-none after:absolute after:inset-0 after:rounded-t-xl hover:underline focus-visible:underline"
                >
                  {inlineMrkdwn(card.title)}
                </button>
              ) : null}
              {card.subtitle.map((line) => (
                <SlackMrkdwn key={line} text={line} className="text-muted-foreground text-sm" />
              ))}
            </div>
            {card.fields.length > 0 ? (
              <dl className="grid grid-cols-2 gap-x-6 gap-y-3">
                {card.fields.map((field, index) => (
                  // oxlint-disable-next-line react/no-array-index-key -- fields have no identity besides position
                  <div key={index} className="min-w-0">
                    {field.label ? (
                      <dt className="text-muted-foreground text-sm">{field.label}</dt>
                    ) : null}
                    <dd className="text-sm">
                      <SlackMrkdwn text={field.value} />
                    </dd>
                  </div>
                ))}
              </dl>
            ) : null}
            {card.rest.length > 0 ? <SlackBlocks blocks={card.rest} /> : null}
          </div>
        </div>
        {card.actions.length > 0 ? (
          <div className="flex flex-wrap items-center justify-end gap-2 border-t px-4 py-3">
            {card.actions.map((element, index) => (
              // oxlint-disable-next-line react/no-array-index-key -- controls have no identity besides position
              <BlockControl key={index} element={element} />
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** A bot's attachment: a colored bar beside its blocks or its classic fields. */
function LegacyAttachment({ attachment }: { readonly attachment: SlackAttachment }) {
  // Slack draws block attachments with a neutral rail whatever their color.
  const color = attachment.blocks?.length ? undefined : barColor(attachment.color);
  const fields = attachment.fields ?? [];
  const title = plain(attachment.title);
  return (
    <div className="mt-1.5 flex max-w-xl gap-3 text-sm">
      <Rail color={color} />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        {attachment.pretext ? <SlackMrkdwn text={attachment.pretext} /> : null}
        {attachment.author_name ? (
          <div className="flex items-center gap-1.5 font-semibold text-xs">
            {attachment.author_icon ? (
              <img
                src={attachment.author_icon}
                alt=""
                loading="lazy"
                className="size-4 rounded-xs"
              />
            ) : null}
            {plain(attachment.author_name)}
          </div>
        ) : null}
        {title ? (
          attachment.title_link ? (
            <a
              href={attachment.title_link}
              target="_blank"
              rel="noreferrer noopener"
              className="font-semibold text-info-foreground hover:underline"
            >
              {title}
            </a>
          ) : (
            <p className="font-semibold">{title}</p>
          )
        ) : null}
        {attachment.text ? <SlackMrkdwn text={attachment.text} /> : null}
        {attachment.blocks && attachment.blocks.length > 0 ? (
          <SlackBlocks blocks={attachment.blocks} />
        ) : null}
        {fields.length > 0 ? (
          <dl className="grid grid-cols-2 gap-x-6 gap-y-2">
            {fields.map((field, index) => (
              <div
                // oxlint-disable-next-line react/no-array-index-key -- fields have no identity besides position
                key={index}
                className={cn("min-w-0", field.short ? "col-span-1" : "col-span-2")}
              >
                {field.title ? <dt className="font-semibold">{plain(field.title)}</dt> : null}
                {field.value ? (
                  <dd>
                    <SlackMrkdwn text={field.value} />
                  </dd>
                ) : null}
              </div>
            ))}
          </dl>
        ) : null}
        {attachment.image_url ? (
          <img
            src={attachment.image_url}
            alt=""
            loading="lazy"
            className="max-h-64 max-w-full self-start rounded-md border object-contain"
          />
        ) : null}
        {attachment.footer ? (
          <div className="flex items-center gap-1.5 text-muted-foreground text-xs">
            {attachment.footer_icon ? (
              <img
                src={attachment.footer_icon}
                alt=""
                loading="lazy"
                className="size-4 rounded-xs"
              />
            ) : null}
            <SlackMrkdwn text={attachment.footer} />
          </div>
        ) : null}
        {!attachment.pretext &&
        !attachment.title &&
        !attachment.text &&
        fields.length === 0 &&
        !attachment.blocks?.length &&
        attachment.fallback ? (
          <SlackMrkdwn text={attachment.fallback} />
        ) : null}
      </div>
    </div>
  );
}

/** Opening a card shows its details in the side panel when it has fields, else its link. */
function cardOpener(card: UnfurlCard, open: () => void): (() => void) | null {
  if (card.fields.length > 0) return open;
  if (card.url && /^https?:/i.test(card.url)) {
    const url = card.url;
    return () => window.open(url, "_blank", "noopener");
  }
  return null;
}

export function MessageAttachments({
  channel,
  message,
}: {
  readonly channel: string;
  readonly message: SlackMessage;
}) {
  const { directory, openCard } = useSlack();
  return (message.attachments ?? []).map((attachment, index) => {
    const card = isLinkUnfurl(attachment) ? unfurlCard(attachment, message.blocks) : null;
    if (card !== null) {
      const bot =
        attachment.bot_id === undefined ? undefined : directory.bots.get(attachment.bot_id);
      const open = cardOpener(card, () => openCard(channel, message.ts, index));
      return (
        <UnfurlCardView
          // oxlint-disable-next-line react/no-array-index-key -- attachments have no ID and never reorder
          key={index}
          card={card}
          icon={card.icon ?? bot?.icons?.image_72 ?? bot?.icons?.image_48 ?? null}
          source={card.source ?? bot?.name ?? null}
          onOpen={open ?? (() => undefined)}
        />
      );
    }
    return isLinkUnfurl(attachment) ? (
      // oxlint-disable-next-line react/no-array-index-key -- attachments have no ID and never reorder
      <LinkUnfurl key={index} attachment={attachment} />
    ) : (
      // oxlint-disable-next-line react/no-array-index-key -- attachments have no ID and never reorder
      <LegacyAttachment key={index} attachment={attachment} />
    );
  });
}
