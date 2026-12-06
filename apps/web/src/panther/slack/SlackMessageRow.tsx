import {
  BotIcon,
  BotMessageSquareIcon,
  CopyIcon,
  EllipsisIcon,
  FileIcon,
  ImageIcon,
  MessageSquareTextIcon,
  PencilIcon,
  SmilePlusIcon,
  Trash2Icon,
  EyeOffIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "~/components/ui/menu";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { toastManager } from "~/components/ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { requestConfirmDialog } from "~/confirmDialog";
import { cn } from "~/lib/utils";

import { SlackEmoji } from "./SlackEmoji";
import { QUICK_REACTIONS, emojiFor, searchEmoji } from "./emoji";
import { mentionsUser, parseMrkdwn } from "./mrkdwn";
import { markKey, markUnreadFrom } from "./readState";
import {
  fetchPermalink,
  type SlackAttachment,
  type SlackFile,
  type SlackMessage,
  type SlackReaction,
  type SlackUser,
} from "./slackApi";
import { useSlack } from "./slackContext";
import {
  decodeForEditing,
  encodeOutgoing,
  formatFileSize,
  linkUnfurls,
  messageAuthor,
  messageBodies,
  tsToDate,
  userLabel,
} from "./slackLogic";
import { editMessage, removeMessage, toggleReaction } from "./slackStore";
import { SlackAvatar } from "./SlackAvatar";
import { SlackMrkdwn } from "./SlackMrkdwn";

export const formatTime = (ts: string) =>
  tsToDate(ts).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

const SYSTEM_SUBTYPES = new Set([
  "channel_join",
  "channel_leave",
  "group_join",
  "group_leave",
  "channel_topic",
  "channel_purpose",
  "channel_name",
  "channel_archive",
  "channel_unarchive",
  "pinned_item",
]);

function ToolbarButton({
  label,
  onClick,
  children,
}: {
  readonly label: string;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={<Button size="icon-xs" variant="ghost" aria-label={label} onClick={onClick} />}
      >
        {children}
      </TooltipTrigger>
      <TooltipPopup side="top">{label}</TooltipPopup>
    </Tooltip>
  );
}

function reportError(title: string, error: unknown) {
  toastManager.add({
    type: "error",
    title,
    description: error instanceof Error ? error.message : String(error),
  });
}

function ReactionPicker({
  onPick,
  pill = false,
}: {
  readonly onPick: (name: string) => void;
  readonly pill?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const results =
    query.trim() === ""
      ? QUICK_REACTIONS.map((name) => [name, emojiFor(name)!] as const)
      : searchEmoji(query, 40);
  const pick = (name: string) => {
    setOpen(false);
    setQuery("");
    onPick(name);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            size={pill ? "icon-xs-pill" : "icon-xs"}
            variant={pill ? "ghost-muted" : "ghost"}
            aria-label="Add reaction"
          />
        }
      >
        <SmilePlusIcon />
      </PopoverTrigger>
      <PopoverPopup width="sm" padding="compact" side="top" align="end">
        <Input
          size="sm"
          autoFocus
          placeholder="Search emoji"
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && results[0]) pick(results[0][0]);
          }}
        />
        <div className="mt-2 grid grid-cols-8 gap-0.5">
          {results.map(([name, glyph]) => (
            <Button
              key={name}
              size="icon-sm"
              variant="ghost"
              aria-label={name}
              onClick={() => pick(name)}
            >
              <span className="text-lg">{glyph}</span>
            </Button>
          ))}
        </div>
        {results.length === 0 ? (
          <p className="py-2 text-center text-muted-foreground text-xs">No emoji found</p>
        ) : null}
      </PopoverPopup>
    </Popover>
  );
}

function FileCard({ file }: { readonly file: SlackFile }) {
  const isImage = file.mimetype?.startsWith("image/") === true;
  const Icon = isImage ? ImageIcon : FileIcon;
  const details = [file.pretty_type ?? file.filetype?.toUpperCase(), formatFileSize(file.size)]
    .filter(Boolean)
    .join(" · ");
  if (file.mode === "tombstone") {
    return <p className="text-muted-foreground text-xs italic">This file was deleted.</p>;
  }
  return (
    <a
      href={file.permalink}
      target="_blank"
      rel="noreferrer noopener"
      className="flex w-72 max-w-full items-center gap-3 rounded-lg border bg-card px-3 py-2 hover:bg-accent"
    >
      <span className="grid size-8 shrink-0 place-items-center rounded-md bg-primary/10 text-primary">
        <Icon className="size-4" />
      </span>
      <span className="min-w-0">
        <span className="block truncate font-medium text-sm">
          {file.title ?? file.name ?? "File"}
        </span>
        <span className="block truncate text-muted-foreground text-xs">
          {details || "Open in Slack"}
        </span>
      </span>
    </a>
  );
}

