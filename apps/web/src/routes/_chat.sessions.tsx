import { createFileRoute } from "@tanstack/react-router";

import { TeamSessionsPage } from "../panther/team-sessions/TeamSessionsPage";
import { searchOption, searchText } from "../panther/panel/searchText";

export const Route = createFileRoute("/_chat/sessions")({
  validateSearch: (raw: Record<string, unknown>) => ({
    q: searchText(raw.q, 500),
    owner: searchText(raw.owner, 200),
    session: searchText(raw.session, 240),
    question: searchText(raw.question, 100),
    ...(raw.openOriginal === "1" || raw.openOriginal === 1 ? { openOriginal: 1 as const } : {}),
    source: searchOption(raw.source, ["archive", "panther", "codex", "claude", "cursor"]),
    view: searchOption(raw.view, ["all", "live", "following", "mine", "handovers"]),
    share:
      raw.share === "handover" ? "handover" : raw.share === "1" || raw.share === 1 ? 1 : undefined,
  }),
  component: TeamSessionsPage,
});
