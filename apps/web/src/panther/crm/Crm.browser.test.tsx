import { createBrowserHistory } from "@tanstack/react-router";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent, type Locator } from "vite-plus/test/browser";

import "../../index.css";
import "../theme.css";
import { act, render, stubGlobal } from "../../../test/render";
import { SidebarProvider } from "../../components/ui/sidebar";
import { createMemoryStorage } from "../../lib/storage";
import type { ItemSession } from "../links/itemSessionsApi";
import { routePresenceEvent } from "../links/itemSessionsStore";
import { writeMailAccount } from "../mail/mailStore";
import { clearPersonalMailbox } from "../mail/mailSync";
import { base64UrlToBytes } from "../mail/mime";
import type { WorkObject } from "../objects/workObject";
import { ContactEmail } from "./ContactEmail";
import { CrmCompanyPage } from "./CrmCompanyPage";
import { CrmDraftPage } from "./CrmDraftPage";
import { draftAttachmentUrl } from "./crmApi";
import { ActivityDisclosure } from "./CrmHistory";
import { CrmIssuePage } from "./CrmIssuePage";
import { CrmIssuesPage } from "./CrmIssuesPage";
import { CrmPersonPage, CrmThreadPage } from "./CrmRecordPages";

const draft = vi.hoisted(() =>
  vi.fn<({ objects }: { objects: ReadonlyArray<WorkObject> }) => void>(),
);
vi.mock("../panel/useAddItemsToThread", () => ({ useAddItemsToThread: () => draft }));

// Exercise command handlers without a Playwright pointer trip for every intermediate action.
// Keep portal submissions and the sender picker on the real pointer path.
async function activate(control: Locator) {
  await expect.element(control).toBeVisible();
  await expect.element(control).toBeEnabled();
  const element = control.element();
  if (!(element instanceof HTMLElement)) throw new Error("Missing control");
  await act(() => element.click());
}

interface CrmCall {
  readonly path: string;
  readonly method: string;
  readonly query?: Record<string, string>;
  readonly body?: Record<string, unknown>;
}

function setup(respond: (call: CrmCall) => unknown, sessions: readonly ItemSession[] = []) {
  draft.mockClear();
  const storage = createMemoryStorage();
  const stack = new DisposableStack();
  stack.use(stubGlobal("localStorage", storage));
  const writes: CrmCall[] = [];
  let employee = "";
  stack.use(
    stubGlobal("fetch", async (url: URL, init?: RequestInit) => {
      if (url.pathname.endsWith("/api/connections")) {
        return Response.json({
          employee,
          google: { connected: true, email: employee },
          slack: { connected: false },
        });
      }
      if (url.pathname.endsWith("/api/item-sessions/query")) {
        const { items }: { items: string[] } = JSON.parse(String(init?.body));
        return Response.json({
          sessions: sessions.filter((row) => row.items.some((item) => items.includes(item.id))),
        });
      }
      if (url.pathname.endsWith("/api/work")) {
        return Response.json({ supportEnabled: false, cases: [], page: 1, hasMore: false });
      }
      if (
        url.pathname.endsWith("/api/drafts/send") ||
        url.pathname.endsWith("/api/drafts/reconcile")
      ) {
        const call = {
          path: url.pathname.slice(url.pathname.indexOf("/api/drafts/")),
          method: "POST",
          body: JSON.parse(String(init?.body)),
        };
        writes.push(call);
        return Response.json(respond(call));
      }
      if (!url.pathname.endsWith("/api/crm") && !url.pathname.endsWith("/api/workspace"))
        return Response.json({}, { status: 404 });
      const call: CrmCall = { method: "GET", ...JSON.parse(String(init?.body)) };
      if (call.method !== "GET") writes.push(call);
      if (call.path === "/tasks" && call.method === "GET") {
        return Response.json({ viewer: employee, items: [], counts: { open: 0 }, people: [] });
      }
      if (call.path === "/projects") return Response.json({ projects: [] });
      if (call.path === "/kit-proposals") return Response.json(respond(call) ?? { proposals: [] });
      if (call.path === "/panther-records") return Response.json({ records: [], hasMore: false });
      const data = respond(call);
      if (data instanceof Response) return data;
      return data ? Response.json(data) : Response.json({}, { status: 404 });
    }),
  );
  const signIn = (email: string) => {
    employee = email;
    const key = "panther:titlecat-auth";
    storage.setItem(
      key,
      JSON.stringify({ clientId: "test", sessionId: email, accessToken: "test" }),
    );
    window.dispatchEvent(new StorageEvent("storage", { key }));
  };
  return { signIn, writes, [Symbol.dispose]: () => stack.dispose() };
}

it("keeps private, metadata-only and Support content out of company context, and abandons unsaved work on account change", async () => {
  const companyId = "2438d7c7-ec1d-4476-9aa4-2076d73ff6dc";
  const timeline = `/companies/${companyId}/timeline`;
  const message = {
    kind: "email",
    occurredAt: "2026-03-12T10:00:00Z",
    source: "gmail",
  };
  const shared = {
    ...message,
    id: "a",
    subject: "Confirmed delivery",
    threadId: "first",
    visibility: "staff",
    data: { from: [{ name: "Pat", email: "pat@example.test" }], text: "Order received" },
  };
  const activities = [
    shared,
    {
      ...message,
      id: "b",
      subject: "Private invoice",
      threadId: "second",
      visibility: "private",
      data: { text: "Private amount" },
    },
    {
      ...message,
      id: "c",
      subject: "Support note",
      threadId: "third",
      visibility: "support",
      data: { text: "Restricted" },
    },
    {
      ...message,
      id: "d",
      subject: "Shared metadata only",
      threadId: "fourth",
      visibility: "metadata",
      data: [],
    },
  ];
  using client = setup((call) => {
    if (call.path === "/issues/views") return { views: [] };
    if (call.path === timeline)
      return {
        company: { id: companyId, name: "Example Services", domains: ["example.test"] },
        people: [],
        activities: call.query?.q === "received" ? [shared] : activities,
        pagination: { page: 1, hasMore: false },
      };
    return null;
  });
  client.signIn("lee@example.test");
  await using screen = await render(
    <SidebarProvider>
      <CrmCompanyPage />
    </SidebarProvider>,
    {
      router: `/crm/companies/${companyId}`,
    },
  );
  await expect.element(screen.getByText("Private invoice")).toBeVisible();
  await expect.element(screen.getByText("Shared metadata only")).toBeVisible();
  await activate(screen.getByRole("button", { name: /company.*thread|draft.*company/i }));
  await vi.waitFor(() => expect(draft).toHaveBeenCalledOnce());
  const sent = JSON.stringify(draft.mock.calls[0]);
  expect(sent).toContain("Order received");
  expect(sent).toContain("Pat");
  expect(sent).not.toMatch(
    /Private invoice|Private amount|Restricted|Support note|Shared metadata/,
  );
  await userEvent.click(screen.getByRole("link", { name: "History", exact: true }));
  const search = screen.getByRole("searchbox", { name: /Search emails/ });
  await userEvent.fill(search, "received");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(screen.router!.state.location.search.q).toBe("received"));
  await expect.element(screen.getByText("Confirmed delivery")).toBeVisible();
  expect(screen.container.textContent).not.toContain("Private invoice");
  await activate(screen.getByRole("button", { name: "New issue" }));
  await userEvent.fill(page.getByRole("textbox", { name: "Title" }), "Pending private title");
  await act(() => client.signIn("alex@example.test"));
  await expect.element(screen.getByText("Confirmed delivery")).toBeVisible();
  expect(page.getByRole("dialog").query()).toBeNull();
  expect(client.writes).toEqual([]);
});

