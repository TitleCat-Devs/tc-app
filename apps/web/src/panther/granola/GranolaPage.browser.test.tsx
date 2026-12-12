import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  EnvironmentId,
  ThreadId,
  type GranolaNote,
  type GranolaRequest,
  type GranolaResponse,
} from "@t3tools/contracts";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { fakeTimers, render, stubGlobal } from "../../../test/render";
import { ConfirmDialogHost } from "../../components/ConfirmDialogHost";
import { createMemoryStorage } from "../../lib/storage";
import { CalendarPage } from "../calendar/CalendarPage";
import { CALENDAR_KEY } from "../home/homeData";
import { HomeToday } from "../home/HomeToday";
import { workObjectRecord } from "../objects/workObject";
import { renderPantherContextReference } from "../objects/WorkObjectChip";
import { PantherPanelHostContext, type PantherPanelHost } from "../panel/pantherRouter";
import { readCache } from "../persistedCache";
import { refreshSharedTitlecatQuery } from "../useTitlecatQuery";
import { GranolaAccountRow } from "./GranolaAccountRow";
import { GranolaPage } from "./GranolaPage";

const thread = scopeThreadRef(EnvironmentId.make("local"), ThreadId.make("thread"));
const started = "2026-03-05T12:06:00Z";
const desktop = {
  getClientSettings: async () => ({}),
  getLocalEnvironmentBootstraps: () => [],
  getLocalEnvironmentEnabled: () => false,
};
const meeting: GranolaNote = {
  id: "not_1234567890ABCD",
  title: "Northwind renewal",
  createdAt: started,
  meetingAt: started,
  owner: "Meeting owner",
  url: "https://notes.granola.ai/d/meeting",
  summary: "## Plan\n\nIncludes an unrelated topic.",
  attendees: [],
  passages: [],
  hasPersonalNotes: true,
};

function Library({ attach }: { readonly attach: PantherPanelHost["attachToThread"] }) {
  const [href, navigateHref] = useState("/granola?participant=northwind.test");
  return (
    <PantherPanelHostContext
      value={{
        surfaceId: "test",
        section: "granola",
        active: true,
        threadRef: thread,
        composerDraftTarget: thread,
        href,
        navigateHref,
        setTitle: () => {},
        attachToThread: attach,
      }}
    >
      <GranolaPage />
    </PantherPanelHostContext>
  );
}

