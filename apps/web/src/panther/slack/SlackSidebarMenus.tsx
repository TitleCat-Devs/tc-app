import {
  AlignLeftIcon,
  BellIcon,
  BellOffIcon,
  BellRingIcon,
  CheckIcon,
  HashIcon,
  LayoutGridIcon,
  LogOutIcon,
  MessageCircleIcon,
  PlusIcon,
  RefreshCwIcon,
  StarIcon,
  UsersIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemDetail,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
} from "~/components/ui/menu";
import { toastManager } from "~/components/ui/toast";
import { requestConfirmDialog } from "~/confirmDialog";

import { fetchConnections } from "../titlecat/workspaceApi";
import { reloadSharedTitlecatQueries } from "../useTitlecatQuery";
import {
  isMissingScopeError,
  isUnsupportedMethodError,
  writeScope,
  type SlackConversation,
} from "./slackApi";
import { userLabel } from "./slackLogic";
import {
  homeSection,
  notifyLevel,
  sectionLabel,
  sectionOf,
  type NotifyLevel,
  type SectionFilter,
  type SectionSort,
  type SidebarSectionView,
  type SlackSidebarPrefs,
} from "./slackSidebar";
import { updateSlackSidebar } from "./slackSidebarStore";
import {
  SLACK_CONNECTIONS,
  clearRefusedScopes,
  closeSlackConversation,
  joinSlackConversation,
  leaveSlackConversation,
  markReadEverywhere,
  type SlackDirectory,
} from "./slackStore";
import type { SummaryRange } from "./useSummarizeConversation";

const DEFAULT_SECTION_ICONS: Readonly<Record<string, ReactNode>> = {
  starred: <StarIcon />,
  channels: <HashIcon />,
  dms: <MessageCircleIcon />,
  groups: <UsersIcon />,
  apps: <LayoutGridIcon />,
};

/** Slack's section icons; custom sections get the list glyph. */
export const sectionIcon = (id: string) => DEFAULT_SECTION_ICONS[id] ?? <AlignLeftIcon />;

export type MenuAnchor = Element | { readonly getBoundingClientRect: () => DOMRect };

export interface MenuTarget {
  readonly anchor: MenuAnchor;
  readonly returnFocus: HTMLElement | null;
}

export type SidebarDialog =
  | { readonly kind: "createSection"; readonly fileConversation: string | null }
  | { readonly kind: "renameSection"; readonly id: string; readonly name: string }
  | { readonly kind: "createChannel"; readonly section: string }
  | { readonly kind: "manageConversations"; readonly section: string }
  | { readonly kind: "editSections" }
  | { readonly kind: "summaryRange"; readonly conversationId: string };

/** What the sidebar's menus read and do. */
export interface SidebarActions {
  readonly directory: SlackDirectory;
  readonly prefs: SlackSidebarPrefs;
  readonly sections: ReadonlyArray<SidebarSectionView>;
  readonly apps: ReadonlySet<string>;
  readonly missingScopes: ReadonlySet<string>;
  readonly name: (conversation: SlackConversation) => string;
  readonly openDialog: (dialog: SidebarDialog) => void;
  readonly open: (conversationId: string) => void;
  readonly search: (query: string) => void;
  /** Opens a conversation with a right-hand panel: `profile:<user>` or `details:<conversation>`. */
  readonly openPanel: (conversationId: string, panel: string) => void;
  readonly summarize: (conversation: SlackConversation, range: SummaryRange) => void;
}

/** Opens Slack's OAuth again so new scopes are granted; the link is fetched fresh since it expires. */
export async function reconnectSlack() {
  const connections = await fetchConnections().catch(() => null);
  const url = connections?.slack.connectUrl;
  if (url !== undefined) window.open(url, "_blank", "noopener");
  toastManager.add({
    type: "info",
    title: url === undefined ? "Reconnect Slack in TitleCat Admin" : "Finish reconnecting Slack",
    description:
      url === undefined
        ? "Disconnect Slack and connect it again there to grant Panther the new permissions."
        : "Approve the new permissions in the tab that opened, then come back here.",
    actionProps: {
      children: "I've reconnected",
      onClick: () => {
        clearRefusedScopes();
        reloadSharedTitlecatQueries(SLACK_CONNECTIONS);
      },
    },
  });
}