it("copies a shared search privately and preserves its scope", async () => {
  const shared = {
    id: "a5acf947-5ba2-45c1-bc36-33433694f110",
    name: "Team renewals",
    shared: true,
    mine: false,
    owner: "Alex",
    state: { tab: "all", filters: "label:not:l1;priority:is:1,2", display: { showClosed: false } },
  };
  const personal = "f1f06228-4c64-4fcc-aeb3-32ffcaaefd2d";
  using client = setup((call) => {
    if (call.path === "/issues")
      return { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } };
    if (call.path === "/issues/views" && call.method === "GET") return { views: [shared] };
    if (call.path === "/issues/views" && call.method === "POST")
      return {
        id: personal,
        views: [shared, { ...call.body, id: personal, mine: true, owner: "Lee" }],
      };
    return null;
  });
  client.signIn("agent@example.test");
  await using screen = await render(
    <SidebarProvider>
      <CrmIssuesPage />
    </SidebarProvider>,
    {
      router: `/crm?view=${shared.id}`,
    },
  );
  await activate(screen.getByRole("button", { name: /Due date · Any date/ }));
  await activate(page.getByRole("menuitemradio", { name: "Overdue" }));
  await expect.element(screen.getByRole("button", { name: /Due date · Overdue/ })).toBeVisible();
  await activate(screen.getByRole("button", { name: "Save a copy" }));
  await userEvent.fill(page.getByRole("textbox", { name: "View name" }), "My overdue renewals");
  await userEvent.click(page.getByRole("button", { name: "Save view", exact: true }));
  await expect.element(screen.getByRole("heading", { name: "My overdue renewals" })).toBeVisible();
  expect(client.writes).toEqual([
    expect.objectContaining({
      method: "POST",
      path: "/issues/views",
      body: expect.objectContaining({
        shared: false,
        name: "My overdue renewals",
        state: expect.objectContaining({
          filters: "label:not:l1;priority:is:1,2;due:is:overdue",
        }),
      }),
    }),
  ]);
});

it("deletes only the confirmed personal view", async () => {
  const personal = "f1f06228-4c64-4fcc-aeb3-32ffcaaefd2d";
  using client = setup((call) => {
    if (call.path === "/issues")
      return { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } };
    if (call.path === "/issues/views" && call.method === "GET")
      return {
        views: [
          {
            id: personal,
            name: "My renewals",
            mine: true,
            owner: "Lee",
            shared: false,
            state: { tab: "all" },
          },
        ],
      };
    if (call.path === `/issues/views/${personal}` && call.method === "DELETE") return { views: [] };
    return null;
  });
  client.signIn("lee@example.test");
  await using screen = await render(
    <SidebarProvider>
      <CrmIssuesPage />
    </SidebarProvider>,
    { router: `/crm?view=${personal}` },
  );
  await activate(screen.getByRole("button", { name: "Manage personal view" }));
  await activate(page.getByRole("menuitem", { name: /Delete view/ }));
  expect(client.writes).toEqual([]);
  await userEvent.click(page.getByRole("button", { name: "Delete view", exact: true }));
  await expect.element(screen.getByRole("heading", { name: "My issues" })).toBeVisible();
  expect(client.writes.at(-1)).toMatchObject({
    method: "DELETE",
    path: `/issues/views/${personal}`,
  });
});

const company = { id: "c268cc8d-4c8a-4a14-9df5-6d3958439b58", name: "Northern Escrow" };

it("guards CRM mail against reload before autosave and after a failed save", async () => {
  const sender = "guard@example.test";
  using client = setup((call) => {
    if (call.path.endsWith("/profile")) return { emailAddress: sender, historyId: "1" };
    if (call.path.endsWith("/drafts") && call.method === "POST")
      return { id: "draft", message: { id: "saved", threadId: "thread" } };
    return null;
  });
  client.signIn(sender);
  const frame = document.body.appendChild(document.createElement("iframe"));
  const view = frame.contentWindow!;
  const history = createBrowserHistory({ window: view });
  const canReload = () => view.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  try {
    await using screen = await render(<ContactEmail email="pat@example.test" />);
    screen.router!.update({ history });
    await activate(screen.getByRole("button", { name: "Email pat@example.test" }));
    const body = page.getByRole("textbox", { name: "Message" });
    const to = page.getByRole("combobox", { name: "To", exact: true });
    const close = page.getByRole("button", { name: "Close", exact: true });
    await expect.element(body).toBeVisible();
    expect(canReload()).toBe(true);
    await userEvent.fill(body, "My pending reply");
    expect(canReload()).toBe(false);
    await userEvent.fill(to, "Unfinished recipient");
    await activate(close);
    await expect.element(page.getByText("Check Unfinished recipient.")).toBeVisible();
    expect(canReload()).toBe(false);
    await expect.element(body).toHaveValue("My pending reply");
    await userEvent.fill(to, "");
    await activate(close);
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    expect(client.writes).toHaveLength(1);
    expect(canReload()).toBe(true);
  } finally {
    history.destroy();
    frame.remove();
    clearPersonalMailbox();
  }
});

