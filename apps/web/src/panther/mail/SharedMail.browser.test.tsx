import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  EnvironmentId,
  MessageId,
  ProjectId,
  ThreadId,
  type ScopedThreadRef,
  type ComposerContextRecord,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { type Locator, page, userEvent } from "vite-plus/test/browser";

import "../../index.css";
import { act, fakeTimers, render } from "../../../test/render";
import { DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { SidebarProvider } from "../../components/ui/sidebar";
import { makeStreamingTimelineFixture, makeThreadProjectionFixture } from "../../test-fixtures";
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
import { requestTitlecat, titlecatSessionId } from "../titlecat/titlecatAdmin";
import { forgetSharedTitlecatQuery, refreshSharedTitlecatQuery } from "../useTitlecatQuery";
import { mailReplySource, mailReplyText } from "./AgentReply";
import { MAIL_DRAFT_PROMPT, sharedMailObject } from "./agentPrompt";
import { MailAgentActions } from "./MailAgentActions";
import { SharedMailReader } from "./SharedMailReader";
import { MailComposer } from "./MailComposer";
import {
  clearPersonalMailbox,
  currentMailbox,
  loadThreadBody,
  syncMailInBackground,
} from "./mailSync";
import { readMailAccount, readThreadBody } from "./mailStore";
import { base64UrlToBytes, parseMessage } from "./mime";
import { AddMailFile, MailAttachmentViewer } from "./MailAttachmentViewer";
import type { ComposeRequest } from "./personalDraft";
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
  usePeople: () => undefined,
  usePerson: () => undefined,
}));
vi.mock(import("../links/itemSessionsApi"), async (load) => ({
  ...(await load()),
  queryItemSessions: vi.fn<typeof queryItemSessions>().mockResolvedValue([]),
}));
const timeline = vi.hoisted(() => ({
  projection: vi.fn<typeof import("../../state/entities").useQuietThreadProjection>(),
  rows: vi.fn<typeof import("../../state/entities").useTimelineVisibleTurnItems>(),
}));
vi.mock(import("../../state/entities"), async (load) => ({
  ...(await load()),
  useThreadStatus: () => "live",
  useQuietThreadProjection: timeline.projection,
  useTimelineVisibleTurnItems: timeline.rows,
}));
const openDraft = vi.hoisted(() =>
  vi.fn<ReturnType<typeof import("../sessions/newThread").useOpenPantherDraft>>(),
);
vi.mock(import("../sessions/newThread"), async (load) => ({
  ...(await load()),
  useOpenPantherDraft: () => openDraft,
}));

function setup() {
  vi.mocked(queryItemSessions).mockReset().mockResolvedValue([]);
  timeline.projection.mockReset().mockReturnValue(null);
  timeline.rows.mockReset().mockReturnValue([]);
  openDraft.mockReset().mockResolvedValue(null);
  vi.mocked(titlecatSessionId).mockReturnValue("login-A");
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
  expect(screen.getByRole("button", { name: "Draft with my agent" }).elements()).toHaveLength(0);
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
  for (const [path, options] of request.mock.calls) {
    expect(path).toBe("/api/crm");
    expect(options?.body).toMatchObject({ method: "GET" });
  }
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
  request
    .mockResolvedValueOnce({ accounts: [], support: sender })
    .mockResolvedValueOnce(list)
    .mockResolvedValueOnce({ ...draft, attachments, files: ["note.txt"] })
    .mockRejectedValueOnce(new TypeError("Connection lost"))
    .mockResolvedValueOnce({ ...draft, revision: "5", body: "Edited" })
    .mockResolvedValueOnce(list);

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
    ui: <MailComposer request={composer} onSaved={onSaved} onSent={onSent} onClose={onClose} />,
  };
}

function rawMime(options: { readonly body?: unknown } | undefined) {
  const payload = options?.body as { body: { message: { raw: string } } };
  return new TextDecoder().decode(base64UrlToBytes(payload.body.message.raw));
}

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

