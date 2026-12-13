import { createFileRoute, useRouter } from "@tanstack/react-router";
import { useEffect } from "react";

import { openCommandPalette } from "../commandPaletteBus";
import { inspectRecord } from "../panther/records/recordInspector";
import { titlecatSessionEpoch } from "../panther/titlecat/titlecatSession";
import { searchOption, searchText } from "../panther/panel/searchText";
import {
  RECORD_KINDS,
  recordLocator,
  recordFromQuery,
  isRecordSearch,
} from "../panther/records/recordLinks";

export const Route = createFileRoute("/_chat/records")({
  validateSearch: (raw: Record<string, unknown>) => ({
    q: searchText(raw.q, 200),
    kind: searchOption(raw.kind, RECORD_KINDS),
    id: searchText(raw.id, 36),
  }),
  component: LegacyRecordLink,
});

// Old bookmarks and shared links now open Find without adding a workspace tab.
function LegacyRecordLink() {
  const { kind, id, q } = Route.useSearch();
  const router = useRouter();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Open the destination after the router has mounted the workspace and command palette.
  useEffect(() => {
    const epoch = titlecatSessionEpoch();
    const target = kind || id ? recordLocator(kind ?? null, id ?? null) : recordFromQuery(q ?? "");
    void router.navigate({ to: "/home", replace: true }).then(() => {
      if (epoch !== titlecatSessionEpoch() || router.latestLocation.pathname !== "/home") return;
      if (target) inspectRecord(target);
      else openCommandPalette({ query: q && isRecordSearch(q) ? "files: " + q : "files:" });
    });
  }, [router, kind, id, q]);
  return null;
}