export function reportFailure(title: string, error: unknown) {
  const missingScope = isMissingScopeError(error);
  toastManager.add({
    type: "error",
    title,
    description: missingScope
      ? "Your Slack connection needs new permissions. Reconnect Slack to enable this."
      : isUnsupportedMethodError(error)
        ? "TitleCat doesn't support this yet. Try again after the next TitleCat update."
        : error instanceof Error
          ? error.message
          : String(error),
    ...(missingScope
      ? { actionProps: { children: "Reconnect Slack", onClick: () => void reconnectSlack() } }
      : {}),
  });
}

export async function deleteSectionAfterConfirm(id: string, label: string) {
  const confirmed = await requestConfirmDialog(
    `Delete the "${label}" section? Its conversations go back to Channels and Direct messages.`,
    { variant: "destructive" },
  );
  if (confirmed === true) updateSlackSidebar({ type: "deleteSection", id });
}

function copyText(text: string, title: string) {
  void navigator.clipboard.writeText(text).then(
    () => toastManager.add({ type: "success", title }),
    (error: unknown) => reportFailure("Couldn't copy to the clipboard", error),
  );
}

const SORT_LABELS: Readonly<Record<SectionSort, string>> = {
  alpha: "A–Z",
  recent: "Recency",
  priority: "Priority",
};

const FILTER_LABELS: Readonly<Record<SectionFilter, string>> = {
  all: "All",
  active: "Active only",
  unreads: "Unreads",
  mentions: "Mentions",
};

function ChoiceItem({
  value,
  icon,
  label,
}: {
  readonly value: string;
  readonly icon?: ReactNode;
  readonly label: string;
}) {
  return (
    <MenuRadioItem value={value} closeOnClick>
      <span className="flex items-center gap-2">
        {icon}
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <MenuRadioItemIndicator />
      </span>
    </MenuRadioItem>
  );
}

/** A submenu row that shows its current choice, as Slack's "Filter  All ›". */
function ValueTrigger({ label, value }: { readonly label: string; readonly value: string }) {
  return (
    <MenuSubTrigger>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <span className="text-muted-foreground">{value}</span>
    </MenuSubTrigger>
  );
}

type ConversationKind = "channel" | "group" | "person" | "app";

