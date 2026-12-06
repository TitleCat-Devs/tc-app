import { describe, expect, it } from "vite-plus/test";

import type { CrmIssue, CrmTeamOptions } from "./crmApi";
import {
  draftPlaceholders,
  fillPlaceholder,
  patchIssue,
  splitPlaceholders,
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
