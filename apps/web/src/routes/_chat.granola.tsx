import { createFileRoute } from "@tanstack/react-router";

import { GranolaPage } from "../panther/granola/GranolaPage";
import { searchOption, searchText } from "../panther/panel/searchText";

export const Route = createFileRoute("/_chat/granola")({
  validateSearch: (raw: Record<string, unknown>) => ({
    agenda: searchText(raw.agenda, 36),
    q: searchText(raw.q, 500),
    participant: searchText(raw.participant, 254),
    note: searchText(raw.note, 200),
    at: searchText(raw.at, 64),
    tab: searchOption(raw.tab, ["transcript", "summary", "personal"]),
    mode: searchOption(raw.mode, ["notes", "transcripts"]),
  }),
  component: GranolaPage,
});