it("finds renamed meeting notes from the agenda without sending the invitation or saving it in navigation", async () => {
  const local = createMemoryStorage();
  local.setItem(
    "panther:titlecat-auth",
    JSON.stringify({ clientId: "agenda", accessToken: "test" }),
  );
  using _storage = stubGlobal("localStorage", local);
  const start = new Date(2026, 2, 5, 14, 30);
  const now = new Date(2026, 2, 5, 16);
  using _clock = fakeTimers({ now });
  const invite = {
    id: "private-calendar-id",
    summary: "Private strategy call",
    start: { dateTime: start.toISOString() },
    end: { dateTime: new Date(2026, 2, 5, 15).toISOString() },
    attendees: [{ email: "private@example.test" }],
  };
  const overnight = {
    id: "overnight",
    summary: "Overnight review",
    start: { dateTime: new Date(2026, 2, 4, 23, 45).toISOString() },
    end: { dateTime: new Date(2026, 2, 5, 0, 30).toISOString() },
  };
  refreshSharedTitlecatQuery(CALENDAR_KEY, async () => ({
    connected: true,
    data: [
      invite,
      overnight,
      {
        id: "next",
        summary: "Tomorrow’s review",
        start: { dateTime: new Date(2026, 2, 6, 9).toISOString() },
      },
    ],
  }));
  const calls: GranolaRequest["operation"][] = [];
  const granola = async ({ operation }: GranolaRequest): Promise<GranolaResponse> => {
    if (operation.type !== "notes") return { type: "status", connected: true };
    calls.push(operation);
    return {
      type: "notes",
      cursor: null,
      incomplete: false,
      notes: [
        {
          ...meeting,
          id: "not_abcdefghijklm",
          title: "Morning standup",
          meetingAt: new Date(2026, 2, 5, 9).toISOString(),
        },
        { ...meeting, meetingAt: start.toISOString() },
      ],
    };
  };
  using _bridge = stubGlobal("desktopBridge", { ...desktop, granola });
  const navigateHref = vi.fn<(href: string) => void>();
  const host: PantherPanelHost = {
    surfaceId: "test",
    section: "home",
    active: true,
    threadRef: thread,
    composerDraftTarget: thread,
    href: "/home?view=today",
    navigateHref,
    setTitle: vi.fn(),
    attachToThread: vi.fn(),
  };
  const renderPage = (href?: string) => (
    <div className="flex h-dvh flex-col">
      <PantherPanelHostContext value={href ? { ...host, section: "granola", href } : host}>
        {href ? <GranolaPage /> : <HomeToday now={now} query="" />}
      </PantherPanelHostContext>
    </div>
  );
  const calendar = () => (
    <PantherPanelHostContext value={{ ...host, section: "calendar", href: "/calendar" }}>
      <CalendarPage />
    </PantherPanelHostContext>
  );
  await using screen = await render(calendar());
  await expect.element(screen.getByText(invite.summary)).toBeVisible();
  await expect.element(screen.getByText("Tomorrow’s review")).toBeVisible();
  expect(navigateHref).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: `Find notes for ${invite.summary}` }));
  const href = navigateHref.mock.calls.at(-1)![0];
  expect(href).toMatch(/^\/granola\?agenda=[a-f0-9-]{36}$/);
  expect(readCache(`query:${CALENDAR_KEY}`)).toBeUndefined();
  await screen.rerender(renderPage(href));
  const notes = screen.getByRole("list", { name: "Meetings" });
  await expect.element(notes).toBeVisible();
  expect(notes.element().firstElementChild?.textContent).toContain(meeting.title);
  expect(calls).toEqual([
    {
      type: "notes",
      after: new Date(2026, 2, 5).toISOString(),
      before: new Date(2026, 2, 5, 23, 59, 59, 999).toISOString(),
    },
  ]);
  await screen.rerender(renderPage());
  await userEvent.click(
    screen.getByRole("button", { name: `Find notes for ${overnight.summary}` }),
  );
  await screen.rerender(renderPage(navigateHref.mock.calls.at(-1)![0]));
  await expect.element(notes).toBeVisible();
  expect(calls.at(-1)).toEqual({
    type: "notes",
    after: new Date(2026, 2, 4).toISOString(),
    before: new Date(2026, 2, 5, 23, 59, 59, 999).toISOString(),
  });
  await screen.rerender(renderPage(href));
  await expect.element(screen.getByText(invite.summary)).toBeVisible();
  expect(host.attachToThread).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "Show all meetings" }));
  expect(navigateHref).toHaveBeenLastCalledWith("/granola");
  local.removeItem("panther:titlecat-auth");
  window.dispatchEvent(new StorageEvent("storage", { key: "panther:titlecat-auth" }));
  await expect.element(screen.getByRole("button", { name: "Sign in with TitleCat" })).toBeVisible();
  expect(document.body.innerText).not.toContain(invite.summary);
  await screen.rerender(calendar());
  await expect
    .element(screen.getByRole("link", { name: "Open Google Calendar" }))
    .toHaveAttribute("href", "https://calendar.google.com");
});

