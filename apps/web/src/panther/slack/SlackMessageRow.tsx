import {
  BotIcon,
  ChevronRightIcon,
  EllipsisIcon,
  Link2Icon,
  LinkIcon,
  MessageSquareTextIcon,
  PencilIcon,
  SmilePlusIcon,
  Trash2Icon,
  EyeOffIcon,
  TypeIcon,
  UnlinkIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "~/components/ui/menu";
import { toastManager } from "~/components/ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { requestConfirmDialog } from "~/confirmDialog";
import { cn } from "~/lib/utils";

import { hasRenderableBlocks } from "./blockKit";
import { SlackEmojiPopover } from "./SlackEmojiPicker";
import { SlackEmoji } from "./SlackEmoji";
import { mentionsUser, mrkdwnToPlainText, parseMrkdwn } from "./mrkdwn";
import { fetchPermalink, type SlackMessage, type SlackUser } from "./slackApi";
import { recordEmojiUse, useComposerPrefs } from "./slackComposerPrefs";
import { useSlack } from "./slackContext";
import {
  activeStatus,
  dayLabel,
  decodeForEditing,
  encodeOutgoing,
  groupReactions,
  lastReplyLabel,
  messageAuthor,
  messageBodies,
  nameList,
  reactionToToggle,
  tsToDate,
  userLabel,
  type ReactionGroup,
} from "./slackLogic";
import { useIsVip } from "./slackSidebarStore";
import { editMessage, markUnreadEverywhere, removeMessage, toggleReaction } from "./slackStore";
import { MessageAttachments } from "./SlackAttachments";
import { SlackAskPopover } from "./SlackAskPopover";
import { SlackAvatar } from "./SlackAvatar";
import { SlackBlocks } from "./SlackBlocks";
import { MessageFiles } from "./SlackFiles";
import { SlackMrkdwn } from "./SlackMrkdwn";
import { reportFailure } from "./SlackSidebarMenus";
import { isSystemMessage, SlackSystemRow } from "./SlackSystemRow";
import { errorMessage } from "../errorMessage";
import { useSessionLinkToggle } from "../links/AddToSessionButton";
import { type ItemRef, presentRefs, slackMessageId, slackMessageRef } from "../links/itemRef";
import { ItemPresence } from "../links/ItemPresence";
import { slackMessageItem, slackMessageKey } from "../selection/items";
import { SELECTED_ROW_CLASS, SelectMenuItem, useSelectable } from "../selection/useSelectable";
import { promptConversationLabel } from "./agentPrompt";

export const formatTime = (ts: string) =>
  tsToDate(ts).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

function timeWithDay(ts: string) {
  const day = dayLabel(tsToDate(ts), new Date());
  return day === "Today" ? formatTime(ts) : `${day} at ${formatTime(ts)}`;
}

/** Slack's default quick reactions, before any emoji have been used. */
const DEFAULT_QUICK_REACTIONS = ["white_check_mark", "eyes", "raised_hands"];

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
        render={<Button size="icon" variant="ghost" aria-label={label} onClick={onClick} />}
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
    description: errorMessage(error),
  });
}

function ReactionPicker({
  onPick,
  pill = false,
  onOpenChange,
}: {
  readonly onPick: (name: string) => void;
  readonly pill?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
}) {
  return (
    <SlackEmojiPopover
      align="end"
      onPick={onPick}
      {...(onOpenChange ? { onOpenChange } : {})}
      trigger={
        <Button
          size={pill ? "icon-xs-pill" : "icon"}
          variant={pill ? "ghost-muted" : "ghost"}
          aria-label="Add reaction"
        />
      }
    >
      <SmilePlusIcon />
    </SlackEmojiPopover>
  );
}

