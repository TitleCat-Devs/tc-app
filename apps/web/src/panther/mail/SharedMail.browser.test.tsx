import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  EnvironmentId,
  ProjectId,
  ThreadId,
  TurnItemId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { type Locator, page, userEvent } from "vite-plus/test/browser";

import "../../index.css";
import "../theme.css";
import { act, fakeTimers, render } from "../../../test/render";
import { DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { ConfirmDialogHost } from "../../components/ConfirmDialogHost";
import { HiddenThreadContext } from "../../components/chat/backgroundThread";
import { SidebarProvider } from "../../components/ui/sidebar";
import { isMacPlatform } from "../../lib/utils";
import { selectThreadRightPanelState, useRightPanelStore } from "../../rightPanelStore";
import { useTurnItemDetail } from "../../state/queries";
import { accountChanged } from "../connections/accountChanges";
import { LinkedItemRow } from "../links/ItemPresence";
import { activityItem } from "../links/itemRef";
import { queryItemSessions } from "../links/itemSessionsApi";
import { workObjectRecord } from "../objects/workObject";
import { preparePantherReceipt } from "../panel/pantherSendReceipts";
import { workQueryKey } from "../home/workApi";
import {
  attachWorkObjectsToComposer,
  clearPantherDraftContexts,
  readPantherDraftContextRecords,
} from "../panel/pantherComposerContextStore";
import { PantherPanelHostContext, type PantherPanelHost } from "../panel/pantherRouter";
import { PantherTabBadge, WorkspaceBadges } from "../panel/workspaceBadges";
import { beforeWorkspaceClose } from "../panel/workspaceClose";
import { usePeople } from "../people/peopleDirectory";
import { requestTitlecat, titlecatSessionId } from "../titlecat/titlecatAdmin";
import { forgetSharedTitlecatQuery, refreshSharedTitlecatQuery } from "../useTitlecatQuery";
import { sharedMailObject } from "./agentPrompt";
import { MailAgentActions } from "./MailAgentActions";
import { SharedMailReader } from "./SharedMailReader";
import { SharedMailList } from "./SharedMailList";
import { GmailDraftMcpApp } from "./GmailDraftMcpApp";
import { GmailDraftComposer } from "./GmailDraftComposer";
import {
  clearPersonalMailbox,
  currentMailbox,
  loadThreadBody,
  syncMailInBackground,
} from "./mailSync";
import {
  patchCachedThread,
  readMailAccount,
  readThreadBody,
  updateMailFolders,
  writeMailAccount,
  writeThreadBody,
  writeThreadList,
} from "./mailStore";
import { summarizeThread } from "./mailModel";
import { ComposerRecipients } from "./ComposerRecipients";
import { base64UrlToBytes, parseMessage } from "./mime";
import { AddMailFile, MailAttachmentViewer } from "./MailAttachmentViewer";
import { type ComposeRequest, draftRequest } from "./personalDraft";
import { MailPage } from "./MailPage";
import { SupportComposer } from "./SupportComposer";
import { SupportContext } from "./SupportContext";

vi.mock(import("../titlecat/titlecatAdmin"), async (original) => ({
  ...(await original()),
  isTitlecatSignedIn: () => true,
  titlecatSessionId: vi.fn(() => null),
  requestTitlecat: vi.fn(),
}));
vi.mock(import("../people/peopleDirectory"), () => ({
  usePeople: vi.fn(),
  usePerson: () => undefined,
}));
vi.mock(import("../../state/queries"), async (load) => {
  const original = await load();
  return { ...original, useTurnItemDetail: vi.fn(original.useTurnItemDetail) };
});
vi.mock(import("../links/itemSessionsApi"), async (load) => ({
  ...(await load()),
  queryItemSessions: vi.fn<typeof queryItemSessions>().mockResolvedValue([]),
}));
const generate = vi.hoisted(() =>
  vi.fn<NonNullable<ReturnType<typeof import("./mailWriter").useMailWriter>>["generate"]>(),
);
vi.mock(import("./mailWriter"), () => ({
  useMailWriter: () => ({ model: "test-writer", generate }),
}));
const openDraft = vi.hoisted(() =>
  vi.fn<ReturnType<typeof import("../sessions/newThread").useOpenPantherDraft>>(),
);
vi.mock(import("../sessions/newThread"), async (load) => ({
  ...(await load()),
  useOpenPantherDraft: () => openDraft,
}));

function setup() {
  vi.mocked(usePeople).mockReset();
  vi.mocked(queryItemSessions).mockReset().mockResolvedValue([]);
  generate.mockReset().mockResolvedValue({ status: "ready", body: response });
  openDraft.mockReset().mockResolvedValue(null);
  for (const id of [null, "login-A"]) {
    vi.mocked(titlecatSessionId).mockReturnValue(id);
    window.dispatchEvent(new StorageEvent("storage", { key: "panther:titlecat-auth" }));
  }
  const request = vi.mocked(requestTitlecat).mockReset();
  const draft = {
    id: "00000000-0000-4000-8000-000000000001",
    revision: "4",
    editable: true,
    to: "customer@example.org",
    cc: "",
    bcc: "",
    subject: "Re: County",
    body: "I can help with that.",
    html: null,
    reply_to: "00000000-0000-4000-8000-000000000002",
    thread_id: "00000000-0000-4000-8000-000000000003",
    files: [],
    attachments: [],
    pending_attempt: null,
  };
  return { request, draft };
}

async function clickButton(button: Locator) {
  await expect.element(button).toBeVisible();
  await expect.element(button).toBeEnabled();
  await act(() => (button.element() as HTMLButtonElement).click());
}

async function refreshMail(target = document.activeElement) {
  const mac = isMacPlatform(navigator.platform);
  const event = new KeyboardEvent("keydown", {
    key: "r",
    metaKey: mac,
    ctrlKey: !mac,
    bubbles: true,
    cancelable: true,
  });
  await act(() => {
    target?.dispatchEvent(event);
  });
  expect(event.defaultPrevented).toBe(true);
}

it("inspects and filters CRM-labelled messages without ever opening or modifying Gmail", async () => {
  await page.viewport(1280, 800);
  const { request, draft } = setup();
  const teammate = "lee@example.org";
  const message = {
    id: draft.reply_to,
    date: 1,
    subject: draft.subject,
    from: draft.to,
    to: teammate,
    cc: "",
    reply_to: "",
    snippet: "One more question.",
    mailboxes: [teammate, "jo@example.org"],
  };
  request
    .mockResolvedValueOnce({ accounts: [teammate], support: null })
    .mockResolvedValueOnce({
      account: { email: "crm", can_compose: false },
      threads: [{ ...message, id: draft.thread_id, count: 2, draft: false }],
      next_page: "",
    })
    .mockResolvedValueOnce({ id: draft.thread_id, next_page: "", messages: [message] })
    .mockResolvedValueOnce({ body: "Full message", attachments: [], truncated: false })
    .mockResolvedValueOnce({
      account: { email: teammate, can_compose: false },
      threads: [],
      next_page: "",
    })
    .mockRejectedValueOnce(new Error("Unsupported folder", { cause: { status: 422, code: null } }))
    .mockResolvedValueOnce({
      account: { email: teammate, can_compose: false },
      threads: [{ ...message, id: draft.thread_id, count: 2, draft: false, direction: "inbound" }],
      next_page: "",
    })
    .mockResolvedValueOnce({
      account: { email: teammate, can_compose: false },
      threads: [
        {
          ...message,
          id: draft.thread_id,
          count: 2,
          draft: false,
          from: teammate,
          to: draft.to,
          direction: "outbound",
          snippet: "Reply from Lee",
        },
      ],
      next_page: "",
    });

  await using screen = await render(
    <SidebarProvider>
      <MailPage />
    </SidebarProvider>,
    { router: "/mail?mailbox=crm&q=county" },
  );
  await userEvent.click(screen.getByRole("button", { name: /One more question/ }));
  await expect.element(screen.getByText("Full message")).toBeVisible();
  await expect.element(screen.getByText("Shared by lee@example.org, jo@example.org")).toBeVisible();
  expect(screen.getByRole("button", { name: "Reply" }).elements()).toHaveLength(0);
  expect(screen.getByRole("button", { name: "Help me write" }).elements()).toHaveLength(0);
  expect(screen.getByRole("button", { name: "Add this email to thread" }).elements()).toHaveLength(
    0,
  );
  await userEvent.click(screen.getByRole("button", { name: "CRM mail for lee@example.org" }));
  await expect.element(screen.getByText("No results")).toBeVisible();
  expect(request).toHaveBeenLastCalledWith(
    "/api/crm",
    expect.objectContaining({
      body: {
        path: "/shared-mail/threads",
        method: "GET",
        query: { mailbox: teammate, folder: "all", search: "county" },
      },
    }),
  );
  expect(request.mock.calls).toHaveLength(5);
  const inbox = screen.getByRole("radio", { name: "Inbox", exact: true });
  await userEvent.click(inbox);
  await expect
    .element(screen.getByText(/Choose All to see incoming and sent messages together/))
    .toBeVisible();
  expect(screen.getByText("No results").query()).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Retry", exact: true }));
  await expect.element(screen.getByRole("button", { name: /One more question/ })).toBeVisible();
  await userEvent.click(screen.getByRole("radio", { name: "Sent", exact: true }));
  await expect
    .element(screen.getByRole("button", { name: /To customer@example.org.*Reply from Lee/ }))
    .toBeVisible();
  expect(request.mock.calls.slice(5).map(([, options]) => options?.body)).toEqual(
    ["inbox", "inbox", "sent"].map((folder) => ({
      path: "/shared-mail/threads",
      method: "GET",
      query: { mailbox: teammate, folder, search: "county" },
    })),
  );
  await userEvent.click(screen.getByRole("radio", { name: "All", exact: true }));
  await expect.element(screen.getByText("No results")).toBeVisible();
  for (const [path, options] of request.mock.calls) {
    expect(path).toBe("/api/crm");
    expect(options?.body).toMatchObject({ method: "GET" });
  }
});

it("reuses authorized first pages and drops shared rows and cursors on revocation or a new login", async () => {
  await page.viewport(1280, 800);
  const { request, draft } = setup();
  const support = "support@example.org";
  const staff = Array.from({ length: 60 }, (_, i) => `staff${i}@example.org`);
  const reads: string[] = [];
  let allowed = true;
  const warmed = Promise.withResolvers<void>();
  const filters = Promise.withResolvers<void>();
  const pending = Promise.withResolvers<void>();
  const oldCursor = Promise.withResolvers<void>();
  const denied = Promise.withResolvers<void>();
  const readPriorities = new Map<string, string | undefined>();
  let user = "First";
  request.mockImplementation(async (path, options) => {
    const body = options?.body as {
      path: string;
      query: { mailbox: string; folder: string; page?: string };
    };
    if (path === "/api/support-mail/drafts")
      return { account: { email: support, can_compose: true }, threads: [], next_page: "" };
    if (body.path === "/shared-mail/accounts")
      return { accounts: staff, support: allowed ? support : null };
    const { mailbox, folder, page } = body.query;
    const subject = `${user} ${mailbox} ${folder}`;
    const entry = `${mailbox} ${folder}${page ? " next" : ""}`;
    reads.push(entry);
    if (!readPriorities.has(entry)) readPriorities.set(entry, options?.priority);
    if (reads.length === 6) warmed.resolve();
    if (mailbox === staff[0] && folder === "sent") filters.resolve();
    if (!allowed && mailbox === support) {
      await denied.promise;
      throw new Error("Access denied", { cause: { status: 403, code: null } });
    }
    if (page) await oldCursor.promise;
    if (user === "Second") await pending.promise;
    return {
      account: { email: mailbox, can_compose: mailbox === support },
      threads: [
        {
          id: page ? draft.id : draft.thread_id,
          count: 1,
          draft: false,
          date: 1,
          subject,
          from: draft.to,
          to: mailbox,
          reply_to: "",
          cc: "",
          snippet: page ? "Older" : "Latest",
        },
      ],
      next_page: page ? "" : "cursor",
    };
  });
  const mailboxView = (hidden: boolean) => (
    <HiddenThreadContext value={hidden}>
      <SidebarProvider>
        <MailPage />
      </SidebarProvider>
    </HiddenThreadContext>
  );
  await using screen = await render(mailboxView(true), { router: "/mail?mailbox=crm" });
  expect(request).not.toHaveBeenCalled();
  await screen.rerender(mailboxView(false));
  const subject = (name: string) => screen.getByText(name, { exact: true });
  await expect.element(subject("First crm all")).toBeVisible();
  await warmed.promise;
  expect(reads).toHaveLength(6);
  expect(reads).toContain(`${support} inbox`);
  expect(reads[0]).toBe("crm all");
  expect(readPriorities.get("crm all")).toBe("interactive");
  expect(readPriorities.get(`${support} inbox`)).toBe("background");
  await userEvent.click(screen.getByRole("button", { name: `CRM mail for ${staff[0]}` }));
  await expect.element(subject(`First ${staff[0]} all`)).toBeVisible();
  await filters.promise;
  for (const name of ["Inbox", "Sent", "All"]) {
    await userEvent.click(screen.getByRole("radio", { name, exact: true }));
    await expect.element(subject(`First ${staff[0]} ${name.toLowerCase()}`)).toBeVisible();
  }
  expect(reads).toHaveLength(8);
  await userEvent.click(screen.getByRole("button", { name: "Support", exact: true }));
  const first = subject(`First ${support} inbox`);
  await expect.element(first).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "All CRM mail" }));
  await expect.element(subject("First crm all")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Support", exact: true }));
  await expect.element(first).toBeVisible();
  expect(reads.filter((entry) => entry === `${support} inbox`)).toHaveLength(1);
  expect(reads.filter((entry) => entry === `${staff[0]} all`)).toHaveLength(1);
  expect(reads.some((entry) => entry.endsWith(" next"))).toBe(false);
  await userEvent.click(screen.getByRole("button", { name: "More conversations" }));
  expect(reads).toContain(`${support} inbox next`);
  allowed = false;
  await userEvent.click(screen.getByRole("button", { name: "Refresh", exact: true }));
  await expect.element(first).toBeVisible();
  await act(() => denied.resolve());
  await expect.element(screen.getByText(/isn’t shared with your account/)).toBeVisible();
  await act(() => oldCursor.resolve());
  expect(first.query()).toBeNull();
  allowed = true;
  user = "Restored";
  await refreshMail();
  await expect.element(subject(`Restored ${support} inbox`)).toBeVisible();
  expect(first.query()).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "All CRM mail" }));
  await expect.element(subject("First crm all")).toBeVisible();
  user = "Second";
  await act(() => {
    vi.mocked(titlecatSessionId).mockReturnValue("login-B");
    window.dispatchEvent(new StorageEvent("storage", { key: "panther:titlecat-auth" }));
  });
  expect(subject("First crm all").query()).toBeNull();
  await act(() => pending.resolve());
  await expect.element(subject("Second crm all")).toBeVisible();
});

it("rechecks the open All CRM conversation and its body when the permitted owners change", async () => {
  await page.viewport(1280, 800);
  using _clock = fakeTimers();
  const { request, draft } = setup();
  let owners = ["ana@example.org", "lee@example.org"];
  let denied = false;
  const freshBody = Promise.withResolvers<void>();
  const earlier = Promise.withResolvers<void>();
  const reads: string[] = [];
  request.mockImplementation(async (_, options) => {
    const { path, query } = options!.body as { path: string; query?: { page?: string } };
    if (path === "/shared-mail/accounts") return { accounts: [...owners], support: null };
    const message = {
      id: draft.reply_to,
      date: 1,
      from: draft.to,
      to: owners[0],
      subject: draft.subject,
      cc: "",
      reply_to: "",
      snippet: "One more question.",
    };
    if (path === "/shared-mail/threads") {
      if (denied) throw new Error("Access denied", { cause: { status: 403, code: null } });
      return {
        account: { email: "crm", can_compose: false },
        threads: [{ ...message, id: draft.thread_id, count: 1, draft: false }],
        next_page: "",
      };
    }
    if (path === `/shared-mail/threads/${draft.thread_id}`) {
      if (query?.page) {
        reads.push("earlier");
        await earlier.promise;
        return {
          id: draft.thread_id,
          next_page: "",
          messages: [{ ...message, id: draft.id, snippet: "Earlier private message" }],
        };
      }
      reads.push("thread");
      return {
        id: draft.thread_id,
        next_page: owners.length > 1 ? "older" : "",
        messages: [message],
      };
    }
    if (path === `/shared-mail/messages/${draft.reply_to}`) {
      reads.push("body");
      const owner = owners[0];
      if (owner === "lee@example.org") await freshBody.promise;
      return { body: `Shared by ${owner}`, truncated: false, attachments: [] };
    }
    throw new Error("Unexpected request");
  });
  await using screen = await render(
    <SidebarProvider>
      <MailPage />
    </SidebarProvider>,
    { router: `/mail?mailbox=crm&q=county&thread=${draft.thread_id}` },
  );
  const ana = screen.getByText("Shared by ana@example.org");
  const lee = screen.getByText("Shared by lee@example.org");
  await expect.element(ana).toBeVisible();
  await clickButton(screen.getByRole("button", { name: "Load earlier messages" }));
  owners = ["lee@example.org"];
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(ana.query()).toBeNull();
  await act(() => freshBody.resolve());
  await expect.element(lee).toBeVisible();
  await act(() => earlier.resolve());
  expect(screen.getByText("Earlier private message").query()).toBeNull();
  expect(reads).toEqual(["thread", "body", "earlier", "thread", "body"]);
  denied = true;
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  await expect.element(screen.getByText("Access denied")).toBeVisible();
  expect(lee.query()).toBeNull();
});

it("keeps legacy body reads in the selected CRM mailbox and refuses revoked or cancelled pages", async () => {
  const { request, draft } = setup();
  const teammate = "lee@example.org";
  const message = {
    id: draft.reply_to,
    date: 1,
    subject: draft.subject,
    from: draft.to,
    to: teammate,
    cc: "",
    reply_to: "",
    snippet: "One more question.",
  };
  const input = {
    account: {
      mailbox: teammate,
      route: teammate,
      support: false,
      folder: "all" as const,
      search: "",
      title: teammate,
    },
    selected: [message],
    threadId: draft.thread_id,
  };
  const page = { id: draft.thread_id, next_page: "", messages: [message] };
  const body = {
    body: "Visible to CRM",
    attachments: [{ name: "order.pdf", size: 2, url: "https://example.org/private-download" }],
    truncated: false,
  };
  request.mockResolvedValueOnce(page).mockResolvedValueOnce(body);
  const controller = new AbortController();
  const context = await sharedMailObject(input, controller.signal, vi.fn());
  expect(context.body).toBe(body.body);
  expect(context.staffWide).toBe(true);
  expect(JSON.stringify(context)).toContain("order.pdf");
  expect(JSON.stringify(context)).not.toContain("private-download");
  expect(request).toHaveBeenLastCalledWith(
    "/api/crm",
    expect.objectContaining({
      body: {
        path: "/shared-mail/messages/" + message.id,
        method: "GET",
        query: { mailbox: teammate },
      },
    }),
  );
  request.mockResolvedValueOnce(page).mockRejectedValueOnce(new Error("Revoked"));
  await expect(sharedMailObject(input, controller.signal, vi.fn())).rejects.toThrow("Revoked");
  request.mockResolvedValueOnce({ ...page, next_page: "older" }).mockResolvedValueOnce(body);
  await expect(
    sharedMailObject(input, controller.signal, () => controller.abort()),
  ).rejects.toThrow();
  expect(request).toHaveBeenCalledTimes(6);
});