export function ConversationMenu({
  target,
  conversation,
  actions,
  onClose,
}: {
  readonly target: MenuTarget;
  readonly conversation: SlackConversation;
  readonly actions: SidebarActions;
  readonly onClose: () => void;
}) {
  const { directory, prefs, apps } = actions;
  const id = conversation.id;
  const me = directory.identity.user_id;
  const kind: ConversationKind = conversation.is_im
    ? apps.has(id)
      ? "app"
      : "person"
    : conversation.is_mpim
      ? "group"
      : "channel";
  const label = actions.name(conversation);
  const title = kind === "channel" ? `#${label}` : label;
  const noun = kind === "channel" ? "channel" : "conversation";
  const person = conversation.is_im ? directory.users.get(conversation.user ?? "") : undefined;
  const isSelf = conversation.is_im === true && conversation.user === me;
  const vip = conversation.user !== undefined && prefs.vip.includes(conversation.user);
  const muted = prefs.muted.includes(id);
  const hidden = prefs.hidden.includes(id);
  const level = notifyLevel(prefs, id);
  const current = sectionOf(prefs, conversation, apps);
  const canWrite = !actions.missingScopes.has(writeScope(conversation));
  const home = homeSection(conversation, apps);
  // Like Slack, the list offers Starred and your own sections; "Remove from" files it back home.
  const destinations = [
    { id: "starred", label: sectionLabel(prefs, "starred") },
    ...actions.sections.filter((section) => section.custom),
  ];
  const link = `${directory.identity.url.replace(/\/?$/, "/")}archives/${id}`;
  const searchQuery =
    kind === "channel"
      ? `in:#${conversation.name ?? label}`
      : person !== undefined
        ? `in:@${person.name}`
        : null;

  const move = (section: string) =>
    updateSlackSidebar({ type: "moveConversation", conversation: id, section });
  const markRead = () =>
    void markReadEverywhere(id, canWrite).catch((error: unknown) =>
      reportFailure("Marked read in Panther, but Slack didn't update", error),
    );
  const leave = async () => {
    if (conversation.is_private) {
      const confirmed = await requestConfirmDialog(
        `Leave ${title}? It's private, so someone will need to add you back.`,
        { variant: "destructive" },
      );
      if (confirmed !== true) return;
    }
    const left = await leaveSlackConversation(id).then(
      () => true,
      (error: unknown) => {
        reportFailure(`Couldn't leave ${title}`, error);
        return false;
      },
    );
    if (!left) return;
    toastManager.add({
      type: "success",
      title: `Left ${title}`,
      ...(conversation.is_private
        ? {}
        : {
            actionProps: {
              children: "Undo",
              onClick: () =>
                void joinSlackConversation(id).catch((error: unknown) =>
                  reportFailure(`Couldn't rejoin ${title}`, error),
                ),
            },
          }),
    });
  };
  const unhide = {
    children: "Undo",
    onClick: () => updateSlackSidebar({ type: "setHidden", conversation: id, hidden: false }),
  };
  const close = () =>
    void closeSlackConversation(id).then(
      () => toastManager.add({ type: "success", title: `Closed ${title}`, actionProps: unhide }),
      (error: unknown) =>
        reportFailure(`Hidden ${title} in Panther, but Slack didn't close it`, error),
    );
  const hide = () => {
    updateSlackSidebar({ type: "setHidden", conversation: id, hidden: true });
    toastManager.add({ type: "success", title: `Hid ${title}`, actionProps: unhide });
  };

  return (
    <Menu open modal={false} onOpenChange={(open) => !open && onClose()}>
      <MenuPopup
        anchor={target.anchor}
        align="start"
        finalFocus={() => target.returnFocus}
        aria-label={`${title} options`}
      >
        <MenuSub>
          <MenuSubTrigger>
            {kind === "channel" ? "Channel details" : "Conversation details"}
          </MenuSubTrigger>
          <MenuSubPopup>
            <MenuItem
              onClick={() =>
                actions.openPanel(
                  id,
                  conversation.is_im && conversation.user
                    ? `profile:${conversation.user}`
                    : `details:${id}`,
                )
              }
            >
              {conversation.is_im ? "View profile" : `View ${noun} details`}
            </MenuItem>
            {searchQuery !== null ? (
              <MenuItem onClick={() => actions.search(searchQuery)}>Search in {noun}</MenuItem>
            ) : null}
          </MenuSubPopup>
        </MenuSub>
        <MenuSub>
          <MenuSubTrigger>Copy</MenuSubTrigger>
          <MenuSubPopup>
            <MenuItem onClick={() => copyText(title, "Name copied")}>Copy name</MenuItem>
            <MenuItem onClick={() => copyText(link, "Link copied")}>Copy link</MenuItem>
          </MenuSubPopup>
        </MenuSub>
        <MenuSub>
          <MenuSubTrigger>Move {noun}</MenuSubTrigger>
          <MenuSubPopup>
            <MenuGroup>
              <MenuGroupLabel>Move to…</MenuGroupLabel>
              {destinations.map((section) => (
                <MenuItem
                  key={section.id}
                  // The checked section works as a toggle: clicking it files the conversation back home.
                  onClick={() => move(section.id === current ? home : section.id)}
                >
                  {sectionIcon(section.id)}
                  <span className="min-w-0 flex-1 truncate">{section.label}</span>
                  {section.id === current ? <CheckIcon aria-label="Current section" /> : null}
                </MenuItem>
              ))}
            </MenuGroup>
            <MenuSeparator />
            <MenuItem
              onClick={() => actions.openDialog({ kind: "createSection", fileConversation: id })}
            >
              <PlusIcon />
              Create new section
            </MenuItem>
            {current === home ? null : (
              <MenuItem onClick={() => move(home)}>
                Remove from {sectionLabel(prefs, current)}
              </MenuItem>
            )}
            <MenuSeparator />
            <MenuItem onClick={() => actions.openDialog({ kind: "editSections" })}>
              Edit all sections
            </MenuItem>
          </MenuSubPopup>
        </MenuSub>
        <MenuSeparator />
        <MenuSub>
          <MenuSubTrigger>Summarize {noun}</MenuSubTrigger>
          <MenuSubPopup>
            <MenuItem onClick={() => actions.summarize(conversation, { kind: "unreads" })}>
              Unreads
            </MenuItem>
            <MenuItem onClick={() => actions.summarize(conversation, { kind: "week" })}>
              Last 7 days
            </MenuItem>
            <MenuItem
              onClick={() => actions.openDialog({ kind: "summaryRange", conversationId: id })}
            >
              Custom date range…
            </MenuItem>
          </MenuSubPopup>
        </MenuSub>
        <MenuSeparator />
        {kind === "channel" || kind === "group" ? (
          <MenuGroup>
            <MenuGroupLabel>Notify you about…</MenuGroupLabel>
            <MenuRadioGroup
              value={level ?? ""}
              onValueChange={(value: NotifyLevel) =>
                updateSlackSidebar({ type: "setNotify", conversation: id, level: value })
              }
            >
              <ChoiceItem value="all" icon={<BellRingIcon />} label="All new posts" />
              <ChoiceItem value="mentions" icon={<BellIcon />} label="Just mentions" />
              <ChoiceItem value="mute" icon={<BellOffIcon />} label="Mute and hide" />
            </MenuRadioGroup>
          </MenuGroup>
        ) : (
          <>
            {kind === "person" && !isSelf ? (
              <MenuItem
                onClick={() =>
                  conversation.user !== undefined &&
                  updateSlackSidebar({ type: "setVip", user: conversation.user, vip: !vip })
                }
              >
                {vip ? "Remove from VIP" : "Add to VIP"}
                <MenuItemDetail>Panther only</MenuItemDetail>
              </MenuItem>
            ) : null}
            <MenuItem variant="destructive" onClick={hide}>
              Hide {kind === "app" ? label : userLabel(conversation.user, directory.users)}
            </MenuItem>
          </>
        )}
        <MenuSub>
          <MenuSubTrigger>More options</MenuSubTrigger>
          <MenuSubPopup>
            <MenuItem onClick={markRead}>
              Mark as read
              {canWrite ? null : <MenuItemDetail>Panther only</MenuItemDetail>}
            </MenuItem>
            <MenuItem
              onClick={() =>
                updateSlackSidebar({ type: "setMuted", conversation: id, muted: !muted })
              }
            >
              {muted ? `Unmute ${noun}` : `Mute ${noun}`}
            </MenuItem>
            {kind === "channel" || kind === "group" ? (
              <MenuItem
                onClick={() =>
                  updateSlackSidebar({ type: "setHidden", conversation: id, hidden: !hidden })
                }
              >
                {hidden ? "Show in sidebar" : "Hide from sidebar"}
              </MenuItem>
            ) : null}
          </MenuSubPopup>
        </MenuSub>
        <MenuSeparator />
        {kind === "channel" ? (
          <MenuItem variant="destructive" disabled={!canWrite} onClick={() => void leave()}>
            <LogOutIcon />
            Leave channel
          </MenuItem>
        ) : (
          <MenuItem variant="destructive" onClick={close}>
            Close conversation
          </MenuItem>
        )}
        {canWrite ? null : (
          <MenuItem onClick={() => void reconnectSlack()}>
            <RefreshCwIcon />
            Reconnect Slack to enable
            <MenuItemDetail>{writeScope(conversation)}</MenuItemDetail>
          </MenuItem>
        )}
      </MenuPopup>
    </Menu>
  );
}