it("adds only a protected meeting reference and reopens it through Panther", async () => {
  const local = createMemoryStorage();
  local.setItem("panther:titlecat-auth", JSON.stringify({ clientId: "test", accessToken: "test" }));
  using _storage = stubGlobal("localStorage", local);
  const attach = vi.fn<PantherPanelHost["attachToThread"]>();
  const pending = Promise.withResolvers<GranolaResponse>();
  const reads: string[] = [];
  const granola = async ({ operation }: GranolaRequest): Promise<GranolaResponse> => {
    reads.push(operation.type);
    if (operation.type === "status") return { type: "status", connected: true };
    if (operation.type === "notes")
      return { type: "notes", notes: [meeting], cursor: null, incomplete: false };
    if (operation.type === "note") return pending.promise;
    throw new Error("Unrelated content was requested.");
  };
  using _bridge = stubGlobal("desktopBridge", { ...desktop, granola });
  await using screen = await render(
    <div className="flex h-dvh flex-col">
      <Library attach={attach} />
    </div>,
  );
  await userEvent.click(screen.getByRole("button", { name: /Northwind renewal/ }));
  const reference = screen.getByRole("button", { name: "Add meeting reference to thread" });
  await expect.element(reference).not.toBeInTheDocument();
  pending.resolve({
    type: "note",
    note: {
      ...meeting,
      createdAt: "2026-03-06T09:30:00Z",
      url: "https://notes.granola.ai/d/meeting?signed=hidden",
      attendees: [{ name: "Guest", email: "guest@example.test" }],
      passages: [{ text: "Confidential detail", start: started }],
    },
  });
  await expect.element(reference).toBeVisible();
  await userEvent.click(reference);
  expect(reads).toEqual(["status", "notes", "note"]);
  expect(attach).toHaveBeenCalledOnce();
  const draft = attach.mock.calls[0]![0];
  expect(draft.links).toBeUndefined();
  expect(draft.objects).toHaveLength(1);
  const record = workObjectRecord(draft.objects[0]!);
  const href = `/granola?note=${meeting.id}`;
  expect(record.label).toBe("Meeting");
  expect("payload" in record && record.payload).toEqual({
    kind: "granola-note",
    id: `granola:${meeting.id}`,
    url: href,
    title: "Meeting reference",
    source: "Granola",
    at: started,
    fields: [
      { label: "Meeting", value: meeting.title },
      { label: "Date", value: started },
    ],
    body: "",
    archive: "[private]",
  });
  await screen.rerender(renderPantherContextReference(record));
  await userEvent.click(
    screen.getByRole("button", { name: /Meeting reference · Northwind renewal/ }),
  );
  await userEvent.click(page.getByRole("button", { name: "Open", exact: true }));
  expect(screen.router?.state.location.href).toBe(href);
});

