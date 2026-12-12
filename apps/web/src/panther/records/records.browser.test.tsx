import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { TITLECAT_ADMIN_HOSTNAME } from "@t3tools/shared/forkBrand";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import "../theme.css";
import { act, render, stubGlobal } from "../../../test/render";
import { createMemoryStorage, type StateStorage } from "../../lib/storage";
import { selectThreadRightPanelState, useRightPanelStore } from "../../rightPanelStore";
import { MailText } from "../mail/MailMessageView";
import type { WorkObject } from "../objects/workObject";
import { TitlecatRecordAction } from "../titlecat-site/TitlecatRecordAction";
import { CompanyRecords } from "./CompanyRecords";
import { ComposerRecordLinks } from "./ComposerRecordLinks";
import { RecordsPage } from "./RecordsPage";

const draft = vi.hoisted(() =>
  vi.fn<({ objects }: { objects: ReadonlyArray<WorkObject> }) => void>(),
);
vi.mock("../panel/useAddItemsToThread", () => ({ useAddItemsToThread: () => draft }));

function changeAccount(storage: StateStorage, sessionId: string) {
  const key = "panther:titlecat-auth";
  storage.setItem(key, JSON.stringify({ clientId: "test", sessionId, accessToken: "test" }));
  window.dispatchEvent(new StorageEvent("storage", { key }));
}

it("inspects an email link only on demand and returns to the same report after a denied lookup", async () => {
  const site = `https://${TITLECAT_ADMIN_HOSTNAME}`;
  const id = "11bca6ae-1890-4262-b06c-40dcc7b92b11";
  const href = "/mail?mailbox=support&thread=ticket";
  const storage = createMemoryStorage();
  using _storage = stubGlobal("localStorage", storage);
  changeAccount(storage, "reader");
  const requests: unknown[] = [];
  using _fetch = stubGlobal("fetch", async (_url: URL, init?: RequestInit) => {
    const request = JSON.parse(String(init?.body));
    requests.push(request);
    if (request.path === `/panther-records/commitment/${id}`) {
      return Response.json({
        record: {
          kind: "commitment",
          id,
          title: "File 912",
          related: [{ kind: "document", id: "77", title: "Deed" }],
        },
      });
    }
    return Response.json({ error: "Sensitive message" }, { status: 403 });
  });
  const source = `${site}/title-commitments/${id}/12-oak-st?token=private`;
  await using screen = await render(
    <MailText
      inspectRecords
      text={`Please investigate ${source} and ${source}.\n\n> ${site}/tc/88`}
    />,
    { router: href },
  );
  const trigger = screen.getByRole("button", { name: /Inspect Title commitment/ });
  await expect.element(trigger).toBeVisible();
  expect(requests).toEqual([]);
  await userEvent.click(trigger);
  await expect.element(screen.getByRole("heading", { name: "File 912" })).toBeVisible();
  await userEvent.click(screen.getByRole("link", { name: /Deed/ }));
  await expect.element(screen.getByText(/This record is unavailable/)).toBeVisible();
  expect(screen.container.textContent).not.toContain("Sensitive message");
  await userEvent.click(screen.getByRole("button", { name: "Back to email" }));
  await expect.element(trigger).toHaveFocus();
  expect(screen.router?.state.location.href).toBe(href);
  await userEvent.click(trigger);
  await expect.element(screen.getByRole("heading", { name: "File 912" })).toBeVisible();
  await act(() => changeAccount(storage, "another-reader"));
  await expect.element(trigger).toHaveAttribute("aria-expanded", "false");
  expect(screen.container.textContent).not.toContain("File 912");
  expect(requests).toEqual([
    { method: "GET", path: `/panther-records/commitment/${id}` },
    { method: "GET", path: "/panther-records/document/77" },
    { method: "GET", path: `/panther-records/commitment/${id}` },
  ]);
});

it("inspects links in the current thread without saving the signed URL to the panel", async () => {
  const thread = scopeThreadRef(EnvironmentId.make("records"), ThreadId.make("inspect"));
  using _thread = {
    [Symbol.dispose]: () => useRightPanelStore.getState().closeSurface(thread, "panther:records"),
  };
  const panel = () =>
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, thread);
  const url = `https://${TITLECAT_ADMIN_HOSTNAME}/documents/51/viewer?token=private`;
  let prompt = `Review ${url}.`;
  await using screen = await render(
    <ComposerRecordLinks
      threadRef={thread}
      prompt={prompt}
      editPrompt={(edit) => {
        prompt = edit(prompt);
      }}
    />,
  );
  await userEvent.click(screen.getByRole("button", { name: /Replace .* link with the record ID/ }));
  expect(prompt).toBe("Review titlecat-record:document:51.");
  await userEvent.click(screen.getByRole("button", { name: /Inspect Recorded document/ }));
  expect(panel().surfaces).toMatchObject([{ href: "/records?kind=document&id=51" }]);
  await screen.rerender(
    <TitlecatRecordAction threadRef={thread} url={`https://example.org/documents/52`} />,
  );
  expect(screen.container.textContent).toBe("");
  await screen.rerender(
    <TitlecatRecordAction
      threadRef={thread}
      url={`https://${TITLECAT_ADMIN_HOSTNAME}/tc/52?token=private`}
    />,
  );
  await userEvent.click(screen.getByRole("button", { name: /Inspect Title commitment/ }));
  expect(panel().surfaces).toMatchObject([{ href: "/records?kind=commitment&id=52" }]);
  expect(JSON.stringify(panel())).not.toContain("private");
});