export function SectionMenu({
  target,
  section,
  actions,
  previousId,
  afterNextId,
  isLast,
  onClose,
}: {
  readonly target: MenuTarget;
  readonly section: SidebarSectionView;
  readonly actions: SidebarActions;
  readonly previousId: string | null;
  /** The section after the next one, which "Move down" places this one before. */
  readonly afterNextId: string | null;
  readonly isLast: boolean;
  readonly onClose: () => void;
}) {
  const { prefs } = actions;
  const allMuted =
    section.all.length > 0 && section.all.every((item) => prefs.muted.includes(item.id));
  const manageable = section.custom || section.id === "starred";

  const muteAll = (muted: boolean) => {
    for (const conversation of section.all) {
      updateSlackSidebar({ type: "setMuted", conversation: conversation.id, muted });
    }
  };

  return (
    <Menu open modal={false} onOpenChange={(open) => !open && onClose()}>
      <MenuPopup
        anchor={target.anchor}
        align="start"
        finalFocus={() => target.returnFocus}
        aria-label={`${section.label} section options`}
      >
        <MenuGroup>
          <MenuGroupLabel>{section.label}</MenuGroupLabel>
          <MenuItem
            onClick={() => actions.openDialog({ kind: "createChannel", section: section.id })}
          >
            <HashIcon />
            Create a channel
          </MenuItem>
        </MenuGroup>
        <MenuSub>
          <MenuSubTrigger>Manage section</MenuSubTrigger>
          <MenuSubPopup>
            {section.custom ? (
              <MenuItem
                onClick={() =>
                  actions.openDialog({ kind: "renameSection", id: section.id, name: section.label })
                }
              >
                Rename
              </MenuItem>
            ) : null}
            <MenuItem
              onClick={() => actions.openDialog({ kind: "createSection", fileConversation: null })}
            >
              Create a new section
            </MenuItem>
            {manageable ? (
              <MenuItem
                onClick={() =>
                  actions.openDialog({ kind: "manageConversations", section: section.id })
                }
              >
                Manage conversations
              </MenuItem>
            ) : null}
            <MenuSeparator />
            <MenuGroup>
              <MenuGroupLabel>Section settings</MenuGroupLabel>
              <MenuSub>
                <ValueTrigger label="Filter" value={FILTER_LABELS[section.filter]} />
                <MenuSubPopup>
                  <MenuRadioGroup
                    value={section.filter}
                    onValueChange={(value: SectionFilter) =>
                      updateSlackSidebar({ type: "setFilter", id: section.id, filter: value })
                    }
                  >
                    <ChoiceItem value="active" label={FILTER_LABELS.active} />
                    <ChoiceItem value="unreads" label={FILTER_LABELS.unreads} />
                    <ChoiceItem value="mentions" label={FILTER_LABELS.mentions} />
                    <ChoiceItem value="all" label={FILTER_LABELS.all} />
                  </MenuRadioGroup>
                </MenuSubPopup>
              </MenuSub>
              <MenuSub>
                <ValueTrigger label="Sort" value={SORT_LABELS[section.sort]} />
                <MenuSubPopup>
                  <MenuRadioGroup
                    value={section.sort}
                    onValueChange={(value: SectionSort) =>
                      updateSlackSidebar({ type: "setSort", id: section.id, sort: value })
                    }
                  >
                    <ChoiceItem value="alpha" label={SORT_LABELS.alpha} />
                    <ChoiceItem value="recent" label={SORT_LABELS.recent} />
                    <ChoiceItem value="priority" label={SORT_LABELS.priority} />
                  </MenuRadioGroup>
                </MenuSubPopup>
              </MenuSub>
            </MenuGroup>
            <MenuSeparator />
            <MenuGroup>
              <MenuGroupLabel>Notifications</MenuGroupLabel>
              <MenuItem disabled={section.all.length === 0} onClick={() => muteAll(!allMuted)}>
                {allMuted ? "Unmute all conversations" : "Mute all conversations"}
              </MenuItem>
            </MenuGroup>
            <MenuSeparator />
            <MenuItem
              disabled={previousId === null}
              onClick={() =>
                previousId !== null &&
                updateSlackSidebar({ type: "moveSection", id: section.id, before: previousId })
              }
            >
              Move up
            </MenuItem>
            <MenuItem
              disabled={isLast}
              onClick={() =>
                updateSlackSidebar({ type: "moveSection", id: section.id, before: afterNextId })
              }
            >
              Move down
            </MenuItem>
            {section.custom ? (
              <>
                <MenuSeparator />
                <MenuItem
                  variant="destructive"
                  onClick={() => void deleteSectionAfterConfirm(section.id, section.label)}
                >
                  Delete section
                </MenuItem>
              </>
            ) : null}
          </MenuSubPopup>
        </MenuSub>
      </MenuPopup>
    </Menu>
  );
}
