import { useNavigate, useRouter } from "@tanstack/react-router";
import { HashIcon, LockIcon, MessageSquareIcon, SquarePenIcon } from "lucide-react";

import {
  ADDON_ICON_CLASS,
  ITEM_ICON_CLASS,
  type CommandPaletteActionItem,
  type CommandPaletteSubmenuItem,
} from "../components/CommandPalette.logic";
import { useRightPanelStore } from "../rightPanelStore";
import { WORKSPACE_PAGES, type WorkspacePagePath } from "./PantherWorkspaceNav";
import { workspaceSearchMenu, useWorkspaceDestinations } from "./paletteSearch";
import { parsePantherHref } from "./panel/pantherSurface";
import { useActiveThreadRef } from "./panel/useActiveThreadRef";
import { useOpenPantherDraft, workspaceOwnsNewThread } from "./sessions/newThread";
import type { SlackConversation } from "./slack/slackApi";
import { conversationTitle, userDisplayName } from "./slack/slackLogic";
import { useSlackState, type SlackDirectory } from "./slack/slackStore";
import { openTitlecatBrowserTab } from "./titlecat-site/openTitlecatBrowser";

function slackConversationIcon(conversation: SlackConversation) {
  if (conversation.is_im || conversation.is_mpim) {
    return <MessageSquareIcon className={ITEM_ICON_CLASS} />;
  }
  if (conversation.is_private) {
    return <LockIcon className={ITEM_ICON_CLASS} />;
  }
  return <HashIcon className={ITEM_ICON_CLASS} />;
}

/** Slack's Cmd+K quick switcher: every conversation in the cached directory, sorted by title. */
function slackConversationItems(
  directory: SlackDirectory,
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
      title: conversationTitle(conversation, directory.users, me),
    }))
    .toSorted((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: "base" }))
    .map(({ conversation, title }) => {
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
  const router = useRouter();
  const openDraft = useOpenPantherDraft();
  const activeThreadRef = useActiveThreadRef();
  const directory = useSlackState((state) => state.directory);
  const pages: CommandPaletteActionItem[] = WORKSPACE_PAGES.map(
    ({ to, label, Icon, terms }): CommandPaletteActionItem => ({
      kind: "action",
      value: `action:workspace${to}`,
      searchTerms: ["workspace", label, ...terms],
      title: `Open ${label}`,
      icon: <Icon className={ITEM_ICON_CLASS} />,
      run: async () => {
        if (activeThreadRef !== null) {
          if (to === "/titlecat") {
            openTitlecatBrowserTab(activeThreadRef, { reuseExisting: true });
            return;
          }
          const target = parsePantherHref(to);
          if (target !== null) {
            useRightPanelStore
              .getState()
              .openPanther(activeThreadRef, target, { preserveExistingHref: true });
            return;
          }
        }
        await navigate(to);
      },
    }),
  );
  if (workspaceOwnsNewThread(router)) {
    pages.unshift({
      kind: "action",
      value: "action:panther-new-thread",
      title: "New thread",
      searchTerms: ["workspace", "new thread", "new session", "draft", "chat"],
      icon: <SquarePenIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "chat.new",
      run: async () => {
        await openDraft();
      },
    });
  }
  const destinations = useWorkspaceDestinations();
  const items = [workspaceSearchMenu("titlecat"), ...pages, ...destinations];
  if (directory.status !== "ready") return items;
  const conversations = slackConversationItems(directory.directory, async (channel) => {
    if (activeThreadRef !== null) {
      useRightPanelStore
        .getState()
        .openPanther(activeThreadRef, { section: "slack", href: `/slack?c=${channel}` });
      return;
    }
    await navigateTo({ to: "/slack", search: { c: channel } });
  });
  return [
    ...items,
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