it("renders rich CRM activity mail and opens just the visible recipient in the verified composer", async () => {
  const activityId = "00000000-0000-4000-8000-000000000073";
  const image = "a".repeat(64);
  const sender = "lee@example.org";
  let downloads = 0;
  using client = setup((call) => {
    if (call.path === "/gmail/v1/users/me/profile") return { emailAddress: sender, historyId: "1" };
    if (call.path !== `/activities/${activityId}`) return null;
    if (call.query?.image === image) {
      downloads++;
      return { image: "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==" };
    }
    if (call.query?.include !== "html") return null;
    return {
      activity: {
        id: activityId,
        occurredAt: "2026-03-08T10:00:00Z",
        kind: "email",
        visibility: "staff",
        source: "gmail",
        threadId: null,
        subject: "Project",
        data: {
          text: "Email Pat",
          html: '<img src="cid:picture"><a href="mailto:pat@example.org?subject=Site%20visit&amp;bcc=hidden@example.org"><b>Email Pat</b></a>',
          attachments: [{ id: "file", name: "Picture.gif", size: 34, contentId: "picture", image }],
        },
      },
    };
  });
  client.signIn(sender);
  writeMailAccount(sender);
  try {
    await using screen = await render(
      <ActivityDisclosure activityId={activityId}>Message history</ActivityDisclosure>,
    );
    await userEvent.click(screen.getByText("Message history"));
    const frame = page.frameLocator(screen.getByTitle("Message body"));
    const link = frame.getByRole("link", { name: "Email Pat" });
    await expect.element(link).toBeVisible();
    expect(downloads).toBe(0);
    await userEvent.click(screen.getByRole("button", { name: "Show images" }));
    await expect.element(frame.getByRole("img")).toHaveProperty("naturalWidth", 1);
    expect(downloads).toBe(1);
    await link.click();
    await expect
      .element(page.getByRole("button", { name: "Remove pat@example.org from To" }))
      .toBeVisible();
    await expect.element(page.getByRole("textbox", { name: "Subject" })).toHaveValue("Site visit");
    expect(page.getByRole("dialog").element().textContent).not.toContain("hidden@example.org");
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    expect(client.writes).toEqual([]);
  } finally {
    clearPersonalMailbox();
  }
});

it("starts a fresh Gmail draft for the selected CRM address only after verifying the sender", async () => {
  const person = {
    id: "07dee7ef-8932-4880-b997-ff9a0631cd4d",
    companyId: company.id,
    name: "Pat Thomas",
    email: "pat@example.test",
    emails: ["pat@example.test", "orders@example.test"],
    title: null,
  };
  const gmail = "/gmail/v1/users/me";
  const sender = "lee@example.test";
  let connected = false;
  using client = setup((call) => {
    if (call.path === "/issues/views") return { views: [] };
    if (call.path === `/companies/${company.id}/timeline`)
      return { company, people: [person], activities: [] };
    if (call.path === `/people/${person.id}`) return { company, person, activities: [] };
    if (call.path === `${gmail}/profile`)
      return connected
        ? { emailAddress: sender, historyId: "123" }
        : Response.json({ code: "not_connected" }, { status: 409 });
    if (call.path === `${gmail}/drafts` && call.method === "POST")
      return { id: "new", message: { id: "revision", threadId: "fresh" } };
    return null;
  });
  client.signIn(sender);
  writeMailAccount("cached@example.test");
  const route = `/crm/companies/${company.id}?tab=people`;
  await using screen = await render(
    <SidebarProvider>
      <CrmCompanyPage />
    </SidebarProvider>,
    { router: route },
  );
  using write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  await activate(screen.getByRole("button", { name: `Copy ${person.email}` }));
  expect(write).toHaveBeenCalledWith(person.email);
  await activate(screen.getByRole("button", { name: `Email ${person.email}` }));
  const recipient = (email: string) =>
    page.getByRole("button", { name: `Remove ${email} from To` });
  const body = page.getByRole("textbox", { name: "Message" });
  await expect.element(page.getByRole("button", { name: "Connect Google" })).toBeVisible();
  expect(recipient(person.email).query()).toBeNull();
  connected = true;
  await activate(page.getByRole("button", { name: "Retry" }));
  await expect.element(page.getByText(`Gmail account ${sender}`)).toBeVisible();
  await expect.element(recipient(person.email)).toBeVisible();
  expect(screen.router!.state.location.href).toBe(route);
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  expect(client.writes).toEqual([]);
  await userEvent.click(screen.getByRole("link", { name: /Pat Thomas/ }));
  const contactRoute = `/crm/people/${person.id}`;
  await vi.waitFor(() => expect(screen.router!.state.location.pathname).toBe(contactRoute));
  await screen.rerender(
    <SidebarProvider>
      <CrmPersonPage />
    </SidebarProvider>,
  );
  const alternate = screen.getByRole("button", { name: "Email orders@example.test" });
  await userEvent.click(alternate);
  await expect.element(recipient("orders@example.test")).toBeVisible();
  await userEvent.fill(body, "Please confirm the address.");
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  expect(screen.router!.state.location.href).toBe(contactRoute);
  expect(client.writes).toMatchObject([{ method: "POST", path: `${gmail}/drafts` }]);
  const message = client.writes[0]!.body!.message as { raw: string };
  expect(message).not.toHaveProperty("threadId");
  expect(new TextDecoder().decode(base64UrlToBytes(message.raw))).toContain(
    "To: orders@example.test",
  );
  await activate(alternate);
  await expect.element(body).toHaveValue("");
  await userEvent.fill(body, "Do not move this draft to another mailbox.");
  await act(clearPersonalMailbox);
  await expect.element(page.getByText(/Your Google account changed/)).toBeVisible();
  expect(body.query()).toBeNull();
  expect(client.writes).toHaveLength(1);
});

const state = { id: "todo", type: "unstarted", name: "To do", color: null };
const done = { id: "done", type: "completed", name: "Done", color: null };
const issue = {
  id: "3aaf2c63-b5c5-4588-a738-e75ef8c87075",
  identifier: "TIT-482",
  url: "https://example.test/482",
  title: "Verify property address",
  state,
  teamId: "team",
  priority: 3,
  project: null,
  assignee: null,
  labels: { nodes: [] },
  dueDate: null,
  createdAt: null,
  updatedAt: null,
  version: 3,
};