/** "You, Ana and Bo" for a reaction tooltip, with a count for people beyond the names Slack sent. */
function reactorNames(reaction: ReactionGroup, users: ReadonlyMap<string, SlackUser>, me: string) {
  const names = [
    ...(reaction.users.includes(me) ? ["You"] : []),
    ...reaction.users.filter((id) => id !== me).map((id) => userLabel(id, users)),
  ];
  const others = reaction.count - names.length;
  if (others > 0) return `${names.join(", ")} and ${others} ${others === 1 ? "other" : "others"}`;
  return nameList(names);
}

function ReactionPill({
  reaction,
  reacted,
  users,
  me,
  onToggle,
}: {
  readonly reaction: ReactionGroup;
  readonly reacted: boolean;
  readonly users: ReadonlyMap<string, SlackUser>;
  readonly me: string;
  readonly onToggle: () => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-pressed={reacted}
            aria-label={`${reaction.base}, ${reaction.count}`}
            onClick={onToggle}
            className={cn(
              "inline-flex h-6 cursor-pointer items-center gap-1 rounded-full border px-2 text-xs tabular-nums outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
              reacted
                ? "border-info bg-info/24 font-semibold text-info-foreground hover:bg-info/32"
                : "border-transparent bg-muted text-muted-foreground hover:border-muted-foreground/40",
            )}
          />
        }
      >
        <span className="text-sm leading-none">
          <SlackEmoji name={reaction.variants[0]!.name} />
        </span>
        <span>{reaction.count}</span>
      </TooltipTrigger>
      <TooltipPopup side="top" className="max-w-64">
        <span className="flex flex-col items-center gap-2 py-1 text-center">
          <span className="grid size-16 place-items-center rounded-lg bg-background">
            <SlackEmoji name={reaction.variants[0]!.name} size="large" />
          </span>
          <span>
            <strong className="font-semibold">{reactorNames(reaction, users, me)}</strong>
            <span className="opacity-72"> reacted with :{reaction.base}:</span>
          </span>
        </span>
      </TooltipPopup>
    </Tooltip>
  );
}

function VipBadge() {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span className="shrink-0 cursor-default self-center rounded-xs bg-foreground/80 px-0.5 font-bold text-3xs text-background leading-3" />
        }
      >
        VIP
      </TooltipTrigger>
      <TooltipPopup side="top">VIP</TooltipPopup>
    </Tooltip>
  );
}

function StatusEmoji({ user }: { readonly user: SlackUser | undefined }) {
  const [now] = useState(() => new Date());
  const status = activeStatus(user, now);
  if (status === null || status.emoji === null) return null;
  return (
    <Tooltip>
      <TooltipTrigger
        render={<span className="shrink-0 cursor-default self-center text-sm leading-none" />}
      >
        <SlackEmoji name={status.emoji} />
      </TooltipTrigger>
      <TooltipPopup side="top" className="max-w-64">
        <span className="flex flex-col gap-0.5">
          <span className="font-semibold">
            <SlackEmoji name={status.emoji} /> {status.text}
          </span>
          {status.until ? <span className="opacity-72">{status.until}</span> : null}
        </span>
      </TooltipPopup>
    </Tooltip>
  );
}

