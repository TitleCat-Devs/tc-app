import type { KeybindingRule } from "@t3tools/contracts";

// Single-letter keys follow Gmail. "g" arms the Workspace jump; the next key
// resolves with `workspaceJumpPending`, so both halves of "g then h" can be rebound.
export const PANTHER_DEFAULT_KEYBINDINGS: ReadonlyArray<KeybindingRule> = [
  {
    key: "mod+shift+arrowleft",
    command: "panther.panel.previousTab",
    when: "rightPanelOpen && !terminalFocus && !editableFocus",
  },
  {
    key: "mod+shift+arrowright",
    command: "panther.panel.nextTab",
    when: "rightPanelOpen && !terminalFocus && !editableFocus",
  },
  { key: "g", command: "panther.go", when: "!editableFocus" },
  { key: "h", command: "panther.go.home", when: "workspaceJumpPending" },
  { key: "c", command: "panther.go.crm", when: "workspaceJumpPending" },
  { key: "m", command: "panther.go.mail", when: "workspaceJumpPending" },
  { key: "k", command: "panther.go.calendar", when: "workspaceJumpPending" },
  { key: "s", command: "panther.go.slack", when: "workspaceJumpPending" },
  { key: "n", command: "panther.go.granola", when: "workspaceJumpPending" },
  { key: "a", command: "panther.go.sessions", when: "workspaceJumpPending" },
  { key: "t", command: "panther.go.titlecat", when: "workspaceJumpPending" },
  { key: "j", command: "panther.mail.next", when: "mailPageOpen && !editableFocus" },
  { key: "k", command: "panther.mail.previous", when: "mailPageOpen && !editableFocus" },
  { key: "u", command: "panther.mail.backToList", when: "mailPageOpen && !editableFocus" },
  { key: "e", command: "panther.mail.archive", when: "mailPageOpen && !editableFocus" },
  { key: "shift+#", command: "panther.mail.trash", when: "mailPageOpen && !editableFocus" },
  { key: "s", command: "panther.mail.star", when: "mailPageOpen && !editableFocus" },
  { key: "shift+u", command: "panther.mail.toggleRead", when: "mailPageOpen && !editableFocus" },
  { key: "r", command: "panther.mail.reply", when: "mailPageOpen && !editableFocus" },
  { key: "a", command: "panther.mail.replyAll", when: "mailPageOpen && !editableFocus" },
  { key: "f", command: "panther.mail.forward", when: "mailPageOpen && !editableFocus" },
  { key: "c", command: "panther.mail.compose", when: "mailPageOpen && !editableFocus" },
  { key: "/", command: "panther.mail.search", when: "mailPageOpen && !editableFocus" },
  { key: "mod+enter", command: "panther.crm.markDone", when: "crmIssuePageOpen && !editableFocus" },
];

/** Commands removed from earlier Panther builds; pruned on startup so keybindings.json stays valid. */
export const RETIRED_PANTHER_KEYBINDING_COMMANDS: ReadonlySet<string> = new Set([
  "panther.chat.open",
  "panther.calendar.day",
  "panther.calendar.week",
  "panther.calendar.month",
  "panther.calendar.agenda",
  "panther.calendar.today",
  "panther.calendar.next",
  "panther.calendar.previous",
  "panther.calendar.newEvent",
  "panther.calendar.refresh",
  "panther.slack.nextConversation",
  "panther.slack.previousConversation",
  "panther.slack.nextUnread",
  "panther.slack.previousUnread",
]);