const ATTACHMENT_COLOR = /^#?([0-9a-f]{6})$/i;

function hostOf(url: string | undefined) {
  if (url === undefined) return undefined;
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return undefined;
  }
}

/** A link preview Slack attached; falls back to a plain link when Slack sent no title or text. */
function LinkUnfurl({ attachment }: { readonly attachment: SlackAttachment }) {
  const url = attachment.title_link ?? attachment.from_url ?? attachment.original_url;
  const source = attachment.is_msg_unfurl
    ? attachment.author_name
    : (attachment.service_name ?? hostOf(url));
  const color = ATTACHMENT_COLOR.exec(attachment.color ?? "")?.[1];
  const title = attachment.title;
  const text = attachment.text;
  if (!title && !text && !attachment.image_url) {
    const label = attachment.fallback ?? url;
    if (!label) return null;
    return (
      <a
        href={url}
        target="_blank"
        rel="noreferrer noopener"
        className="mt-1 block max-w-xl truncate text-info-foreground text-xs hover:underline"
      >
        {label}
      </a>
    );
  }
  return (
    <div
      className="mt-1.5 flex max-w-xl gap-3 border-l-2 border-muted-foreground/30 pl-3"
      style={color ? { borderLeftColor: `#${color}` } : undefined}
    >
      <div className="min-w-0 flex-1">
        {source ? (
          <div className="flex items-center gap-1.5 text-muted-foreground text-xs">
            {attachment.service_icon ? (
              <img
                src={attachment.service_icon}
                alt=""
                loading="lazy"
                className="size-3.5 rounded-xs"
              />
            ) : null}
            <span className="truncate">{source}</span>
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
        {text ? <SlackMrkdwn text={text} className="line-clamp-4 text-foreground/80" /> : null}
        {attachment.image_url && !attachment.thumb_url ? (
          <img
            src={attachment.image_url}
            alt=""
            loading="lazy"
            className="mt-1.5 max-h-64 max-w-full rounded-md border object-contain"
          />
        ) : null}
      </div>
      {attachment.thumb_url ? (
        <img
          src={attachment.thumb_url}
          alt=""
          loading="lazy"
          className="size-16 shrink-0 rounded-md border object-cover"
        />
      ) : null}
    </div>
  );
}

function ReactionPill({
  reaction,
  reacted,
  users,
  onToggle,
}: {
  readonly reaction: SlackReaction;
  readonly reacted: boolean;
  readonly users: ReadonlyMap<string, SlackUser>;
  readonly onToggle: () => void;
}) {
  const who = reaction.users.map((id) => userLabel(id, users));
  const others = reaction.count - who.length;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-pressed={reacted}
            aria-label={`${reaction.name}, ${reaction.count}`}
            onClick={onToggle}
            className={cn(
              "inline-flex h-6 cursor-pointer items-center gap-1 rounded-full border px-2 text-xs tabular-nums outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
              reacted
                ? "border-info/50 bg-info/10 font-medium text-info-foreground hover:bg-info/16"
                : "border-border bg-muted/50 text-muted-foreground hover:border-muted-foreground/40 hover:bg-muted",
            )}
          />
        }
      >
        <span className="text-sm leading-none">
          <SlackEmoji name={reaction.name} />
        </span>
        <span>{reaction.count}</span>
      </TooltipTrigger>
      <TooltipPopup side="top" className="max-w-64">
        {who.join(", ")}
        {others > 0 ? ` and ${others} more` : ""} reacted with :{reaction.name}:
      </TooltipPopup>
    </Tooltip>
  );
}