it("keeps older Support drafts read-only when the server cannot preserve body edits", async () => {
  const { request, draft } = setup();
  const { attachments: _attachments, ...legacy } = draft;
  request.mockResolvedValueOnce(legacy);
  await using _screen = await render(
    <SupportComposer
      sender="support@example.org"
      draftId={draft.id}
      reply={null}
      onClose={vi.fn()}
    />,
  );
  await expect.element(page.getByText(/Reopen this draft after the server update/)).toBeVisible();
  expect(page.getByRole("textbox").elements()).toHaveLength(0);
  expect(page.getByRole("button", { name: "Review and send" }).elements()).toHaveLength(0);
  expect(request.mock.calls).toHaveLength(1);
});

it("requires every message across pages before sending and checks a lost send only once", async () => {
  const { request, draft } = setup();
  const correction = "00000000-0000-4000-8000-000000000000";
  const latest = "00000000-0000-4000-8000-000000000004";
  const sender = "support@example.com";
  const onClose = vi.fn();
  const message = (id: string, body: string) => ({
    id,
    date: 1,
    subject: draft.subject,
    from: draft.to,
    to: sender,
    cc: "",
    reply_to: "",
    snippet: "",
    body,
    files: [],
    truncated: false,
  });
  request
    .mockResolvedValueOnce(draft)
    .mockResolvedValueOnce({
      id: draft.thread_id,
      next_page: "",
      messages: [
        message(draft.reply_to, "Please start the search."),
        { ...message(correction, "Please"), truncated: true },
        message(latest, "Thanks!"),
      ],
    })
    .mockResolvedValueOnce({
      id: draft.thread_id,
      next_page: "older",
      messages: [message(draft.reply_to, "Please start the search."), message(latest, "Thanks!")],
    })
    .mockResolvedValueOnce({
      id: draft.thread_id,
      next_page: "",
      messages: [message(correction, "Please cancel the search.")],
    })
    .mockRejectedValueOnce(new TypeError("Connection lost"))
    .mockResolvedValueOnce({ sent: true, state: "sent" });
  await using _screen = await render(
    <SupportComposer sender={sender} draftId={draft.id} reply={null} onClose={onClose} />,
  );
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await userEvent.click(button("Review and send"));
  await expect.element(page.getByText(/Couldn’t load the whole conversation/)).toBeVisible();
  await expect.element(button("Send from Support")).toBeDisabled();
  await userEvent.click(button("Retry"));
  await expect.element(page.getByText("Please cancel the search.")).toBeVisible();
  await expect.element(page.getByText("Thanks!")).toBeVisible();
  const review = page.getByRole("checkbox", {
    name: "I reviewed all 3 messages in this conversation.",
  });
  await expect.element(review).not.toBeChecked();
  await expect.element(button("Send from Support")).toBeDisabled();
  expect(request.mock.calls.some(([path]) => path.endsWith("/send"))).toBe(false);

  await userEvent.click(review);
  await userEvent.click(button("Send from Support"));
  await userEvent.click(button("Check delivery"));
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledWith("sent"));

  const path = `/api/support-mail/drafts/${draft.id}`;
  const sends = request.mock.calls.filter(([url]) => url.endsWith("/send"));
  expect(sends).toHaveLength(1);
  const attempt = sends[0]?.[1]?.body;
  expect(attempt).toEqual({
    approved: true,
    attemptId: expect.any(String),
    version: 4,
    acknowledgedMessage: [correction, draft.reply_to, latest],
  });
  expect(request).toHaveBeenLastCalledWith(`${path}/reconcile`, {
    method: "POST",
    body: { attemptId: (attempt as { attemptId: string }).attemptId, version: 4 },
  });
});

it("guards Support file edits and pending or unconfirmed saves on workspace close", async () => {
  const { request, draft } = setup();
  const environmentId = EnvironmentId.make("local");
  const surfaceId = "panther:mail";
  const href = "/mail?mailbox=support&label=DRAFT&supportDraft=" + draft.id;
  const file = { id: "doc", name: "note.txt", size: 15 };
  const saving = Promise.withResolvers<unknown>();
  request
    .mockResolvedValueOnce({ ...draft, attachments: [file], files: [file.name] })
    .mockReturnValueOnce(saving.promise)
    .mockResolvedValueOnce({ ...draft, revision: "5" });
  const removed = vi.fn();
  const blocked = vi.fn();
  const onClose = vi.fn();
  const close = (next?: string) =>
    act(() =>
      beforeWorkspaceClose(
        environmentId,
        [{ id: "panther:home" }, { id: surfaceId }],
        removed,
        blocked,
        next,
      ),
    );
  await using _screen = await render(
    <PantherPanelHostContext
      value={{
        environmentId,
        surfaceId,
        section: "mail",
        href,
        active: true,
        threadRef: null,
        composerDraftTarget: null,
        navigateHref: vi.fn(),
        setTitle: vi.fn(),
      }}
    >
      <SupportComposer
        sender="support@example.org"
        draftId={draft.id}
        reply={null}
        onClose={onClose}
      />
    </PantherPanelHostContext>,
  );
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await clickButton(button("Remove note.txt"));
  await close("/mail?mailbox=support&label=DRAFT");
  expect(blocked).toHaveBeenCalledWith(surfaceId);
  await clickButton(button("Keep editing"));
  await close();
  await clickButton(button("Save and close"));
  await close();
  await act(() => saving.reject(new TypeError("Connection lost")));
  await close();
  expect(blocked).toHaveBeenCalledTimes(4);
  expect(removed).not.toHaveBeenCalled();
  await clickButton(button("Retry save"));
  expect(onClose).toHaveBeenCalledWith("saved");
  await close();
  expect(removed).toHaveBeenCalledOnce();
  expect(request.mock.calls[2]).toEqual(request.mock.calls[1]);
});

it("retries a lost draft save with the same revision, attachment selection and request ID", async () => {
  await page.viewport(390, 844);
  const { request, draft } = setup();
  const sender = "support@example.com";
  const attachments = [{ id: "document", name: "note.txt", size: 15 }];
  const list = {
    account: { email: sender, can_compose: true },
    threads: [
      {
        ...draft,
        attachments: true,
        from: sender,
        count: 1,
        draft: true,
        date: 1,
        snippet: draft.body,
      },
    ],
    next_page: "",
  };
  let saves = 0;
  request.mockImplementation(async (path, options) => {
    if (path === "/api/support-mail/drafts") return list;
    if (path === `/api/support-mail/drafts/${draft.id}`) {
      if (options?.method !== "PUT") return { ...draft, attachments, files: ["note.txt"] };
      if (++saves === 1) throw new TypeError("Connection lost");
      return { ...draft, revision: "5", body: "Edited" };
    }
    const body = options?.body as { path: string; query?: { mailbox: string } };
    if (body.path === "/shared-mail/accounts") return { accounts: [], support: sender };
    return {
      account: { email: body.query?.mailbox, can_compose: body.query?.mailbox === sender },
      threads: [],
      next_page: "",
    };
  });

  await using screen = await render(
    <SidebarProvider>
      <MailPage />
    </SidebarProvider>,
    { router: "/mail?mailbox=support&label=DRAFT" },
  );
  await clickButton(screen.getByRole("button", { name: /County/ }));
  await userEvent.fill(page.getByRole("textbox", { name: "Message" }), "Edited");
  expect(screen.router?.state.location.href).toContain(`supportDraft=${draft.id}`);
  await clickButton(page.getByRole("button", { name: "Remove note.txt" }));
  await act(() => screen.router!.history.push("/mail?mailbox=support"));
  await clickButton(page.getByRole("button", { name: "Keep editing" }));
  await clickButton(page.getByRole("button", { name: "Save and close" }));
  await clickButton(page.getByRole("button", { name: "Retry save" }));
  await vi.waitFor(() => expect(screen.router?.state.location.href).not.toContain("supportDraft="));

  const writes = request.mock.calls.filter(([, options]) => options?.method === "PUT");
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(writes[0]);
  expect(writes[0]).toEqual([
    `/api/support-mail/drafts/${draft.id}`,
    {
      method: "PUT",
      body: {
        requestId: expect.any(String),
        version: 4,
        retainedAttachmentIds: [],
        bodyText: "Edited",
        subject: draft.subject,
        to: draft.to,
        cc: "",
        bcc: "",
      },
    },
  ]);
  expect(request.mock.calls.some(([path]) => path.endsWith("/send"))).toBe(false);
});

it.each(["pending", "standalone"] as const)(
  "reopens a rejected %s send at its released revision without resubmitting",
  async (kind) => {
    const { request, draft } = setup();
    const saved = { ...draft, reply_to: null, thread_id: null };
    const pending = kind === "pending";
    const onClose = vi.fn();
    const path = `/api/support-mail/drafts/${draft.id}`;
    request
      .mockResolvedValueOnce(
        pending
          ? { ...saved, editable: false, pending_attempt: "00000000-0000-4000-8000-000000000022" }
          : saved,
      )
      .mockResolvedValueOnce({ state: "rejected", sent: false, message: "Delivery refused." })
      .mockResolvedValueOnce({ ...saved, revision: "6" })
      .mockResolvedValueOnce({ ...saved, revision: "7", body: "Updated message" });
    await using _screen = await render(
      <SupportComposer
        sender="support@example.org"
        draftId={draft.id}
        reply={null}
        onClose={onClose}
      />,
    );
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    if (!pending) await userEvent.click(button("Review and send"));
    await userEvent.click(button(pending ? "Check delivery" : "Send from Support"));
    const editor = page.getByRole("textbox", { name: "Message" });
    await expect.element(editor).toHaveValue(draft.body);
    await expect.element(page.getByRole("alert")).toHaveTextContent("Delivery refused.");
    await userEvent.fill(editor, "Updated message");
    await userEvent.click(button("Save and close"));
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledWith("saved"));
    expect(request.mock.calls.map(([url]) => url)).toEqual([
      path,
      `${path}/${pending ? "reconcile" : "send"}`,
      path,
      path,
    ]);
    expect(request).toHaveBeenLastCalledWith(path, {
      method: "PUT",
      body: expect.objectContaining({ version: 6, bodyText: "Updated message" }),
    });
  },
);

function personal(overrides: Partial<ComposeRequest> = {}) {
  const { request } = setup();
  const onSaved = vi.fn();
  const onSent = vi.fn();
  const onClose = vi.fn();
  const draft = { id: "draft-1", message: { id: "revision-1", threadId: "gmail-thread" } };
  const composer: ComposeRequest = {
    key: "compose",
    title: "New message",
    placement: "standalone",
    seed: {
      to: [{ name: "", email: "customer@example.org" }],
      cc: [],
      subject: "County",
      text: "",
    },
    attachments: [],
    ...overrides,
  };
  return {
    request,
    draft,
    onSent,
    onClose,
    onSaved,
    ui: (
      <GmailDraftComposer request={composer} onSaved={onSaved} onSent={onSent} onClose={onClose} />
    ),
  };
}

function rawMime(options: { readonly body?: unknown } | undefined) {
  const payload = options?.body as { body: { message: { raw: string } } };
  return new TextDecoder().decode(base64UrlToBytes(payload.body.message.raw));
}

function mimePart(mime: string, type: "plain" | "html") {
  const data = mime
    .split(`Content-Type: text/${type}`)[1]!
    .split("\r\n\r\n")[1]!
    .split("\r\n--")[0]!;
  return new TextDecoder().decode(base64UrlToBytes(data));
}

it("keeps an edited link and inline photo through Gmail draft and writing revisions until removed", async () => {
  const { request, draft, ui, onSent } = personal();
  const pngData = document.createElement("canvas").toDataURL().split(",")[1]!;
  const readLogo = vi.fn(() => ({ data: pngData }));
  request.mockImplementation(async (_path, options) => {
    const { path, method } = options!.body as { path: string; method?: string };
    if (path.endsWith("/attachments/only-on-request")) return readLogo();
    if (path.endsWith("/drafts") && !method) return { drafts: [draft] };
    return draft;
  });
  await using screen = await render(ui);
  using _timers = fakeTimers();
  const body = screen.getByRole("textbox", { name: "Message" });
  const button = (name: string) => screen.getByRole("button", { name, exact: true });
  await expect.element(body).toHaveAttribute("spellcheck", "true");
  await userEvent.fill(body, "Visit the county today");
  (body.element() as HTMLTextAreaElement).setSelectionRange(10, 16);
  await userEvent.click(button("Insert link"));
  const address = screen.getByRole("textbox", { name: "Web address" });
  const label = screen.getByRole("textbox", { name: "Text to display" });
  await expect.element(label).toHaveValue("county");
  await userEvent.fill(address, "javascript:alert(1)");
  await expect.element(button("Apply")).toBeDisabled();
  await userEvent.fill(address, "https://example.org/county");
  await userEvent.click(button("Apply"));
  await userEvent.click(screen.getByRole("link", { name: "county" }));
  await userEvent.fill(label, "courthouse");
  await userEvent.fill(address, "https://example.org/court");
  await userEvent.click(button("Apply"));
  await expect.element(body).toHaveFocus();
  await expect.element(body).toHaveTextContent("Visit the courthouse today");
  await expect.element(body).toHaveAttribute("spellcheck", "true");
  const png = pngData;
  const input = screen.container.querySelector<HTMLInputElement>("input[type=file][accept]")!;
  await userEvent.upload(input, new File(["invalid"], "bad.png", { type: "image/png" }));
  await expect.element(screen.getByText("Choose a JPEG, PNG, GIF or WebP photo.")).toBeVisible();
  await expect.element(body).toHaveTextContent("Visit the courthouse today");
  await userEvent.upload(
    input,
    new File([new Uint8Array(base64UrlToBytes(png))], "photo.png", { type: "image/png" }),
  );
  const photo = screen.getByRole("img", { name: "photo.png" });
  await expect.element(photo).toHaveAttribute("src");
  expect(photo.element().getAttribute("src")).toMatch(/^blob:/);
  await act(() => vi.advanceTimersByTimeAsync(2500));
  await expect.element(screen.getByText("Draft saved")).toBeVisible();
  const mime = rawMime(request.mock.calls[0]?.[1]);
  const contentId = /Content-ID: <([^>]+)>/.exec(mime)?.[1];
  const html = mimePart(mime, "html");
  expect(html).toContain('href="https://example.org/court"');
  expect(html).toContain(`src="cid:${contentId}"`);
  expect(html).not.toContain("blob:");
  expect(mimePart(mime, "plain")).toContain("courthouse <https://example.org/court>");
  const message = parseMessage({
    ...draft.message,
    labelIds: ["DRAFT"],
    payload: {
      mimeType: "multipart/related",
      headers: [{ name: "To", value: "customer@example.org" }],
      parts: [
        { mimeType: "text/html", body: { data: btoa(html) } },
        {
          mimeType: "image/png",
          filename: "photo.png",
          headers: [{ name: "Content-ID", value: `<${contentId}>` }],
          body: { attachmentId: "only-on-request" },
        },
      ],
    },
  });
  await screen.rerender(
    <GmailDraftComposer
      key="reopen"
      request={draftRequest(message, [message], "me@example.org")}
      onClose={vi.fn()}
      onSent={onSent}
      onSaved={vi.fn()}
    />,
  );
  expect(readLogo).not.toHaveBeenCalled();
  await userEvent.click(button("Show inline images"));
  await expect.element(photo).toHaveAttribute("src");
  expect(readLogo).toHaveBeenCalledOnce();
  await userEvent.click(button("Help me write"));
  await userEvent.fill(screen.getByRole("textbox", { name: "Writing instructions" }), "Rewrite");
  await userEvent.click(button("Generate"));
  await userEvent.click(button("Apply"));
  await expect.element(photo).toHaveAttribute("src");
  await expect.element(screen.getByRole("link", { name: "courthouse" })).toBeVisible();
  await userEvent.click(button("Undo"));
  await expect.element(body).toHaveTextContent("Visit the courthouse today");
  await userEvent.click(screen.getByRole("link", { name: "courthouse" }));
  await userEvent.click(button("Remove link"));
  await expect.element(body).toHaveTextContent("Visit the courthouse today");
  await expect.element(photo).toHaveAttribute("src");
  const range = document.createRange();
  range.selectNode(photo.element());
  (body.element() as HTMLElement).focus();
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  await userEvent.keyboard("{Backspace}");
  await act(() => vi.advanceTimersByTimeAsync(2500));
  await expect.element(screen.getByText("Draft saved")).toBeVisible();
  expect(request.mock.calls.at(-1)?.[1]?.body).toMatchObject({
    body: { changes: { body: true, remove: [{ name: "photo.png", cid: contentId, index: 0 }] } },
  });
  const updated = rawMime(request.mock.calls.at(-1)?.[1]);
  expect(updated).not.toContain("Content-ID:");
  expect(mimePart(updated, "plain")).toContain("Visit the courthouse today");
  expect(onSent).not.toHaveBeenCalled();
});

it("keeps typed text above the signature when adding and removing it from a blank reply", async () => {
  const account = "me@example.org";
  const quote = "\n\nOn Monday, Lee wrote:\n> Which county?";
  const { request, draft, ui } = personal({
    myEmail: account,
    placement: "inline",
    replyQuote: quote,
    seed: {
      to: [{ name: "", email: "lee@example.org" }],
      cc: [],
      subject: "Re: County",
      text: quote,
    },
  });
  writeMailAccount(account);
  request.mockImplementation(async (_path, options) => {
    const body = options?.body as { path?: string } | undefined;
    if (body?.path?.endsWith("settings/sendAs")) {
      return {
        sendAs: [{ sendAsEmail: account, isPrimary: true, signature: "<strong>My name</strong>" }],
      };
    }
    return draft;
  });
  await using screen = await render(ui);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await userEvent.click(button("Sender and signature"));
  await userEvent.click(button("Insert signature"));
  const body = screen.getByRole("textbox", { name: "Message" });
  await expect.element(button("Send")).toBeDisabled();
  await expect.element(body).toHaveFocus();
  await userEvent.keyboard("King County");
  await expect.element(button("Send")).toBeEnabled();
  await userEvent.click(button("Sender and signature"));
  await userEvent.click(button("Remove signature"));
  expect(body.element().textContent).toMatch(/King\sCounty/);
  expect(body.element().textContent).not.toContain("My name");
  await expect.element(button("Show quoted text")).toHaveAttribute("aria-expanded", "false");
  await clickButton(button("Show quoted text"));
  await expect.element(screen.getByText("> Which county?", { exact: false })).toBeVisible();
  await act(clearPersonalMailbox);
});

