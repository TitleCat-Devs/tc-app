import {
  BellIcon,
  BellOffIcon,
  BellRingIcon,
  MoonIcon,
  SearchIcon,
  StarIcon,
  UserIcon,
} from "lucide-react";
import type { ReactElement, ReactNode } from "react";

import { Button } from "~/components/ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuTrigger,
} from "~/components/ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";

import type { SlackConversation } from "./slackApi";
import { SlackAvatar } from "./SlackAvatar";
import { useSlack } from "./slackContext";
import { isSlackSystemUser, userLabel } from "./slackLogic";
import { useConversationMembers } from "./slackMembers";
import { usePausedUntil, usePresence } from "./slackPresence";
import { appConversationIds, homeSection, notifyLevel, type NotifyLevel } from "./slackSidebar";
import { updateSlackSidebar, useSlackSidebar } from "./slackSidebarStore";

function HeaderTooltip({
  label,
  trigger,
  children,
}: {
  readonly label: string;
  readonly trigger: ReactElement;
  readonly children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger render={trigger}>{children}</TooltipTrigger>
      <TooltipPopup side="bottom">{label}</TooltipPopup>
    </Tooltip>
  );
}

/** Slack's header star: files the conversation under Starred, or back where it came from. */
export function StarToggle({ conversation }: { readonly conversation: SlackConversation }) {
  const { directory } = useSlack();
  const starred = useSlackSidebar((state) => state.prefs.starred.includes(conversation.id));
  const toggle = () =>
    updateSlackSidebar({
      type: "moveConversation",
      conversation: conversation.id,
      section: starred
        ? homeSection(conversation, appConversationIds(directory.conversations, directory.users))
        : "starred",
    });
  const label = starred ? "Remove from Starred" : "Star conversation";
  return (
    <HeaderTooltip
      label={label}
      trigger={
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={label}
          aria-pressed={starred}
          onClick={toggle}
        />
      }
    >
      <StarIcon className={cn(starred && "fill-current")} />
    </HeaderTooltip>
  );
}

const NOTIFY_CHOICES: ReadonlyArray<readonly [NotifyLevel, ReactNode, string]> = [
  ["all", <BellRingIcon key="all" />, "All new posts"],
  ["mentions", <BellIcon key="mentions" />, "Just mentions"],
  ["mute", <BellOffIcon key="mute" />, "Mute and hide"],
];

/** The same "Notify you about…" choice as the sidebar's conversation menu. */
export function NotifyMenu({ conversation }: { readonly conversation: SlackConversation }) {
  const level = useSlackSidebar((state) => notifyLevel(state.prefs, conversation.id));
  const quiet = level === null || level === "mute";
  return (
    <Menu>
      <HeaderTooltip
        label="Notification settings"
        trigger={
          <MenuTrigger
            render={<Button size="icon-xs" variant="ghost" aria-label="Notification settings" />}
          />
        }
      >
        {quiet ? <BellOffIcon /> : <BellIcon />}
      </HeaderTooltip>
      <MenuPopup align="end">
        <MenuGroup>
          <MenuGroupLabel>Notify you about…</MenuGroupLabel>
          <MenuRadioGroup
            value={level ?? ""}
            onValueChange={(value: NotifyLevel) =>
              updateSlackSidebar({ type: "setNotify", conversation: conversation.id, level: value })
            }
          >
            {NOTIFY_CHOICES.map(([value, icon, label]) => (
              <MenuRadioItem key={value} value={value} closeOnClick>
                <span className="flex items-center gap-2">
                  {icon}
                  <span className="min-w-0 flex-1 truncate">{label}</span>
                  <MenuRadioItemIndicator />
                </span>
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
}

/** Slack search's `in:` scope for a channel or DM; group DMs have no name to search by. */
function searchScope(conversation: SlackConversation, handle: (id: string) => string | undefined) {
  if (conversation.is_im) {
    const name = handle(conversation.user ?? "");
    return name ? `in:@${name}` : null;
  }
  if (conversation.is_mpim) return null;
  return conversation.name ? `in:#${conversation.name}` : null;
}

export function SearchInConversation({
  conversation,
}: {
  readonly conversation: SlackConversation;
}) {
  const { directory, selectView } = useSlack();
  const scope = searchScope(conversation, (id) => directory.users.get(id)?.name);
  if (scope === null) return null;
  const label = conversation.is_im ? "Search in conversation" : "Search in channel";
  return (
    <HeaderTooltip
      label={label}
      trigger={
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={label}
          onClick={() => selectView({ kind: "search", query: scope })}
        />
      }
    >
      <SearchIcon />
    </HeaderTooltip>
  );
}

/** Slack's member button: a few faces and the count, opening the members list. */
export function MembersButton({ conversation }: { readonly conversation: SlackConversation }) {
  const { directory, openMembers } = useSlack();
  const members = useConversationMembers(conversation.id);
  const loaded = members.status === "ready" ? members.data : null;
  const count =
    loaded?.complete === true
      ? loaded.ids.length
      : (conversation.num_members ?? loaded?.ids.length);
  const me = directory.identity.user_id;
  const faces = (loaded?.ids ?? []).filter((id) => id !== me).slice(0, 3);
  const label = count === undefined ? "View members" : `View all ${count} members`;
  return (
    <HeaderTooltip
      label={label}
      trigger={
        <Button
          size="xs"
          variant="ghost"
          aria-label={label}
          onClick={() => openMembers(conversation.id)}
        />
      }
    >
      {conversation.is_mpim || faces.length === 0 ? (
        <UserIcon />
      ) : (
        <span className="-space-x-1 flex">
          {faces.map((id) => (
            <span key={id} className="rounded-md ring-2 ring-background">
              <SlackAvatar
                size="xs"
                name={userLabel(id, directory.users)}
                image={directory.users.get(id)?.profile?.image_48}
              />
            </span>
          ))}
        </span>
      )}
      {count === undefined ? null : <span className="tabular-nums">{count}</span>}
    </HeaderTooltip>
  );
}

/** A DM partner's presence beside their name, with Slack's snoozed-notifications mark. */
export function DmPresence({ userId }: { readonly userId: string }) {
  const { directory } = useSlack();
  const app = isSlackSystemUser(userId) || directory.users.get(userId)?.is_bot === true;
  const presence = usePresence(userId);
  const paused = usePausedUntil(app ? undefined : userId);
  if (presence === undefined && !paused) return null;
  const label = [
    presence === "active" ? "Active" : presence === "away" ? "Away" : null,
    paused ? "notifications snoozed" : null,
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <HeaderTooltip
      label={label.charAt(0).toUpperCase() + label.slice(1)}
      trigger={<span role="img" aria-label={label} className="flex shrink-0 items-center gap-1" />}
    >
      {presence !== undefined ? (
        <span
          className={cn(
            "size-2 rounded-full border",
            presence === "active" ? "border-success bg-success" : "border-muted-foreground",
          )}
        />
      ) : null}
      {paused ? <MoonIcon className="size-3 text-muted-foreground" /> : null}
    </HeaderTooltip>
  );
}
