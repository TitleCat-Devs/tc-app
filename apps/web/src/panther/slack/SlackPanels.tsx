import {
  BotIcon,
  ClockIcon,
  CopyIcon,
  EllipsisVerticalIcon,
  ExternalLinkIcon,
  FilesIcon,
  HashIcon,
  LockIcon,
  MailIcon,
  MessageCircleIcon,
  PhoneIcon,
  SearchIcon,
  StarIcon,
  UserIcon,
  XIcon,
} from "lucide-react";
import { useNavigate } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "~/components/ui/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "~/components/ui/input-group";
import {
  Menu,
  MenuItem,
  MenuItemDetail,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "~/components/ui/menu";
import { Spinner } from "~/components/ui/spinner";
import { toastManager } from "~/components/ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";

import { useTitlecatQuery } from "../useTitlecatQuery";
import { unfurlCard } from "./blockKit";
import {
  fetchConversation,
  fetchPresence,
  fetchProfile,
  fetchUser,
  openDirectMessage,
  searchMessages,
  type SearchMatch,
  type SlackConversation,
  type SlackUser,
} from "./slackApi";
import { CardIcon, inlineMrkdwn } from "./SlackAttachments";
import { ConversationIcon, SlackAvatar } from "./SlackAvatar";
import { BlockControl } from "./SlackBlocks";
import { useSlack } from "./slackContext";
import { SlackEmoji } from "./SlackEmoji";
import { SlackMeetButton } from "./SlackMeetButton";
import { useConversationMembers } from "./slackMembers";
import { usePausedUntil } from "./slackPresence";
import { updateSlackSidebar, useIsVip } from "./slackSidebarStore";
import {
  activeStatus,
  conversationName,
  localTime,
  mpimHandles,
  userDisplayName,
  userLabel,
} from "./slackLogic";
import { SlackMrkdwn } from "./SlackMrkdwn";
import type { SlackPanel } from "./slackRoute";
import { useSlackState } from "./slackStore";
import { SlackTabs } from "./SlackTabs";
import { formatTime } from "./SlackMessageRow";
import { errorMessage } from "../errorMessage";

async function copy(text: string, what: string) {
  const copied = await navigator.clipboard.writeText(text).then(
    () => true,
    () => false,
  );
  toastManager.add(
    copied
      ? { type: "success", title: `${what} copied` }
      : { type: "error", title: `Couldn't copy the ${what.toLowerCase()}` },
  );
}

/** The right-hand flexpane: a titled header with a close button over scrolling content. */
function PanelFrame({
  label,
  title,
  subtitle,
  onClose,
  children,
}: {
  readonly label: string;
  readonly title: string;
  readonly subtitle?: string | null;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  return (
    <aside
      aria-label={label}
      className="flex min-h-0 w-full flex-col bg-background lg:w-[26rem] lg:shrink-0 lg:border-l xl:w-[30rem]"
    >
      <div className="flex h-12 shrink-0 items-center gap-2 border-b pr-3 pl-5">
        <h2 className="font-semibold text-sm">{title}</h2>
        {subtitle ? (
          <span className="min-w-0 truncate text-muted-foreground text-xs">{subtitle}</span>
        ) : null}
        <span className="flex-1" />
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={`Close ${label.toLowerCase()}`}
                onClick={onClose}
              />
            }
          >
            <XIcon />
          </TooltipTrigger>
          <TooltipPopup side="bottom">Close (Esc)</TooltipPopup>
        </Tooltip>
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">{children}</div>
    </aside>
  );
}

function Section({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3 border-t px-5 py-4">
      <h3 className="font-semibold text-sm">{title}</h3>
      {children}
    </section>
  );
}

function InfoRow({ icon, children }: { readonly icon: ReactNode; readonly children: ReactNode }) {
  return (
    <div className="flex items-center gap-2.5 text-sm [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground">
      {icon}
      <span className="min-w-0">{children}</span>
    </div>
  );
}

function ContactRow({
  icon,
  label,
  value,
  href,
}: {
  readonly icon: ReactNode;
  readonly label: string;
  readonly value: string;
  readonly href: string;
}) {
  return (
    <div className="flex items-center gap-3">
      <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground [&_svg]:size-4.5">
        {icon}
      </span>
      <span className="min-w-0">
        <span className="block font-medium text-muted-foreground text-xs">{label}</span>
        <a href={href} className="block truncate text-info-foreground text-sm hover:underline">
          {value}
        </a>
      </span>
    </div>
  );
}

function useOpenDirectMessage() {
  const { directory, openConversation } = useSlack();
  const [opening, setOpening] = useState(false);
  const open = (userId: string) => {
    const existing = directory.conversations.find(
      (conversation) => conversation.is_im && conversation.user === userId,
    );
    if (existing) {
      openConversation(existing.id);
      return;
    }
    setOpening(true);
    void openDirectMessage(userId).then(
      (channel) => {
        setOpening(false);
        openConversation(channel.id);
      },
      (error: unknown) => {
        setOpening(false);
        toastManager.add({
          type: "error",
          title: "Couldn't open the conversation",
          description: errorMessage(error),
        });
      },
    );
  };
  return { opening, open };
}

function ProfilePanel({
  userId,
  onClose,
}: {
  readonly userId: string;
  readonly onClose: () => void;
}) {
  const { directory, openConversation } = useSlack();
  const known = directory.users.get(userId);
  const details = useTitlecatQuery(`slack-profile:${userId}`, async (signal) => {
    const [user, profile, presence] = await Promise.all([
      known === undefined ? fetchUser(userId) : Promise.resolve(known),
      fetchProfile(userId, signal).catch(() => null),
      fetchPresence(userId, signal).catch(() => null),
    ]);
    return { user, profile, presence };
  });
  const dm = useOpenDirectMessage();
  const vip = useIsVip(userId);
  const navigate = useNavigate();
  const openFiles = (channel: string) =>
    void navigate({ to: "/slack", search: { c: channel, tab: "files" } });
  const paused = usePausedUntil(userId);
  const [now] = useState(() => new Date());
  const loaded = details.status === "ready" ? details.data : null;
  const user = loaded?.user ?? known;

  if (user === undefined) {
    return (
      <PanelFrame label="Profile" title="Profile" onClose={onClose}>
        {details.status === "error" ? (
          <Empty className="flex-1">
            <EmptyHeader>
              <EmptyTitle>Couldn't load this profile</EmptyTitle>
              <EmptyDescription>{details.message}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <div className="flex flex-1 items-center justify-center">
            <Spinner />
          </div>
        )}
      </PanelFrame>
    );
  }

  const profile = { ...user.profile, ...loaded?.profile };
  const { email } = profile;
  const merged: SlackUser = { ...user, profile };
  const name = profile.real_name || user.real_name || userLabel(userId, directory.users);
  const displayName = userDisplayName(merged);
  const photo = profile.image_512 ?? profile.image_192 ?? profile.image_72 ?? profile.image_48;
  const status = activeStatus(merged, now);
  const time = localTime(user.tz, now);
  const isApp = user.is_bot === true;
  const isSelf = userId === directory.identity.user_id;
  const role = user.is_primary_owner
    ? "Workspace Primary Owner"
    : user.is_owner
      ? "Workspace Owner"
      : user.is_admin
        ? "Workspace Admin"
        : null;
  const existingDm = directory.conversations.find(
    (conversation) => conversation.is_im && conversation.user === userId,
  );
  const handle = user.name;
  const recent = directory.conversations
    .filter(
      (conversation) =>
        (conversation.is_im && conversation.user === userId) ||
        (conversation.is_mpim && mpimHandles(conversation).includes(handle)),
    )
    .toSorted((a, b) =>
      (directory.latest.get(b.id) ?? "0").localeCompare(
        directory.latest.get(a.id) ?? "0",
        undefined,
        {
          numeric: true,
        },
      ),
    )
    .slice(0, 5);

  return (
    <PanelFrame label="Profile" title="Profile" onClose={onClose}>
      <div className="flex flex-col gap-3 px-5 pt-5 pb-4">
        {photo ? (
          <img
            src={photo}
            alt=""
            className="mx-auto aspect-square w-full max-w-64 rounded-xl bg-muted object-cover"
          />
        ) : (
          <span className="mx-auto grid aspect-square w-full max-w-64 place-items-center rounded-xl bg-accent text-muted-foreground">
            {isApp ? <BotIcon className="size-16" /> : <UserIcon className="size-16" />}
          </span>
        )}
        <div className="flex flex-col gap-0.5">
          <div className="flex items-center gap-2">
            <h3 className="min-w-0 truncate font-bold text-xl">{name}</h3>
            {isApp ? (
              <Badge variant="secondary" size="sm">
                App
              </Badge>
            ) : null}
            {vip ? (
              <Badge variant="secondary" size="sm">
                VIP
              </Badge>
            ) : null}
          </div>
          {role ? <p className="text-muted-foreground text-sm">{role}</p> : null}
          {displayName && displayName !== name ? (
            <p className="text-muted-foreground text-sm">{displayName}</p>
          ) : null}
          {profile.title ? <p className="text-sm">{profile.title}</p> : null}
          {profile.pronouns ? (
            <p className="text-muted-foreground text-sm">{profile.pronouns}</p>
          ) : null}
        </div>
        {status ? (
          <InfoRow icon={status.emoji ? <SlackEmoji name={status.emoji} /> : null}>
            {status.text}
            {status.until ? <span className="text-muted-foreground"> · {status.until}</span> : null}
          </InfoRow>
        ) : null}
        {loaded?.presence || paused ? (
          <InfoRow
            icon={
              <span
                aria-hidden
                className={cn(
                  "mx-0.5 size-2.5 rounded-full border-2",
                  loaded?.presence === "active"
                    ? "border-success bg-success"
                    : "border-muted-foreground",
                )}
              />
            }
          >
            {[
              loaded?.presence === "active" ? "Active" : loaded?.presence ? "Away" : null,
              paused ? "notifications snoozed" : null,
            ]
              .filter(Boolean)
              .join(", ")
              .replace(/^./, (first) => first.toUpperCase())}
          </InfoRow>
        ) : null}
        {time ? <InfoRow icon={<ClockIcon />}>{time} local time</InfoRow> : null}
        <div className="flex flex-wrap gap-2 pt-1">
          <Button
            variant="outline"
            className="flex-1"
            disabled={dm.opening}
            onClick={() => dm.open(userId)}
          >
            {dm.opening ? <Spinner /> : <MessageCircleIcon />}
            Message
          </Button>
          {isSelf || isApp ? null : (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="outline"
                    aria-pressed={vip}
                    onClick={() => updateSlackSidebar({ type: "setVip", user: userId, vip: !vip })}
                  />
                }
              >
                <StarIcon className={cn(vip && "fill-current")} />
                VIP
              </TooltipTrigger>
              <TooltipPopup side="bottom">
                {vip ? "Remove from your VIPs" : "Add to your VIPs (Panther only)"}
              </TooltipPopup>
            </Tooltip>
          )}
          {existingDm && !isSelf && !isApp ? (
            <SlackMeetButton channel={existingDm.id} size="default" />
          ) : null}
          <Menu>
            <MenuTrigger
              render={<Button size="icon" variant="outline" aria-label="More profile actions" />}
            >
              <EllipsisVerticalIcon />
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuItem onClick={() => void copy(displayName ?? name, "Display name")}>
                <CopyIcon />
                Copy display name
              </MenuItem>
              <MenuItem onClick={() => void copy(userId, "Member ID")}>
                <CopyIcon />
                Copy member ID
              </MenuItem>
              {email ? (
                <MenuItem onClick={() => void copy(email, "Email")}>
                  <CopyIcon />
                  Copy email address
                </MenuItem>
              ) : null}
              {existingDm ? (
                <>
                  <MenuSeparator />
                  <MenuItem onClick={() => openFiles(existingDm.id)}>
                    <FilesIcon />
                    View files
                    <MenuItemDetail>In your DM</MenuItemDetail>
                  </MenuItem>
                </>
              ) : null}
              <MenuItem
                onClick={() =>
                  window.open(`${directory.identity.url}team/${userId}`, "_blank", "noopener")
                }
              >
                <ExternalLinkIcon />
                View in Slack
              </MenuItem>
            </MenuPopup>
          </Menu>
        </div>
      </div>
      {email || profile.phone ? (
        <Section title="Contact information">
          {email ? (
            <ContactRow
              icon={<MailIcon />}
              label="Email address"
              value={email}
              href={`mailto:${email}`}
            />
          ) : null}
          {profile.phone ? (
            <ContactRow
              icon={<PhoneIcon />}
              label="Phone"
              value={profile.phone}
              href={`tel:${profile.phone.replace(/[^\d+]/g, "")}`}
            />
          ) : null}
        </Section>
      ) : null}
      {recent.length > 0 ? (
        <Section title="Recent DMs">
          <div className="-mx-2 flex flex-col">
            {recent.map((conversation) => (
              <button
                key={conversation.id}
                type="button"
                onClick={() => openConversation(conversation.id)}
                className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              >
                <ConversationIcon conversation={conversation} users={directory.users} size="sm" />
                <span className="min-w-0 truncate">
                  {conversationName(conversation, directory.users, directory.identity.user_id)}
                </span>
              </button>
            ))}
          </div>
        </Section>
      ) : null}
    </PanelFrame>
  );
}