it("keeps the original request ID and company on retry when an issue write loses its response", async () => {
  let failed = false;
  using client = setup((call) => {
    if (call.path === "/issues/views") return { views: [] };
    if (call.path === `/companies/${company.id}/timeline`)
      return { company, people: [], activities: [] };
    if (call.path === "/tasks" && call.method === "POST") {
      if (failed) return { issue };
      failed = true;
      throw new TypeError("Connection lost");
    }
    return null;
  });
  client.signIn("ester@example.test");
  await using screen = await render(
    <SidebarProvider>
      <CrmCompanyPage />
    </SidebarProvider>,
    { router: `/crm/companies/${company.id}` },
  );
  await activate(screen.getByRole("button", { name: "New issue" }));
  await userEvent.fill(page.getByRole("textbox", { name: "Title" }), issue.title);
  expect(client.writes).toEqual([]);
  const submit = page.getByRole("button", { name: "Create issue" });
  await userEvent.click(submit);
  await expect.element(page.getByRole("alert")).toBeVisible();
  expect(client.writes).toHaveLength(1);
  await activate(submit);
  await vi.waitFor(() =>
    expect(screen.router!.state.location.pathname).toBe(`/crm/issues/${issue.id}`),
  );
  expect(client.writes).toEqual([
    expect.objectContaining({
      path: "/tasks",
      method: "POST",
      body: { id: expect.any(String), companyId: company.id, title: issue.title, priority: 3 },
    }),
    client.writes[0],
  ]);
});

it("opens a ticket by identifier, keeps discussion separate from drafts, and closes and reopens against the latest versions", async () => {
  const threadId = "05333d2f-4723-4461-a082-04b4d4992510";
  const comment = { id: "new", user: { name: "Lee" }, body: "Checked the deed", createdAt: null };
  const description = "Investigate [this feedback](https://app.titlecat.com/feedback-reviews/42).";
  let lookups = 0;
  let posted = false;
  let version = issue.version;
  let reads = 0;
  using client = setup((call) => {
    if (call.path === "/issues/views") return { views: [] };
    if (call.path === `/issues/${issue.identifier}`) {
      reads++;
      return { issue, companyIds: [company.id] };
    }
    if (call.path === `/tasks/${issue.id}`)
      return {
        issue: { ...issue, version, description, staffWide: true },
        drafts: [],
        people: [],
        threadId,
      };
    if (call.path === "/panther-records/feedback/42") {
      lookups++;
      return { record: { kind: "feedback", id: "42", title: "Incorrect property" } };
    }
    if (call.path === `/teams/${issue.teamId}/options`)
      return { states: [state, done], assignees: [] };
    if (call.path === `/issues/${issue.id}/detail`) return { activity: [] };
    if (call.path === `/issues/${issue.id}/comments`) {
      if (call.method === "POST") {
        posted = true;
        return { comment, previousIssueVersion: 3, issueVersion: 4 };
      }
      const older = call.query?.after === "next";
      return {
        nodes: posted ? [comment] : [],
        pageInfo: { endCursor: older ? null : "next", hasNextPage: !older },
      };
    }
    if (call.path === `/issues/${issue.id}/transition`)
      return { issue: { ...issue, version: 5, state: done } };
    if (call.path === `/issues/${issue.id}` && call.method === "PATCH") {
      version = 6;
      return { issue: { ...issue, version } };
    }
    return null;
  });
  client.signIn("niko@example.test");
  await using screen = await render(
    <SidebarProvider>
      <CrmIssuePage />
    </SidebarProvider>,
    { router: `/crm/issues/${issue.identifier}` },
  );
  await expect
    .element(screen.getByRole("link", { name: "Original conversation" }))
    .toHaveAttribute("href", `/crm/threads/${threadId}`);
  await activate(screen.getByRole("button", { name: /issue.*thread|draft.*issue/i }));
  await vi.waitFor(() => expect(draft).toHaveBeenCalledOnce());
  expect(draft.mock.calls[0]?.[0]).toMatchObject({
    objects: [{ staffWide: true }],
    links: [{ staffWide: true }],
  });
  expect(client.writes).toEqual([]);
  const composer = screen.getByRole("textbox", { name: "Add a comment" });
  await userEvent.fill(composer, comment.body);
  const initialReads = reads;
  await userEvent.keyboard("{ControlOrMeta>}r{/ControlOrMeta}");
  await vi.waitFor(() => expect(reads).toBe(initialReads + 1));
  await expect.element(composer).toHaveValue(comment.body);
  expect(client.writes).toEqual([]);
  expect(lookups).toBe(0);
  await activate(screen.getByRole("button", { name: "Inspect Feedback review #42" }));
  await expect.element(screen.getByRole("heading", { name: "Incorrect property" })).toBeVisible();
  const back = screen.getByRole("button", { name: "Back to issue" });
  await expect.element(back).toHaveFocus();
  await userEvent.keyboard("{ControlOrMeta>}r{/ControlOrMeta}");
  await vi.waitFor(() => expect(lookups).toBe(2));
  expect(reads).toBe(initialReads + 1);
  await activate(back);
  await expect.element(composer).toHaveValue(comment.body);
  await activate(screen.getByRole("button", { name: "Older comments" }));
  await expect.element(screen.getByRole("button", { name: "Newer comments" })).toBeEnabled();
  await expect.element(composer).toHaveValue(comment.body);
  await activate(screen.getByRole("button", { name: "Post comment" }));
  await expect.element(screen.getByText(comment.body)).toBeVisible();
  await activate(screen.getByRole("button", { name: "Mark done" }));
  const reopen = screen.getByRole("button", { name: "Reopen" });
  await expect.element(reopen).toBeEnabled();
  await activate(reopen);
  await expect.element(screen.getByRole("button", { name: "Mark done" })).toBeEnabled();
  await activate(screen.getByRole("button", { name: /issue.*thread|draft.*issue/i }));
  await vi.waitFor(() => expect(draft).toHaveBeenCalledTimes(2));
  expect(draft.mock.calls[1]?.[0]).toMatchObject({
    objects: [{ staffWide: false }],
    links: [{ staffWide: false }],
  });
  expect(client.writes).toEqual([
    expect.objectContaining({
      method: "POST",
      path: `/issues/${issue.id}/comments`,
      body: { id: expect.any(String), body: comment.body },
    }),
    expect.objectContaining({
      method: "POST",
      path: `/issues/${issue.id}/transition`,
      body: { version: 4, stateId: done.id, outcome: "complete" },
    }),
    expect.objectContaining({
      method: "PATCH",
      path: `/issues/${issue.id}`,
      body: { version: 5, stateId: state.id },
    }),
  ]);
});

