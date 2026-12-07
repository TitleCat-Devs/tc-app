import {
  ArchiveIcon,
  HeadphonesIcon,
  LayoutGridIcon,
  PencilLineIcon,
  PinIcon,
  UserMinusIcon,
  UserPlusIcon,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import type { SlackMessage } from "./slackApi";
import { useSlack } from "./slackContext";
import { huddleLine, membershipKind, membershipLine, userLabel } from "./slackLogic";
import { SlackAvatar } from "./SlackAvatar";
import { SlackMrkdwn } from "./SlackMrkdwn";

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
  "huddle_thread",
]);

export const isSystemMessage = (message: SlackMessage) =>
  SYSTEM_SUBTYPES.has(message.subtype ?? "") &&
  (message.subtype !== "huddle_thread" || message.room !== undefined);

/** Slack's one-line notices: an icon, what happened, and the time inline. */
export function SlackSystemRow({
  channel,
  message,
  merged,
  time,
}: {
  readonly channel: string;
  readonly message: SlackMessage;
  readonly merged: ReadonlyArray<SlackMessage>;
  readonly time: string;
}) {
  const { directory } = useSlack();
  const name = (id: string | undefined) => userLabel(id, directory.users);
  const who = name(message.user);
  const kind = membershipKind(message);
  let Icon: LucideIcon | null = PencilLineIcon;
  let body: ReactNode;
  let extra: ReactNode = null;
  if (kind !== null) {
    const addedApp =
      message.inviter !== undefined && directory.users.get(message.user ?? "")?.is_bot === true;
    Icon = kind === "leave" ? UserMinusIcon : addedApp ? LayoutGridIcon : UserPlusIcon;
    body = membershipLine(
      [message, ...merged],
      name,
      directory.conversationsById.get(channel)?.name,
    );
  } else if (message.subtype === "huddle_thread" && message.room !== undefined) {
    const room = message.room;
    Icon = HeadphonesIcon;
    body = huddleLine(room, name, directory.identity.user_id);
    if (room.has_ended !== true) {
      extra = (
        <span className="ml-1 inline-flex items-center gap-1 align-middle">
          {(room.participants ?? []).slice(0, 5).map((id) => {
            const user = directory.users.get(id);
            return (
              <SlackAvatar key={id} size="sm" name={name(id)} image={user?.profile?.image_48} />
            );
          })}
          {room.huddle_link ? (
            <a
              href={room.huddle_link}
              target="_blank"
              rel="noreferrer noopener"
              className="ml-1 font-semibold text-info-foreground hover:underline"
            >
              Join
            </a>
          ) : null}
        </span>
      );
    }
  } else if (message.subtype === "channel_topic" || message.subtype === "channel_purpose") {
    const what = message.subtype === "channel_topic" ? "topic" : "description";
    const value = message.subtype === "channel_topic" ? message.topic : message.purpose;
    body = value ? (
      <>
        {who} set the channel {what}: <SlackMrkdwn text={value} className="inline" />
      </>
    ) : (
      `${who} cleared the channel ${what}.`
    );
  } else if (message.subtype === "channel_name" && message.name) {
    body = message.old_name
      ? `${who} renamed the channel from “${message.old_name}” to “${message.name}”.`
      : `${who} renamed the channel to “${message.name}”.`;
  } else if (message.subtype === "channel_archive" || message.subtype === "channel_unarchive") {
    Icon = ArchiveIcon;
    body = `${who} ${message.subtype === "channel_archive" ? "archived" : "un-archived"} the channel.`;
  } else {
    Icon = message.subtype === "pinned_item" ? PinIcon : null;
    body = <SlackMrkdwn text={message.text ?? ""} className="inline" />;
  }
  return (
    <div className="flex items-center gap-3 px-5 py-1 text-muted-foreground text-sm">
      <span className="grid w-9 shrink-0 place-items-center">
        {Icon ? <Icon className="size-4" /> : null}
      </span>
      <span className="min-w-0 wrap-anywhere">
        {body}
        {extra} <span className="whitespace-nowrap text-xs tabular-nums">{time}</span>
      </span>
    </div>
  );
}
