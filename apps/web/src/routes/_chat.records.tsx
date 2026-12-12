import { createFileRoute } from "@tanstack/react-router";

import { RecordsPage } from "../panther/records/RecordsPage";
import { searchOption, searchText } from "../panther/panel/searchText";
import { RECORD_KINDS } from "../panther/records/recordLinks";

export const Route = createFileRoute("/_chat/records")({
  validateSearch: (raw: Record<string, unknown>) => ({
    q: searchText(raw.q, 200),
    kind: searchOption(raw.kind, RECORD_KINDS),
    id: searchText(raw.id, 36),
  }),
  component: RecordsPage,
});