function EditBox({
  initial,
  onCancel,
  onSave,
}: {
  readonly initial: string;
  readonly onCancel: () => void;
  readonly onSave: (text: string) => void;
}) {
  const [text, setText] = useState(initial);
  return (
    <div className="mt-1 flex flex-col gap-2 rounded-lg border bg-card p-2 focus-within:border-ring">
      <textarea
        autoFocus
        value={text}
        aria-label="Edit message"
        onChange={(event) => setText(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            onCancel();
          }
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            onSave(text);
          }
        }}
        className="field-sizing-content max-h-64 min-h-10 w-full resize-none bg-transparent px-1 text-sm outline-none"
      />
      <div className="flex justify-end gap-2">
        <Button size="xs" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button size="xs" onClick={() => onSave(text)} disabled={text.trim() === ""}>
          Save
        </Button>
      </div>
    </div>
  );
}

export function SlackMessageRow({
  channel,
  message,
  grouped,
  context,
  inThread,
  focused,
}: {
  readonly channel: string;
  readonly message: SlackMessage;
  readonly grouped: boolean;
  /** Messages before this one, for "Ask my agent". */
  readonly context: () => ReadonlyArray<SlackMessage>;
  readonly inThread: boolean;
  readonly focused: boolean;
}) {
  const { directory, openThread, askAgent } = useSlack();
  const [editing, setEditing] = useState<{
    readonly text: string;
    readonly tokens: ReturnType<typeof decodeForEditing>["tokens"];
  } | null>(null);
  const me = directory.identity.user_id;
  const author = messageAuthor(message, directory.users, directory.bots);
  const unfurls = linkUnfurls(message);
  const mine = message.user === me && message.bot_id === undefined;
  const bodies = messageBodies(message);
  const mentionsMe = !mine && bodies.some((body) => mentionsUser(parseMrkdwn(body), me));
  const names = {
    user: (id: string) =>
      directory.users.get(id)?.profile?.display_name || directory.users.get(id)?.real_name,
    channel: (id: string) => directory.conversationsById.get(id)?.name,
  };

  if (SYSTEM_SUBTYPES.has(message.subtype ?? "")) {
    return (
      <div className="flex items-center gap-3 px-5 py-1 text-muted-foreground text-xs">
        <span className="w-9 shrink-0 text-right tabular-nums">{formatTime(message.ts)}</span>
        <SlackMrkdwn text={message.text ?? ""} />
      </div>
    );
  }

  const react = (name: string) => {
    toggleReaction(channel, message.ts, name).catch((error: unknown) =>
      reportError("Couldn't update the reaction", error),
    );
  };
  const copyLink = async () => {
    try {
      const permalink = await fetchPermalink(channel, message.ts);
      await navigator.clipboard.writeText(permalink);
      toastManager.add({ type: "success", title: "Link copied" });
    } catch (error) {
      reportError("Couldn't copy the link", error);
    }
  };
  const remove = async () => {
    const confirmed = await (requestConfirmDialog("Delete this message?\nThis can't be undone.", {
      variant: "destructive",
    }) ?? Promise.resolve(window.confirm("Delete this message?")));
    if (!confirmed) return;
    removeMessage(channel, message.ts).catch((error: unknown) =>
      reportError("Couldn't delete the message", error),
    );
  };
  const save = (text: string) => {
    if (editing === null) return;
    const encoded = encodeOutgoing(text.trim(), editing.tokens);
    setEditing(null);
    editMessage(channel, message.ts, encoded).catch((error: unknown) =>
      reportError("Couldn't edit the message", error),
    );
  };

  return (
    <div
      className={cn(
        "group relative flex gap-3 px-5 hover:bg-muted/60",
        grouped ? "py-0.5" : "pt-2 pb-1",
        mentionsMe &&
          "bg-warning/8 before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-warning hover:bg-warning/12",
        focused && "bg-info/10",
      )}
    >
      <div className="w-9 shrink-0">
        {grouped ? (
          <span className="invisible block pt-1 text-right text-3xs text-muted-foreground tabular-nums group-focus-within:visible group-hover:visible">
            {formatTime(message.ts)}
          </span>
        ) : (
          <SlackAvatar name={author.name} image={author.image} bot={author.isBot} />
        )}
      </div>
      <div className="min-w-0 flex-1 text-sm">
        {grouped ? null : (
          <div className="flex items-baseline gap-2">
            <span className="truncate font-semibold text-foreground">{author.name}</span>
            {author.isBot ? (
              <span className="inline-flex items-center gap-0.5 rounded-sm bg-muted px-1 text-3xs text-muted-foreground uppercase">
                <BotIcon className="size-3" />
                App
              </span>
            ) : null}
            <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
              {formatTime(message.ts)}
            </span>
          </div>
        )}
        {editing !== null ? (
          <EditBox initial={editing.text} onCancel={() => setEditing(null)} onSave={save} />
        ) : (
          <div className="max-w-3xl text-foreground/95 leading-normal">
            {bodies.map((body, index) => (
              // oxlint-disable-next-line react/no-array-index-key -- bodies have no identity besides position and never reorder
              <SlackMrkdwn key={index} text={body} />
            ))}
            {message.edited ? (
              <span className="text-muted-foreground text-xs"> (edited)</span>
            ) : null}
          </div>
        )}
        {unfurls.map((attachment, index) => (
          // oxlint-disable-next-line react/no-array-index-key -- unfurls have no ID and never reorder
          <LinkUnfurl key={index} attachment={attachment} />
        ))}
        {message.files && message.files.length > 0 ? (
          <div className="mt-1.5 flex flex-wrap gap-2">
            {message.files.map((file) => (
              <FileCard key={file.id} file={file} />
            ))}
          </div>
        ) : null}
        {message.reactions && message.reactions.length > 0 ? (
          <div className="mt-1.5 flex flex-wrap items-center gap-1">
            {message.reactions.map((reaction) => {
              const reacted = reaction.users.includes(me);
              return (
                <ReactionPill
                  key={reaction.name}
                  reaction={reaction}
                  reacted={reacted}
                  users={directory.users}
                  onToggle={() => react(reaction.name)}
                />
              );
            })}
            <ReactionPicker onPick={react} pill />
          </div>
        ) : null}
        {!inThread && message.reply_count ? (
          <Button
            size="xs"
            variant="ghost"
            className="mt-1 -ml-2"
            onClick={() => openThread(channel, message.thread_ts ?? message.ts)}
          >
            <span className="flex -space-x-1">
              {(message.reply_users ?? []).slice(0, 3).map((id) => {
                const user = directory.users.get(id);
                return (
                  <SlackAvatar
                    key={id}
                    size="xs"
                    name={userLabel(id, directory.users)}
                    image={user?.profile?.image_48}
                  />
                );
              })}
            </span>
            <span className="font-semibold text-primary">
              {message.reply_count} {message.reply_count === 1 ? "reply" : "replies"}
            </span>
            {message.latest_reply ? (
              <span className="font-normal text-muted-foreground">
                Last reply {formatTime(message.latest_reply)}
              </span>
            ) : null}
          </Button>
        ) : null}
      </div>

      <div className="absolute -top-3 right-4 z-10 hidden items-center gap-0.5 rounded-lg border bg-popover p-0.5 shadow-sm group-focus-within:flex group-hover:flex">
        <ReactionPicker onPick={react} />
        {inThread ? null : (
          <ToolbarButton
            label="Reply in thread"
            onClick={() => openThread(channel, message.thread_ts ?? message.ts)}
          >
            <MessageSquareTextIcon />
          </ToolbarButton>
        )}
        <ToolbarButton label="Copy link" onClick={() => void copyLink()}>
          <CopyIcon />
        </ToolbarButton>
        <Button size="xs" variant="ghost" onClick={() => askAgent(channel, message, context())}>
          <BotMessageSquareIcon />
          Ask my agent
        </Button>
        {inThread && !mine ? null : (
          <Menu>
            <MenuTrigger
              render={<Button size="icon-xs" variant="ghost" aria-label="More actions" />}
            >
              <EllipsisIcon />
            </MenuTrigger>
            <MenuPopup align="end">
              {inThread ? null : (
                <MenuItem
                  onClick={() => {
                    markUnreadFrom(markKey(directory.identity.team_id, channel), message.ts);
                    toastManager.add({ type: "info", title: "Marked unread on this device" });
                  }}
                >
                  <EyeOffIcon />
                  Mark unread from here
                </MenuItem>
              )}
              {mine ? (
                <>
                  {inThread ? null : <MenuSeparator />}
                  <MenuItem onClick={() => setEditing(decodeForEditing(message.text ?? "", names))}>
                    <PencilIcon />
                    Edit message
                  </MenuItem>
                  <MenuItem variant="destructive" onClick={() => void remove()}>
                    <Trash2Icon />
                    Delete message
                  </MenuItem>
                </>
              ) : null}
            </MenuPopup>
          </Menu>
        )}
      </div>
    </div>
  );
}