it("never clones a missing personal Gmail draft on save", async () => {
  const { request, ui } = personal({ draftMessageId: "stale" });
  request.mockResolvedValueOnce({ drafts: [] });
  await using screen = await render(ui);
  await userEvent.fill(screen.getByRole("textbox", { name: "Message" }), "Keep this copy.");
  await userEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("This draft changed in Gmail. Copy your edits and reopen it from Drafts.");
  expect(request.mock.calls).toHaveLength(1);
  expect(request.mock.calls[0]?.[1]?.body).toMatchObject({ path: "/gmail/v1/users/me/drafts" });
  await expect
    .element(screen.getByRole("textbox", { name: "Message" }))
    .toHaveValue("Keep this copy.");
});

it.each(["changed", "lost"] as const)(
  "serializes Gmail writes and keeps the latest text after a %s draft",
  async (failure) => {
    const { request, draft, ui, onSent } = personal();
    const saving = Promise.withResolvers<unknown>();
    request
      .mockReturnValueOnce(saving.promise)
      .mockRejectedValueOnce(
        new Error("Changed", { cause: { status: 400, code: "draft_changed" } }),
      );
    await using screen = await render(ui);
    const editor = screen.getByRole("textbox", { name: "Message" });
    await userEvent.fill(editor, "First copy.");
    await userEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await userEvent.fill(editor, "Newest text.");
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
    await expect.element(screen.getByText(/Copy your edits/)).toBeVisible();
    await screen.unmount();
    expect(request.mock.calls).toHaveLength(failure === "lost" ? 1 : 2);
    expect(onSent).not.toHaveBeenCalled();
    if (failure === "changed") {
      expect(request.mock.calls[1]?.[1]?.body).toMatchObject({
        path: "/gmail/v1/users/me/drafts/draft-1/edit",
        method: "PUT",
        body: { expectedRevision: draft.message.id },
      });
    }
  },
);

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
        { name: "From", value: "customer@example.org" },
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
  const linked = screen.getByRole("button", { name: "Ana: Check county (Idle)" });
  await expect.element(linked).toBeVisible();
  expect(query).toHaveBeenCalledExactlyOnceWith([
    "email:root@example.org",
    "email:latest@example.org",
    "email:late@example.org",
  ]);
  await userEvent.click(screen.getByRole("button", { name: /County inquiry/ }));
  await expect.element(screen.getByText("1 linked thread")).toBeVisible();
  await expect.element(linked).toBeVisible();
  expect(query).toHaveBeenCalledTimes(2);
  expect(query.mock.calls[1]).toEqual(query.mock.calls[0]);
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
  const disconnected = screen.getByText("Connect Google first");
  await expect.element(disconnected).toBeVisible();
  connected = true;
  await act(clearPersonalMailbox);
  await expect.element(screen.getByText(email)).toBeVisible();
  connected = false;
  await act(clearPersonalMailbox);
  await expect.element(disconnected).toBeVisible();
  expect(readMailAccount()).toBeUndefined();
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
  expect(button("Draft with my agent").elements()).toHaveLength(0);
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
    cc: "",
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
  expect(button("Draft with my agent").elements()).toHaveLength(0);
  expect(button("Reply all").elements()).toHaveLength(0);
  await userEvent.click(screen.getByText(/Review Kit’s proposed reply/));
  await expect.element(screen.getByText(/Here is a copy/)).toBeVisible();
  expect(screen.getByText(/Earlier case version/).elements()).toHaveLength(0);
  await clickButton(button("Claim"));
  await expect.element(screen.getByText(/Earlier case version/)).toBeVisible();
  await expect.element(button("Reply")).toBeVisible();
  deliveryPending = true;
  await clickButton(button("Draft with my agent"));
  await expect.element(screen.getByText(/Refresh mail before drafting/)).toBeVisible();
  expect(openDraft).not.toHaveBeenCalled();
  await clickButton(button("Refresh"));
  await expect.element(screen.getByText(/Ask the sender to check delivery/)).toBeVisible();
  expect(button("Draft with my agent").elements()).toHaveLength(0);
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