it("keeps the company filter when moving from recent files to a recording search", async () => {
  const companyId = "55667788-1234-4abc-8000-0123456789ab";
  const storage = createMemoryStorage();
  storage.setItem(
    "panther:titlecat-auth",
    JSON.stringify({ clientId: "test", accessToken: "test" }),
  );
  using _storage = stubGlobal("localStorage", storage);
  const searches: unknown[] = [];
  using _fetch = stubGlobal("fetch", async (_url: URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    searches.push(body.query);
    const records = body.query.query
      ? [{ kind: "document", id: "87", title: "Mortgage" }]
      : ["31", "32", "33", "34"].map((id) => ({ kind: "commitment", id, title: `File ${id}` }));
    return Response.json({ records, hasMore: false });
  });
  await using screen = await render(<CompanyRecords companyId={companyId} compact />);
  await expect.element(screen.getByText("File 33")).toBeVisible();
  expect(screen.container.textContent).not.toContain("File 34");
  await userEvent.click(screen.getByRole("link", { name: "All files" }));
  expect(screen.router?.state.location.href).toBe(`/crm/companies/${companyId}?tab=files`);
  await screen.rerender(<CompanyRecords companyId={companyId} />);
  await expect.element(screen.getByText("File 34")).toBeVisible();
  await userEvent.fill(screen.getByRole("searchbox"), "rec:54789");
  await userEvent.click(screen.getByRole("button", { name: "Search", exact: true }));
  await expect.element(screen.getByText("Mortgage")).toBeVisible();
  expect(searches).toEqual([{ company: companyId }, { company: companyId, query: "rec:54789" }]);
});

it("opens a recording, attaches only the chosen fields and clears the search on account change", async () => {
  const record = {
    kind: "document",
    id: "218",
    title: "Deed",
    subtitle: "Reception #123456",
    url: `https://${TITLECAT_ADMIN_HOSTNAME}/documents/218`,
    related: [{ kind: "commitment", id: "731", title: "File 731" }],
    details: [
      { label: "County", value: "Ferry" },
      { label: "Recorded", value: "2026-03-14" },
    ],
  };
  const storage = createMemoryStorage();
  using _storage = stubGlobal("localStorage", storage);
  using _fetch = stubGlobal("fetch", async (url: URL, init?: RequestInit) => {
    if (url.pathname.endsWith("/api/connections")) {
      return Response.json({
        employee: "user@example.test",
        google: { connected: false },
        slack: { connected: false },
      });
    }
    if (url.pathname.endsWith("/api/item-sessions/query")) return Response.json({ sessions: [] });
    const { path } = JSON.parse(String(init?.body));
    if (path === "/panther-records") return Response.json({ records: [record], hasMore: false });
    if (path === "/panther-records/document/218") return Response.json({ record });
    if (path === "/panther-records/commitment/731")
      return Response.json({ record: record.related[0] });
    return Response.json({}, { status: 404 });
  });
  changeAccount(storage, "first");
  await using screen = await render(<RecordsPage />, { router: "/records" });
  const search = screen.getByRole("searchbox", { name: "Search TitleCat records" });
  await userEvent.fill(search, "rec:123456");
  await userEvent.click(screen.getByRole("button", { name: "Search", exact: true }));
  await userEvent.click(screen.getByRole("link", { name: /Deed/ }));
  await expect
    .element(screen.getByRole("link", { name: "Open in TitleCat" }))
    .toHaveAttribute("href", record.url);
  await userEvent.click(screen.getByRole("button", { name: "Choose fields" }));
  const add = screen.getByRole("button", { name: "Add selection to thread" });
  await expect.element(add).toBeDisabled();
  await userEvent.click(screen.getByRole("checkbox", { name: "Include Recorded" }));
  await userEvent.click(add);
  expect(draft).toHaveBeenCalledOnce();
  expect(draft.mock.calls[0]?.[0].objects[0]?.fields).toEqual([record.details[1]]);
  expect(JSON.stringify(draft.mock.calls)).not.toMatch(/Deed|Ferry|123456/);
  await userEvent.click(screen.getByRole("link", { name: /File 731/ }));
  await expect.element(screen.getByRole("heading", { name: "File 731" })).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Back to Recorded document #218" }));
  await expect.element(screen.getByRole("heading", { name: "Deed" })).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Back to results" }));
  await expect.element(search).toHaveValue("rec:123456");
  await act(() => changeAccount(storage, "second"));
  await expect.element(search).toHaveValue("");
  expect(screen.container.textContent).not.toContain("Deed");
});
