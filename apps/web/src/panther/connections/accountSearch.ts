import type { SettingsSearchItem } from "../../components/settings/settingsSearch";

export const AGENT_PROJECT_SETUP_LABEL = "Agents and projects";

export const ACCOUNT_SEARCH_ITEMS = [
  {
    id: "workspace-accounts",
    title: "Workspace accounts",
    to: "/settings/accounts",
    searchTerms: [
      "Panther TitleCat sign in sign out login company setup welcome onboarding reopen connect disconnect",
      "Google Gmail mail calendar Slack permissions",
    ],
  },
  {
    id: "agent-sessions",
    title: "Agent sessions",
    to: "/settings/accounts",
    searchTerms: ["TitleCat tools Kit MCP sign in agent setup provider"],
  },
  {
    id: "code-checkout",
    title: "Project for new sessions",
    to: "/settings/accounts",
    searchTerms: ["TitleCat choose project working folder default scratch checkout clone code"],
  },
  {
    id: "desktop-apps",
    title: "On this device",
    to: "/settings/accounts",
    searchTerms: ["dictation voice microphone Granola notes"],
  },
  {
    id: "desktop-logins",
    targetId: "desktop-apps",
    title: "Desktop apps",
    to: "/settings/accounts",
    desktopOnly: true,
    searchTerms: ["calendar Google Meet Slack huddles import browser cookies login sign in"],
  },
] as const satisfies readonly SettingsSearchItem[];