function completedReply(ref: ScopedThreadRef, records: readonly ComposerContextRecord[]) {
  const { visibleTurnItems, historyRunId } = makeStreamingTimelineFixture();
  const base = makeThreadProjectionFixture();
  const thread = { ...base.thread, id: ref.threadId };
  const rows = visibleTurnItems
    .filter(({ item }) => item.runId === historyRunId)
    .map((row) => {
      const item = { ...row.item, threadId: ref.threadId };
      return {
        ...row,
        sourceThreadId: ref.threadId,
        item:
          item.type === "user_message"
            ? { ...item, text: MAIL_DRAFT_PROMPT, context: { version: 1 as const, records } }
            : item.type === "assistant_message"
              ? { ...item, text: response }
              : item,
      };
    });
  const projection = {
    ...base,
    thread,
    runs: [
      {
        id: historyRunId,
        threadId: ref.threadId,
        ordinal: 1,
        modelSelection: thread.modelSelection,
        providerInstanceId: thread.providerInstanceId,
        providerThreadId: null,
        activeAttemptId: null,
        rootNodeId: null,
        userMessageId: MessageId.make("history-user"),
        status: "completed" as const,
        requestedAt: base.updatedAt,
        startedAt: base.updatedAt,
        completedAt: base.updatedAt,
        checkpointId: null,
        contextHandoffId: null,
      },
    ],
  };
  timeline.projection.mockReturnValue({ environmentId: ref.environmentId, projection });
  timeline.rows.mockReturnValue(rows);
  return { projection, rows };
}

it("drafts from every Support page in the active thread, preserving existing text and refusing incomplete reads", async () => {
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
    .mockResolvedValueOnce({ body: last.body, truncated: false, attachments: [] })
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

  await clickButton(screen.getByRole("button", { name: "Draft with my agent" }));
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
  expect(prompt).toContain(MAIL_DRAFT_PROMPT);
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
  const { projection, rows } = completedReply(thread, records!);
  expect(mailReplyText(projection, rows, "another-chip")).toBeNull();
  const mixed = rows.map((row) =>
    row.item.type === "user_message"
      ? {
          ...row,
          item: {
            ...row.item,
            context: {
              version: 1 as const,
              records: [
                ...records!,
                workObjectRecord({
                  kind: "email",
                  source: "Support",
                  title: "Other customer",
                  body: "Different case",
                }),
              ],
            },
          },
        }
      : row,
  );
  expect(mailReplyText(projection, mixed, records![0]!.contextId)).toBeNull();
  const partial = rows.map((row) =>
    row.item.type === "assistant_message"
      ? { ...row, item: { ...row.item, streaming: true } }
      : row,
  );
  expect(mailReplyText(projection, partial, records![0]!.contextId)).toBeNull();
  await screen.rerender(reader());
  await clickButton(screen.getByRole("button", { name: "Review agent reply" }));
  expect(reply).toHaveBeenCalledWith(
    expect.objectContaining({ mode: "reply", latestId: newest.id }),
  );
  await clickButton(screen.getByRole("button", { name: "Reply all" }));
  expect(reply).toHaveBeenLastCalledWith(
    expect.objectContaining({ mode: "replyAll", latestId: newest.id }),
  );
  const closeReply = vi.fn();
  const editor = (message: typeof newest) => (
    <PantherPanelHostContext value={host}>
      <SupportComposer
        key={message.id}
        sender={mailbox}
        draftId={null}
        reply={{ mode: "replyAll", threadId: id, message, latestId: newest.id }}
        onClose={closeReply}
      />
    </PantherPanelHostContext>
  );
  await screen.rerender(editor(middle));
  expect(page.getByRole("button", { name: "Insert into reply" }).elements()).toHaveLength(0);
  await screen.rerender(editor(newest));
  const body = page.getByRole("textbox", { name: "Message" });
  await expect.element(body).toHaveValue("");
  await expect.element(page.getByRole("textbox", { name: "Cc" })).toHaveValue(newest.cc);
  await clickButton(page.getByRole("button", { name: "Insert into reply" }));
  await expect.element(body).toHaveValue(response);
  await expect.element(page.getByRole("textbox", { name: "To" })).toHaveValue(newest.from);
  await expect.element(page.getByRole("textbox", { name: "Cc" })).toHaveValue(newest.cc);
  await userEvent.fill(body, "My own edits.");
  expect(page.getByRole("button", { name: "Insert into reply" }).elements()).toHaveLength(0);
  expect(request).toHaveBeenCalledTimes(6);
  request.mockImplementationOnce(async (_path, options) => ({
    ...draft,
    id: (options!.body as { requestId: string }).requestId,
    body: "My own edits.",
  }));
  await clickButton(page.getByRole("button", { name: "Save and close" }));
  await vi.waitFor(() => expect(closeReply).toHaveBeenCalledWith("saved"));
  expect(request).toHaveBeenCalledTimes(7);
  await screen.rerender(editor(middle));
  await screen.rerender(editor(newest));
  expect(page.getByRole("button", { name: "Insert into reply" }).query()).toBeNull();
  store.clearComposerContent(thread);
  clearPantherDraftContexts(thread);
});