/** Slack's reply bar: who replied, how many replies, and when the last one came. */
function ThreadSummary({
  message,
  users,
  onOpen,
}: {
  readonly message: SlackMessage;
  readonly users: ReadonlyMap<string, SlackUser>;
  readonly onOpen: () => void;
}) {
  const [now] = useState(() => new Date());
  const count = message.reply_count ?? 0;
  return (
    <button
      type="button"
      onClick={onOpen}
      className="group/replies mt-1 -ml-1 flex w-full max-w-xl cursor-pointer items-center gap-2 rounded-lg border border-transparent p-1 text-left text-sm outline-none hover:border-border hover:bg-background focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      <span className="flex shrink-0 gap-1">
        {(message.reply_users ?? []).slice(0, 5).map((id) => {
          const user = users.get(id);
          return (
            <SlackAvatar
              key={id}
              size="reply"
              name={userLabel(id, users)}
              image={user?.profile?.image_48}
              bot={user?.is_bot === true}
            />
          );
        })}
      </span>
      <span className="shrink-0 font-bold text-info-foreground group-hover/replies:underline">
        {count} {count === 1 ? "reply" : "replies"}
      </span>
      {message.latest_reply ? (
        <span className="min-w-0 truncate text-muted-foreground group-hover/replies:hidden">
          Last reply {lastReplyLabel(message.latest_reply, now)}
        </span>
      ) : null}
      <span className="hidden text-muted-foreground group-hover/replies:inline">View thread</span>
      <ChevronRightIcon className="ml-auto hidden size-4 shrink-0 text-muted-foreground group-hover/replies:block" />
    </button>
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

/** Links the message to the session open beside the page; mounted only while the menu is open. */
function SessionLinkItem({ itemRef }: { readonly itemRef: () => ItemRef | null }) {
  const link = useSessionLinkToggle(presentRefs([itemRef()]), "message");
  if (link === null) return null;
  return (
    <MenuItem onClick={link.toggle}>
      {link.isLinked ? <UnlinkIcon /> : <Link2Icon />}
      {link.isLinked ? "Unlink from session" : "Add to session"}
    </MenuItem>
  );
}

export function SlackMessageRow({
  channel,
  message,
  grouped,
  context,
  inThread,
  focused,
  withDay = false,
  merged,
}: {
  readonly channel: string;
  readonly message: SlackMessage;
  readonly grouped: boolean;
  /** Joins after this one that Slack shows on the same line. */
  readonly merged?: ReadonlyArray<SlackMessage> | undefined;
  /** Adds the day to the time, as in Slack's Threads view where there are no day dividers. */
  readonly withDay?: boolean;
  /** Messages before this one, for "Ask my agent". */
  readonly context: () => ReadonlyArray<SlackMessage>;
  readonly inThread: boolean;
  readonly focused: boolean;
}) {
  const { directory, openThread, openProfile } = useSlack();
  const [editing, setEditing] = useState<{
    readonly text: string;
    readonly tokens: ReturnType<typeof decodeForEditing>["tokens"];
  } | null>(null);
  const [toolbarPopups, setToolbarPopups] = useState(0);
  const trackToolbarPopup = (open: boolean) =>
    setToolbarPopups((count) => Math.max(0, count + (open ? 1 : -1)));
  const { frequent, skinTone } = useComposerPrefs();
  const me = directory.identity.user_id;
  const vip = useIsVip(message.bot_id === undefined ? message.user : undefined);
  const author = messageAuthor(message, directory.users, directory.bots);
  const profileId =
    message.user ??
    message.bot_profile?.user_id ??
    (message.bot_id === undefined ? undefined : directory.bots.get(message.bot_id)?.user_id);
  const authorUser =
    message.user !== undefined && message.bot_id === undefined
      ? directory.users.get(message.user)
      : undefined;
  const mine = message.user === me && message.bot_id === undefined;
  const bodies = messageBodies(message);
  const mentionsMe = !mine && bodies.some((body) => mentionsUser(parseMrkdwn(body), me));
  const names = {
    user: (id: string) =>
      directory.users.get(id)?.profile?.display_name || directory.users.get(id)?.real_name,
    channel: (id: string) => directory.conversationsById.get(id)?.name,
  };
  const linkTitle = () =>
    `${author.name}: ${messageBodies(message)
      .map((body) => mrkdwnToPlainText(parseMrkdwn(body), names))
      .join(" ")
      .replace(/\s+/g, " ")
      .slice(0, 120)}`;
  const selectKey = slackMessageKey(channel, message.ts);
  const buildSelection = () => {
    const conversation = directory.conversationsById.get(channel);
    return slackMessageItem({
      channel,
      message,
      conversation: conversation
        ? promptConversationLabel(conversation, directory.users, me)
        : "Slack",
      title: linkTitle(),
      author: (item) => messageAuthor(item, directory.users, directory.bots),
      names,
    });
  };
  const selectable = useSelectable(selectKey, buildSelection);

  if (isSystemMessage(message)) {
    return (
      <SlackSystemRow
        channel={channel}
        message={message}
        merged={merged ?? []}
        time={withDay ? timeWithDay(message.ts) : formatTime(message.ts)}
      />
    );
  }

  const itemRef = () => {
    const text = messageBodies(message)
      .map((body) => mrkdwnToPlainText(parseMrkdwn(body), names))
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    return slackMessageRef(channel, message.ts, `${author.name}: ${text.slice(0, 120)}`, text);
  };

  const react = (name: string) => {
    toggleReaction(channel, message.ts, name).catch((error: unknown) =>
      reportError("Couldn't update the reaction", error),
    );
  };
  const quickReactions = [
    ...new Set([...frequent.map(([name]) => name), ...DEFAULT_QUICK_REACTIONS]),
  ].slice(0, 3);
  const copyMessage = async () => {
    const text = messageBodies(message)
      .map((body) => mrkdwnToPlainText(parseMrkdwn(body), names))
      .join("\n\n");
    try {
      await navigator.clipboard.writeText(text);
      toastManager.add({ type: "success", title: "Message copied" });
    } catch (error) {
      reportError("Couldn't copy the message", error);
    }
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

  const edited = message.edited ? (
    <span className="text-muted-foreground text-xs"> (edited)</span>
  ) : null;

  return (
    <div
      data-selected={selectable.selected ? "" : undefined}
      onClickCapture={selectable.onClickCapture}
      className={cn(
        "group relative flex gap-3 px-5 hover:bg-muted/60",
        grouped ? "py-0.5" : "pt-2 pb-1",
        mentionsMe &&
          "bg-warning/8 before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-warning hover:bg-warning/12",
        focused && "bg-info/10",
        selectable.selected && SELECTED_ROW_CLASS,
      )}
    >
      <div className="w-9 shrink-0">
        {grouped ? (
          <span className="invisible block whitespace-nowrap pt-1 text-right text-3xs text-muted-foreground tabular-nums group-hover:visible group-has-focus-visible:visible">
            {formatTime(message.ts)}
          </span>
        ) : profileId ? (
          <button
            type="button"
            aria-label={`View ${author.name}'s profile`}
            onClick={() => openProfile(profileId)}
            className="block cursor-pointer rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          >
            <SlackAvatar name={author.name} image={author.image} bot={author.isBot} />
          </button>
        ) : (
          <SlackAvatar name={author.name} image={author.image} bot={author.isBot} />
        )}
      </div>
      <div className="min-w-0 flex-1 text-sm">
        {grouped ? null : (
          <div className="flex items-baseline gap-2">
            {profileId ? (
              <button
                type="button"
                onClick={() => openProfile(profileId)}
                className="min-w-0 cursor-pointer truncate font-semibold text-foreground outline-none hover:underline focus-visible:underline"
              >
                {author.name}
              </button>
            ) : (
              <span className="truncate font-semibold text-foreground">{author.name}</span>
            )}
            {vip ? <VipBadge /> : null}
            <StatusEmoji user={authorUser} />
            {author.isBot ? (
              <span className="inline-flex items-center gap-0.5 rounded-sm bg-muted px-1 text-3xs text-muted-foreground uppercase">
                <BotIcon className="size-3" />
                App
              </span>
            ) : null}
            <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
              {withDay ? timeWithDay(message.ts) : formatTime(message.ts)}
            </span>
          </div>
        )}
        {editing !== null ? (
          <EditBox initial={editing.text} onCancel={() => setEditing(null)} onSave={save} />
        ) : (
          // oxlint-disable-next-line shadcn/no-arbitrary-values -- Slack sets message text at 15px, between text-sm and text-base
          <div className="text-[15px] text-foreground/95 leading-5.5">
            {message.blocks && hasRenderableBlocks(message.blocks) ? (
              <SlackBlocks blocks={message.blocks} trailing={edited} />
            ) : message.text ? (
              <SlackMrkdwn text={message.text} trailing={edited} />
            ) : (
              edited
            )}
          </div>
        )}
        <MessageAttachments channel={channel} message={message} />
        {message.files && message.files.length > 0 ? (
          <MessageFiles files={message.files} channel={channel} />
        ) : null}
        {message.reactions && message.reactions.length > 0 ? (
          <div className="mt-1.5 flex flex-wrap items-center gap-1">
            {groupReactions(message.reactions).map((group) => (
              <ReactionPill
                key={group.base}
                reaction={group}
                reacted={group.users.includes(me)}
                users={directory.users}
                me={me}
                onToggle={() => react(reactionToToggle(group, me, skinTone))}
              />
            ))}
            <ReactionPicker onPick={react} pill />
          </div>
        ) : null}
        {!inThread && message.reply_count ? (
          <ThreadSummary
            message={message}
            users={directory.users}
            onOpen={() => openThread(channel, message.thread_ts ?? message.ts)}
          />
        ) : null}
      </div>

      <ItemPresence
        itemId={slackMessageId(channel, message.ts)}
        compact
        className="absolute top-1.5 right-5"
      />

      {/* Inside the row: virtualized rows clip anything drawn above them. */}
      {/* Stays shown while its picker or menu is open: those float outside the row, so hover leaves it. */}
      <div
        data-open={toolbarPopups > 0 ? "" : undefined}
        className="absolute top-0.5 right-4 z-10 hidden items-center gap-0.5 rounded-lg border bg-popover p-0.5 shadow-sm group-hover:flex group-has-focus-visible:flex data-open:flex"
      >
        {quickReactions.map((name) => (
          <ToolbarButton
            key={name}
            label={`React with :${name}:`}
            onClick={() => {
              recordEmojiUse(name);
              react(name);
            }}
          >
            <span className="text-base leading-none">
              <SlackEmoji name={name} />
            </span>
          </ToolbarButton>
        ))}
        <ReactionPicker onPick={react} onOpenChange={trackToolbarPopup} />
        {inThread ? null : (
          <ToolbarButton
            label="Reply in thread"
            onClick={() => openThread(channel, message.thread_ts ?? message.ts)}
          >
            <MessageSquareTextIcon />
          </ToolbarButton>
        )}
        <SlackAskPopover
          channel={channel}
          message={message}
          context={context}
          itemRef={itemRef}
          onOpenChange={trackToolbarPopup}
        />
        <Menu onOpenChange={trackToolbarPopup}>
          <Tooltip>
            <TooltipTrigger
              render={
                <MenuTrigger
                  render={<Button size="icon" variant="ghost" aria-label="More actions" />}
                />
              }
            >
              <EllipsisIcon />
            </TooltipTrigger>
            <TooltipPopup side="top">More actions</TooltipPopup>
          </Tooltip>
          <MenuPopup align="end">
            {inThread ? null : (
              <>
                <MenuItem
                  onClick={() =>
                    void markUnreadEverywhere(channel, message.ts).then(
                      () => toastManager.add({ type: "info", title: "Marked unread" }),
                      (error: unknown) => reportFailure("Couldn't mark unread", error),
                    )
                  }
                >
                  <EyeOffIcon />
                  Mark unread
                </MenuItem>
                <MenuSeparator />
              </>
            )}
            <MenuItem onClick={() => void copyLink()}>
              <LinkIcon />
              Copy link
            </MenuItem>
            <SessionLinkItem itemRef={itemRef} />
            <SelectMenuItem itemKey={selectKey} build={buildSelection} />
            <MenuItem onClick={() => void copyMessage()}>
              <TypeIcon />
              Copy message
            </MenuItem>
            {mine ? (
              <>
                <MenuSeparator />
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
      </div>
    </div>
  );
}