it("keeps private notes and unselected speech out of a draft, including after paging", async () => {
  const local = createMemoryStorage();
  local.setItem("panther:titlecat-auth", JSON.stringify({ clientId: "test", accessToken: "test" }));
  using _storage = stubGlobal("localStorage", local);
  const attach = vi.fn<PantherPanelHost["attachToThread"]>();
  const personal = vi.fn(() => "Handwritten aside");
  const granola = async ({ operation }: GranolaRequest): Promise<GranolaResponse> => {
    switch (operation.type) {
      case "status":
        return { type: "status", connected: true };
      case "notes":
        if (operation.participant !== "northwind.test") return { type: "error", code: "invalid" };
        return operation.cursor === "second"
          ? { type: "notes", notes: [meeting], cursor: null, incomplete: false }
          : { type: "notes", notes: [], cursor: "second", incomplete: false };
      case "note":
        return { type: "note", note: meeting };
      case "personal":
        return { type: "personal", text: personal() };
      case "transcript":
        return operation.cursor === "more"
          ? {
              type: "transcript",
              cursor: null,
              items: [
                { text: "Can we go ahead?", speaker: "Alex", start: "2026-03-05T12:05:58Z" },
                { text: "Approved for May. A private aside.", speaker: "Sam", start: started },
              ],
            }
          : {
              type: "transcript",
              cursor: "more",
              items: [
                {
                  text: "Off the record. Back to May.",
                  speaker: "Alex",
                  start: "2026-03-05T12:05:50Z",
                },
              ],
            };
      default:
        return { type: "error", code: "invalid" };
    }
  };
  using _bridge = stubGlobal("desktopBridge", { ...desktop, granola });
  await using screen = await render(
    <div className="flex h-dvh w-full flex-col">
      <Library attach={attach} />
    </div>,
  );
  await userEvent.click(screen.getByRole("button", { name: /Northwind renewal/ }));
  await expect.element(screen.getByText("Includes an unrelated topic.")).toBeVisible();
  expect(personal).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "Private notes" }));
  await expect.element(screen.getByText("Handwritten aside")).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Add meeting reference to thread" }))
    .not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Transcript" }));
  await userEvent.click(screen.getByRole("button", { name: "Load more" }));
  await expect.element(screen.getByRole("checkbox", { name: /by Sam/ })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Select passages" }));
  await userEvent.click(screen.getByRole("checkbox", { name: /by Sam/ }));
  const passage = screen.getByText("Approved for May. A private aside.").element();
  const speech = passage.firstChild!;
  document.getSelection()!.setBaseAndExtent(speech, 0, speech, "Approved for May".length);
  passage.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
  await expect.element(screen.getByText("Selected “Approved for May”")).toBeVisible();
  expect(attach).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "Add excerpt to thread" }));
  expect(attach).toHaveBeenCalledOnce();
  const draft = attach.mock.calls[0]![0];
  expect(draft.links).toBeUndefined();
  expect(draft.objects).toHaveLength(1);
  expect(draft.objects[0]).toMatchObject({
    kind: "granola-note",
    title: "Granola excerpt",
    link: meeting.url,
    body: `Sam [${started}]\nApproved for May`,
    at: started,
  });
  expect(draft.objects[0]?.id).toBeUndefined();
  expect(JSON.stringify(draft)).not.toMatch(
    /Off the record|Handwritten aside|unrelated topic|private aside/,
  );

  await userEvent.click(screen.getByRole("button", { name: "Clear (1)" }));
  const first = screen.getByText("Off the record. Back to May.").element();
  const last = screen.getByText("Approved for May. A private aside.").element();
  document
    .getSelection()!
    .setBaseAndExtent(
      last.firstChild!,
      "Approved".length,
      first.firstChild!,
      "Off the record. ".length,
    );
  first.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
  await userEvent.click(screen.getByRole("button", { name: "Add excerpt to thread" }));
  expect(attach.mock.calls[1]![0].objects[0]?.body).toBe(
    `Alex [2026-03-05T12:05:50Z]\nBack to May.\n\nAlex [2026-03-05T12:05:58Z]\nCan we go ahead?\n\nSam [${started}]\nApproved`,
  );
});

