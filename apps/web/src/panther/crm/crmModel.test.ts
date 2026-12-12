import { describe, expect, it } from "vite-plus/test";

import type { CrmIssue, CrmTeamOptions } from "./crmApi";
import {
  draftPlaceholders,
  fillPlaceholder,
  issueViewSelections,
  issueViewState,
  parseCrmCompanySearch,
  parseCrmIssueSearch,
  patchIssue,
  splitPlaceholders,
  timelineFilters,
  transitionOutcome,
  viewFilters,
} from "./crmModel";

describe("viewFilters", () => {
  const now = new Date(2026, 11, 6, 10);

  it("turns a saved view's tab, filters and display into the list query", () => {
    expect(
      viewFilters(
        {
          tab: "active",
          team: "team-1",
          search: " invoice ",
          filters: "status:not:s1,s2;priority:is:1,2;label:is:l1;due:is:week",
          display: { ordering: "updated", showSubIssues: false },
        },
        null,
        now,
      ),
    ).toEqual({
      sort: "updated",
      teamId: "team-1",
      search: "invoice",
      stateTypes: ["triage", "unstarted", "started"],
      topLevelOnly: true,
      excludeStateIds: ["s1", "s2"],
      priorities: [1, 2],
      labelIds: ["l1"],
      dueAfter: "2026-12-06",
      dueBefore: "2026-12-13",
    });
  });

  it("limits My issues to the viewer, and another assignee filter matches nothing", () => {
    expect(viewFilters({ tab: "mine", display: { showClosed: false } }, "me@t.co", now)).toEqual({
      sort: "priority",
      assignees: ["me@t.co"],
      excludeStateTypes: ["completed", "canceled", "duplicate"],
    });
    expect(viewFilters({ tab: "mine", filters: "assignee:is:sam@t.co" }, "me@t.co", now)).toEqual({
      sort: "priority",
      assignees: ["me@t.co"],
      excludeAssignees: ["me@t.co"],
    });
  });

  it("keeps a personal view scoped to its assignee when the status changes, and rolls the due window forward", () => {
    const viewer = "lee@example.test";
    const search = parseCrmIssueSearch({
      issueState: "active",
      priority: "top",
      due: "overdue",
      issueSort: "due",
      q: 1042,
    });
    const saved = issueViewState(search, undefined, viewer);
    expect(issueViewSelections(saved, viewer)).toEqual({
      state: "active",
      owner: "me",
      priority: "top",
      due: "overdue",
      sort: "due",
    });
    expect(viewFilters(saved, viewer, now)).toEqual({
      stateTypes: ["triage", "unstarted", "started"],
      assignees: [viewer],
      priorities: [1, 2],
      search: "1042",
      hasDueDate: true,
      sort: "due",
      dueBefore: "2026-12-05",
    });
    const reopened = issueViewState({}, saved, viewer);
    expect(viewFilters(reopened, viewer, new Date(2027, 0, 1))).toMatchObject({
      assignees: [viewer],
      dueBefore: "2026-12-31",
    });
  });

  it("keeps a saved assignee list intersected with My issues when changing the status tab", () => {
    const viewer = "lee@example.test";
    const saved = { tab: "mine", filters: "assignee:is:other@example.test" };
    const active = issueViewState({ issueState: "active" }, saved, viewer);
    expect(viewFilters(active, viewer, now)).toMatchObject({
      assignees: [viewer],
      excludeAssignees: [viewer],
    });
    const mine = issueViewState({ issueState: "active", owner: "me" }, saved, viewer);
    expect(viewFilters(mine, viewer, now)).not.toHaveProperty("excludeAssignees");
  });

  it("changes only selected filters and preserves an existing CRM view's hidden exclusions", () => {
    const viewer = "lee@example.test";
    const saved = {
      tab: "all",
      team: "ops",
      search: "Before",
      filters:
        "priority:not:1;assignee:not:alex@example.test;label:not:l1;project:is:p1;due:is:week",
      display: { ordering: "title", showSubIssues: false, grouping: "project" },
    };
    const edited = issueViewState({ clear: 1, due: "all", priority: "low" }, saved, viewer);
    expect(edited.display?.grouping).toBe("project");
    expect(viewFilters(edited, viewer, now)).toEqual({
      sort: "title",
      topLevelOnly: true,
      teamId: "ops",
      excludeAssignees: ["alex@example.test"],
      excludeLabelIds: ["l1"],
      projectIds: ["p1"],
      priorities: [4],
    });
    expect(parseCrmIssueSearch({ owner: "me@example.test;priority:is:1" }).owner).toBeUndefined();
  });
});