it("opens a separate reply for a second customer without modifying the first draft", async () => {
  setup();
  const env = EnvironmentId.make("local");
  const thread = scopeThreadRef(env, ThreadId.make("alpha"));
  const next = scopeThreadRef(env, ThreadId.make("beta"));
  const draftId = DraftId.make("beta-reply");
  const store = useComposerDraftStore.getState();
  store.setProjectDraftThreadId(scopeProjectRef(env, ProjectId.make("beta-project")), draftId, {
    threadId: next.threadId,
  });
  openDraft.mockResolvedValueOnce({ threadRef: next, draftId });
  const host: PantherPanelHost = {
    surfaceId: "test",
    section: "mail",
    href: "/mail",
    active: true,
    threadRef: thread,
    composerDraftTarget: thread,
    navigateHref: vi.fn(),
    setTitle: vi.fn(),
    attachToThread: (items) =>
      attachWorkObjectsToComposer({ ...items, target: thread, threadRef: thread }),
  };
  const action = (name: string) => (
    <PantherPanelHostContext value={host}>
      <MailAgentActions
        links={[]}
        reply={{ source: name, open: vi.fn() }}
        load={async () => ({
          kind: "email",
          title: "Invoice",
          source: "Support",
          body: name,
          complete: true,
        })}
      />
    </PantherPanelHostContext>
  );
  await using screen = await render(action("Alpha"));
  const draft = screen.getByRole("button", { name: "Draft with my agent" });
  await clickButton(draft);
  expect(openDraft).not.toHaveBeenCalled();
  const original = store.getComposerDraft(thread)!.prompt;
  await screen.rerender(action("Beta"));
  await clickButton(draft);
  expect(openDraft).toHaveBeenCalledTimes(1);
  expect(store.getComposerDraft(thread)?.prompt).toEqual(original);
  expect(readPantherDraftContextRecords(thread, original)).toMatchObject([
    { payload: { body: "Alpha" } },
  ]);
  const prompt = store.getComposerDraft(draftId)!.prompt;
  expect(readPantherDraftContextRecords(draftId, prompt)).toMatchObject([
    { payload: { body: "Beta" } },
  ]);
  for (const target of [thread, draftId]) {
    clearPantherDraftContexts(target);
    store.clearComposerContent(target);
  }
  store.clearDraftThread(draftId);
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
      reply={{ source: "test", open: vi.fn() }}
      load={async () => ({
        kind: "email",
        title: "Private",
        source: "Gmail",
        body: "Customer question",
      })}
    />,
  );
  await clickButton(screen.getByRole("button", { name: "Draft with my agent" }));
  expect(openDraft).toHaveBeenCalledTimes(1);
  vi.mocked(titlecatSessionId).mockReturnValue("login-B");
  await act(async () => opened.resolve({ threadRef, draftId }));
  expect(store.getComposerDraft(draftId)?.prompt).toBe("Already there.");
  store.clearComposerContent(draftId);
  vi.mocked(titlecatSessionId).mockReturnValue("login-A");
});