it("shows a linked subject only for the sending thread until its mailbox changes", async () => {
  setup();
  const thread = scopeThreadRef(EnvironmentId.make("local"), ThreadId.make("receipt"));
  const other = scopeThreadRef(EnvironmentId.make("remote"), thread.threadId);
  const mail = { kind: "email", id: "email:one@example.org", title: "Closing instructions" };
  const item = activityItem(mail)!;
  expect(item).toEqual({ kind: mail.kind, id: mail.id, title: "Email conversation" });
  const acknowledge = preparePantherReceipt([
    workObjectRecord({ ...mail, source: "Gmail", body: "Confidential content" }),
  ]);
  const row = (owner: ScopedThreadRef) => (
    <ul>
      <LinkedItemRow item={item} ownerThread={owner} onUnlink={vi.fn()} />
    </ul>
  );
  await using screen = await render(row(thread));
  await expect.element(screen.getByText(item.title)).toBeVisible();
  await act(() => acknowledge(thread));
  await expect
    .element(screen.getByRole("button", { name: "Unlink Closing instructions" }))
    .toBeVisible();
  await screen.rerender(row(other));
  await expect.element(screen.getByText(item.title)).toBeVisible();
  await screen.rerender(row(thread));
  await expect.element(screen.getByText(mail.title)).toBeVisible();
  await act(() => accountChanged("google", "rejected"));
  await act(() => acknowledge(thread));
  await expect.element(screen.getByText(item.title)).toBeVisible();
  expect(screen.getByText(mail.title).query()).toBeNull();
});

it("saves a Drive link and the selected alias’s signature without replacing quoted signatures", async () => {
  const account = "me@example.org";
  const alias = "team@example.org";
  const { request, draft, ui, onSent } = personal({
    myEmail: account,
    placement: "inline",
    seed: {
      from: account,
      to: [{ name: "", email: "customer@example.org" }],
      cc: [],
      subject: "Re: Report",
      text: "Report\nOld signature\nCustomer",
      html: '<div>Report</div><div class="gmail_signature">Old signature</div><blockquote class="gmail_quote"><div class="gmail_signature">Customer</div></blockquote>',
    },
  });
  writeMailAccount(account);
  const writes: string[] = [];
  request.mockImplementation(async (_path, options) => {
    const { path, method } = options!.body as { path: string; method?: string };
    if (path === "/drive/v3/about") return { user: { emailAddress: account } };
    if (path === "/drive/v3/files") return { files: [{ id: "doc1", name: "Report.pdf" }] };
    if (path.endsWith("/drafts") && !method) return { drafts: [draft] };
    if (path === "/gmail/v1/users/me/settings/sendAs") {
      return {
        sendAs: [
          { sendAsEmail: account, isPrimary: true, signature: "My signature" },
          {
            sendAsEmail: alias,
            verificationStatus: "accepted",
            signature: "<strong>Team signature</strong>",
          },
        ],
      };
    }
    if (method === "POST" || method === "PUT") writes.push(rawMime(options));
    return draft;
  });
  await using screen = await render(ui);
  using _timers = fakeTimers();
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await userEvent.click(button("Insert a Google Drive link"));
  await userEvent.fill(page.getByRole("searchbox"), "Report");
  await userEvent.keyboard("{Control>}{Enter}{/Control}");
  await act(() => vi.advanceTimersByTimeAsync(250));
  expect(writes).toEqual([]);
  await userEvent.click(button("Insert link to Report.pdf"));
  await userEvent.click(button("Sender and signature"));
  await userEvent.click(page.getByRole("combobox", { name: "Send from" }));
  await userEvent.click(page.getByRole("option", { name: alias }));
  await userEvent.click(button("Use sender and signature"));
  await expect.element(screen.getByText(`From ${alias}`)).toBeVisible();
  await act(() => vi.advanceTimersByTimeAsync(2500));
  await expect.element(screen.getByText("Draft saved")).toBeVisible();
  const saved = writes.at(-1)!;
  expect(saved).toContain(`From: ${alias}\r\n`);
  const html = mimePart(saved, "html");
  expect(html).toContain("https://drive.google.com/open?id=doc1");
  expect(html.match(/class="gmail_signature"/g)).toHaveLength(2);
  expect(html).toContain("<strong>Team signature</strong>");
  expect(html).not.toContain("Old signature");
  const message = parseMessage({
    ...draft.message,
    labelIds: ["DRAFT"],
    payload: {
      mimeType: "text/html",
      headers: [{ name: "From", value: alias }],
      body: { data: btoa(html) },
    },
  });
  await screen.rerender(
    <GmailDraftComposer
      key="reopen"
      request={draftRequest(message, [message], account)}
      onClose={vi.fn()}
      onSent={onSent}
      onSaved={vi.fn()}
    />,
  );
  await userEvent.click(button("Sender and signature"));
  await expect.element(page.getByRole("combobox", { name: "Send from" })).toHaveTextContent(alias);
  await userEvent.click(button("Remove signature"));
  await act(() => vi.advanceTimersByTimeAsync(2500));
  const updated = mimePart(writes.at(-1)!, "html");
  expect(updated).toContain("https://drive.google.com/open?id=doc1");
  expect(updated).not.toContain("Team signature");
  expect(updated).toContain("Customer");
  expect(onSent).not.toHaveBeenCalled();
  await act(clearPersonalMailbox);
});

it("saves a single pasted message, then updates the same Gmail draft with the final attachment", async () => {
  const { request, draft, ui, onSaved } = personal();
  request.mockResolvedValueOnce(draft).mockResolvedValueOnce(draft);
  await using screen = await render(ui);
  using _timers = fakeTimers();
  await userEvent.fill(screen.getByRole("textbox", { name: "Message" }), "A pasted sentence.");
  await act(() => vi.advanceTimersByTimeAsync(2500));
  expect(onSaved).toHaveBeenCalledOnce();
  const first = rawMime(request.mock.calls[0]?.[1]);
  expect(new TextDecoder().decode(base64UrlToBytes(first.split("\r\n\r\n")[1]!.trim()))).toBe(
    "A pasted sentence.",
  );
  const files = screen.container.querySelector<HTMLInputElement>("input[type=file]")!;
  await userEvent.upload(files, new File(["abc"], "note.txt", { type: "text/plain" }));
  await act(() => vi.advanceTimersByTimeAsync(2500));
  await expect.element(screen.getByText("Draft saved")).toBeVisible();
  expect(request.mock.calls).toHaveLength(2);
  expect(request.mock.calls[1]?.[1]?.body).toMatchObject({
    service: "gmail",
    path: "/gmail/v1/users/me/drafts/draft-1/edit",
    body: { expectedRevision: draft.message.id },
    method: "PUT",
  });
  const second = rawMime(request.mock.calls[1]?.[1]);
  expect(second).toContain('filename="note.txt"');
  expect(second).toContain("YWJj");
});

it.each(["login", "google", "same"] as const)(
  "flushes a pending Gmail edit on close only for the original account (%s)",
  async (change) => {
    const { request, draft, ui } = personal();
    request.mockResolvedValueOnce(draft);
    await using screen = await render(ui);
    await userEvent.fill(
      screen.getByRole("textbox", { name: "Message" }),
      "Only for this account.",
    );
    if (change === "login") vi.mocked(titlecatSessionId).mockReturnValue("login-B");
    if (change === "google") clearPersonalMailbox();
    await screen.unmount();
    expect(request.mock.calls).toHaveLength(change === "same" ? 1 : 0);
  },
);

it("doesn’t submit a saved message under a different login", async () => {
  const { request, draft, ui, onSaved, onSent } = personal();
  const saving = Promise.withResolvers<unknown>();
  request.mockReturnValueOnce(saving.promise);
  await using screen = await render(ui);
  await userEvent.click(screen.getByRole("button", { name: "Send", exact: true }));
  expect(request).toHaveBeenCalledOnce();
  vi.mocked(titlecatSessionId).mockReturnValue("login-B");
  await act(() => saving.resolve(draft));
  expect(request).toHaveBeenCalledOnce();
  expect(onSaved).not.toHaveBeenCalled();
  expect(onSent).not.toHaveBeenCalled();
});

it.each(["success", "unknown"] as const)(
  "sends only one reviewed Gmail revision despite repeated shortcuts (%s)",
  async (outcome) => {
    const { request, draft, ui, onSent } = personal();
    const sending = Promise.withResolvers<unknown>();
    request.mockResolvedValueOnce(draft).mockReturnValueOnce(sending.promise);
    await using screen = await render(ui);
    const editor = screen.getByRole("textbox", { name: "Message" });
    const shortcut = (repeat = false) =>
      editor.element().dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          key: "Enter",
          metaKey: true,
          repeat,
        }),
      );
    await userEvent.fill(editor, "Send once");
    await act(() => {
      shortcut(true);
    });
    expect(request).not.toHaveBeenCalled();
    await act(() => {
      shortcut();
      shortcut();
    });
    await expect.element(editor).toHaveAttribute("readonly");
    await act(() => {
      shortcut();
      shortcut(true);
    });
    expect(request).toHaveBeenLastCalledWith(
      "/api/workspace",
      expect.objectContaining({
        read: false,
        body: {
          service: "gmail",
          path: "/gmail/v1/users/me/drafts/send",
          method: "POST",
          body: {
            id: draft.id,
            expectedRevision: draft.message.id,
            expectedThreadId: draft.message.threadId,
            expectedRecipients: { to: "customer@example.org", cc: "", bcc: "" },
          },
        },
      }),
    );
    if (outcome === "success") {
      await act(() => sending.resolve({ id: "sent", threadId: "gmail-thread" }));
      expect(onSent).toHaveBeenCalledOnce();
    } else {
      await act(() => sending.reject(new Error("Connection lost")));
      await expect
        .element(screen.getByRole("alert"))
        .toHaveTextContent("Delivery wasn’t confirmed. Check Sent and Drafts before trying again.");
      await act(() => {
        shortcut();
      });
      await expect
        .element(screen.getByRole("button", { name: "Send", exact: true }))
        .toBeDisabled();
      expect(onSent).not.toHaveBeenCalled();
    }
    await screen.unmount();
    expect(request.mock.calls).toHaveLength(2);
  },
);

it("opens the Gmail draft inline and saves before collapsing", async () => {
  const { request } = setup();
  const target = {
    environmentId: EnvironmentId.make("env"),
    threadId: ThreadId.make("coding-thread"),
    itemId: TurnItemId.make("gmail-card"),
    revision: "result-revision",
  };
  const reference = {
    draftId: "draft-1",
    revision: "gmail-original",
    mailbox: "owner@example.org",
    url: "https://mail.google.com/mail/?authuser=owner%40example.org#drafts",
  };
  const item = {
    type: "dynamic_tool",
    output: {
      result: { content: [{ type: "text", text: JSON.stringify(reference) }] },
    },
  };
  const view = {
    data: { item },
    isSuccess: true,
    isPending: false,
    error: null,
    refresh: vi.fn(),
  } as unknown as ReturnType<typeof useTurnItemDetail>;
  vi.mocked(useTurnItemDetail).mockReturnValue(view);
  const load = Promise.withResolvers<void>();
  const save = Promise.withResolvers<void>();
  const edited = "Updated inline in Panther.";
  let draft = {
    id: reference.draftId,
    message: {
      id: "gmail-latest",
      threadId: "gmail-thread",
      labelIds: ["DRAFT"],
      payload: {
        mimeType: "text/plain",
        headers: [
          { name: "To", value: "customer@example.org" },
          { name: "Subject", value: "County update" },
        ],
        body: { data: btoa("Edited in Gmail first.") },
      },
    },
  };
  request.mockImplementation(async (_, options) => {
    const { path, method } = options!.body as { path: string; method?: string };
    if (path.endsWith("/profile")) return { emailAddress: reference.mailbox, historyId: "1" };
    if (path.endsWith("/drafts/draft-1")) {
      await load.promise;
      return draft;
    }
    if (method === "PUT" && path.endsWith("/drafts/draft-1/edit")) {
      await save.promise;
      draft = {
        ...draft,
        message: {
          ...draft.message,
          id: "gmail-edited",
          payload: { ...draft.message.payload, body: { data: btoa(edited) } },
        },
      };
      return draft;
    }
    throw new Error(`Unexpected Gmail request: ${method} ${path}`);
  });
  try {
    await using screen = await render(
      <>
        <input aria-label="Thread composer" />
        <GmailDraftMcpApp {...target} />
      </>,
    );
    const composer = screen.getByRole("textbox", { name: "Thread composer" });
    await userEvent.click(composer);
    await act(() => load.resolve());
    const body = screen.getByRole("textbox", { name: "Message" });
    await expect.element(body).toHaveValue("Edited in Gmail first.");
    await expect.element(composer).toHaveFocus();
    await userEvent.fill(body, edited);
    const collapse = screen.getByRole("button", { name: "Collapse draft" });
    await userEvent.click(collapse);
    await expect.element(collapse).toBeDisabled();
    await expect.element(body).toHaveValue(edited);
    await act(() => save.resolve());
    const expand = screen.getByRole("button", { name: "Expand draft" });
    await expect.element(expand).toBeVisible();
    expect(body.query()).toBeNull();
    const writes = request.mock.calls.filter(([, options]) => options?.read === false);
    expect(writes).toHaveLength(1);
    expect(writes[0]?.[1]?.body).toMatchObject({
      method: "PUT",
      path: "/gmail/v1/users/me/drafts/draft-1/edit",
      body: { expectedRevision: "gmail-latest" },
    });
    expect(rawMime(writes[0]?.[1])).toContain(btoa(edited));
    await userEvent.click(expand);
    await expect.element(body).toHaveValue(edited);
  } finally {
    vi.mocked(useTurnItemDetail).mockReset();
    clearPersonalMailbox();
  }
});

it("loads a Gmail reply body stored separately and edits only the existing draft", async () => {
  const part = Promise.withResolvers<unknown>();
  const message = parseMessage({
    id: "revision-1",
    threadId: "gmail-thread",
    labelIds: ["DRAFT"],
    payload: {
      mimeType: "text/plain",
      headers: [{ name: "To", value: "customer@example.org" }],
      body: { attachmentId: "body-1", size: 9 },
    },
  });
  const { request, draft, ui, onSent } = personal(
    draftRequest(message, [message], "me@example.org"),
  );
  request.mockImplementation(async (_, options) => {
    const { path, method } = options!.body as { path: string; method?: string };
    if (path.endsWith("/drafts")) return { drafts: [draft] };
    if (path.endsWith("/attachments/body-1")) return part.promise;
    if (method === "PUT") return { ...draft, message: { ...draft.message, id: "revision-2" } };
    if (path.endsWith("/drafts/send")) return { id: "sent", threadId: message.threadId };
    return draft;
  });
  await using screen = await render(ui);
  const send = screen.getByRole("button", { name: "Send", exact: true });
  await expect.element(screen.getByText("Loading draft…")).toBeVisible();
  expect(send.query()).toBeNull();
  await act(() => part.resolve({ data: btoa("All done."), size: 9 }));
  const body = screen.getByRole("textbox", { name: "Message" });
  await expect.element(body).toHaveValue("All done.");
  await userEvent.fill(body, "All done. Thanks!");
  await userEvent.click(send);
  await vi.waitFor(() => expect(onSent).toHaveBeenCalledOnce());
  const writes = request.mock.calls.filter(([, options]) => options?.read === false);
  expect(writes).toHaveLength(2);
  expect(writes[0]?.[1]?.body).toMatchObject({
    method: "PUT",
    path: "/gmail/v1/users/me/drafts/draft-1/edit",
    body: { expectedRevision: "revision-1" },
  });
  expect(writes[1]?.[1]?.body).toMatchObject({
    path: "/gmail/v1/users/me/drafts/send",
    body: { expectedRevision: "revision-2" },
  });
});

it("keeps quoted images out of the attachment list and sends an untouched Gmail draft unchanged", async () => {
  const message = parseMessage({
    id: "revision-1",
    threadId: "gmail-thread",
    labelIds: ["DRAFT"],
    payload: {
      mimeType: "multipart/mixed",
      headers: [
        { name: "To", value: "customer@example.org" },
        { name: "Cc", value: "copy@example.org" },
        { name: "Bcc", value: "blind@example.org" },
        { name: "Subject", value: "Re: Status" },
      ],
      parts: [
        {
          mimeType: "text/html",
          body: {
            data: btoa(
              'All done.<div class="gmail_signature"><img src="cid:signature"></div>' +
                '<div class="gmail_quote">Earlier reply <img src="cid:old-photo"></div>',
            ),
          },
        },
        {
          mimeType: "image/png",
          filename: "image.png",
          headers: [
            { name: "Content-ID", value: "<old-photo>" },
            { name: "Content-Disposition", value: 'attachment; filename="image.png"' },
          ],
          body: { attachmentId: "quote", size: 12 },
        },
        {
          mimeType: "image/png",
          filename: "image.png",
          body: { attachmentId: "added", size: 92 },
        },
        {
          mimeType: "application/pdf",
          filename: "report.pdf",
          body: { attachmentId: "report", size: 123 },
        },
      ],
    },
  });
  const { request, draft, ui, onSent } = personal(
    draftRequest(message, [message], "me@example.org"),
  );
  request.mockImplementation(async (_, options) => {
    const { path } = options!.body as { path: string };
    if (path.endsWith("/drafts")) return { drafts: [draft] };
    if (path.endsWith("/drafts/send")) return { id: "sent", threadId: message.threadId };
    return draft;
  });
  await using screen = await render(ui);
  const editor = screen.getByRole("textbox", { name: "Message" });
  await expect.element(editor).toHaveTextContent("All done.");
  await expect.element(editor).toHaveAttribute("contenteditable", "true");
  await expect
    .element(screen.getByRole("button", { name: "Remove blind@example.org from Bcc" }))
    .toBeVisible();
  await expect.element(screen.getByText("report.pdf")).toBeVisible();
  const attachments = screen.getByRole("list", { name: "Attachments" });
  expect(attachments.getByText("image.png", { exact: true }).elements()).toHaveLength(1);
  await expect.element(attachments.getByText("92 B", { exact: true })).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Send", exact: true }));
  await vi.waitFor(() => expect(onSent).toHaveBeenCalledOnce());
  const writes = request.mock.calls.filter(([, options]) => options?.read === false);
  expect(writes).toHaveLength(1);
  expect(writes[0]?.[1]?.body).toEqual({
    service: "gmail",
    path: "/gmail/v1/users/me/drafts/send",
    method: "POST",
    body: {
      id: draft.id,
      expectedRevision: message.id,
      expectedThreadId: message.threadId,
      expectedRecipients: {
        to: "customer@example.org",
        cc: "copy@example.org",
        bcc: "blind@example.org",
      },
    },
  });
});