it("keeps history queries scoped to history and maps upcoming to the CRM's forward window", () => {
  const search = parseCrmCompanySearch({
    tab: "history",
    kind: "upcoming",
    page: "2",
    q: "  Renewal ",
  });
  expect(search.page).toBe(2);
  expect(timelineFilters(search)).toEqual({ when: "upcoming", q: "Renewal" });
  expect(parseCrmCompanySearch({ ...search, tab: "files" })).toEqual({ tab: "files" });
  expect(
    parseCrmCompanySearch({ tab: "history", page: "1001", kind: "constructor" }).page,
  ).toBeUndefined();
});

describe("issue edits", () => {
  const issue: CrmIssue = {
    id: "i1",
    identifier: "OPS-1",
    url: "https://app.titlecat.com/internal/crm/issues/i1",
    title: "Renewal",
    priority: 3,
    state: { id: "todo", type: "unstarted", name: "Todo", color: null },
    teamId: "team-1",
    project: null,
    assignee: null,
    labels: { nodes: [] },
    dueDate: null,
    createdAt: null,
    updatedAt: null,
    version: 4,
  };
  const options: CrmTeamOptions = {
    states: [{ id: "done", name: "Done", type: "completed", color: "#0a0" }],
    assignees: [{ name: "Sam Lee", email: "sam@t.co" }],
  };

  it("shows a change before the CRM confirms it, keeping the revision it was read at", () => {
    expect(
      patchIssue(
        issue,
        { stateId: "done", assigneeEmail: "sam@t.co", dueOn: "2026-12-24" },
        options,
      ),
    ).toMatchObject({
      state: { id: "done", type: "completed", name: "Done" },
      assignee: { name: "Sam Lee", email: "sam@t.co" },
      dueDate: "2026-12-24",
      version: 4,
    });
  });

  it("closes completed and canceled states through a transition", () => {
    expect(transitionOutcome("completed")).toBe("complete");
    expect(transitionOutcome("canceled")).toBe("dismiss");
    expect(transitionOutcome("started")).toBeNull();
  });
});

describe("draft placeholders", () => {
  const body =
    "Hi {{needs_input: first name}},\nThe price is {{needs_input: price}}. Thanks, {{needs_input: first name}}";

  it("lists each unfilled placeholder once with what it asks for", () => {
    expect(draftPlaceholders(["Quote for {{needs_input: company}}", body], 1)).toEqual([
      { marker: "{{needs_input: company}}", prompt: "company" },
      { marker: "{{needs_input: first name}}", prompt: "first name" },
      { marker: "{{needs_input: price}}", prompt: "price" },
    ]);
  });

  it("only treats legacy markers as placeholders on drafts saved before format 1", () => {
    expect(draftPlaceholders(["Dear [Name]"], 1)).toEqual([]);
    expect(draftPlaceholders(["Dear [Name]"], 0)).toEqual([{ marker: "[Name]", prompt: "Name" }]);
  });

  it("fills every copy, escaping the value inside markup", () => {
    const filled = fillPlaceholder(body, "{{needs_input: first name}}", "Ana", false);
    expect(draftPlaceholders([filled], 1).map((placeholder) => placeholder.prompt)).toEqual([
      "price",
    ]);
    expect(
      fillPlaceholder("<p>{{needs_input: x}}</p>", "{{needs_input: x}}", "A & <B>", true),
    ).toBe("<p>A &amp; &lt;B&gt;</p>");
  });

  it("splits text around markers for highlighting", () => {
    expect(splitPlaceholders("Total {{needs_input: price}} due", 1)).toEqual([
      { text: "Total ", placeholder: false },
      { text: "{{needs_input: price}}", placeholder: true },
      { text: " due", placeholder: false },
    ]);
  });
});