it("adds one complete transcript from Summary, keeps the final page and reuses the visible transcript", async () => {
  const local = createMemoryStorage();
  local.setItem("panther:titlecat-auth", JSON.stringify({ clientId: "test", accessToken: "test" }));
  using _storage = stubGlobal("localStorage", local);
  using writes = vi.spyOn(local, "setItem");
  const attach = vi.fn<PantherPanelHost["attachToThread"]>();
  const pages: Array<string | undefined> = [];
  const transcript = Array.from({ length: 650 }, (_, i) => ({
    text: "Position " + i + " " + "Long discussion. ".repeat(14),
    speaker: i % 2 ? "Riley" : "Note owner",
    start: started,
  }));
  const granola = async ({ operation }: GranolaRequest): Promise<GranolaResponse> => {
    switch (operation.type) {
      case "status":
        return { type: "status", connected: true };
      case "notes":
        return { type: "notes", notes: [meeting], cursor: null, incomplete: false };
      case "note":
        return { type: "note", note: meeting };
      case "transcript":
        pages.push(operation.cursor);
        if (!operation.cursor)
          return { type: "transcript", cursor: "gap", items: transcript.slice(0, 3) };
        if (operation.cursor === "gap")
          return { type: "transcript", cursor: "continuation", items: [] };
        return {
          type: "transcript",
          cursor: null,
          items: [
            ...transcript.slice(3),
            { text: "Last decision: keep Å.", speaker: "Jordan", start: started },
          ],
        };
      default:
        throw new Error("Unrelated content was requested.");
    }
  };
  using _bridge = stubGlobal("desktopBridge", { ...desktop, granola });
  await using screen = await render(
    <div className="flex h-dvh flex-col">
      <Library attach={attach} />
    </div>,
  );
  await userEvent.click(screen.getByRole("button", { name: /Northwind renewal/ }));
  const full = screen.getByRole("button", { name: "Add full transcript to thread" });
  await userEvent.click(full);
  await vi.waitFor(() => expect(attach).toHaveBeenCalledOnce());
  const draft = attach.mock.calls[0]![0];
  expect(draft.objects).toHaveLength(1);
  expect(draft.links).toBeUndefined();
  const item = draft.objects[0]!;
  expect(item).toMatchObject({
    title: "Full transcript",
    complete: true,
    source: "Granola transcript",
  });
  expect(item.body.length).toBeGreaterThan(120_000);
  expect(item.body.startsWith("Meeting owner [")).toBe(true);
  expect(item.body.match(/Position /g)).toHaveLength(transcript.length);
  expect(item.body.endsWith("Last decision: keep Å.")).toBe(true);
  expect(item.body).not.toContain("unrelated topic");
  await userEvent.click(screen.getByRole("button", { name: "Transcript" }));
  await expect.element(screen.getByText(/^Position 0 /)).toBeVisible();
  await expect.element(full).toBeVisible();
  expect(pages).toEqual([undefined, "gap", "continuation"]);
  expect(JSON.stringify(writes.mock.calls)).not.toMatch(/Position|Northwind|Last decision/);
});

it("never attaches a partial transcript after a failed continuation, cancel, or change of meeting", async () => {
  const local = createMemoryStorage();
  local.setItem("panther:titlecat-auth", JSON.stringify({ clientId: "test", accessToken: "test" }));
  using _storage = stubGlobal("localStorage", local);
  const attach = vi.fn<PantherPanelHost["attachToThread"]>();
  const gate = Promise.withResolvers<GranolaResponse>();
  let attempts = 0;
  const granola = async ({ operation }: GranolaRequest): Promise<GranolaResponse> => {
    switch (operation.type) {
      case "status":
        return { type: "status", connected: true };
      case "notes":
        return { type: "notes", notes: [meeting], cursor: null, incomplete: false };
      case "note":
        return { type: "note", note: meeting };
      case "transcript":
        if (!operation.cursor)
          return {
            type: "transcript",
            cursor: "next",
            items: [{ text: "First page", speaker: "Speaker", start: started }],
          };
        return ++attempts === 1 ? { type: "error", code: "unavailable" } : gate.promise;
      default:
        return { type: "error", code: "invalid" };
    }
  };
  using _bridge = stubGlobal("desktopBridge", { ...desktop, granola });
  await using screen = await render(
    <div className="flex h-dvh flex-col">
      <Library attach={attach} />
    </div>,
  );
  await userEvent.click(screen.getByRole("button", { name: /Northwind renewal/ }));
  const full = screen.getByRole("button", { name: "Add full transcript to thread" });
  await userEvent.click(full);
  await expect.element(screen.getByRole("alert")).toBeVisible();
  expect(screen.getByRole("alert").element().textContent).toContain("Nothing was attached");
  expect(attach).not.toHaveBeenCalled();
  await userEvent.click(full);
  await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await userEvent.click(full);
  await userEvent.click(screen.getByRole("button", { name: "All meetings" }));
  await expect.element(full).not.toBeInTheDocument();
  gate.resolve({
    type: "transcript",
    cursor: null,
    items: [{ text: "Late page", speaker: "Meeting owner", start: started }],
  });
  await userEvent.click(screen.getByRole("button", { name: /Northwind renewal/ }));
  await expect.element(full).toBeVisible();
  expect(attach).not.toHaveBeenCalled();
});