it("attaches just the requested CRM meeting material, checks access again and labels uncertain imports", async () => {
  const transcript = "Casey: next steps.\n".repeat(7_500) + "Lee: I will call on Friday.";
  let visible = true;
  using client = setup(({ path }) => {
    const id = path.split("/").at(-1);
    if (!path.startsWith("/activities/")) return null;
    return {
      activity: {
        id,
        kind: "meeting",
        visibility: visible ? "staff" : "metadata",
        subject: "Survey review",
        occurredAt: "2026-03-01T10:00:00Z",
        source: "granola",
        threadId: null,
        data: {
          transcript,
          transcript_state: id === "old" ? "unverified" : "complete",
          ...(id === "old" ? {} : { summary: "Follow up", notes: "Ask for the survey." }),
        },
      },
    };
  });
  client.signIn("lee@example.test");
  await using screen = await render(
    <SidebarProvider>
      <ActivityDisclosure activityId="latest" allowIssue={false}>
        Current meeting
      </ActivityDisclosure>
      <ActivityDisclosure activityId="old" allowIssue={false}>
        Imported meeting
      </ActivityDisclosure>
    </SidebarProvider>,
    { router: "/crm" },
  );
  await userEvent.click(screen.getByText("Current meeting"));
  const full = screen.getByRole("button", { name: "Add full transcript to thread" });
  await activate(full);
  await vi.waitFor(() => expect(draft).toHaveBeenCalledOnce());
  expect(draft.mock.calls[0]?.[0].objects).toEqual([
    expect.objectContaining({ kind: "crm-activity", complete: true, body: transcript }),
  ]);
  await activate(screen.getByRole("button", { name: "Add meeting notes to thread" }));
  await vi.waitFor(() => expect(draft).toHaveBeenCalledTimes(2));
  expect(draft.mock.calls[1]?.[0].objects[0]?.body).toBe(
    "Follow up\n\nNotes\n\nAsk for the survey.",
  );
  await userEvent.click(screen.getByText("Imported meeting"));
  await expect.element(screen.getByText("This CRM transcript may be incomplete.")).toBeVisible();
  await activate(screen.getByRole("button", { name: "Add available transcript to thread" }));
  await vi.waitFor(() => expect(draft).toHaveBeenCalledTimes(3));
  expect(draft.mock.calls[2]?.[0].objects[0]?.fields?.[0]?.value).toContain("incomplete");
  visible = false;
  await activate(full);
  await expect.element(full).toBeEnabled();
  expect(draft).toHaveBeenCalledTimes(3);
  expect(client.writes).toEqual([]);
});

it("reveals Kit recipients and evidence before accepting a draft without sending mail", async () => {
  const proposal = {
    id: "p1",
    companyId: company.id,
    title: "Confirm the address",
    kind: "draft",
    draft: { to: ["lee@example.test"], cc: [], subject: "Address confirmation" },
    evidence: ["e1"],
    body: "Please confirm the street number.",
    dueOn: null,
    status: "pending",
    createdAt: "2026-03-01T10:00:00Z",
  };
  const sourceUrl = "https://notes.granola.ai/d/c4f82e25-481b-431f-af8f-d6ada1038af4";
  let accepted = false;
  let reads = 0;
  using client = setup((call) => {
    if (call.path === "/issues/views") return { views: [] };
    if (call.path === `/companies/${company.id}/timeline`)
      return { company, people: [], activities: [] };
    if (call.path === "/kit-proposals") return { proposals: accepted ? [] : [proposal] };
    if (call.path === "/activities/e1") {
      reads += 1;
      return {
        activity: {
          id: "e1",
          kind: "meeting",
          visibility: "staff",
          subject: "Address",
          occurredAt: proposal.createdAt,
          source: "granola",
          sourceUrl,
          threadId: null,
          data: { text: "The plot changed." },
        },
      };
    }
    if (call.path === "/kit-proposals/p1/decision") {
      accepted = true;
      return { proposal: { ...proposal, status: "accepted", draftId: "d1", issueId: issue.id } };
    }
    return null;
  });
  client.signIn("kim@example.test");
  await using screen = await render(
    <SidebarProvider>
      <CrmCompanyPage />
    </SidebarProvider>,
    { router: `/crm/companies/${company.id}` },
  );
  await userEvent.click(screen.getByText(proposal.title));
  await expect.element(screen.getByText("To lee@example.test")).toBeVisible();
  expect(reads).toBe(0);
  await userEvent.click(screen.getByText("Source 1"));
  await expect.element(screen.getByText("The plot changed.")).toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: "Open in Granola" }))
    .toHaveAttribute("href", sourceUrl);
  expect(client.writes).toEqual([]);
  await activate(screen.getByRole("button", { name: "Create draft" }));
  await expect.element(screen.getByText(proposal.title)).not.toBeInTheDocument();
  expect(client.writes).toEqual([
    expect.objectContaining({
      method: "POST",
      path: "/kit-proposals/p1/decision",
      body: { decision: "accepted" },
    }),
  ]);
});

const sender = { email: "rory@example.test", name: "Rory" };
const review = {
  id: "14cedb32-f473-462c-b963-2c7563bd23ca",
  issueId: issue.id,
  companyId: company.id,
  status: "draft",
  version: 3,
  placeholderFormat: 1,
  sender,
  senderOptions: [sender],
  to: "lee@example.test",
  cc: "",
  bcc: "audit@example.test",
  subject: "Address confirmation",
  bodyText: "Please check the address.",
  bodyHtml: null,
  attachments: [],
  canEdit: true,
  canApproveRecipients: true,
  sendAttempt: null,
  updatedAt: null,
};