const formatDay = (seconds: number) =>
  new Date(seconds * 1000).toLocaleDateString(undefined, { dateStyle: "long" });

/** A conversation's name, topic, description, members and age, as in Slack's channel details. */
export function ConversationDetails({
  channel,
  initialTab = "about",
}: {
  readonly channel: string;
  readonly initialTab?: "about" | "members";
}) {
  const { directory, openProfile } = useSlack();
  const [tab, setTab] = useState(initialTab);
  const cached = directory.conversationsById.get(channel);
  const members = useConversationMembers(cached?.is_im ? undefined : channel);
  const info = useTitlecatQuery(`slack-conversation:${channel}`, () => fetchConversation(channel));
  const conversation: SlackConversation = {
    id: channel,
    ...cached,
    ...(info.status === "ready" ? info.data : {}),
  };
  const name = conversationName(conversation, directory.users, directory.identity.user_id);

  if (conversation.is_im && conversation.user) {
    const partner = conversation.user;
    return (
      <div className="flex flex-col gap-3 px-5 py-4">
        <div className="flex items-center gap-3">
          <SlackAvatar
            name={name}
            image={directory.users.get(partner)?.profile?.image_72}
            bot={directory.users.get(partner)?.is_bot === true}
          />
          <p className="font-semibold">{name}</p>
        </div>
        <Button variant="outline" onClick={() => openProfile(partner)}>
          <UserIcon />
          View profile
        </Button>
      </div>
    );
  }

  const creator = conversation.creator ? userLabel(conversation.creator, directory.users) : null;
  const rows: ReadonlyArray<readonly [string, ReactNode]> = [
    ...(conversation.topic?.value
      ? [["Topic", <SlackMrkdwn key="topic" text={conversation.topic.value} />] as const]
      : []),
    // A group DM's purpose is Slack's generated "Group messaging with: @a @b".
    ...(conversation.purpose?.value && !conversation.is_mpim
      ? [["Description", <SlackMrkdwn key="purpose" text={conversation.purpose.value} />] as const]
      : []),
    ...(conversation.created
      ? [
          [
            "Created",
            creator
              ? `By ${creator} on ${formatDay(conversation.created)}`
              : formatDay(conversation.created),
          ] as const,
        ]
      : []),
  ];
  const loadedMembers = members.status === "ready" ? members.data : null;
  const memberCount =
    loadedMembers?.complete === true
      ? loadedMembers.ids.length
      : (conversation.num_members ?? loadedMembers?.ids.length);
  const slackLink = `${directory.identity.url}archives/${channel}`;
  return (
    <div className="flex flex-col">
      <div className="flex items-center gap-2 px-5 pt-4">
        {conversation.is_private ? (
          <LockIcon className="size-5 shrink-0" />
        ) : conversation.is_mpim ? null : (
          <HashIcon className="size-5 shrink-0" />
        )}
        <p className="min-w-0 truncate font-bold text-xl">{name}</p>
      </div>
      <div className="border-b px-3 pt-2">
        <SlackTabs
          label="Details sections"
          value={tab}
          onChange={setTab}
          tabs={[
            { value: "about", label: "About" },
            {
              value: "members",
              label: "Members",
              ...(memberCount === undefined ? {} : { count: memberCount }),
            },
          ]}
        />
      </div>
      {tab === "members" ? (
        <MembersList state={members} total={memberCount} slackLink={slackLink} />
      ) : (
        <div className="flex flex-col gap-4 px-5 py-4">
          {info.status === "loading" && rows.length === 0 ? <Spinner size="md" /> : null}
          <dl className="flex flex-col divide-y rounded-lg border">
            {rows.map(([label, value]) => (
              <div key={label} className="flex flex-col gap-0.5 px-4 py-3 text-sm">
                <dt className="font-semibold">{label}</dt>
                <dd className="text-foreground/90">{value}</dd>
              </div>
            ))}
            <div className="flex items-center gap-2 px-4 py-3 text-muted-foreground text-xs">
              <span className="flex-1">Channel ID: {channel}</span>
              <Button size="xs" variant="ghost" onClick={() => void copy(channel, "Channel ID")}>
                <CopyIcon />
                Copy
              </Button>
            </div>
          </dl>
          <Button
            variant="outline"
            className="self-start"
            render={<a href={slackLink} target="_blank" rel="noreferrer noopener" />}
          >
            <ExternalLinkIcon />
            Open in Slack
          </Button>
        </div>
      )}
    </div>
  );
}