it("clears the key field and never stores the personal key or meeting data in the renderer", async () => {
  const local = createMemoryStorage();
  local.setItem("panther:titlecat-auth", JSON.stringify({ clientId: "test", accessToken: "test" }));
  using _storage = stubGlobal("localStorage", local);
  using writes = vi.spyOn(local, "setItem");
  let connected = false;
  const granola = async ({ operation }: GranolaRequest): Promise<GranolaResponse> => {
    if (operation.type === "connect") {
      if (operation.key !== "grn_valid") return { type: "error", code: "key" };
      connected = true;
    }
    if (operation.type === "notes") {
      return { type: "notes", notes: [meeting], cursor: null, incomplete: false };
    }
    return { type: "status", connected };
  };
  using _bridge = stubGlobal("desktopBridge", { ...desktop, granola });
  await using screen = await render(
    <div className="flex h-dvh flex-col">
      <Library attach={vi.fn()} />
    </div>,
  );
  await userEvent.click(screen.getByRole("button", { name: "Connect Granola" }));
  const key = page.getByLabelText("Personal API key");
  const submit = page.getByRole("button", { name: "Connect", exact: true });
  await key.fill("grn_invalid");
  await userEvent.click(submit);
  await expect.element(page.getByRole("alert")).toBeVisible();
  await expect.element(page.getByRole("alert")).not.toHaveTextContent("grn_invalid");
  await expect.element(key).toHaveValue("");
  await key.fill("grn_valid");
  await userEvent.click(submit);
  await expect.element(screen.getByRole("button", { name: /Northwind renewal/ })).toBeVisible();
  expect(JSON.stringify(writes.mock.calls)).not.toMatch(/grn_|Northwind/);
  local.removeItem("panther:titlecat-auth");
  window.dispatchEvent(new StorageEvent("storage", { key: "panther:titlecat-auth" }));
  await expect.element(screen.getByRole("button", { name: "Sign in with TitleCat" })).toBeVisible();
  expect(screen.getByText("Northwind renewal").query()).toBeNull();
});

it("never applies a pending disconnect to a different employee or a replacement key", async () => {
  const local = createMemoryStorage();
  using _storage = stubGlobal("localStorage", local);
  const login = (id: string) => {
    local.setItem(
      "panther:titlecat-auth",
      JSON.stringify({ clientId: "test", sessionId: id, accessToken: id }),
    );
    window.dispatchEvent(new StorageEvent("storage", { key: "panther:titlecat-auth" }));
  };
  login("first");
  const disconnects: string[] = [];
  const granola = async ({ token, operation }: GranolaRequest): Promise<GranolaResponse> => {
    if (operation.type === "disconnect") disconnects.push(token);
    return { type: "status", connected: !disconnects.includes(token) };
  };
  using _bridge = stubGlobal("desktopBridge", { ...desktop, granola });
  await using screen = await render(
    <>
      <GranolaAccountRow />
      <ConfirmDialogHost />
    </>,
  );
  const disconnect = screen.getByRole("button", { name: "Disconnect Granola" });
  const confirm = page.getByRole("button", { name: "Confirm", exact: true });
  await userEvent.click(disconnect);
  await expect.element(confirm).toBeVisible();
  login("second");
  await userEvent.click(confirm);
  await expect.element(disconnect).toBeVisible();
  expect(disconnects).toEqual([]);
  await userEvent.click(disconnect);
  await expect.element(confirm).toBeVisible();
  window.dispatchEvent(new StorageEvent("storage", { key: "panther:granola-change" }));
  await userEvent.click(confirm);
  await expect.element(disconnect).toBeVisible();
  expect(disconnects).toEqual([]);
  await userEvent.click(disconnect);
  await userEvent.click(confirm);
  await expect.element(screen.getByRole("button", { name: "Connect Granola" })).toBeVisible();
  expect(disconnects).toEqual(["second"]);
});