function changedDraft() {
  return {
    id: "draft-1",
    message: {
      id: "revision-2",
      threadId: "gmail-thread",
      labelIds: ["DRAFT"],
      payload: {
        mimeType: "multipart/mixed",
        headers: [
          { name: "To", value: "new@example.org" },
          { name: "Cc", value: "cc@example.org" },
          { name: "Bcc", value: "private@example.org" },
          { name: "Subject", value: "Updated subject" },
        ],
        parts: [
          { mimeType: "text/plain", body: { data: btoa("Edited elsewhere.") } },
          {
            partId: "2",
            mimeType: "application/pdf",
            filename: "new.pdf",
            body: { data: btoa("pdf"), size: 3 },
          },
        ],
      },
    },
  };
}

it("adopts all fields of a newer Gmail revision only while untouched and updates that same draft", async () => {
  const { request, draft, ui } = personal({ draftMessageId: "revision-1" });
  const changed = changedDraft();
  request
    .mockResolvedValueOnce({ drafts: [draft] })
    .mockResolvedValueOnce(changed)
    .mockResolvedValueOnce(changed)
    .mockResolvedValueOnce({ id: draft.id, message: { ...draft.message, id: "revision-3" } });
  await using screen = await render(ui);
  using _timers = fakeTimers();
  await act(() => {
    window.dispatchEvent(new Event("focus"));
  });
  const body = screen.getByRole("textbox", { name: "Message" });
  await expect.element(body).toHaveValue("Edited elsewhere.");
  await expect
    .element(screen.getByRole("textbox", { name: "Subject" }))
    .toHaveValue("Updated subject");
  for (const [label, address] of [
    ["To", "new"],
    ["Cc", "cc"],
    ["Bcc", "private"],
  ]) {
    await expect
      .element(screen.getByRole("button", { name: `Remove ${address}@example.org from ${label}` }))
      .toBeVisible();
  }
  await expect.element(screen.getByText("new.pdf")).toBeVisible();
  await userEvent.fill(body, "My next edit.");
  await act(() => vi.advanceTimersByTimeAsync(2500));
  const update = request.mock.calls.at(-1)?.[1];
  expect(update?.body).toMatchObject({
    path: "/gmail/v1/users/me/drafts/draft-1/edit",
    body: { expectedRevision: "revision-2" },
  });
  const mime = rawMime(update);
  expect(mime).toContain("Bcc: private@example.org");
  expect(mime).not.toContain('filename="new.pdf"');
  expect(update?.body).toMatchObject({
    body: { changes: { headers: [], body: true, remove: [] } },
  });
});