/** Slack's Members tab: everyone in the conversation, searchable, each opening their profile. */
function MembersList({
  state,
  total,
  slackLink,
}: {
  readonly state: ReturnType<typeof useConversationMembers>;
  readonly total: number | undefined;
  readonly slackLink: string;
}) {
  const { directory, openProfile } = useSlack();
  const [query, setQuery] = useState("");
  const [now] = useState(() => new Date());
  const me = directory.identity.user_id;

  if (state.status !== "ready" || state.data === null) {
    return state.status === "error" ? (
      <Empty size="compact">
        <EmptyHeader>
          <EmptyTitle>Couldn't load the members</EmptyTitle>
          <EmptyDescription>{state.message}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    ) : (
      <div className="flex justify-center py-6">
        <Spinner size="sm" tone="muted" />
      </div>
    );
  }

  const needle = query.trim().toLowerCase();
  const people = state.data.ids
    .map((id) => {
      const user = directory.users.get(id);
      return {
        id,
        user,
        name:
          id === me ? `${userLabel(id, directory.users)} (you)` : userLabel(id, directory.users),
      };
    })
    .filter(
      ({ user, name }) =>
        needle === "" ||
        `${name} ${user?.real_name ?? ""} ${user?.name ?? ""}`.toLowerCase().includes(needle),
    )
    .toSorted((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  const missing = total !== undefined ? total - state.data.ids.length : 0;

  return (
    <div className="flex flex-col gap-3 px-5 py-4">
      <InputGroup>
        <InputGroupAddon>
          <SearchIcon />
        </InputGroupAddon>
        <InputGroupInput
          placeholder="Find members"
          aria-label="Find members"
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
        />
      </InputGroup>
      <ul className="-mx-2 flex flex-col" aria-label="Members">
        {people.map(({ id, user, name }) => {
          const status = activeStatus(user, now);
          return (
            <li key={id}>
              <button
                type="button"
                onClick={() => openProfile(id)}
                className="flex w-full cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              >
                <SlackAvatar
                  size="reply"
                  name={name}
                  image={user?.profile?.image_48}
                  bot={user?.is_bot === true}
                />
                <span className="min-w-0 truncate font-medium">{name}</span>
                {status?.emoji ? <SlackEmoji name={status.emoji} /> : null}
                {user?.real_name && user.real_name !== userDisplayName(user) ? (
                  <span className="min-w-0 truncate text-muted-foreground">{user.real_name}</span>
                ) : null}
              </button>
            </li>
          );
        })}
      </ul>
      {people.length === 0 ? (
        <p className="text-muted-foreground text-sm">No members match “{query.trim()}”.</p>
      ) : null}
      {missing > 0 ? (
        <p className="text-muted-foreground text-xs">
          Showing {state.data.ids.length} of {total} members.{" "}
          <a
            href={slackLink}
            target="_blank"
            rel="noreferrer noopener"
            className="text-info-foreground hover:underline"
          >
            Open in Slack
          </a>{" "}
          to see everyone.
        </p>
      ) : null}
    </div>
  );
}

function MatchRow({ match }: { readonly match: SearchMatch }) {
  const { directory, openConversation } = useSlack();
  const channel = match.channel;
  const where = channel
    ? channel.is_im || channel.is_mpim
      ? "Direct message"
      : `#${directory.conversationsById.get(channel.id)?.name ?? channel.name ?? "channel"}`
    : "Slack";
  const author = match.user ? userLabel(match.user, directory.users) : (match.username ?? "App");
  return (
    <button
      type="button"
      disabled={channel === undefined}
      onClick={() => channel && openConversation(channel.id, match.ts)}
      className="flex w-full cursor-pointer flex-col gap-1 border-b px-5 py-3 text-left outline-none hover:bg-muted/60 focus-visible:bg-muted/60"
    >
      <span className="flex items-baseline gap-2 text-xs">
        <span className="font-semibold">{where}</span>
        <span className="text-muted-foreground">
          {author} · {formatTime(match.ts)}
        </span>
      </span>
      {match.text ? <SlackMrkdwn text={match.text} className="line-clamp-2 text-sm" /> : null}
    </button>
  );
}

/** An app card opened beside the conversation, with its fields and the conversations about it. */
function CardPanel({
  channel,
  ts,
  attachment,
  onClose,
}: {
  readonly channel: string;
  readonly ts: string;
  readonly attachment: number;
  readonly onClose: () => void;
}) {
  const { directory } = useSlack();
  const message = useSlackState((state) => {
    for (const [key, list] of Object.entries(state.lists)) {
      if (key !== channel && !key.startsWith(`${channel}/`)) continue;
      const found = list.messages.find((item) => item.ts === ts);
      if (found) return found;
    }
    return undefined;
  });
  const [tab, setTab] = useState<"details" | "conversations">("details");
  const source = message?.attachments?.[attachment];
  const card = source ? unfurlCard(source, message?.blocks) : null;
  const url = card?.url ?? null;
  const mentions = useTitlecatQuery(`slack-card-mentions:${url ?? ""}`, async (signal) =>
    url === null ? [] : (await searchMessages(url, { count: 20 }, signal)).matches,
  );

  if (message === undefined || card === null) {
    return (
      <PanelFrame label="Details" title="Details" onClose={onClose}>
        <Empty className="flex-1">
          <EmptyHeader>
            <EmptyTitle>This card isn't loaded</EmptyTitle>
            <EmptyDescription>Open its message again to see the details.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      </PanelFrame>
    );
  }

  const bot = source?.bot_id === undefined ? undefined : directory.bots.get(source.bot_id);
  const productName = card.source ?? bot?.name ?? null;
  const icon = card.icon ?? bot?.icons?.image_72 ?? bot?.icons?.image_48 ?? null;
  const matches = mentions.status === "ready" ? mentions.data : [];
  const conversations: ReadonlyArray<SearchMatch> = matches.some((match) => match.ts === message.ts)
    ? matches
    : [
        {
          ts: message.ts,
          ...(message.text ? { text: message.text } : {}),
          ...(message.user ? { user: message.user } : {}),
          channel: {
            id: channel,
            ...directory.conversationsById.get(channel),
          },
        },
        ...matches,
      ];
  const link = card.url && /^https?:/i.test(card.url) ? card.url : null;

  return (
    <PanelFrame label="Details" title={productName ?? "Details"} onClose={onClose}>
      <div className="flex flex-col gap-2 px-5 pt-5 pb-3">
        <div className="flex items-start gap-3">
          <CardIcon icon={icon} />
          <div className="min-w-0 flex-1">
            <h3 className="font-bold text-xl leading-snug">
              {card.title ? inlineMrkdwn(card.title) : "Untitled"}
            </h3>
            {card.subtitle.map((line) => (
              <SlackMrkdwn key={line} text={line} className="text-muted-foreground text-sm" />
            ))}
          </div>
        </div>
        {link ? (
          <a
            href={link}
            target="_blank"
            rel="noreferrer noopener"
            className="inline-flex items-center gap-1 self-start text-info-foreground text-sm hover:underline"
          >
            {productName ?? "Open link"}
            <ExternalLinkIcon className="size-3.5" />
          </a>
        ) : null}
      </div>
      <div className="border-b px-3">
        <SlackTabs
          label="Card sections"
          stretch
          value={tab}
          onChange={setTab}
          tabs={[
            { value: "details", label: "Details" },
            { value: "conversations", label: "Conversations", count: conversations.length },
          ]}
        />
      </div>
      {tab === "details" ? (
        <dl className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)] gap-x-4 gap-y-4 px-5 py-4 text-sm">
          {card.fields.map((field, index) => (
            // oxlint-disable-next-line react/no-array-index-key -- fields have no identity besides position
            <div key={index} className="contents">
              <dt className="text-muted-foreground">{field.label}</dt>
              <dd className="min-w-0">
                <SlackMrkdwn text={field.value} />
              </dd>
            </div>
          ))}
        </dl>
      ) : (
        <div className="flex flex-col">
          {conversations.map((match) => (
            <MatchRow key={`${match.channel?.id ?? ""}:${match.ts}`} match={match} />
          ))}
          {mentions.status === "loading" ? (
            <div className="flex justify-center py-4">
              <Spinner size="sm" tone="muted" />
            </div>
          ) : null}
        </div>
      )}
      {card.actions.length > 0 ? (
        <div className="mt-auto flex flex-wrap gap-2 border-t px-5 py-4">
          {card.actions.map((element, index) => (
            // oxlint-disable-next-line react/no-array-index-key -- controls have no identity besides position
            <BlockControl key={index} element={element} size="default" />
          ))}
        </div>
      ) : null}
    </PanelFrame>
  );
}

export function SlackSidePanel({
  panel,
  onClose,
}: {
  readonly panel: SlackPanel;
  readonly onClose: () => void;
}) {
  switch (panel.kind) {
    case "profile":
      return <ProfilePanel key={panel.user} userId={panel.user} onClose={onClose} />;
    case "details":
    case "members":
      return (
        <PanelFrame key={panel.channel} label="Details" title="Details" onClose={onClose}>
          <ConversationDetails
            key={panel.kind}
            channel={panel.channel}
            initialTab={panel.kind === "members" ? "members" : "about"}
          />
        </PanelFrame>
      );
    case "card":
      return (
        <CardPanel
          key={`${panel.channel}/${panel.ts}/${panel.attachment}`}
          channel={panel.channel}
          ts={panel.ts}
          attachment={panel.attachment}
          onClose={onClose}
        />
      );
  }
}