it("keeps local edits through a conflict, uses the new recipients and checks approval before sending", async () => {
  let conflict = false;
  const newer = {
    ...review,
    version: 4,
    to: "casey@example.test",
    bcc: "",
    canApproveRecipients: false,
  };
  const path = `/drafts/${review.id}`;
  using client = setup((call) => {
    if (call.path === "/issues/views") return { views: [] };
    if (call.path !== path) return null;
    if (call.method === "GET") return { draft: conflict ? newer : review, issue, company };
    if (!conflict) {
      conflict = true;
      return Response.json({ error: "Someone else saved this draft." }, { status: 409 });
    }
    return { draft: { ...newer, version: 5, bodyText: call.body?.bodyText } };
  });
  client.signIn(sender.email);
  await using screen = await render(
    <SidebarProvider>
      <CrmDraftPage />
    </SidebarProvider>,
    { router: `/crm${path}` },
  );
  const reply = "The property address changed.";
  await activate(screen.getByRole("button", { name: "Edit text" }));
  const body = screen.getByRole("textbox", { name: "Body" });
  await userEvent.fill(body, reply);
  const save = screen.getByRole("button", { name: "Save", exact: true });
  await activate(save);
  await expect.element(screen.getByRole("region", { name: "Draft conflict" })).toBeVisible();
  await expect.element(body).toHaveValue(reply);
  await activate(screen.getByRole("button", { name: "Keep my edits" }));
  await expect.element(screen.getByText(newer.to)).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Send…" })).toBeDisabled();
  expect(client.writes).toHaveLength(1);
  await activate(save);
  await expect.element(screen.getByText(reply)).toBeVisible();
  expect(client.writes).toEqual(
    [3, 4].map((version) =>
      expect.objectContaining({
        method: "PUT",
        path,
        body: { version, subject: review.subject, bodyText: reply },
      }),
    ),
  );
});

it("shows Bcc before sending and reuses a single request ID after checking an uncertain delivery", async () => {
  const path = `/drafts/${review.id}`;
  let checks = 0;
  let disconnected = false;
  using client = setup((call) => {
    if (call.path === "/issues/views") return { views: [] };
    if (call.path === path && call.method === "GET") {
      checks += 1;
      return { draft: review, issue, company };
    }
    if (call.path === "/api/drafts/send") {
      if (disconnected) return { state: "pending", message: "Waiting for confirmation." };
      disconnected = true;
      throw new TypeError("Lost connection");
    }
    return null;
  });
  client.signIn(sender.email);
  await using screen = await render(
    <SidebarProvider>
      <CrmDraftPage />
    </SidebarProvider>,
    { router: `/crm${path}` },
  );
  const open = screen.getByRole("button", { name: "Send…" });
  const confirm = page.getByRole("button", { name: "Send email" });
  await activate(open);
  const dialog = page.getByRole("alertdialog");
  await expect.element(dialog).toBeVisible();
  expect(dialog.element().textContent).toContain(`Bcc ${review.bcc}`);
  expect(client.writes).toEqual([]);
  await userEvent.click(confirm);
  const check = screen.getByRole("button", { name: "Check delivery" });
  await expect.element(check).toBeVisible();
  const before = checks;
  await activate(check);
  await expect.element(open).toBeEnabled();
  expect(checks).toBeGreaterThan(before);
  expect(client.writes).toHaveLength(1);
  await activate(open);
  await activate(confirm);
  await expect.element(check).toBeVisible();
  expect(client.writes).toEqual([
    expect.objectContaining({
      path: "/api/drafts/send",
      body: expect.objectContaining({
        request_id: expect.any(String),
        revision: 3,
        draft_id: review.id,
        from_email: sender.email,
        person_email: sender.email,
      }),
    }),
    client.writes[0],
  ]);
});

it("requires a review of new mail and keeps the selected mailbox separate from the intended sender", async () => {
  const author = { email: "ann@example.test", name: "Ann" };
  const path = `/drafts/${review.id}`;
  const message = {
    id: "592bf788-6c8c-4368-8ba5-df686895e545",
    kind: "email",
    threadId: "123",
    occurredAt: "2026-03-08T10:00:00Z",
    source: "gmail",
    subject: "Please wait",
    visibility: "staff",
    data: { text: "The recording number is wrong." },
  };
  let version = review.version;
  using client = setup((call) => {
    if (call.path === "/issues/views") return { views: [] };
    if (call.path === path && call.method === "GET")
      return {
        draft: {
          ...review,
          version,
          sender: author,
          senderOptions: [author, sender],
          threadId: message.threadId,
        },
        issue,
        company,
      };
    if (call.path === `/activities/${message.id}`) return { activity: message };
    if (call.path === "/api/drafts/send") {
      if (!call.body?.approved)
        return { state: "not_started", message: "New mail.", newMessages: [{ id: message.id }] };
      version += 2;
      return { state: "rejected", message: "Refused." };
    }
    if (call.path === path && call.method === "PUT")
      return { draft: { ...review, version: version + 1, subject: call.body?.subject } };
    return null;
  });
  client.signIn(sender.email);
  await using screen = await render(
    <SidebarProvider>
      <CrmDraftPage />
    </SidebarProvider>,
    { router: `/crm${path}` },
  );
  const open = screen.getByRole("button", { name: "Send…" });
  const confirm = page.getByRole("button", { name: "Send email" });
  const chooseSender = screen.getByRole("combobox", { name: "Send from" });
  await expect.element(open).toBeDisabled();
  await userEvent.click(chooseSender);
  await expect
    .element(page.getByRole("option", { name: /Ann/ }))
    .toHaveAttribute("aria-disabled", "true");
  await userEvent.click(page.getByRole("option", { name: /Rory/ }));
  await activate(open);
  await activate(confirm);
  await expect.element(screen.getByText(message.data.text)).toBeVisible();
  expect(client.writes).toHaveLength(1);
  expect(client.writes[0]?.body).toMatchObject({
    from_email: sender.email,
    person_email: author.email,
  });
  expect(client.writes[0]?.body).not.toHaveProperty("approved");
  await expect.element(open).toBeDisabled();
  await activate(screen.getByRole("button", { name: "I’ve reviewed the new mail" }));
  expect(client.writes).toHaveLength(1);
  await activate(open);
  await activate(confirm);
  await expect.element(open).toBeDisabled();
  await expect.element(screen.getByText("Choose an available sending account.")).toBeVisible();
  expect(client.writes[1]?.body).toMatchObject({
    approved: true,
    acknowledgeActivityId: message.id,
  });
  await userEvent.fill(screen.getByRole("textbox", { name: "Subject" }), "Revised address");
  await activate(screen.getByRole("button", { name: "Save", exact: true }));
  await vi.waitFor(() => expect(client.writes[2]?.body).toMatchObject({ version: 5 }));
});