it("stops a stale Gmail send and closes only after the reviewed edit is saved", async () => {
  const { request, draft, ui, onSent, onClose } = personal({ draftMessageId: "revision-1" });
  const saving = Promise.withResolvers<unknown>();
  request
    .mockResolvedValueOnce({ drafts: [draft] })
    .mockRejectedValueOnce(new Error("Changed", { cause: { status: 400, code: "draft_changed" } }))
    .mockResolvedValueOnce(changedDraft())
    .mockReturnValueOnce(saving.promise);
  await using screen = await render(ui);
  using _timers = fakeTimers();
  await clickButton(screen.getByRole("button", { name: "Send", exact: true }));
  await expect.element(screen.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
  expect(request.mock.calls[1]?.[1]?.body).toMatchObject({
    path: "/gmail/v1/users/me/drafts/send",
    body: { expectedRevision: draft.message.id },
  });
  await clickButton(screen.getByRole("button", { name: "Use Gmail version" }));
  await userEvent.fill(screen.getByRole("textbox", { name: "Message" }), "Reviewed and updated");
  await clickButton(screen.getByRole("button", { name: "Close", exact: true }));
  expect(onClose).not.toHaveBeenCalled();
  expect(request.mock.calls[3]?.[1]?.body).toMatchObject({
    path: "/gmail/v1/users/me/drafts/draft-1/edit",
    body: { expectedRevision: "revision-2" },
  });
  await act(() =>
    saving.resolve({ id: draft.id, message: { ...draft.message, id: "revision-3" } }),
  );
  expect(onClose).toHaveBeenCalledOnce();
  await screen.unmount();
  expect(request.mock.calls).toHaveLength(4);
  expect(onSent).not.toHaveBeenCalled();
});

it("never recreates a deleted Gmail draft unless the user saves a new copy with its original files", async () => {
  const { request, draft, ui, onSent } = personal({
    draftMessageId: "revision-1",
    attachments: [
      {
        key: "file",
        filename: "original.pdf",
        size: 3,
        mimeType: "application/pdf",
        source: { messageId: "revision-1", attachmentId: "attachment" },
      },
    ],
  });
  request.mockImplementation(async (_path, options) => {
    const { path, method } = options!.body as { path: string; method?: string };
    if (method === "POST") return { id: "copy", message: { id: "copy-1", threadId: "copy" } };
    if (path.endsWith("/drafts")) return { drafts: [draft] };
    if (path.endsWith("/attachment")) return { data: btoa("abc"), size: 3 };
    throw new Error("Missing", {
      cause: { status: 502, code: "provider_error", providerStatus: 404 },
    });
  });
  await using screen = await render(ui);
  using _timers = fakeTimers();
  const body = screen.getByRole("textbox", { name: "Message" });
  await userEvent.fill(body, "Keep this copy.");
  await act(() => {
    window.dispatchEvent(new Event("focus"));
  });
  await expect.element(screen.getByText(/no longer in Gmail/)).toBeVisible();
  await expect.element(body).toHaveValue("Keep this copy.");
  await expect.element(screen.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
  await act(() => vi.advanceTimersByTimeAsync(2500));
  expect(request.mock.calls.every(([, options]) => options?.read)).toBe(true);
  await clickButton(screen.getByRole("button", { name: "Save as new draft" }));
  await expect.element(screen.getByText("Draft saved")).toBeVisible();
  const copy = request.mock.calls.at(-1)?.[1];
  expect(copy?.body).toMatchObject({ method: "POST", path: "/gmail/v1/users/me/drafts" });
  const mime = rawMime(copy);
  expect(mime).toContain("To: customer@example.org");
  expect(mime).toContain(btoa("Keep this copy."));
  expect(mime).toContain('filename="original.pdf"');
  expect(mime).toContain(btoa("abc"));
  expect(onSent).not.toHaveBeenCalled();
});

it.each(["changed", "lost", "cancel"] as const)(
  "serializes Gmail writes and keeps local text and files until replacement is confirmed (%s)",
  async (failure) => {
    const { request, draft, ui, onSent } = personal();
    const saving = Promise.withResolvers<unknown>();
    request
      .mockReturnValueOnce(saving.promise)
      .mockRejectedValueOnce(
        new Error("Changed", { cause: { status: 400, code: "draft_changed" } }),
      )
      .mockResolvedValueOnce(changedDraft());
    await using screen = await render(
      <>
        {ui}
        <ConfirmDialogHost />
      </>,
    );
    using _timers = fakeTimers();
    const editor = screen.getByRole("textbox", { name: "Message" });
    await userEvent.fill(editor, "First copy.");
    await act(() => vi.advanceTimersByTimeAsync(2500));
    await userEvent.fill(editor, "Newest text.");
    const files = screen.container.querySelector<HTMLInputElement>("input[type=file]")!;
    await userEvent.upload(files, new File(["abc"], "local.txt", { type: "text/plain" }));
    const send = screen.getByRole("button", { name: "Send", exact: true });
    await userEvent.click(send);
    expect(request.mock.calls).toHaveLength(1);
    await act(() => {
      if (failure === "lost") saving.reject(new TypeError("Connection lost"));
      else saving.resolve(draft);
    });
    await expect.element(send).toBeDisabled();
    await expect.element(editor).toHaveAttribute("readonly");
    await expect.element(editor).toHaveValue("Newest text.");
    await expect.element(screen.getByRole("button", { name: "Save as new draft" })).toBeVisible();
    if (failure !== "lost") {
      expect(request.mock.calls[1]?.[1]?.body).toMatchObject({
        path: "/gmail/v1/users/me/drafts/draft-1/edit",
        method: "PUT",
        body: { expectedRevision: draft.message.id },
      });
      await userEvent.click(screen.getByText("Review Gmail version"));
      await expect.element(screen.getByText("Edited elsewhere.")).toBeVisible();
      const replace = screen.getByRole("button", { name: "Use Gmail version" });
      await clickButton(replace);
      if (failure === "cancel") {
        await clickButton(page.getByRole("button", { name: "Cancel", exact: true }));
        await expect.element(editor).toHaveValue("Newest text.");
        await expect.element(screen.getByText("local.txt")).toBeVisible();
      } else {
        await clickButton(page.getByRole("button", { name: "Confirm", exact: true }));
        await expect.element(editor).toHaveValue("Edited elsewhere.");
        await expect.element(screen.getByText("new.pdf")).toBeVisible();
        await expect.element(screen.getByText("local.txt")).not.toBeInTheDocument();
      }
    }
    await screen.unmount();
    expect(request.mock.calls).toHaveLength(failure === "lost" ? 1 : 3);
    expect(onSent).not.toHaveBeenCalled();
  },
);

it("discards only the in-flight Gmail reply and cancels the later autosave on unmount", async () => {
  const { request, draft, ui, onClose } = personal({
    placement: "inline",
    seed: {
      to: [{ name: "", email: "customer@example.org" }],
      cc: [],
      subject: "Re: County",
      text: "",
      threadId: "gmail-thread",
    },
  });
  const saving = Promise.withResolvers<unknown>();
  request
    .mockReturnValueOnce(saving.promise)
    .mockResolvedValueOnce({ id: draft.id, discarded: true });
  await using screen = await render(
    <>
      {ui}
      <ConfirmDialogHost />
    </>,
  );
  using _timers = fakeTimers();
  const body = screen.getByRole("textbox", { name: "Message" });
  await userEvent.fill(body, "First reply.");
  await act(() => vi.advanceTimersByTimeAsync(2500));
  await userEvent.fill(body, "Another edit before discarding.");
  await clickButton(screen.getByRole("button", { name: "Discard draft" }));
  await clickButton(page.getByRole("button", { name: "Confirm", exact: true }));
  await act(() => vi.advanceTimersByTimeAsync(2500));
  expect(request).toHaveBeenCalledOnce();
  expect(onClose).not.toHaveBeenCalled();
  await act(() => saving.resolve(draft));
  expect(onClose).toHaveBeenCalledOnce();
  await screen.unmount();
  expect(request.mock.calls).toHaveLength(2);
  expect(request.mock.calls[1]?.[1]?.body).toEqual({
    service: "gmail",
    path: "/gmail/v1/users/me/drafts/draft-1/discard",
    method: "POST",
    body: { expectedRevision: "revision-1", approved: true },
  });
});

it.each(["changed", "lost response"] as const)(
  "rechecks Gmail after a discarded revision is uncertain (%s) without repeating the write",
  async (reason) => {
    const { request, draft, ui, onClose } = personal({ draftMessageId: "revision-1" });
    request.mockResolvedValueOnce({ drafts: [draft] });
    if (reason === "changed") {
      request
        .mockRejectedValueOnce(
          new Error("Changed", { cause: { status: 400, code: "draft_changed" } }),
        )
        .mockResolvedValueOnce(changedDraft());
    } else {
      request.mockRejectedValueOnce(new TypeError("Connection lost")).mockRejectedValueOnce(
        new Error("Missing", {
          cause: { status: 502, code: "provider_error", providerStatus: 404 },
        }),
      );
    }
    await using screen = await render(
      <>
        {ui}
        <ConfirmDialogHost />
      </>,
    );
    using _timers = fakeTimers();
    const editor = screen.getByRole("textbox", { name: "Message" });
    await userEvent.fill(editor, "Unsent local changes");
    await clickButton(screen.getByRole("button", { name: "Discard draft" }));
    await clickButton(page.getByRole("button", { name: "Confirm", exact: true }));
    if (reason === "changed") {
      await expect.element(editor).toHaveValue("Unsent local changes");
      await expect.element(screen.getByRole("button", { name: "Use Gmail version" })).toBeVisible();
      await expect
        .element(screen.getByRole("button", { name: "Send", exact: true }))
        .toBeDisabled();
      expect(onClose).not.toHaveBeenCalled();
    } else {
      expect(onClose).toHaveBeenCalledOnce();
    }
    await act(() => vi.advanceTimersByTimeAsync(2500));
    await screen.unmount();
    expect(request.mock.calls.map(([, options]) => options?.read)).toEqual([true, false, true]);
    expect(request.mock.calls[1]?.[1]?.body).toMatchObject({
      path: "/gmail/v1/users/me/drafts/draft-1/discard",
      body: { expectedRevision: draft.message.id, approved: true },
    });
  },
);

it("reopens the current Gmail body even while the draft list and cached body agree on an old revision", async () => {
  const { request } = setup();
  const email = "me@example.org";
  const id = "aabbcc";
  const message = (revision: string, text: string) => ({
    id: revision,
    threadId: id,
    labelIds: ["DRAFT"],
    payload: {
      headers: [
        { name: "Subject", value: "Checking revisions" },
        { name: "To", value: "customer@example.org" },
      ],
      mimeType: "text/plain",
      body: { data: btoa(text) },
    },
  });
  const cached = { id, historyId: "1", messages: [message("rev1", "Original")] };
  writeMailAccount(email);
  writeThreadBody(email, cached);
  writeThreadList(email, {
    view: { kind: "label", labelId: "DRAFT" },
    threads: [summarizeThread(cached, email)],
    nextPageToken: undefined,
    fetchedAt: 1,
  });
  const list = Promise.withResolvers<unknown>();
  let latest = message("rev2", "Changed elsewhere");
  request.mockImplementation(async (route, options) => {
    if (route === "/api/crm") return { accounts: [], support: null };
    const { path } = options!.body as { path: string };
    if (path.endsWith("/profile")) return { emailAddress: email, historyId: "2" };
    if (path.endsWith("/labels")) return { labels: [] };
    if (path.endsWith("/settings/sendAs")) return { sendAs: [] };
    if (path.endsWith("/threads")) return list.promise;
    if (path.endsWith("/threads/" + id)) return { id, historyId: latest.id, messages: [latest] };
    if (path.endsWith("/messages/" + latest.id)) return latest;
    if (path.endsWith("/drafts")) return { drafts: [{ id: "draft", message: latest }] };
    if (path.endsWith("/drafts/draft/edit")) {
      latest = message("rev3", "Revised locally");
      return { id: "draft", message: latest };
    }
    throw new Error("Unexpected request");
  });
  await using screen = await render(
    <SidebarProvider>
      <MailPage />
    </SidebarProvider>,
    {
      router: "/mail?label=DRAFT&thread=" + id,
    },
  );
  const body = screen.getByRole("textbox", { name: "Message" });
  await expect.element(body).toHaveValue("Changed elsewhere");
  await userEvent.fill(body, "Revised locally");
  await clickButton(screen.getByRole("button", { name: "Close", exact: true }));
  await clickButton(screen.getByRole("button", { name: /Checking revisions/ }));
  await expect.element(body).toHaveValue("Revised locally");
  await act(() => list.resolve({ threads: [{ id }] }));
  await expect.element(body).toHaveValue("Revised locally");
  expect(screen.getByRole("button", { name: "Save as new draft" }).elements()).toHaveLength(0);
  await screen.unmount();
  clearPersonalMailbox();
});

it("opens the current Gmail reply inline when reading a CRM conversation", async () => {
  const { request } = setup();
  await page.viewport(960, 600);
  const email = "me@example.org";
  const id = "aabbcc";
  const subject = "County correspondence";
  const sent = Array.from({ length: 6 }, (_, index) => ({
    id: "sent-" + index,
    threadId: id,
    labelIds: index === 0 ? ["INBOX", "Label_1"] : ["INBOX"],
    payload: {
      headers: [
        { name: "Subject", value: subject },
        { name: "From", value: `Sender ${index + 1} <sender@example.org>` },
        { name: "Message-ID", value: `<mail-${index}@example.org>` },
      ],
      mimeType: "multipart/related",
      parts: [
        {
          mimeType: "text/html",
          body: { data: btoa(`<p>Message ${index + 1}</p><img src="cid:test-photo">`) },
        },
        {
          mimeType: "image/png",
          filename: "image.png",
          headers: [{ name: "Content-ID", value: "<test-photo>" }],
          body: { attachmentId: "test-photo" },
        },
      ],
    },
  }));
  const draftMessage = (revision: string, text: string) => ({
    id: revision,
    threadId: id,
    labelIds: ["DRAFT"],
    payload: {
      headers: [
        { name: "Subject", value: subject },
        { name: "To", value: "sender@example.org" },
      ],
      mimeType: "text/plain",
      body: { data: btoa(text) },
    },
  });
  const cached = { id, historyId: "1", messages: [...sent, draftMessage("rev1", "Old draft")] };
  const draft = { id: "draft", message: draftMessage("rev2", "Current Gmail reply") };
  const current = { ...cached, historyId: "2", messages: [...sent, draft.message] };
  const label = { id: "Label_1", name: "CRM", type: "user" } as const;
  writeMailAccount(email);
  updateMailFolders(email, (folders) => ({ ...folders, labels: new Map([[label.id, label]]) }));
  writeThreadBody(email, cached);
  vi.mocked(queryItemSessions).mockResolvedValue([
    {
      owner: "ana@example.org",
      ownerName: "Ana",
      mine: false,
      private: false,
      status: "idle",
      updatedAt: "2026-03-04T12:34:56Z",
      title: null,
      publicThreadId: "thread:" + "a".repeat(32),
      publicThreadTitle: "Check county",
      threadId: null,
      environmentId: null,
      items: [{ kind: "email", id: "email:mail-0@example.org", title: subject }],
    },
  ]);
  request.mockImplementation(async (route, options) => {
    if (route === "/api/crm") return { accounts: [], support: null };
    const { path } = options!.body as { path: string };
    if (path.endsWith("/profile")) return { emailAddress: email, historyId: "2" };
    if (path.endsWith("/labels")) return { labels: [label] };
    if (path.endsWith("/settings/sendAs")) return { sendAs: [] };
    if (path.endsWith("/threads")) return { threads: [{ id }] };
    if (path.endsWith("/threads/" + id)) return current;
    if (path.endsWith("/drafts")) return { drafts: [draft] };
    if (path.endsWith("/attachments/test-photo"))
      return {
        data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4////fwAJ+wP9KobjigAAAABJRU5ErkJggg==",
      };
    throw new Error("Unexpected request");
  });
  await using screen = await render(
    <div className="flex h-svh overflow-hidden">
      <SidebarProvider>
        <MailPage />
      </SidebarProvider>
    </div>,
    { router: "/mail?thread=" + id },
  );
  const button = (name: string | RegExp) => screen.getByRole("button", { name });
  const body = screen.getByRole("textbox", { name: "Message" });
  await expect.element(body).toHaveValue("Current Gmail reply");
  expect(document.activeElement).not.toBe(body.element());
  for (const index of [1, 5, 6])
    await expect.element(button(new RegExp(`Sender ${index}`))).toBeVisible();
  expect(button(/Sender 2/).query()).toBeNull();
  const images = () =>
    [...document.querySelectorAll<HTMLIFrameElement>('iframe[title="Message body"]')].filter(
      (frame) => frame.contentDocument?.querySelector("img[src]"),
    );
  await vi.waitFor(() => expect(images()).toHaveLength(1));
  expect(button("Show images").query()).toBeNull();
  await userEvent.click(button("Show 3 earlier messages"));
  await userEvent.click(button(/Sender 2/));
  await vi.waitFor(() => expect(images()).toHaveLength(2));
  expect(button("Show images").query()).toBeNull();
  const heading = screen.getByRole("heading", { name: subject, exact: true });
  const linked = screen.getByRole("link", { name: "Open thread · Ana · Check county" });
  await expect.element(linked).toBeVisible();
  const top = heading.element().getBoundingClientRect().top;
  const linkedTop = linked.element().getBoundingClientRect().top;
  const draftTop = body.element().getBoundingClientRect().top;
  body.element().scrollIntoView();
  expect(body.element().getBoundingClientRect().top).toBeLessThan(draftTop);
  expect(heading.element().getBoundingClientRect().top).toBe(top);
  expect(linked.element().getBoundingClientRect().top).toBe(linkedTop);

  await clickButton(button("Close"));
  await expect.element(button("Edit draft")).toBeVisible();
  expect(body.query()).toBeNull();
  expect(
    request.mock.calls.filter(([route, options]) => route === "/api/workspace" && !options?.read),
  ).toEqual([]);
  await screen.unmount();
  clearPersonalMailbox();
});

it("keeps unfinished recipients and replies through refresh and a cancelled Mark as unread", async () => {
  const { request } = setup();
  const email = "me@example.org";
  const id = "aabbcc";
  const message = {
    id: "original",
    historyId: "1",
    threadId: id,
    labelIds: ["INBOX"],
    payload: {
      headers: [
        { name: "From", value: "customer@example.org" },
        { name: "Subject", value: "Question" },
      ],
      mimeType: "text/plain",
      body: { data: btoa("Can you help?") },
    },
  };
  const thread = { id, historyId: "1", messages: [message] };
  writeMailAccount(email);
  writeThreadBody(email, thread);
  let latest = thread;
  request.mockImplementation(async (route, options) => {
    if (route === "/api/crm") return { accounts: [], support: null };
    const { path } = options!.body as { path: string };
    if (path.endsWith("/profile")) return { emailAddress: email, historyId: "1" };
    if (path.endsWith("/labels")) return { labels: [] };
    if (path.endsWith("/settings/sendAs")) return { sendAs: [] };
    if (path.endsWith("/threads")) return { threads: [{ id }] };
    if (path.endsWith("/threads/" + id)) return latest;
    if (path.endsWith("/messages/ab12")) return latest.messages.at(-1);
    throw new Error("Unexpected request");
  });
  await using screen = await render(
    <SidebarProvider>
      <MailPage />
      <ConfirmDialogHost />
    </SidebarProvider>,
    { router: "/mail?thread=" + id },
  );
  await clickButton(screen.getByRole("button", { name: "Reply to customer@example.org" }));
  const body = screen.getByRole("textbox", { name: "Message" });
  await expect.element(body).toHaveValue("");
  await expect
    .element(screen.getByRole("button", { name: "Show quoted text", exact: true }))
    .toHaveAttribute("aria-expanded", "false");
  const to = screen.getByRole("combobox", { name: "To", exact: true });
  await userEvent.fill(body, "My pending reply");
  await userEvent.fill(to, "Unfinished recipient");
  const incoming = { ...message, id: "ab12", historyId: "2" };
  latest = { ...thread, historyId: "2", messages: [message, incoming] };
  await refreshMail();
  expect(readThreadBody(email, id)?.messages?.at(-1)?.id).toBe(incoming.id);
  await expect.element(body).toHaveValue("My pending reply");
  await expect.element(to).toHaveValue("Unfinished recipient");
  await clickButton(screen.getByRole("button", { name: "Close", exact: true }));
  await expect.element(screen.getByText("Check Unfinished recipient.")).toBeVisible();
  await clickButton(screen.getByRole("button", { name: "Mark as unread", exact: true }));
  await clickButton(page.getByRole("button", { name: "Cancel", exact: true }));
  await expect.element(body).toHaveValue("My pending reply");
  await expect.element(to).toHaveValue("Unfinished recipient");
  expect(
    request.mock.calls.filter(([route, options]) => route === "/api/workspace" && !options?.read),
  ).toHaveLength(0);
  await screen.unmount();
  clearPersonalMailbox();
});

it("preserves a reply between local threads and blocks an environment switch after a failed save", async () => {
  const { request, draft, ui, onClose } = personal();
  request.mockResolvedValueOnce(draft);
  const host = {
    environmentId: EnvironmentId.make("local"),
    surfaceId: "panther:mail",
    section: "mail",
    href: "/mail",
    active: true,
    threadRef: null,
    composerDraftTarget: null,
    navigateHref: vi.fn(),
    setTitle: vi.fn(),
  } as const;
  const root = createRootRoute();
  const chat = createRoute({
    id: "_chat",
    getParentRoute: () => root,
    component: () => (
      <PantherPanelHostContext value={host}>
        {ui}
        <ConfirmDialogHost />
      </PantherPanelHostContext>
    ),
  });
  const thread = createRoute({ getParentRoute: () => chat, path: "$environmentId/$threadId" });
  const history = createMemoryHistory({ initialEntries: ["/local/one"] });
  const router = createRouter({
    routeTree: root.addChildren([chat.addChildren([thread])]),
    history,
  });
  await using screen = await render(<RouterProvider router={router} />, { router: false });
  const body = screen.getByRole("textbox", { name: "Message" });
  const to = screen.getByRole("combobox", { name: "To", exact: true });
  await userEvent.fill(body, "My pending reply");
  await userEvent.fill(to, "Unfinished recipient");
  await act(() => history.push("/local/two"));
  expect(history.location.pathname).toBe("/local/two");
  await expect.element(body).toHaveValue("My pending reply");
  expect(onClose).not.toHaveBeenCalled();
  await act(() => history.push("/remote/one"));
  await expect.element(screen.getByText("Check Unfinished recipient.")).toBeVisible();
  expect(history.location.pathname).toBe("/local/two");
  await act(() => history.push("/remote/one"));
  await clickButton(page.getByRole("button", { name: "Cancel", exact: true }));
  expect(history.location.pathname).toBe("/local/two");
  await expect.element(body).toHaveValue("My pending reply");
  expect(request).not.toHaveBeenCalled();
  await userEvent.fill(to, "");
  await act(() => history.push("/remote/one"));
  expect(history.location.pathname).toBe("/remote/one");
  expect(request).toHaveBeenCalledOnce();
  expect(onClose).toHaveBeenCalledOnce();
});

it("keeps the workspace tab mounted across both phases of Send and reports a lost response", async () => {
  const { request, draft, ui } = personal();
  const creating = Promise.withResolvers<unknown>();
  const sending = Promise.withResolvers<unknown>();
  request.mockReturnValueOnce(creating.promise).mockReturnValueOnce(sending.promise);
  const environmentId = EnvironmentId.make("local");
  const surfaceId = "panther:mail";
  const owner = scopeThreadRef(environmentId, ThreadId.make("send"));
  const store = useRightPanelStore.getState();
  store.openPanther(owner, { section: "mail", href: "/mail" });
  const mailTab = () =>
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, owner).surfaces.find(
      (surface) => surface.id === surfaceId,
    );
  const removed = vi.fn();
  const blocked = vi.fn();
  const close = () => beforeWorkspaceClose(environmentId, [{ id: surfaceId }], removed, blocked);
  await using screen = await render(
    <PantherPanelHostContext
      value={{
        environmentId,
        surfaceId,
        section: "mail",
        href: "/mail",
        active: true,
        threadRef: null,
        composerDraftTarget: null,
        navigateHref: vi.fn(),
        setTitle: vi.fn(),
      }}
    >
      {ui}
    </PantherPanelHostContext>,
  );
  await clickButton(screen.getByRole("button", { name: "Send", exact: true }));
  await act(close);
  expect(blocked).toHaveBeenCalledWith(surfaceId);
  await act(() => store.updatePantherSurface(owner, surfaceId, { href: "/mail?thread=new" }));
  expect(mailTab()).toMatchObject({ href: "/mail" });
  await act(() => creating.resolve(draft));
  await act(close);
  expect(blocked).toHaveBeenCalledTimes(2);
  await act(() => store.openPanther(owner, { section: "mail", href: "/mail?thread=other" }));
  expect(mailTab()).toMatchObject({ href: "/mail" });
  expect(removed).not.toHaveBeenCalled();
  await act(() => sending.reject(new Error("Connection lost")));
  await expect.element(screen.getByText(/Delivery wasn’t confirmed/)).toBeVisible();
  await act(close);
  expect(removed).toHaveBeenCalledOnce();
  await screen.unmount();
  store.closeSurface(owner, surfaceId);
});

it("discards only the selected Gmail revision from the Drafts list and keeps the conversation", async () => {
  await page.viewport(1280, 800);
  const { request } = setup();
  const draft = changedDraft();
  const account = "me@example.org";
  const id = draft.message.threadId;
  const original = {
    id: "original",
    threadId: id,
    labelIds: ["INBOX"],
    payload: {
      headers: [
        { name: "Subject", value: "County inquiry" },
        { name: "From", value: "customer@example.org" },
      ],
      mimeType: "text/plain",
      body: { data: btoa("Original question") },
    },
  };
  const thread = { id, historyId: "1", messages: [original, draft.message] };
  writeMailAccount(account);
  writeThreadBody(account, thread);
  let discarded = false;
  request.mockImplementation(async (route, options) => {
    if (route === "/api/crm") return { accounts: [], support: null };
    const { path } = options!.body as { path: string };
    if (path.endsWith("/profile")) return { emailAddress: account, historyId: "1" };
    if (path.endsWith("/settings/sendAs")) return { sendAs: [] };
    if (path.endsWith("/labels")) return { labels: [] };
    if (path.endsWith("/threads")) return { threads: discarded ? [] : [{ id }] };
    if (path.endsWith("/threads/" + id)) return thread;
    if (path.endsWith("/drafts")) return { drafts: [draft] };
    if (path.endsWith("/discard")) {
      discarded = true;
      return { id: draft.id, discarded };
    }
    throw new Error("Unexpected request");
  });
  await using screen = await render(
    <SidebarProvider>
      <MailPage />
      <ConfirmDialogHost />
    </SidebarProvider>,
    { router: "/mail?label=DRAFT" },
  );
  await userEvent.hover(screen.getByRole("button", { name: /County inquiry/ }));
  await clickButton(screen.getByRole("button", { name: "Discard draft" }));
  await clickButton(page.getByRole("button", { name: "Confirm", exact: true }));
  await expect.element(screen.getByText("No drafts")).toBeVisible();
  const writes = request.mock.calls.filter(
    ([route, options]) => route === "/api/workspace" && !options?.read,
  );
  expect(writes.map(([, options]) => options?.body)).toEqual([
    {
      service: "gmail",
      path: "/gmail/v1/users/me/drafts/draft-1/discard",
      method: "POST",
      body: { expectedRevision: draft.message.id, approved: true },
    },
  ]);
  expect(readThreadBody(account, id)?.messages).toEqual([original]);
  await screen.unmount();
  clearPersonalMailbox();
});

it("keeps typed addresses private across recipients, Support and mailbox changes", async () => {
  const { request } = setup();
  const email = "employee@example.org";
  writeMailAccount(email);
  const contact = { name: "From", value: "Mira Woods <private@example.org>" };
  writeThreadBody(email, {
    id: "inbox",
    messages: [
      {
        id: "sent",
        threadId: "inbox",
        labelIds: ["SENT"],
        payload: {
          headers: [
            { name: "Cc", value: "Lee Smith <other@example.com>" },
            { name: "Bcc", value: "secret-copy@example.org" },
          ],
        },
      },
      {
        id: "draft",
        threadId: "inbox",
        labelIds: ["DRAFT"],
        payload: { headers: [{ name: "To", value: "secret-draft@example.org" }] },
      },
    ],
  });
  writeThreadList(email, {
    view: { kind: "label", labelId: "INBOX" },
    threads: [
      summarizeThread(
        {
          id: "inbox",
          messages: [
            { id: "m", threadId: "inbox", labelIds: ["INBOX"], payload: { headers: [contact] } },
          ],
        },
        email,
      ),
    ],
    nextPageToken: undefined,
    fetchedAt: 1,
  });
  vi.mocked(usePeople).mockReturnValue(
    new Map([["sam@example.org", { name: "Sam Lee", photo: undefined }]]),
  );
  function Editor() {
    const [fields, setFields] = useState({ to: "", cc: "", bcc: "hidden@example.org" });
    return (
      <ComposerRecipients
        myEmail={email}
        fields={fields}
        readOnly={false}
        onChange={(change) => setFields((current) => ({ ...current, ...change }))}
      />
    );
  }
  await using screen = await render(<Editor />);
  const field = (name: string) => screen.getByRole("combobox", { name, exact: true });
  const clipboardData = new DataTransfer();
  clipboardData.setData(
    "text/plain",
    "=?UTF-8?Q?old.alias=40example.org=2C?=\r\n =?UTF-8?Q?_B=C3=A9rnard?= <real@example.org>\n another@example.org",
  );
  await act(() => {
    field("To")
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
  });
  expect(
    screen
      .getByRole("button", { name: /^Remove .* from To$/ })
      .elements()
      .map((button) => button.getAttribute("aria-label")),
  ).toEqual(["Remove real@example.org from To", "Remove another@example.org from To"]);
  await userEvent.type(field("To"), "sam le");
  await expect.element(page.getByRole("option", { name: /Sam Lee/ })).toBeVisible();
  await userEvent.keyboard("{Enter}");
  await expect
    .element(screen.getByRole("button", { name: "Remove sam@example.org from To" }))
    .toBeVisible();
  await userEvent.fill(field("Cc"), "private@");
  await expect.element(page.getByRole("option", { name: /Mira Woods/ })).toBeVisible();
  await userEvent.click(page.getByRole("option", { name: /Mira Woods/ }));
  await expect
    .element(screen.getByRole("button", { name: "Remove private@example.org from Cc" }))
    .toBeVisible();
  await userEvent.fill(field("To"), 'HIDDEN@example.org; "Ray, Jo" <jo@example.org>,');
  await expect
    .element(screen.getByRole("button", { name: "Remove jo@example.org from To" }))
    .toBeVisible();
  expect(
    screen.getByRole("button", { name: /Remove hidden@example.org/i }).elements(),
  ).toHaveLength(1);
  await expect
    .element(screen.getByRole("button", { name: "Remove hidden@example.org from Bcc" }))
    .toBeVisible();
  await userEvent.fill(field("Bcc"), "secret-");
  expect(page.getByRole("option").elements()).toHaveLength(0);
  await userEvent.fill(field("Bcc"), "other@");
  await expect.element(page.getByRole("option", { name: /Lee Smith/ })).toBeVisible();
  await userEvent.keyboard("{Enter}");
  await expect
    .element(screen.getByRole("button", { name: "Remove other@example.com from Bcc" }))
    .toBeVisible();
  await userEvent.keyboard("{Backspace}");
  expect(
    screen.getByRole("button", { name: "Remove other@example.com from Bcc" }).elements(),
  ).toHaveLength(0);
  await userEvent.type(field("Cc"), "other@example.co");
  await userEvent.keyboard("{Enter}");
  await expect
    .element(screen.getByRole("button", { name: "Remove other@example.co from Cc" }))
    .toBeVisible();
  await screen.rerender(
    <SupportComposer sender="support@example.org" draftId={null} reply={null} onClose={vi.fn()} />,
  );
  const supportTo = page.getByRole("combobox", { name: "To", exact: true });
  await userEvent.fill(supportTo, "Mira");
  expect(page.getByRole("option", { name: /Mira Woods/ }).elements()).toHaveLength(0);
  await userEvent.fill(supportTo, "sam");
  await userEvent.click(page.getByRole("option", { name: /Sam Lee/ }));
  await expect
    .element(page.getByRole("button", { name: "Remove sam@example.org from To" }))
    .toBeVisible();
  await screen.rerender(<Editor />);
  await userEvent.fill(field("Bcc"), "Mira");
  await expect.element(page.getByRole("option", { name: /Mira Woods/ })).toBeVisible();
  await act(clearPersonalMailbox);
  await expect.element(page.getByRole("option", { name: /Mira Woods/ })).not.toBeInTheDocument();
  expect(request).not.toHaveBeenCalled();
});

it("cancels cached mailbox reads on Google disconnect and ignores a late response", async () => {
  const { request } = setup();
  const email = "employee@example.org";
  const loading = Promise.withResolvers<unknown>();
  request
    .mockResolvedValueOnce({ emailAddress: email, historyId: "123" })
    .mockReturnValueOnce(loading.promise);
  await currentMailbox();
  expect(readMailAccount()).toBe(email);
  const promise = loadThreadBody(email, "thread");
  clearPersonalMailbox();
  loading.resolve({ id: "thread", messages: [] });
  await expect(promise).rejects.toMatchObject({ name: "AbortError" });
  expect(readMailAccount()).toBeUndefined();
  expect(readThreadBody(email, "thread")).toBeUndefined();
});

it("keeps background refresh to the inbox on a changed Gmail history ID", async () => {
  const { request } = setup();
  request
    .mockResolvedValueOnce({ emailAddress: "employee@example.org", historyId: "123" })
    .mockResolvedValueOnce({ threads: [] });
  await syncMailInBackground();
  await syncMailInBackground("123");
  expect(request.mock.calls.map(([, options]) => options?.body)).toEqual([
    { service: "gmail", path: "/gmail/v1/users/me/profile" },
    {
      service: "gmail",
      path: "/gmail/v1/users/me/threads",
      query: expect.objectContaining({ labelIds: ["INBOX"] }),
    },
  ]);
  clearPersonalMailbox();
});

it("keeps the Mail badge for an unread inbox across tab visits and clears it on read or disconnect", async () => {
  setup();
  const email = "employee@example.org";
  writeMailAccount(email);
  const row = summarizeThread(
    {
      id: "a1",
      messages: [{ id: "b1", threadId: "a1", internalDate: "1", labelIds: ["INBOX", "UNREAD"] }],
    },
    email,
  );
  writeThreadList(email, {
    view: { kind: "label", labelId: "INBOX" },
    threads: [row],
    fetchedAt: 1,
    nextPageToken: undefined,
  });
  await using screen = await render(
    <WorkspaceBadges>
      <PantherTabBadge section="mail" />
    </WorkspaceBadges>,
    { router: "/home" },
  );
  const dot = screen.getByText(/Unread mail/);
  await expect.element(dot).toBeInTheDocument();
  await screen.router!.navigate({ to: "/mail" });
  await screen.router!.navigate({ to: "/slack" });
  await expect.element(dot).toBeInTheDocument();
  await act(() => patchCachedThread(email, "a1", { add: [], remove: ["UNREAD"] }));
  await expect.element(dot).not.toBeInTheDocument();
  await act(() => patchCachedThread(email, "a1", { add: ["UNREAD"], remove: [] }));
  await expect.element(dot).toBeInTheDocument();
  await act(clearPersonalMailbox);
  await expect.element(dot).not.toBeInTheDocument();
});

it("keeps label branches collapsed, browses the exact label and restores only keyboard highlights", async () => {
  await page.viewport(1280, 800);
  const { request } = setup();
  const labels = [
    { id: "Label_3", name: "TitleCat/Feedback/Ohio" },
    { id: "Label_1", name: "TitleCat" },
    { id: "Label_2", name: "TitleCat/Feedback", labelListVisibility: "labelHide" },
    { id: "Label_4", name: "TitleCat/Feedback/Florida" },
  ].map((label) => ({ ...label, type: "user" }));
  const url =
    "https://app.titlecat.com/title-commitments/00000000-0000-4000-8000-000000000042/12-example-rd";
  request.mockImplementation(async (route, options) => {
    if (route === "/api/crm") return { accounts: [], support: null };
    const { path } = options!.body as { path: string };
    if (path.endsWith("/profile")) return { emailAddress: "me@example.org", historyId: "1" };
    if (path.endsWith("/settings/sendAs")) return { sendAs: [] };
    if (path.endsWith("/labels")) return { labels };
    const id = path.split("/").at(-1)!;
    if (path.includes("/labels/")) return { id, threadsUnread: id === "Label_3" ? 7 : 0 };
    if (path.endsWith("/threads"))
      return {
        threads: [
          { id: "a1", historyId: "1" },
          { id: "b2", historyId: "1" },
        ],
      };
    return {
      id,
      historyId: "1",
      messages: [
        {
          id,
          threadId: id,
          labelIds: ["INBOX", "Label_3"],
          payload: {
            headers: [
              { name: "Subject", value: "Report " + id },
              { name: "From", value: "sender@example.org" },
            ],
            mimeType: "text/plain",
            body: { data: btoa("View title commitment: " + url + ".") },
          },
        },
      ],
    };
  });
  await using screen = await render(
    <SidebarProvider>
      <MailPage />
    </SidebarProvider>,
    { router: "/mail" },
  );
  const button = (name: string) => screen.getByRole("button", { name, exact: true });
  await expect.element(button("Expand TitleCat")).toBeVisible();
  expect(button("TitleCat/Feedback").query()).toBeNull();
  await userEvent.click(button("Expand TitleCat"));
  const branch = button("TitleCat/Feedback");
  await expect.element(branch).toHaveAttribute("aria-expanded", "false");
  await userEvent.click(branch);
  const ohio = button("TitleCat/Feedback/Ohio, 7 unread");
  await expect.element(ohio.getByText("Ohio")).toBeVisible();
  await userEvent.click(ohio);
  await expect.element(ohio).toHaveAttribute("aria-current", "page");
  expect(screen.router?.state.location.search).toMatchObject({ label: "Label_3" });
  await userEvent.click(button("Collapse TitleCat"));
  expect(ohio.query()).toBeNull();
  await userEvent.click(button("TitleCat"));
  await expect.element(button("TitleCat")).toHaveAttribute("aria-current", "page");
  expect(screen.router?.state.location.search).toMatchObject({ label: "Label_1" });
  await userEvent.click(button("Inbox"));
  const first = screen.getByRole("button", { name: /Report a1/ });
  await expect.element(first).toBeVisible();
  const row = () => first.element().closest("li")!;
  const background = getComputedStyle(row()).backgroundColor;
  const actions = () => row().querySelector<HTMLButtonElement>('[aria-label="Archive"]');
  await userEvent.click(first);
  await expect.element(screen.getByRole("link", { name: url })).toHaveAttribute("href", url);
  await userEvent.click(button("Labels"));
  await userEvent.hover(page.getByRole("menuitem", { name: "TitleCat", exact: true }));
  await userEvent.hover(page.getByRole("menuitem", { name: "Feedback", exact: true }));
  await expect
    .element(page.getByRole("menuitemcheckbox", { name: "Ohio" }))
    .toHaveAttribute("aria-checked", "true");
  await expect
    .element(page.getByRole("menuitemcheckbox", { name: "Florida" }))
    .toHaveAttribute("aria-checked", "false");
  await userEvent.keyboard("{Escape}{Escape}{Escape}");
  await userEvent.click(button("Back to Inbox"));
  await expect.element(first).toHaveFocus();
  await userEvent.hover(button("Inbox"));
  expect(getComputedStyle(row()).backgroundColor).toBe(background);
  expect(actions()?.checkVisibility()).toBe(false);
  await userEvent.keyboard("{ArrowDown}");
  await expect.element(screen.getByRole("button", { name: /Report b2/ })).toHaveFocus();
  await userEvent.keyboard("{ArrowUp}");
  expect(actions()?.checkVisibility()).toBe(true);
});

it("reads a preloaded conversation without downloading an inline logo until Show images", async () => {
  const { request } = setup();
  const email = "me@example.org";
  const logo = Promise.withResolvers<{ data: string }>();
  const started = vi.fn();
  const formats: string[] = [];
  const threads = Array.from({ length: 8 }, (_, i) => ({ id: "aa" + i, historyId: "1" }));
  request.mockImplementation(async (route, options) => {
    if (route === "/api/crm") return { accounts: [], support: null };
    const { path, query } = options!.body as {
      path: string;
      query?: { format?: string; q?: string; labelIds?: string[] };
    };
    if (path.endsWith("/profile")) return { emailAddress: email, historyId: "1" };
    if (path.endsWith("/settings/sendAs"))
      return { sendAs: [{ sendAsEmail: email, isPrimary: true }] };
    if (path.endsWith("/labels")) return { labels: [] };
    if (path.endsWith("/threads"))
      return { threads: query?.labelIds?.[0] === "INBOX" && !query.q ? threads : [] };
    if (path.endsWith("/attachments/logo")) {
      started();
      return logo.promise;
    }
    const id = path.split("/").at(-1)!;
    if (!threads.some((thread) => thread.id === id)) throw new Error("Unexpected request");
    if (id === "aa6" && query?.format) formats.push(query.format);
    return {
      id,
      historyId: "1",
      messages: [
        {
          id,
          threadId: id,
          labelIds: ["INBOX"],
          payload: {
            headers: [
              { name: "Subject", value: "Correspondence " + id },
              { name: "From", value: "sender@example.org" },
            ],
            mimeType: "multipart/related",
            parts: [
              {
                mimeType: "text/html",
                body: { data: btoa('<p>Already readable</p><img src="cid:signature">') },
              },
              {
                mimeType: "image/png",
                filename: "logo.png",
                headers: [{ name: "Content-ID", value: "<signature>" }],
                body: { attachmentId: "logo" },
              },
            ],
          },
        },
      ],
    };
  });
  await using screen = await render(
    <SidebarProvider>
      <MailPage />
    </SidebarProvider>,
    { router: "/mail" },
  );
  await vi.waitFor(() => expect(readThreadBody(email, "aa6")).toBeDefined());
  expect(started).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: /Correspondence aa6/ }));
  const content = () =>
    document.querySelector<HTMLIFrameElement>('iframe[title="Message body"]')?.contentDocument
      ?.body;
  await vi.waitFor(() => {
    expect(content()?.textContent).toContain("Already readable");
    expect(content()?.ownerDocument.readyState).toBe("complete");
  });
  expect(formats.filter((format) => format === "full")).toHaveLength(1);
  const prior = formats.length;
  await refreshMail(content()!);
  await vi.waitFor(() => expect(formats.slice(prior)).toContain("metadata"));
  expect(formats.filter((format) => format === "full")).toHaveLength(1);
  expect(started).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "Show images" }));
  await vi.waitFor(() => expect(started).toHaveBeenCalledOnce());
  logo.resolve({ data: "" });
  await logo.promise;
});

