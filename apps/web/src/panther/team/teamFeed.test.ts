import { describe, expect, it } from "vite-plus/test";

import type { CrmIssue } from "../crm/crmApi";
import { applyFilters, DEFAULT_FEED_FILTERS, type FeedRow, issueRow, mergeFeed } from "./teamFeed";

const row = (key: string, at: string): FeedRow => ({
  key,
  at,
  source: "email",
  title: key,
  change: "",
  issue: null,
  labels: [],
  assignee: null,
  presenceId: null,
  target: null,
});

const issue = (labels: ReadonlyArray<string>): CrmIssue => ({
  id: "i1",
  identifier: "OPS-1",
  url: "",
  title: "Order stuck",
  priority: 0,
  state: { id: null, type: "started", name: "In Progress", color: null },
  teamId: "t1",
  project: null,
  assignee: null,
  labels: { nodes: labels.map((name, index) => ({ id: `l${index}`, name, color: null })) },
  dueDate: null,
  createdAt: "2026-12-01T10:00:00Z",
  updatedAt: "2026-12-03T10:00:00Z",
  version: 1,
});

describe("mergeFeed", () => {
  it("stops at the oldest row of a source that has more, so its older gap isn't shown as quiet", () => {
    const feed = mergeFeed([
      {
        rows: [row("a", "2026-12-10T09:00:00Z"), row("b", "2026-12-08T09:00:00Z")],
        complete: false,
      },
      {
        rows: [row("c", "2026-12-09T09:00:00Z"), row("d", "2026-12-01T09:00:00Z")],
        complete: true,
      },
    ]);
    expect(feed.rows.map((entry) => entry.key)).toEqual(["a", "c", "b"]);
    expect(feed.horizon).toBe("2026-12-08T09:00:00.000Z");
  });
});

describe("applyFilters", () => {
  it("hides Sentry and title commitment feedback issues by default, whatever the label case", () => {
    const rows = [
      issueRow(issue(["sentry"])),
      issueRow(issue(["Title Commitment Feedback", "Bug"])),
      issueRow(issue(["Bug"])),
    ];
    expect(
      applyFilters(
        rows.flatMap((entry) => entry ?? []).map((entry, index) => ({ ...entry, key: `${index}` })),
        DEFAULT_FEED_FILTERS,
      ).map((entry) => entry.key),
    ).toEqual(["2"]);
  });
});