it("checks an in-flight attempt after reopening and never submits a new send", async () => {
  const attempt = {
    id: "dcb1cd29-8232-45ab-a0df-b5639ceeff18",
    from: sender.email,
    approvedBy: sender.email,
    draftRevision: 3,
    message: "Delivery pending.",
    state: "unknown",
  };
  const path = `/drafts/${review.id}`;
  let settled = false;
  using client = setup((call) => {
    if (call.path === "/issues/views") return { views: [] };
    if (call.path === path && call.method === "GET")
      return {
        draft: {
          ...review,
          version: settled ? 5 : 4,
          canEdit: false,
          status: settled ? "sent" : "sending",
          sendAttempt: settled
            ? { ...attempt, state: "recorded", message: "Mail accepted." }
            : attempt,
        },
        issue,
        company,
      };
    if (call.path === "/api/drafts/reconcile") {
      settled = true;
      return { state: "sent", message: "Mail accepted." };
    }
    return null;
  });
  client.signIn(sender.email);
  await using screen = await render(
    <SidebarProvider>
      <CrmDraftPage />
    </SidebarProvider>,
    { router: `/crm${path}` },
  );
  await activate(screen.getByRole("button", { name: "Check delivery" }));
  await expect.element(screen.getByText("Mail accepted.")).toBeVisible();
  expect(client.writes).toEqual([
    expect.objectContaining({
      path: "/api/drafts/reconcile",
      body: expect.objectContaining({
        request_id: attempt.id,
        revision: 3,
        from_email: attempt.from,
        person_email: sender.email,
      }),
    }),
  ]);
});

it("accepts a signed link only for the selected draft attachment on TitleCat", async () => {
  const fileId = "case123/Tax bill.pdf";
  const hash = "e35303b9c1b99ace876ec39d140dc5236beb2432f464f5518519c1f908e258a4";
  const path = `/api/internal/crm/plugin/download/${review.id}/${hash}?signature=local`;
  const signedUrl = `https://app.titlecat.com${path}`;
  let url = signedUrl;
  using client = setup((call) =>
    call.path === `/drafts/${review.id}/attachments/${hash}` ? { file_id: fileId, url } : null,
  );
  client.signIn("pat@example.test");
  const download = () => draftAttachmentUrl(review.id, fileId, new AbortController().signal);
  await expect(download()).resolves.toBe(signedUrl);
  url = `https://example.test${path}`;
  await expect(download()).rejects.toThrow("The download link is invalid.");
  url = signedUrl.replace(review.id, issue.id);
  await expect(download()).rejects.toThrow("The download link is invalid.");
  expect(client.writes).toEqual([]);
});

it("opens the right mailbox and attaches all staff messages across overlapping CRM pages or none", async () => {
  const threadId = "15bd7244-a158-4e2a-8ea9-2880bdf92a2a";
  const path = `/threads/${threadId}`;
  const messages = ["private", "support", "metadata", "staff", "staff"].map(
    (visibility, index) => ({
      threadId,
      id: String(index),
      source: "gmail",
      visibility,
      occurredAt: "2026-03-08T10:00:00Z",
      kind: "email",
      subject: `${visibility} subject`,
      rootMessageId: "private-message-id@example.test",
      data: { text: `${visibility} content ${index}` },
    }),
  );
  const firstText = "Original question " + "x".repeat(75_000) + " final detail";
  let truncated = true;
  let originalThread = threadId;
  using client = setup((call) => {
    if (call.path === "/issues/views") return { views: [] };
    if (call.path === path) {
      const current = Number(call.query?.page ?? 1);
      return {
        subject: "private subject",
        messages:
          current === 1
            ? messages
            : current === 2
              ? [
                  messages[4],
                  { ...messages[1], id: "another-support-message" },
                  { ...messages[3], id: "5", source: "crm", data: { text: "Earlier CRM reply" } },
                ]
              : [
                  { ...messages[0], id: "another-private-message" },
                  {
                    ...messages[3],
                    threadId: originalThread,
                    id: "6",
                    data: {
                      text: firstText,
                      truncated,
                      attachments: [{ id: "x", name: "order.pdf" }],
                    },
                  },
                ],
        companyIds: [],
        personIds: [],
        pagination: { page: current, hasMore: current < 3 },
      };
    }
    return null;
  });
  client.signIn("lee@example.test");
  await using screen = await render(
    <SidebarProvider>
      <CrmThreadPage />
    </SidebarProvider>,
    { router: `/crm${path}` },
  );
  for (const [mailbox, label] of [
    ["support", "Open in Support"],
    ["crm", "Open in CRM mail"],
  ] as const) {
    const link = screen.getByRole("link", { name: label });
    await expect.element(link).toBeVisible();
    const search = new URL(link.element().getAttribute("href")!, location.href).searchParams;
    expect(search.get("thread")).toBe(threadId);
    expect(search.get("mailbox")).toBe(mailbox);
  }
  await expect.element(screen.getByText("private content 0")).toBeVisible();
  expect(screen.container.textContent).not.toContain("metadata content");
  await activate(screen.getByRole("button", { name: "Next", exact: true }));
  await expect.element(screen.getByText("Earlier CRM reply")).toBeVisible();
  const add = screen.getByRole("button", { name: "Add whole conversation to thread" });
  await activate(add);
  await expect.element(screen.getByText(/Nothing was added/)).toBeVisible();
  expect(draft).not.toHaveBeenCalled();
  truncated = false;
  originalThread = "different-thread";
  await activate(add);
  await expect.element(screen.getByText(/Couldn’t verify/)).toBeVisible();
  expect(draft).not.toHaveBeenCalled();
  originalThread = threadId;
  await activate(add);
  await vi.waitFor(() => expect(draft).toHaveBeenCalledOnce());
  expect(draft.mock.calls[0]?.[0]).toMatchObject({
    objects: [
      {
        id: `shared-mail:${threadId}`,
        complete: true,
        kind: "shared-mail",
        url: `/crm/threads/${threadId}`,
        body: "staff content 3",
        thread: [
          { body: expect.stringContaining(firstText) },
          { body: expect.stringContaining("Earlier CRM reply") },
          { body: expect.stringContaining("staff content 4") },
        ],
      },
    ],
  });
  expect(draft.mock.calls[0]?.[0].objects[0]?.thread?.[0]?.body).toContain("order.pdf");
  expect(JSON.stringify(draft.mock.calls[0])).not.toMatch(/private|metadata|support content/);
  expect(client.writes).toEqual([]);
});

