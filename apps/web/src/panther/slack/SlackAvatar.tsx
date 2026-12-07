import { BotIcon, HashIcon, LockIcon, UsersIcon } from "lucide-react";

import { cn } from "~/lib/utils";

import type { SlackConversation, SlackUser } from "./slackApi";
import { isSlackSystemUser, userLabel } from "./slackLogic";

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("") || "?";

const SIZE = {
  xs: "size-4 rounded-sm text-5xs",
  sm: "size-5 rounded-md text-4xs",
  /** Thread reply avatars, as in Slack's reply bar. */
  reply: "size-6 rounded-md text-4xs",
  md: "size-9 rounded-lg text-xs",
  lg: "size-16 rounded-xl text-xl",
} as const;

const BOT_ICON_SIZE = {
  xs: "size-3",
  sm: "size-3",
  reply: "size-3.5",
  md: "size-4.5",
  lg: "size-8",
};

export function SlackAvatar({
  name,
  image,
  bot = false,
  size = "md",
}: {
  readonly name: string;
  readonly image: string | undefined;
  /** Shows a bot glyph instead of initials when there's no image. */
  readonly bot?: boolean;
  readonly size?: keyof typeof SIZE;
}) {
  if (image) {
    return (
      <img
        src={image}
        alt=""
        loading="lazy"
        className={cn("shrink-0 bg-muted object-cover", SIZE[size])}
      />
    );
  }
  return (
    <span
      aria-hidden
      className={cn(
        "grid shrink-0 place-items-center bg-accent font-semibold text-muted-foreground",
        SIZE[size],
        size === "xs" && !bot && "text-transparent",
      )}
    >
      {bot ? <BotIcon className={BOT_ICON_SIZE[size]} /> : initials(name)}
    </span>
  );
}

export function ConversationIcon({
  conversation,
  users,
  size = "xs",
}: {
  readonly conversation: SlackConversation;
  readonly users: ReadonlyMap<string, SlackUser>;
  readonly size?: "xs" | "sm";
}) {
  const iconSize = size === "xs" ? "size-4 shrink-0" : "size-4.5 shrink-0";
  if (conversation.is_im) {
    const user = users.get(conversation.user ?? "");
    return (
      <SlackAvatar
        size={size}
        name={userLabel(conversation.user, users)}
        image={user?.profile?.image_48}
        bot={isSlackSystemUser(conversation.user) || user?.is_bot === true}
      />
    );
  }
  if (conversation.is_mpim) return <UsersIcon className={iconSize} />;
  if (conversation.is_private) return <LockIcon className={iconSize} />;
  return <HashIcon className={iconSize} />;
}