it("shows one linked thread in both Gmail views when only replies are accessible", async () => {
  const { request } = setup();
  const id = "aabbcc";
  const messages = ["late", "latest"].map((name, index) => ({
    id: String(index + 1),
    threadId: id,
    labelIds: ["INBOX"],
    payload: {
      headers: [
        { name: "Subject", value: "County inquiry" },
        { name: "From", value: index === 0 ? "customer@example.org" : "alias@example.org" },
        { name: "Reply-To", value: "County Desk <group@example.org>" },
        {
          name: "To",
          value:
            index === 0
              ? "group@example.org, alias@example.org"
              : "me@example.org, alias@example.org",
        },
        { name: "Cc", value: index === 0 ? "colleague@example.org" : "ME@example.org" },
        { name: "References", value: "<root@example.org> <unseen@example.org>" },
        { name: "Message-ID", value: `<${name}@example.org>` },
      ],
      mimeType: "text/plain",
      body: { data: btoa("Private body") },
    },
  }));
  request.mockImplementation(async (route, options) => {
    if (route === "/api/crm") return { accounts: [], support: null };
    const body = options?.body as { path: string; query?: { q?: string } };
    if (body.path.endsWith("/profile")) return { emailAddress: "me@example.org", historyId: "1" };
    if (body.path.endsWith("/settings/sendAs")) {
      return {
        sendAs: [
          { sendAsEmail: "me@example.org", isPrimary: true },
          { sendAsEmail: "alias@example.org", verificationStatus: "accepted" },
        ],
      };
    }
    if (body.path.endsWith("/labels")) return { labels: [] };
    if (body.path.endsWith("/threads")) return { threads: body.query?.q ? [] : [{ id }] };
    if (body.path.endsWith("/threads/" + id)) return { id, historyId: "1", messages };
    throw new Error("Unexpected request");
  });
  const query = vi.mocked(queryItemSessions).mockResolvedValue([
    {
      owner: "ana@example.org",
      ownerName: "Ana",
      mine: false,
      private: false,
      status: "idle",
      updatedAt: "2026-03-04T12:34:56Z",
      title: null,
      publicThreadId: "thread:" + "a".repeat(32),
      publicThreadTitle: "Check county",
      threadId: null,
      environmentId: null,
      items: ["late", "latest"].map((name) => ({
        kind: "email",
        id: `email:${name}@example.org`,
        title: "Email",
      })),
    },
  ]);
  await using screen = await render(
    <SidebarProvider>
      <MailPage />
    </SidebarProvider>,
    { router: "/mail" },
  );
  const linked = screen.getByRole("link", { name: "Open thread · Ana · Check county" });
  await expect.element(linked).toBeVisible();
  expect(query).toHaveBeenCalledTimes(1);
  expect(query.mock.calls[0]?.[0]).toEqual([
    "email:root@example.org",
    "email:latest@example.org",
    "email:late@example.org",
  ]);
  const rechecking = Promise.withResolvers<void>();
  const rechecked = Promise.withResolvers<Awaited<ReturnType<typeof queryItemSessions>>>();
  query.mockImplementationOnce(() => {
    rechecking.resolve();
    return rechecked.promise;
  });
  await userEvent.click(screen.getByText("County inquiry", { exact: true }));
  await expect
    .element(
      screen.getByRole("region", { name: "Reading pane" }).getByRole("link", {
        name: "Open thread · Ana · Check county",
      }),
    )
    .toBeVisible();
  await expect.element(linked).toBeVisible();
  await rechecking.promise;
  expect(query).toHaveBeenCalledTimes(2);
  expect(query.mock.calls[1]?.[0]).toEqual(query.mock.calls[0]?.[0]);
  rechecked.resolve([]);
  await expect.element(linked).not.toBeInTheDocument();
  await expect.element(linked).toBeVisible();
  expect(query.mock.calls[2]?.[0]).toEqual(["email:latest@example.org", "email:late@example.org"]);
  await expect.element(screen.getByRole("button", { name: "Reply to County Desk" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Reply all" }).elements()).toHaveLength(0);
  const more = screen.getByRole("button", { name: "More actions" });
  await userEvent.click(more);
  const replyAll = page.getByRole("menuitem", { name: "Reply all" });
  await expect.element(page.getByRole("menuitem", { name: "Forward" })).toBeVisible();
  expect(replyAll.elements()).toHaveLength(0);
  await userEvent.keyboard("{Escape}");
  await userEvent.click(screen.getByRole("button", { name: /customer@example.org/ }).first());
  await userEvent.click(more.first());
  await userEvent.click(replyAll);
  await expect
    .element(screen.getByRole("button", { name: "Remove group@example.org from To" }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Remove colleague@example.org from Cc" }))
    .toBeVisible();
  expect(screen.getByRole("button", { name: /Remove alias@example.org/ }).elements()).toHaveLength(
    0,
  );
  await screen.unmount();
  clearPersonalMailbox();
});

it("rechecks an open Mail page on Google reconnect and clears it on disconnect without a profile loop", async () => {
  await page.viewport(1280, 800);
  const { request } = setup();
  const email = "employee@example.org";
  let connected = false;
  const disconnectedRead = vi.fn();
  request.mockImplementation(async (route, options) => {
    if (route === "/api/crm") return { accounts: [], support: null };
    const body = options?.body as { path: string };
    if (body.path.endsWith("/profile")) {
      if (connected) return { emailAddress: email, historyId: "123" };
      disconnectedRead();
      throw new Error("Connect Google first.", { cause: { status: 409, code: "not_connected" } });
    }
    if (body.path.endsWith("/labels")) return { labels: [] };
    if (body.path.endsWith("/threads")) return { threads: [] };
    throw new Error("Unexpected request");
  });
  await using screen = await render(
    <SidebarProvider>
      <MailPage />
    </SidebarProvider>,
    { router: "/mail" },
  );
  const disconnected = screen.getByRole("button", { name: "Connect Google" });
  await expect.element(disconnected).toBeVisible();
  const inbox = screen.getByRole("button", { name: "Inbox", exact: true });
  expect(inbox.query()).toBeNull();
  expect(screen.getByRole("button", { name: "Support", exact: true }).query()).toBeNull();
  await expect.element(screen.getByRole("button", { name: "All CRM mail" })).toBeVisible();
  connected = true;
  await act(clearPersonalMailbox);
  await expect.element(screen.getByText(email)).toBeVisible();
  await expect.element(inbox).toBeVisible();
  connected = false;
  await act(clearPersonalMailbox);
  await expect.element(disconnected).toBeVisible();
  expect(readMailAccount()).toBeUndefined();
  expect(inbox.query()).toBeNull();
  expect(disconnectedRead).toHaveBeenCalledTimes(2);
});

it("resumes a saved Support reply on the same thread with only authorized case links", async () => {
  await page.viewport(390, 844);
  const { request, draft } = setup();
  const sender = "support@example.org";
  const companyId = "00000000-0000-4000-8000-000000000033";
  const issueId = "00000000-0000-4000-8000-000000000034";
  const threadPath = `/shared-mail/threads/${draft.thread_id}`;
  const route = `/mail?mailbox=support&thread=${draft.thread_id}`;
  const message = {
    id: draft.reply_to,
    subject: "County",
    date: 1,
    from: draft.to,
    to: sender,
    cc: "",
    reply_to: "",
    can_reply: true,
    snippet: "Can you help me?",
  };
  const entry = {
    id: "00000000-0000-4000-8000-000000000032",
    status: "needs_reply",
    ownerId: "employee@example.org",
    mine: true,
    version: 4,
    companyId,
    companyName: "Pine County",
    issueIds: [issueId],
    issues: [{ id: issueId, identifier: "TC-72", title: "County delivery" }],
    lastKitAction: { action: "note_added", occurredAt: "2026-09-10T09:00:00Z" },
  };
  let saved: string | null = null;
  let visible = true;
  request.mockImplementation(async (path, options) => {
    if (path === "/api/crm") {
      const body = options?.body as { path: string };
      if (body.path === "/shared-mail/accounts") return { accounts: [], support: sender };
      if (body.path === "/shared-mail/threads")
        return { account: { email: sender, can_compose: true }, threads: [], next_page: "" };
      if (body.path === threadPath)
        return {
          id: draft.thread_id,
          messages: [message],
          next_page: "",
          ...(visible
            ? {
                case: entry,
                replyDrafts: saved
                  ? [
                      {
                        id: saved,
                        replyToActivityId: draft.reply_to,
                        subject: draft.subject,
                        pending: false,
                        updatedAt: "2026-09-10T10:00:00Z",
                      },
                    ]
                  : [],
              }
            : {}),
        };
      if (body.path === `/shared-mail/messages/${draft.reply_to}`)
        return { body: "Can you help me?", attachments: [], truncated: false };
    }
    if (path.startsWith("/api/support-mail/drafts/")) {
      if (options?.method === "PUT") saved = (options.body as { requestId: string }).requestId;
      if (saved && path === `/api/support-mail/drafts/${saved}`) return { ...draft, id: saved };
    }
    throw new Error("Unexpected request");
  });
  await using screen = await render(
    <SidebarProvider>
      <MailPage />
    </SidebarProvider>,
    { router: route },
  );
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await expect.element(screen.getByText("Assigned to you")).toBeVisible();
  await expect.element(screen.getByText(/Kit added a note/)).toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: "Pine County" }))
    .toHaveAttribute("href", `/crm/companies/${companyId}`);
  await expect
    .element(screen.getByRole("link", { name: /TC-72/ }))
    .toHaveAttribute("href", `/crm/issues/${issueId}`);
  await expect
    .element(screen.getByRole("link", { name: "Kit status" }))
    .toHaveAttribute("href", "/home?view=automations");
  await clickButton(button("Reply"));
  const body = page.getByRole("textbox", { name: "Message" });
  await userEvent.fill(body, draft.body);
  await clickButton(button("Save and close"));
  await expect.element(button("Resume draft")).toBeVisible();
  expect(button("Help me write").elements()).toHaveLength(0);
  expect(button("Reply").elements()).toHaveLength(0);
  await clickButton(button("Resume draft"));
  await expect.element(body).toHaveValue(draft.body);
  expect(screen.router?.state.location.href).toBe(route);
  expect(request.mock.calls.filter(([, options]) => options?.method === "PUT")).toHaveLength(1);
  expect(
    request.mock.calls.some(([path]) => path.endsWith("/send") || path.startsWith("/api/work")),
  ).toBe(false);
  await clickButton(button("Close").first());
  await expect.element(button("Resume draft")).toBeVisible();
  visible = false;
  await clickButton(button("Refresh"));
  await expect.element(screen.getByText("Can you help me?")).toBeVisible();
  expect(screen.getByRole("link", { name: "Pine County" }).elements()).toHaveLength(0);
  expect(screen.getByRole("button", { name: "Resume draft" }).elements()).toHaveLength(0);
});

it("claims before drafting, reviews only this case’s Kit note and rechecks delivery before attaching", async () => {
  const { request, draft } = setup();
  const mailbox = "help@example.org";
  const id = "00000000-0000-4000-8000-000000000033";
  const message = {
    id: draft.reply_to,
    subject: "County",
    date: 1,
    from: draft.to,
    to: mailbox,
    cc: "Support@example.org",
    support_aliases: ["support@example.org"],
    reply_to: "",
    can_reply: true,
    snippet: "Help?",
    body: "Need a copy.",
    files: [],
    truncated: false,
  };
  const note = {
    caseId: id,
    version: 1,
    createdAt: "2026-09-10T09:00:00Z",
    body: "Kit reply draft — NOT SENT\nTo: customer@example.org\n\nHere is a copy.",
  };
  let mine = false;
  let deliveryPending = false;
  request.mockImplementation(async (path, options) => {
    const body = options?.body as { path: string; query?: { include?: string } };
    if (path === "/api/work/support/" + id) {
      expect(body).toEqual({ version: 1, action: "claim" });
      mine = true;
    }
    const item = {
      id,
      version: mine ? 2 : 1,
      mine,
      status: "needs_reply",
      ownerId: mine ? "me@example.org" : null,
      subject: message.subject,
      threadId: draft.thread_id,
      lastKitAction: null,
      companyId: null,
      awaitingTriageSince: null,
      deliveryIssueAt: null,
      lastInboundAt: null,
      lastMessageAt: null,
      lastOutboundAt: null,
      nextActionDue: null,
      resolvedAt: null,
      updatedAt: note.createdAt,
    };
    if (path === "/api/work/support/" + id) return { case: item };
    if (body.path === "/shared-mail/accounts") return { accounts: [], support: mailbox };
    if (body.path === "/shared-mail/threads")
      return { account: { email: mailbox, can_compose: true }, threads: [], next_page: "" };
    if (body.path === "/shared-mail/threads/" + draft.thread_id) {
      const page = { id: draft.thread_id, messages: [message], next_page: "" };
      if (body.query?.include === "text") return page;
      const kitReplyNote = deliveryPending ? { ...note, caseId: "different" } : note;
      return { ...page, case: { ...item, kitReplyNote, deliveryPending } };
    }
    if (body.path === "/shared-mail/messages/" + message.id)
      return { body: message.body, attachments: [], truncated: false };
    throw new Error("Unexpected request");
  });
  await using screen = await render(
    <SidebarProvider>
      <MailPage />
    </SidebarProvider>,
    { router: "/mail?mailbox=support&thread=" + draft.thread_id },
  );
  const button = (name: string) => screen.getByRole("button", { name, exact: true });
  await expect.element(screen.getByText(/Claim this case to reply/)).toBeVisible();
  expect(button("Help me write").elements()).toHaveLength(0);
  expect(button("Reply all").elements()).toHaveLength(0);
  await userEvent.click(screen.getByText(/Review Kit’s proposed reply/));
  await expect.element(screen.getByText(/Here is a copy/)).toBeVisible();
  expect(screen.getByText(/Earlier case version/).elements()).toHaveLength(0);
  await clickButton(button("Claim"));
  await expect.element(screen.getByText(/Earlier case version/)).toBeVisible();
  await expect.element(button("Reply")).toBeVisible();
  expect(button("Reply all").elements()).toHaveLength(0);
  deliveryPending = true;
  await clickButton(button("Help me write"));
  await expect.element(screen.getByText(/Refresh mail before drafting/)).toBeVisible();
  expect(openDraft).not.toHaveBeenCalled();
  await refreshMail();
  await expect.element(screen.getByText(/Ask the sender to check delivery/)).toBeVisible();
  expect(button("Help me write").elements()).toHaveLength(0);
  expect(button("Reply").elements()).toHaveLength(0);
  expect(screen.getByText(/Here is a copy/).elements()).toHaveLength(0);
});

it("expires Kit’s case-specific pause without a new request and hides it on a newer case", async () => {
  const { request } = setup();
  const observedAt = "2026-09-10T09:00:00Z";
  using _timers = fakeTimers({ now: Date.parse(observedAt) + 15 * 60_000 - 1_000 });
  const item = {
    id: "case",
    status: "needs_review",
    ownerId: null,
    mine: false,
    version: 4,
  } as const;
  const key = workQueryKey("attention");
  refreshSharedTitlecatQuery(key, async () => ({
    supportEnabled: true,
    cases: [{ ...item, observedAt, observedVersion: 4, holdReason: "no_progress", attempts: 3 }],
  }));
  const context = (version: number) => (
    <SupportContext
      item={{ ...item, version }}
      drafts={[]}
      onChange={vi.fn()}
      onReload={vi.fn()}
      onResume={vi.fn()}
    />
  );
  await using screen = await render(context(4));
  const paused = screen.getByText(/Kit paused after 3 attempts/);
  await expect.element(paused).toBeVisible();
  await screen.rerender(context(5));
  expect(paused.elements()).toHaveLength(0);
  await screen.rerender(context(4));
  await expect.element(paused).toBeVisible();
  await act(() => vi.advanceTimersByTime(1_000));
  expect(paused.elements()).toHaveLength(0);
  expect(request).not.toHaveBeenCalled();
  await act(() => forgetSharedTitlecatQuery(key));
});

const response = "Hi Lee,\n\nWe can add that county on Friday.";

it.each(["support", "crm"])(
  "renders safe HTML and follows the %s reader's image policy",
  async (route) => {
    const { request, draft } = setup();
    const mailbox = route === "crm" ? route : "support@example.org";
    const id = draft.thread_id;
    const message = {
      id: draft.reply_to,
      date: 3,
      subject: draft.subject,
      from: draft.to,
      to: mailbox,
      cc: "",
      reply_to: "",
      snippet: "See the file.",
    };
    const image =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4////fwAJ+wP9KobjigAAAABJRU5ErkJggg==";
    request
      .mockResolvedValueOnce({ id, messages: [message], next_page: "" })
      .mockResolvedValueOnce({
        body: "Fallback",
        truncated: false,
        html: '<body style="color:#301c22"><div><b>See the file.</b> https://app.titlecat.com/tc/42.<img src="cid:logo"><img src="cid:logo"></div><div class="gmail_quote" style="height:140px">Earlier reply</div><script>void 0</script></body>',
        attachments: [
          { name: "Logo.png", size: 128, url: null, contentId: "logo", image: "a".repeat(64) },
          {
            name: "Report.pdf",
            size: 12,
            url: "https://app.titlecat.com/internal/crm/attachments/report",
          },
        ],
      })
      .mockResolvedValueOnce({ image });
    await using screen = await render(
      <SharedMailReader
        account={{
          mailbox,
          route,
          support: route === "support",
          folder: "inbox",
          search: "",
          title: route,
        }}
        threadId={id}
        onBack={vi.fn()}
        onPrevious={undefined}
        onNext={undefined}
        composerOpen={false}
        onReply={vi.fn()}
        onCaseChange={vi.fn()}
        onResumeDraft={vi.fn()}
      />,
    );
    const frame = () => document.querySelector<HTMLIFrameElement>('iframe[title="Message body"]')!;
    const body = () => frame()?.contentDocument;
    await vi.waitFor(() => expect(body()?.querySelector("b")?.textContent).toBe("See the file."));
    expect(body()?.querySelector("a")?.href).toBe("https://app.titlecat.com/tc/42");
    expect(body()?.querySelector("script")).toBeNull();
    expect(screen.getByText("Fallback").query()).toBeNull();
    expect(screen.getByText("Logo.png").query()).toBeNull();
    await expect.element(screen.getByText("Report.pdf")).toBeVisible();
    expect(request.mock.calls[1]?.[1]?.body).toMatchObject({ query: { mailbox, include: "html" } });
    const showImages = screen.getByRole("button", { name: "Show images" });
    if (route === "support") {
      expect(body()?.querySelector("img[src]")).toBeNull();
      expect(request).toHaveBeenCalledTimes(2);
      await userEvent.click(showImages);
    } else {
      expect(showImages.query()).toBeNull();
    }
    await vi.waitFor(() => expect(body()?.querySelectorAll("img[src]")).toHaveLength(2));
    expect(body()?.querySelector("img")?.src).toBe(image);
    await vi.waitFor(() => expect(body()?.querySelector("img")?.naturalWidth).toBe(1));
    expect(body()?.body.style.color).toBe("rgb(48, 28, 34)");
    const summary = await vi.waitFor(() => {
      const document = body();
      expect(document?.readyState).toBe("complete");
      const quote = document?.querySelector("summary");
      expect(quote).toBeTruthy();
      return quote!;
    });
    const before = frame().offsetHeight;
    summary.click();
    await vi.waitFor(() => expect(frame().offsetHeight).toBeGreaterThan(before + 120));
    summary.click();
    await vi.waitFor(() => expect(frame().offsetHeight).toBe(before));
    expect(request).toHaveBeenCalledTimes(3);
    expect(request.mock.calls[2]?.[1]?.body).toMatchObject({
      path: "/shared-mail/messages/" + message.id,
      query: { mailbox, image: "a".repeat(64) },
    });
  },
);

it("keeps Support writing in Mail and loads every page only for Add to thread", async () => {
  const { request, draft } = setup();
  const thread = scopeThreadRef(EnvironmentId.make("local"), ThreadId.make("support"));
  const store = useComposerDraftStore.getState();
  store.setPrompt(thread, "Check the invoice first.");
  const attach = vi.fn<PantherPanelHost["attachToThread"]>((items) =>
    attachWorkObjectsToComposer({ ...items, target: thread, threadRef: thread }),
  );
  const mailbox = "support@example.org";
  const newest = {
    id: draft.reply_to,
    date: 3,
    subject: draft.subject,
    from: draft.to,
    to: mailbox,
    cc: "colleague@example.org",
    reply_to: "",
    snippet: "Yes.",
    can_reply: true,
  };
  const id = draft.thread_id;
  const last = { ...newest, body: "Yes, that’s the one.", files: [], truncated: false };
  const middle = {
    ...last,
    id: draft.id,
    date: 2,
    from: mailbox,
    to: draft.to,
    body: "This county?",
  };
  const original = {
    ...last,
    id: "00000000-0000-4000-8000-000000000004",
    date: 1,
    body: "Original question " + "x".repeat(75_000) + " final detail",
    files: ["report.pdf"],
  };
  const latestPage = { id, messages: [middle, last], next_page: "older" };
  request
    .mockResolvedValueOnce({ id, messages: [newest], next_page: "headers-only" })
    .mockResolvedValueOnce({
      body: last.body,
      html: "<div>&nbsp;<br></div>",
      truncated: false,
      attachments: [],
    })
    .mockResolvedValueOnce(latestPage)
    .mockResolvedValueOnce({ id, next_page: "", messages: [{ ...original, truncated: true }] })
    .mockResolvedValueOnce(latestPage)
    .mockResolvedValueOnce({ id, next_page: "", messages: [original, middle] });
  const host: PantherPanelHost = {
    surfaceId: "test",
    section: "mail",
    href: "/mail?mailbox=support",
    active: true,
    threadRef: thread,
    composerDraftTarget: thread,
    navigateHref: vi.fn(),
    setTitle: vi.fn(),
    attachToThread: attach,
  };
  const reply = vi.fn();
  const reader = () => (
    <PantherPanelHostContext value={{ ...host }}>
      <SharedMailReader
        account={{
          mailbox,
          route: "support",
          support: true,
          folder: "inbox",
          search: "",
          title: "Support",
        }}
        threadId={id}
        onBack={vi.fn()}
        onPrevious={undefined}
        onNext={undefined}
        composerOpen={false}
        onReply={reply}
        onCaseChange={vi.fn()}
        onResumeDraft={vi.fn()}
      />
    </PantherPanelHostContext>
  );
  await using screen = await render(reader());
  await expect.element(screen.getByText(last.body)).toBeVisible();
  expect(request).toHaveBeenCalledTimes(2);
  await clickButton(screen.getByRole("button", { name: "Add conversation to thread" }));
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("A message is too long to add in full. Nothing was added.");
  expect(attach).not.toHaveBeenCalled();
  expect(store.getComposerDraft(thread)?.prompt).toBe("Check the invoice first.");

  await clickButton(screen.getByRole("button", { name: "Help me write" }));
  expect(reply).toHaveBeenCalledWith(
    expect.objectContaining({ mode: "reply", latestId: newest.id, helpWrite: true }),
  );
  expect(attach).not.toHaveBeenCalled();
  expect(generate).not.toHaveBeenCalled();
  expect(request).toHaveBeenCalledTimes(4);
  expect(store.getComposerDraft(thread)?.prompt).toBe("Check the invoice first.");
  await clickButton(screen.getByRole("button", { name: "Add conversation to thread" }));
  expect(attach).toHaveBeenCalledTimes(1);
  expect(attach.mock.calls[0]?.[0].links).toEqual([
    {
      id: `shared-mail:${id}`,
      kind: "shared-mail",
      title: "Support conversation",
      url: `/mail?mailbox=support&thread=${id}`,
    },
  ]);
  expect(attach.mock.calls[0]?.[0].objects[0]?.staffWide).not.toBe(true);
  expect(openDraft).not.toHaveBeenCalled();
  expect(request).toHaveBeenCalledTimes(6);
  for (const [index, [, options]] of request.mock.calls.slice(2).entries()) {
    expect(options?.body).toMatchObject({
      path: "/shared-mail/threads/" + id,
      method: "GET",
      query: { mailbox, include: "text", ...(index % 2 ? { page: "older" } : {}) },
    });
  }
  const prompt = store.getComposerDraft(thread)!.prompt;
  expect(prompt).toContain("Check the invoice first.");
  expect(prompt).not.toContain(last.body);
  expect(prompt).not.toContain(draft.subject);
  const records = readPantherDraftContextRecords(thread, prompt);
  expect(records).toMatchObject([
    {
      payload: {
        complete: true,
        archive: "[private]",
        body: last.body,
        thread: [
          { body: expect.stringContaining(original.body) },
          { body: expect.stringContaining(middle.body) },
        ],
      },
    },
  ]);
  expect(JSON.stringify(records)).toContain("report.pdf");
  await clickButton(screen.getByRole("button", { name: "Reply all" }));
  expect(reply).toHaveBeenLastCalledWith(
    expect.objectContaining({ mode: "replyAll", latestId: newest.id }),
  );
  store.clearComposerContent(thread);
  clearPantherDraftContexts(thread);
});

it.each(["Resume draft", "Write as Support", "Earlier reply"])(
  "ignores a late Support check after opening %s",
  async (action) => {
    await page.viewport(1280, 800);
    const { request, draft } = setup();
    const sender = "support@example.org";
    const earlier = {
      id: draft.reply_to,
      from: draft.to,
      to: sender,
      cc: "",
      reply_to: "",
      subject: "County",
      snippet: "Earlier question",
      date: 1,
      can_reply: true,
    };
    const newest = {
      ...earlier,
      id: "00000000-0000-4000-8000-000000000096",
      from: "later@example.org",
      snippet: "Latest question",
      date: 2,
    };
    const thread = {
      id: draft.thread_id,
      messages: [earlier, newest],
      next_page: "",
      case: {
        id: "00000000-0000-4000-8000-000000000032",
        status: "needs_reply",
        ownerId: "employee@example.org",
        mine: true,
        version: 4,
        companyId: null,
        issueIds: [],
        issues: [],
        lastKitAction: null,
      },
      replyDrafts:
        action === "Resume draft"
          ? [
              {
                id: draft.id,
                replyToActivityId: earlier.id,
                subject: draft.subject,
                pending: false,
                updatedAt: "2026-09-10T10:00:00Z",
              },
            ]
          : [],
    };
    const readThread = vi.fn(async (_signal: AbortSignal | undefined) => thread);
    request.mockImplementation(async (path, options) => {
      if (path === "/api/crm") {
        const body = options?.body as { path: string };
        if (body.path === "/shared-mail/accounts") return { accounts: [], support: sender };
        if (body.path === "/shared-mail/threads")
          return { account: { email: sender, can_compose: true }, threads: [], next_page: "" };
        if (body.path === `/shared-mail/threads/${draft.thread_id}`)
          return readThread(options?.signal);
        if (body.path.startsWith("/shared-mail/messages/"))
          return { body: "Can you help me?", attachments: [], truncated: false };
      }
      if (path.startsWith("/api/support-mail/drafts/"))
        return { ...draft, id: path.split("/").at(-1) };
      throw new Error("Unexpected request");
    });
    await using screen = await render(
      <SidebarProvider>
        <MailPage />
      </SidebarProvider>,
      { router: `/mail?mailbox=support&thread=${draft.thread_id}` },
    );
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    if (action === "Earlier reply")
      await clickButton(screen.getByRole("button", { name: /Earlier question/ }));
    await expect.element(button("Help me write")).toBeVisible();
    const check = Promise.withResolvers<typeof thread>();
    readThread.mockReturnValueOnce(check.promise);
    await clickButton(button("Help me write"));
    await expect.element(screen.getByText("Checking case…")).toBeVisible();
    const signal = readThread.mock.lastCall?.[0];
    await clickButton(action === "Earlier reply" ? button("Reply").first() : button(action));
    const body = page.getByRole("textbox", { name: "Message" });
    await expect.element(body).toHaveValue(action === "Resume draft" ? draft.body : "");
    await userEvent.fill(body, "My edits");
    expect(signal?.aborted).toBe(true);
    await act(() => check.resolve(thread));
    await expect.element(body).toHaveValue("My edits");
    await clickButton(button("Save and close"));
    const saves = request.mock.calls.filter(([, options]) => options?.method === "PUT");
    expect(saves).toHaveLength(1);
    const [url, options] = saves[0]!;
    if (action === "Resume draft") {
      expect(url).toBe(`/api/support-mail/drafts/${draft.id}`);
      expect(options?.body).toMatchObject({ version: 4, bodyText: "My edits" });
    } else if (action === "Write as Support") {
      expect(options?.body).not.toHaveProperty("sourceActivityId");
      expect(options?.body).not.toHaveProperty("contextActivityId");
    } else {
      expect(options?.body).toMatchObject({
        sourceActivityId: earlier.id,
        contextActivityId: newest.id,
      });
    }
    expect(generate).not.toHaveBeenCalled();
  },
);

it("keeps a saved Support draft untouched until Apply and protects edits made during generation", async () => {
  const { draft, request } = setup();
  const saved = { ...draft, attachments: [{ id: "file", name: "note.txt", size: 3 }] };
  request.mockResolvedValueOnce(saved);
  const close = vi.fn();
  await using _screen = await render(
    <SupportComposer
      sender="support@example.org"
      draftId={draft.id}
      reply={null}
      onClose={close}
    />,
  );
  const body = page.getByRole("textbox", { name: "Message" });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const revise = async () => {
    await clickButton(button("Help me write"));
    await userEvent.fill(
      page.getByRole("textbox", { name: "Writing instructions" }),
      "Make it warmer",
    );
    await clickButton(button("Generate"));
  };
  await expect.element(body).toHaveValue(draft.body);
  await revise();
  expect(generate.mock.calls[0]?.[0]).toEqual({ instruction: "Make it warmer", draft: draft.body });
  await expect.element(page.getByText("We can add that county", { exact: false })).toBeVisible();
  await clickButton(button("Discard suggestion"));
  await expect.element(body).toHaveValue(draft.body);
  await revise();
  await clickButton(button("Apply"));
  await expect.element(body).toHaveValue(response);
  await clickButton(button("Undo"));
  await expect.element(body).toHaveValue(draft.body);
  const waiting = Promise.withResolvers<Awaited<ReturnType<typeof generate>>>();
  generate.mockReturnValueOnce(waiting.promise);
  await revise();
  await userEvent.fill(body, "My changes");
  await act(() => waiting.resolve({ status: "ready", body: "Older changes" }));
  await expect
    .element(page.getByText("Your draft changed. Generate a new suggestion to keep your edits."))
    .toBeVisible();
  expect(button("Apply").query()).toBeNull();
  await clickButton(button("Discard suggestion"));
  await expect.element(body).toHaveValue("My changes");
  await expect.element(button("Remove note.txt")).toBeVisible();
  expect(close).not.toHaveBeenCalled();
  expect(openDraft).not.toHaveBeenCalled();
  expect(request).toHaveBeenCalledOnce();
});

it("discards a late conversation if an employee changes while a standalone draft opens", async () => {
  setup();
  const threadRef = scopeThreadRef(EnvironmentId.make("local"), ThreadId.make("stale"));
  const draftId = DraftId.make("mail-draft");
  const store = useComposerDraftStore.getState();
  store.setProjectDraftThreadId(
    scopeProjectRef(threadRef.environmentId, ProjectId.make("mail")),
    draftId,
    {
      threadId: threadRef.threadId,
    },
  );
  store.setPrompt(draftId, "Already there.");
  const opened = Promise.withResolvers<{ threadRef: typeof threadRef; draftId: typeof draftId }>();
  openDraft.mockReturnValueOnce(opened.promise);
  await using screen = await render(
    <MailAgentActions
      links={[]}
      load={async () => ({
        kind: "email",
        title: "Private",
        source: "Gmail",
        body: "Customer question",
      })}
    />,
  );
  await clickButton(screen.getByRole("button", { name: "Add conversation to thread" }));
  expect(openDraft).toHaveBeenCalledTimes(1);
  vi.mocked(titlecatSessionId).mockReturnValue("login-B");
  await act(async () => opened.resolve({ threadRef, draftId }));
  expect(store.getComposerDraft(draftId)?.prompt).toBe("Already there.");
  store.clearComposerContent(draftId);
  vi.mocked(titlecatSessionId).mockReturnValue("login-A");
});

it("keeps Gmail quotes out of generation and prevents the writing shortcut from sending mail", async () => {
  const quote = "\n\nOn Monday, Lee wrote:\n> Which county?";
  const { ui, request, onSent, onClose, draft } = personal({
    helpWrite: true,
    replyQuote: quote,
    title: "Reply all",
    seed: {
      text: quote,
      subject: "Re: County",
      to: [{ name: "", email: "lee@example.org" }],
      cc: [{ name: "", email: "jo@example.org" }],
    },
  });
  request.mockResolvedValue(draft);
  await using screen = await render(ui);
  using _timers = fakeTimers();
  const body = screen.getByRole("textbox", { name: "Message" });
  const input = screen.getByRole("textbox", { name: "Writing instructions" });
  const button = (name: string) => screen.getByRole("button", { name, exact: true });
  await expect.element(body).toHaveValue("");
  await expect.element(button("Show quoted text")).toHaveAttribute("aria-expanded", "false");
  expect(screen.getByText("> Which county?", { exact: false }).query()).toBeNull();
  await clickButton(button("Show quoted text"));
  await expect.element(screen.getByText("> Which county?", { exact: false })).toBeVisible();
  await clickButton(button("Hide quoted text"));
  await expect.element(button("Send")).toBeDisabled();
  expect(generate).not.toHaveBeenCalled();
  await userEvent.fill(input, "Confirm Friday");
  await act(() => {
    input
      .element()
      .dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter", metaKey: true }));
  });
  expect(generate.mock.calls[0]?.[0]).toEqual({ instruction: "Confirm Friday", draft: "" });
  await expect.element(body).toHaveValue("");
  expect(request).not.toHaveBeenCalled();
  await clickButton(button("Apply"));
  await expect.element(body).toHaveValue(response);
  await expect.element(button("Send")).toBeEnabled();
  await expect.element(button("Remove jo@example.org from Cc")).toBeVisible();
  await clickButton(button("Undo"));
  await expect.element(body).toHaveValue("");
  await expect.element(button("Send")).toBeDisabled();
  await clickButton(button("Remove quoted message"));
  expect(button("Show quoted text").query()).toBeNull();
  await clickButton(button("Restore quoted message"));
  await expect.element(button("Show quoted text")).toHaveAttribute("aria-expanded", "false");
  const editor = body.element() as HTMLTextAreaElement;
  editor.focus();
  editor.setSelectionRange(0, 0);
  await userEvent.keyboard("My reply");
  expect(editor.value).toBe("My reply");
  await expect.element(button("Send")).toBeEnabled();
  await clickButton(button("Help me write"));
  await userEvent.fill(input, "Rephrase");
  await act(() => {
    input.element().dispatchEvent(
      new KeyboardEvent("keydown", {
        bubbles: true,
        key: "Enter",
        ctrlKey: true,
      }),
    );
  });
  expect(generate.mock.calls[1]?.[0]).toEqual({ instruction: "Rephrase", draft: "My reply" });
  await expect.element(body).toHaveValue("My reply");
  expect(request).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTimeAsync(2500));
  await expect.element(screen.getByText("Draft saved")).toBeVisible();
  expect(mimePart(rawMime(request.mock.calls[0]?.[1]), "plain")).toBe(
    ("My reply" + quote).replace(/\n/g, "\r\n"),
  );
  expect(onSent).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
  expect(openDraft).not.toHaveBeenCalled();
});

it("revises only authored text in a saved Gmail draft and undoes the entire rich body", async () => {
  const { ui, request, onSent, draft } = personal({
    draftMessageId: "revision-1",
    seed: {
      to: [{ name: "", email: "customer@example.org" }],
      cc: [],
      bcc: [{ name: "", email: "teammate@example.org" }],
      subject: "County inquiry",
      text: "Check the form",
      html: '<b>Check</b> the <a href="https://example.org/form">form</a><div class="gmail_signature">Ana</div><div class="gmail_quote">Earlier mail</div>',
    },
    attachments: [
      {
        key: "file",
        filename: "note.txt",
        size: 3,
        mimeType: "text/plain",
        source: { messageId: "revision-1", data: btoa("abc") },
      },
    ],
  });
  request.mockResolvedValueOnce({ drafts: [draft] });
  await using screen = await render(ui);
  using _timers = fakeTimers();
  const button = (name: string) => screen.getByRole("button", { name, exact: true });
  const body = screen.getByRole("textbox", { name: "Message" });
  const original = body.element().innerHTML;
  await clickButton(button("Help me write"));
  await userEvent.fill(screen.getByRole("textbox", { name: "Writing instructions" }), "Rewrite");
  await clickButton(button("Generate"));
  expect(generate.mock.calls[0]?.[0]).toEqual({
    instruction: "Rewrite",
    draft: "Check the form <https://example.org/form>",
  });
  expect(body.element().innerHTML).toBe(original);
  await clickButton(button("Apply"));
  expect(body.element().textContent).toContain("Friday");
  expect(body.element().textContent).toContain("Ana");
  expect(body.element().textContent).not.toContain("Earlier mail");
  await expect.element(button("Show quoted text")).toHaveAttribute("aria-expanded", "false");
  await clickButton(button("Show quoted text"));
  await expect.element(screen.getByText("Earlier mail")).toBeVisible();
  await clickButton(button("Hide quoted text"));
  await expect
    .element(screen.getByRole("link", { name: "form" }))
    .toHaveAttribute("href", "https://example.org/form");
  await expect.element(screen.getByText("note.txt")).toBeVisible();
  await expect.element(button("Remove teammate@example.org from Bcc")).toBeVisible();
  await clickButton(button("Undo"));
  expect(body.element().innerHTML).toBe(original);
  expect(request).toHaveBeenCalledOnce();
  expect(request.mock.calls[0]?.[1]?.body).toMatchObject({ path: "/gmail/v1/users/me/drafts" });
  expect(onSent).not.toHaveBeenCalled();
});

it("writes a blank email only on request, supports Undo and cancels pending requests", async () => {
  const { ui, request, onSent, onClose } = personal();
  await using screen = await render(ui);
  const button = (name: string) => screen.getByRole("button", { name, exact: true });
  const input = screen.getByRole("textbox", { name: "Writing instructions" });
  await clickButton(button("Help me write"));
  await expect.element(button("Generate")).toBeDisabled();
  await userEvent.fill(input, "Pass along this password: test-only");
  await clickButton(button("Generate"));
  expect(generate).not.toHaveBeenCalled();
  await userEvent.fill(input, "Confirm Friday");
  await clickButton(button("Generate"));
  expect(generate.mock.calls[0]?.[0]).toEqual({ instruction: "Confirm Friday", draft: "" });
  await clickButton(button("Apply"));
  await expect.element(screen.getByRole("textbox", { name: "Message" })).toHaveValue(response);
  await clickButton(button("Undo"));
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof generate>>>();
  generate.mockReturnValueOnce(pending.promise);
  await clickButton(button("Help me write"));
  await userEvent.fill(input, "Confirm Friday");
  await clickButton(button("Generate"));
  const signal = generate.mock.calls[1]![1];
  await clickButton(button("Cancel"));
  expect(signal.aborted).toBe(true);
  await act(() => {
    clearPersonalMailbox();
    pending.resolve({ status: "ready", body: response });
  });
  expect(button("Apply").query()).toBeNull();
  await expect.element(screen.getByRole("textbox", { name: "Message" })).toHaveValue("");
  expect(request).not.toHaveBeenCalled();
  expect(onSent).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
  expect(openDraft).not.toHaveBeenCalled();
});

it("adds just one Gmail file to the current draft or a fresh draft from preview and cancels pending reads", async () => {
  const { request } = setup();
  const env = EnvironmentId.make("local");
  const thread = scopeThreadRef(env, ThreadId.make("email-file"));
  const next = scopeThreadRef(env, ThreadId.make("separate-file"));
  const draftId = DraftId.make("separate-file");
  const store = useComposerDraftStore.getState();
  store.setProjectDraftThreadId(scopeProjectRef(env, ProjectId.make("files")), draftId, {
    threadId: next.threadId,
  });
  store.setPrompt(thread, "Preserve this");
  openDraft.mockResolvedValueOnce({ threadRef: next, draftId });
  const attach = vi.fn<PantherPanelHost["attachToThread"]>((input) =>
    attachWorkObjectsToComposer({ ...input, target: thread, threadRef: thread }),
  );
  const host: PantherPanelHost = {
    surfaceId: "files",
    section: "mail",
    href: "/mail",
    active: true,
    threadRef: thread,
    composerDraftTarget: thread,
    navigateHref: vi.fn(),
    setTitle: vi.fn(),
    attachToThread: attach,
  };
  const message = parseMessage({
    id: "abc123",
    threadId: "def123",
    snippet: "unrelated content",
    payload: { headers: [{ name: "Message-ID", value: "<received@example.test>" }] },
  });
  const attachment = {
    filename: "closing.txt",
    attachmentId: "body1",
    partId: "1",
    size: 5,
    mimeType: "text/plain",
    inline: false,
  };
  const body = { size: 5, data: "aGVsbG8" };
  const pending = Promise.withResolvers<typeof body>();
  request.mockReturnValueOnce(pending.promise).mockResolvedValue(body);
  const closed = vi.fn();
  const view = (preview = false) => (
    <PantherPanelHostContext value={host}>
      {preview ? (
        <MailAttachmentViewer
          message={message}
          attachment={attachment}
          myEmail="author@example.test"
          avatar={null}
          onClose={closed}
        />
      ) : (
        <AddMailFile message={message} attachment={attachment} />
      )}
    </PantherPanelHostContext>
  );
  await using screen = await render(view());
  const add = page.getByRole("button", { name: "Add closing.txt to thread" });
  await userEvent.click(add);
  await userEvent.click(page.getByRole("button", { name: "Cancel adding closing.txt" }));
  await act(() => pending.resolve(body));
  await expect.element(add).toBeVisible();
  expect(attach).not.toHaveBeenCalled();
  await userEvent.click(add);
  await vi.waitFor(() => expect(attach).toHaveBeenCalledTimes(1));
  const file = {
    title: "closing.txt",
    body: "",
    mailFile: { mimeType: "text/plain", data: body.data },
  };
  expect(attach.mock.calls[0]?.[0].objects).toMatchObject([file]);
  const original = store.getComposerDraft(thread)!.prompt;
  expect(original).toContain("Preserve this");
  await screen.rerender(view(true));
  await expect.element(add).toBeVisible();
  await act(() =>
    add.element().dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true })),
  );
  await vi.waitFor(() => expect(closed).toHaveBeenCalledTimes(1));
  expect(request).toHaveBeenCalledTimes(3);
  expect(openDraft).toHaveBeenCalledWith({ newThread: true });
  expect(store.getComposerDraft(thread)?.prompt).toEqual(original);
  expect(
    readPantherDraftContextRecords(draftId, store.getComposerDraft(draftId)!.prompt),
  ).toMatchObject([{ payload: file }]);
  clearPantherDraftContexts(draftId);
  clearPantherDraftContexts(thread);
  store.clearComposerContent(thread);
  store.clearComposerContent(draftId);
});