it("inserts only the reviewed Gmail answer above the quote and waits for explicit Save draft", async () => {
  const source = mailReplySource("gmail", "me@example.org", "inbox", "last");
  const quote = "\n\nOn Monday, Lee wrote:\n> Which county?";
  const { ui, request, onSaved, onSent, draft } = personal({
    replySource: source,
    replyQuote: quote,
    title: "Reply all",
    seed: {
      text: quote,
      subject: "Re: County",
      to: [{ name: "", email: "lee@example.org" }],
      cc: [{ name: "", email: "jo@example.org" }],
    },
  });
  const thread = scopeThreadRef(EnvironmentId.make("local"), ThreadId.make("gmail"));
  const store = useComposerDraftStore.getState();
  const host: PantherPanelHost = {
    surfaceId: "test",
    section: "mail",
    href: "/mail",
    active: true,
    threadRef: thread,
    composerDraftTarget: thread,
    navigateHref: vi.fn(),
    setTitle: vi.fn(),
    attachToThread: (items) =>
      attachWorkObjectsToComposer({ ...items, target: thread, threadRef: thread }),
  };
  await using screen = await render(
    <PantherPanelHostContext value={host}>
      <MailAgentActions
        personal
        links={[]}
        reply={{ source, open: vi.fn() }}
        load={async () => ({
          kind: "email",
          title: "County",
          source: "Gmail",
          body: "Which county?",
          complete: true,
        })}
      />
    </PantherPanelHostContext>,
  );
  await clickButton(screen.getByRole("button", { name: "Draft with my agent" }));
  const prompt = store.getComposerDraft(thread)!.prompt;
  completedReply(thread, readPantherDraftContextRecords(thread, prompt)!);
  await screen.rerender(<PantherPanelHostContext value={host}>{ui}</PantherPanelHostContext>);
  const body = screen.getByRole("textbox", { name: "Message" });
  const insert = screen.getByRole("button", { name: "Insert into reply" });
  const send = screen.getByRole("button", { name: "Send", exact: true });
  await expect.element(body).toHaveValue(quote);
  await expect.element(send).toBeDisabled();
  await act(() => {
    body
      .element()
      .dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter", metaKey: true }));
  });
  expect(request).not.toHaveBeenCalled();
  vi.mocked(titlecatSessionId).mockReturnValue("login-B");
  await clickButton(insert);
  await expect.element(body).toHaveValue(quote);
  vi.mocked(titlecatSessionId).mockReturnValue("login-A");
  await clickButton(insert);
  await expect.element(body).toHaveValue(response + quote);
  await expect.element(send).toBeEnabled();
  await clickButton(screen.getByRole("button", { name: "Remove quoted message" }));
  await expect.element(body).toHaveValue(response);
  await userEvent.fill(body, response + quote);
  await clickButton(screen.getByRole("button", { name: "Remove quoted message" }));
  await expect.element(body).toHaveValue(response);
  await clickButton(screen.getByRole("button", { name: "Restore quoted message" }));
  await expect.element(body).toHaveValue(response + quote);
  await expect.element(screen.getByRole("textbox", { name: "Cc" })).toHaveValue("jo@example.org");
  using _timers = fakeTimers();
  await userEvent.fill(body, "   " + quote);
  await expect.element(send).toBeDisabled();
  const files = screen.container.querySelector<HTMLInputElement>("input[type=file]")!;
  await userEvent.upload(files, new File(["abc"], "note.txt", { type: "text/plain" }));
  await expect.element(send).toBeEnabled();
  await clickButton(screen.getByRole("button", { name: "Remove note.txt" }));
  await expect.element(send).toBeDisabled();
  await userEvent.fill(body, "I reviewed this.");
  await act(() => vi.advanceTimersByTimeAsync(2500));
  expect(request).not.toHaveBeenCalled();
  request.mockResolvedValueOnce(draft);
  await clickButton(screen.getByRole("button", { name: "Save draft" }));
  expect(onSaved).toHaveBeenCalledOnce();
  expect(onSent).not.toHaveBeenCalled();
  expect(request).toHaveBeenCalledOnce();
  await screen.rerender(
    <PantherPanelHostContext value={host}>
      <MailAgentActions personal links={[]} reply={{ source, open: vi.fn() }} load={vi.fn()} />
    </PantherPanelHostContext>,
  );
  await expect.element(screen.getByRole("button", { name: "Draft with my agent" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Review agent reply" }).query()).toBeNull();
  store.clearComposerContent(thread);
  clearPantherDraftContexts(thread);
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
