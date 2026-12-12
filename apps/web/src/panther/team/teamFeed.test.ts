import { describe, expect, it } from "vite-plus/test";

import type { CrmIssue } from "../crm/crmApi";
import {
  activityRow,
  applyFilters,
  DEFAULT_FEED_FILTERS,
  extendFeed,
  type FeedRow,
  issueRow,
  mergeFeed,
} from "./teamFeed";

const row = (key: string, at: string): FeedRow => ({
  key,
  at,
  source: "email",
  title: key,
  change: "",
  issue: null,
  labels: [],
  assignee: null,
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
  it("requests only the limiting stream and keeps older rows from other streams for later", async () => {
    const issuePage = { rows: [row("a", "2026-03-05T00:00:00Z")], complete: false, next: "cursor" };
    const mailPage = { rows: [row("b", "2026-03-04T00:00:00Z")], complete: false, next: 2 };
    const first = mergeFeed([issuePage, mailPage]);
    expect(first.rows.map((item) => item.key)).toEqual(["a"]);
    const issues = await extendFeed(issuePage, first.horizon, async (after) => {
      expect(after).toBe("cursor");
      return { rows: [row("c", "2026-03-01T00:00:00Z")], next: null };
    });
    const mail = await extendFeed(mailPage, first.horizon, async () => {
      throw new Error("The current mail page already covers this period");
    });
    const second = mergeFeed([issues, mail]);
    expect(second.rows.map((item) => item.key)).toEqual(["a", "b"]);
    const last = await extendFeed(mail, second.horizon, async (page) => {
      expect(page).toBe(2);
      return { rows: [], next: null };
    });
    expect(mergeFeed([issues, last]).rows.map((item) => item.key)).toEqual(["a", "b", "c"]);
  });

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

it("distinguishes private and restricted mail and routes Support through the permissioned inbox", () => {
  const message = {
    id: "activity",
    kind: "email",
    source: "gmail",
    subject: "Order",
    threadId: "thread",
    rootMessageId: "sensitive@example.test",
    occurredAt: "2026-12-01T10:00:00Z",
    data: {},
  };
  expect(activityRow({ ...message, visibility: "private" })).toMatchObject({
    change: "Private · Email",
    target: { kind: "thread", id: "thread" },
  });
  expect(activityRow({ ...message, visibility: "metadata" })).toMatchObject({
    title: "Shared metadata only",
    target: null,
  });
  expect(activityRow({ ...message, visibility: "support" })).toMatchObject({
    change: "Support · Email",
    target: { kind: "support", id: "thread" },
  });
});