it("checks visibility after reading comments so a stale public issue cannot expose a restricted discussion", async () => {
  let adding = false;
  let restricted = false;
  let rechecked = false;
  using client = setup((call) => {
    if (call.path === "/issues/views") return { views: [] };
    if (call.path === `/issues/${issue.id}`) return { issue, companyIds: [] };
    if (call.path === `/tasks/${issue.id}`) {
      if (restricted) rechecked = true;
      return { issue: { ...issue, staffWide: !restricted }, drafts: [], people: [] };
    }
    if (call.path === `/teams/${issue.teamId}/options`) return { states: [state], assignees: [] };
    if (call.path === `/issues/${issue.id}/detail`) return { activity: [] };
    if (call.path === `/issues/${issue.id}/comments`) {
      if (adding) restricted = true;
      return {
        nodes: restricted
          ? [
              {
                id: "restricted",
                body: "Restricted discussion",
                user: { name: "Lee" },
                createdAt: null,
              },
            ]
          : [],
        pageInfo: { endCursor: null, hasNextPage: false },
      };
    }
    return null;
  });
  client.signIn("devon@example.test");
  await using screen = await render(
    <SidebarProvider>
      <CrmIssuePage />
    </SidebarProvider>,
    { router: `/crm/issues/${issue.id}` },
  );
  const attach = screen.getByRole("button", { name: /issue.*thread|draft.*issue/i });
  await expect.element(attach).toBeEnabled();
  adding = true;
  await activate(attach);
  await vi.waitFor(() => expect(rechecked).toBe(true));
  await expect.element(attach).toBeEnabled();
  expect(draft).not.toHaveBeenCalled();
  expect(client.writes).toEqual([]);
});

it("opens linked investigations without a name search and keeps handovers separate from personal threads", async () => {
  const company = { id: "17f665d0-c04d-4c54-aabd-697cb4ef1359", name: "Example Services" };
  const sharedSessionId = `panther:${"f".repeat(32)}`;
  const linked: ItemSession = {
    owner: "ana@example.test",
    ownerName: "Ana Lee",
    mine: false,
    private: false,
    status: "idle",
    updatedAt: "2026-03-26T14:00:00Z",
    title: "Original teammate title",
    environmentId: null,
    threadId: null,
    items: [{ id: `crm-company:${company.id}`, kind: "crm-company", title: company.name }],
  };
  const mine = { ...linked, mine: true, owner: "lead@example.test", ownerName: "Pat Leader" };
  const sessions: ItemSession[] = [
    {
      ...linked,
      ownerName: "Lee Carter",
      owner: "lee@example.test",
      updatedAt: "2026-01-21T09:00:00Z",
    },
    { ...linked, ownerName: "Sam Adams", owner: "sam@example.test" },
    { ...mine, title: "Check payment history", environmentId: "env", threadId: "abc" },
    {
      ...mine,
      title: null,
      sharedSessionId,
      checkpointTitle: "Reconcile order",
      transferred: true,
    },
    { ...linked, private: true, checkpointTitle: "Confidential" },
    {
      ...linked,
      updatedAt: "2026-03-28T15:00:00Z",
      sharedSessionId: `panther:${"a".repeat(32)}`,
      checkpointTitle: "Follow up with escrow",
    },
  ];
  using client = setup((call) => {
    if (call.path === "/issues/views") return { views: [] };
    if (call.path === `/companies/${company.id}/timeline`) {
      return { company, people: [], activities: [] };
    }
  }, sessions);
  client.signIn(mine.owner);
  await using screen = await render(
    <SidebarProvider>
      <CrmCompanyPage />
    </SidebarProvider>,
    { router: `/crm/companies/${company.id}` },
  );
  const region = screen.getByRole("region", { name: "Linked investigations" });
  await expect.element(region.getByRole("link", { name: "See all" })).toBeVisible();
  expect(region.getByRole("listitem").all()).toHaveLength(4);
  expect(region.getByRole("listitem").first().element().textContent).toContain(
    "Follow up with escrow",
  );
  expect(region.element().textContent).not.toMatch(
    /Lee Carter|Confidential|Original teammate title/,
  );
  await userEvent.click(screen.getByRole("button", { name: "Show all 5 linked investigations" }));
  const overflow = page.getByRole("dialog", { name: "Linked investigations" });
  await expect.element(overflow.getByText("Lee Carter")).toBeVisible();
  expect(overflow.getByRole("button", { name: "Unlink" }).all()).toHaveLength(1);
  await userEvent.keyboard("{Escape}");
  await expect.element(overflow).not.toBeInTheDocument();

  await activate(region.getByRole("link", { name: "See all" }));
  await expect.element(region.getByText("Lee Carter")).toBeVisible();
  expect(screen.router!.state.location.search.tab).toBe("investigations");
  expect(region.getByRole("button", { name: "Open thread" }).all()).toHaveLength(1);
  expect(region.getByRole("link", { name: "View checkpoint" }).all()).toHaveLength(2);
  const handedOver = region.getByRole("listitem").filter({ hasText: "Handover accepted" });
  expect(handedOver.getByRole("button", { name: "Open thread" }).query()).toBeNull();
  const link = handedOver.getByRole("link", { name: "View checkpoint" });
  const checkpoint = new URL(link.element().getAttribute("href")!, location.href);
  expect(checkpoint.pathname).toBe("/sessions");
  expect(checkpoint.searchParams.get("session")).toBe(sharedSessionId);
  const search = region.getByRole("link", { name: /Search team sessions/ });
  expect(new URL(search.element().getAttribute("href")!, location.href).searchParams.get("q")).toBe(
    company.name,
  );
  sessions.splice(
    sessions.findIndex((session) => session.sharedSessionId === sharedSessionId),
    1,
  );
  await act(() =>
    routePresenceEvent({ kind: "change", notice: { source: "presence", items: [] } }),
  );
  await expect.element(region.getByText("Reconcile order")).not.toBeInTheDocument();
  expect(region.getByRole("link", { name: "View checkpoint" }).all()).toHaveLength(1);
  expect(
    screen.getByRole("button", { name: /Show all .*linked investigations/ }).query(),
  ).toBeNull();
  expect(client.writes).toEqual([]);
});