it("attaches only the selected shared row and drops a pending read when the employee changes", async () => {
  const { request, draft } = setup();
  const env = EnvironmentId.make("local");
  const thread = scopeThreadRef(env, ThreadId.make("mail-row"));
  const next = scopeThreadRef(env, ThreadId.make("mail-row-fresh"));
  const fresh = DraftId.make("mail-row-fresh");
  const store = useComposerDraftStore.getState();
  store.setProjectDraftThreadId(scopeProjectRef(env, ProjectId.make("mail-row")), fresh, {
    threadId: next.threadId,
  });
  store.setPrompt(thread, "Keep this note");
  openDraft.mockResolvedValueOnce({ threadRef: next, draftId: fresh });
  const attach = vi.fn<PantherPanelHost["attachToThread"]>((input) =>
    attachWorkObjectsToComposer({ ...input, target: thread, threadRef: thread }),
  );
  const onOpen = vi.fn();
  const host: PantherPanelHost = {
    surfaceId: "mail-row",
    section: "mail",
    href: "/mail",
    active: true,
    threadRef: thread,
    composerDraftTarget: thread,
    navigateHref: vi.fn(),
    setTitle: vi.fn(),
    attachToThread: attach,
  };
  const id = draft.thread_id;
  const message = {
    id: draft.reply_to,
    date: 1,
    subject: "Invoice",
    from: draft.to,
    to: "lee@example.org",
    cc: "",
    reply_to: "",
    snippet: "One more question.",
    body: "Visible to the selected mailbox",
    files: [],
    truncated: false,
  };
  const read = { id, next_page: "", messages: [message] };
  const pending = Promise.withResolvers<typeof read>();
  request
    .mockResolvedValueOnce(read)
    .mockResolvedValueOnce(read)
    .mockReturnValueOnce(pending.promise);
  const view = (mailbox: string, support = false) => (
    <PantherPanelHostContext value={host}>
      <SharedMailList
        rows={[{ ...message, id, draft: false, count: 1 }]}
        account={{
          mailbox,
          route: support ? "support" : mailbox,
          support,
          folder: "all",
          search: "",
          title: mailbox,
        }}
        active
        onOpen={onOpen}
      />
    </PantherPanelHostContext>
  );
  await using screen = await render(view(message.to));
  const open = screen.getByRole("button", { name: /One more question/ });
  const add = screen.getByRole("button", { name: "Add conversation to thread" });
  await userEvent.hover(open);
  expect(request).not.toHaveBeenCalled();
  await userEvent.click(add);
  await vi.waitFor(() => expect(attach).toHaveBeenCalledOnce());
  expect(attach.mock.calls[0]?.[0]).toMatchObject({
    links: [{ id: `shared-mail:${id}`, url: `/mail?mailbox=crm&thread=${id}` }],
    objects: [{ body: message.body, staffWide: true }],
  });
  expect(openDraft).not.toHaveBeenCalled();
  const original = store.getComposerDraft(thread)!.prompt;
  expect(original).toContain("Keep this note");
  await screen.rerender(view("support@example.org", true));
  await act(() =>
    add.element().dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true })),
  );
  expect(openDraft).toHaveBeenCalledWith({ newThread: true });
  expect(store.getComposerDraft(thread)?.prompt).toEqual(original);
  expect(
    readPantherDraftContextRecords(fresh, store.getComposerDraft(fresh)!.prompt),
  ).toMatchObject([{ payload: { source: "Support", body: message.body, archive: "[private]" } }]);
  await screen.rerender(view("crm"));
  await clickButton(add);
  vi.mocked(titlecatSessionId).mockReturnValue("login-B");
  await act(() => pending.resolve(read));
  await expect.element(add).toBeVisible();
  expect(attach).toHaveBeenCalledOnce();
  expect(onOpen).not.toHaveBeenCalled();
  expect(host.navigateHref).not.toHaveBeenCalled();
  expect(request.mock.calls.map(([, options]) => options?.body)).toEqual(
    [message.to, "support@example.org", "crm"].map((mailbox) => ({
      method: "GET",
      path: "/shared-mail/threads/" + id,
      query: { mailbox, include: "text" },
    })),
  );
  clearPantherDraftContexts(fresh);
  clearPantherDraftContexts(thread);
  store.clearComposerContent(thread);
  store.clearComposerContent(fresh);
});
