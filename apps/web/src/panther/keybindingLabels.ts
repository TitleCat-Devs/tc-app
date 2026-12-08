import type { KeybindingCommand } from "@t3tools/contracts";

/** Panther's own group in Settings > Keybindings. English-only, like the rest of Panther. */
export const PANTHER_KEYBINDING_GROUP = {
  id: "workspace",
  title: "Workspace",
  prefixes: ["panther"],
} as const;

export const PANTHER_COMMAND_LABELS: Partial<Record<KeybindingCommand, string>> = {
  "panther.go": "Workspace: Start Jump (then a page key)",
  "panther.go.home": "Workspace: Jump to Home",
  "panther.go.crm": "Workspace: Jump to CRM",
  "panther.go.mail": "Workspace: Jump to Mail",
  "panther.go.calendar": "Workspace: Jump to Calendar",
  "panther.go.slack": "Workspace: Jump to Slack",
  "panther.go.titlecat": "Workspace: Jump to TitleCat",
  "panther.mail.next": "Mail: Next Conversation",
  "panther.mail.previous": "Mail: Previous Conversation",
  "panther.mail.backToList": "Mail: Back to List",
  "panther.mail.archive": "Mail: Archive",
  "panther.mail.trash": "Mail: Move to Trash",
  "panther.mail.star": "Mail: Star or Unstar",
  "panther.mail.toggleRead": "Mail: Mark Read or Unread",
  "panther.mail.reply": "Mail: Reply",
  "panther.mail.replyAll": "Mail: Reply All",
  "panther.mail.forward": "Mail: Forward",
  "panther.mail.compose": "Mail: Compose",
  "panther.mail.search": "Mail: Search",
  "panther.calendar.day": "Calendar: Day View",
  "panther.calendar.week": "Calendar: Week View",
  "panther.calendar.month": "Calendar: Month View",
  "panther.calendar.agenda": "Calendar: Agenda View",
  "panther.calendar.today": "Calendar: Today",
  "panther.calendar.next": "Calendar: Next Period",
  "panther.calendar.previous": "Calendar: Previous Period",
  "panther.calendar.newEvent": "Calendar: New Event",
  "panther.calendar.refresh": "Calendar: Refresh",
  "panther.slack.nextConversation": "Slack: Next Conversation",
  "panther.slack.previousConversation": "Slack: Previous Conversation",
  "panther.slack.nextUnread": "Slack: Next Unread Conversation",
  "panther.slack.previousUnread": "Slack: Previous Unread Conversation",
  "panther.crm.markDone": "CRM: Mark Issue Done",
};
