import { useNavigate } from "@tanstack/react-router";
import { HashIcon, LockIcon, MessageSquareIcon, PanelRightIcon, SquarePenIcon } from "lucide-react";

import {
  ADDON_ICON_CLASS,
  ITEM_ICON_CLASS,
  type CommandPaletteActionItem,
  type CommandPaletteSubmenuItem,
} from "../components/CommandPalette.logic";
import { WORKSPACE_PAGES, type WorkspacePagePath } from "./PantherWorkspaceNav";
import type { SlackConversation } from "./slack/slackApi";
import { conversationTitle, userDisplayName } from "./slack/slackLogic";
import { useSlackState, useUnreadConversations, type SlackDirectory } from "./slack/slackStore";
import {
  openNewSessionTab,
  readSessionPanelOpen,
  setSessionPanelOpen,
} from "./sessions/sessionPanelStore";

function slackConversationIcon(conversation: SlackConversation) {
  if (conversation.is_im || conversation.is_mpim) {
    return <MessageSquareIcon className={ITEM_ICON_CLASS} />;
  }
  if (conversation.is_private) {
    return <LockIcon className={ITEM_ICON_CLASS} />;
  }
  return <HashIcon className={ITEM_ICON_CLASS} />;
}

/** The session panel beside every page and thread. */
const SESSION_PANEL_ITEMS: CommandPaletteActionItem[] = [
  {
    kind: "action",
    value: "action:panther-session-new",
    searchTerms: ["new session", "agent", "ask", "chat", "side", "panel"],
    title: "New session in panel",
    icon: <SquarePenIcon className={ITEM_ICON_CLASS} />,
    run: async () => openNewSessionTab(),
  },
  {
    kind: "action",
    value: "action:panther-session-panel",
    searchTerms: ["sessions", "panel", "show", "hide", "right", "agents"],
    title: "Toggle sessions panel",
    icon: <PanelRightIcon className={ITEM_ICON_CLASS} />,
    run: async () => setSessionPanelOpen(!readSessionPanelOpen()),
  },
];

/** Slack's Cmd+K quick switcher: every conversation, unread then most recent first. */
function slackConversationItems(
  directory: SlackDirectory,
  unread: ReadonlySet<string>,
  open: (channel: string) => Promise<void>,
): CommandPaletteActionItem[] {
  const me = directory.identity.user_id;
  return directory.conversations
    .filter(
      (conversation) =>
        !conversation.is_archived &&
        !(conversation.is_im && directory.users.get(conversation.user ?? "")?.deleted),
    )
    .map((conversation) => ({
      conversation,
      unread: unread.has(conversation.id),
      latest: Number(directory.latest.get(conversation.id) ?? 0),
    }))
    .toSorted((a, b) => Number(b.unread) - Number(a.unread) || b.latest - a.latest)
    .map(({ conversation, unread: isUnread }) => {
      const title = conversationTitle(conversation, directory.users, me);
      const user = conversation.is_im ? directory.users.get(conversation.user ?? "") : undefined;
      const realName = user?.real_name ?? user?.profile?.real_name;
      return {
        kind: "action",
        value: `action:slack:${conversation.id}`,
        searchTerms: [
          title,
          ...(user ? [user.name, userDisplayName(user) ?? "", realName ?? ""] : []),
        ].filter((term) => term !== ""),
        title,
        ...(realName && realName !== title ? { description: realName } : {}),
        ...(isUnread
          ? {
              titleTrailingContent: (
                <span className="ms-1.5 inline-block size-1.5 shrink-0 rounded-full bg-foreground">
                  <span className="sr-only">Unread</span>
                </span>
              ),
            }
          : {}),
        icon: slackConversationIcon(conversation),
        run: () => open(conversation.id),
      };
    });
}

/**
 * Command palette rows for Panther's Workspace pages, beside T3's "Open usage" and "Open settings",
 * and a Slack conversation switcher whose rows also join the palette's root search.
 */
export function useWorkspacePaletteItems(
  navigate: (to: WorkspacePagePath) => Promise<void>,
): Array<CommandPaletteActionItem | CommandPaletteSubmenuItem> {
  const navigateTo = useNavigate();
  const directory = useSlackState((state) => state.directory);
  const unread = useUnreadConversations();
  const pages: CommandPaletteActionItem[] = [
    ...WORKSPACE_PAGES.map(({ to, label, Icon, terms }): CommandPaletteActionItem => ({
      kind: "action",
      value: `action:workspace${to}`,
      searchTerms: ["workspace", label, ...terms],
      title: `Open ${label}`,
      icon: <Icon className={ITEM_ICON_CLASS} />,
      run: () => navigate(to),
    })),
    ...SESSION_PANEL_ITEMS,
  ];
  if (directory.status !== "ready") return pages;
  const conversations = slackConversationItems(directory.directory, unread, async (channel) => {
    await navigateTo({ to: "/slack", search: { c: channel } });
  });
  return [
    ...pages,
    {
      kind: "submenu",
      value: "action:slack-conversations",
      searchTerms: ["slack", "jump", "switch", "conversation", "channel", "dm", "direct message"],
      title: "Jump to Slack conversation…",
      icon: <HashIcon className={ITEM_ICON_CLASS} />,
      addonIcon: <HashIcon className={ADDON_ICON_CLASS} />,
      groups: [{ value: "slack-conversations", label: "Slack", items: conversations }],
    },
  ];
}
