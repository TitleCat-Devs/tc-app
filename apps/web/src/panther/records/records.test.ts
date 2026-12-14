import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { TITLECAT_ADMIN_HOSTNAME } from "@t3tools/shared/forkBrand";
import { AsyncResult } from "effect/reactivity";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import * as browser from "../../browser/openFileInPreview";
import * as previewRuntime from "../../browser/previewRuntime";
import { createMemoryStorage } from "../../lib/storage";
import { applyPreviewServerSnapshot, resetPreviewStateForTests } from "../../previewStateStore";
import { selectActiveRightPanelSurface, useRightPanelStore } from "../../rightPanelStore";
import { itemHref } from "../links/itemRef";
import { isTitlecatSignInRequired } from "../titlecat/titlecatAdmin";
import { receiveWorkSites } from "../work-browser/workSite";
import { launchWorkspacePage, openTitlecatBrowserTab } from "../panel/openWorkspaceTab";
import { workspaceBrowserRef } from "../panel/workspaceBrowser";
import * as access from "../../state/session";
import { messageRecords } from "./messageRecords";
import {
  composerRecordLinks,
  parseTitlecatRecordUrl,
  recordFromQuery,
  recordSourceUrl,
  replaceRecordLinks,
} from "./recordLinks";
import { recordItemRef, recordObject } from "./recordObject";
import {
  getTitlecatRecord,
  listTitlecatRecords,
  searchTitlecatRecords,
  type TitlecatRecord,
} from "./recordsApi";

const origin = `https://${TITLECAT_ADMIN_HOSTNAME}`;
const uuid = "12345678-9abc-4def-9123-456789abcdef";
const signedOrder = `${origin}/title-search/orders/${uuid}?expires=123&signature=private`;
const commitment: TitlecatRecord = {
  kind: "commitment",
  id: uuid,
  title: "File ABC-123",
  subtitle: "17 Lake Avenue",
  status: "Generated",
  url: `${origin}/title-commitments/${uuid}/17-lake-avenue?token=private#internal`,
  details: [
    { label: "Team", value: "Escrow" },
    { label: "Due", value: "Friday" },
  ],
  related: [{ kind: "document", id: "18", title: "Deed" }],
};

function signIn() {
  const storage = createMemoryStorage();
  storage.setItem(
    "panther:titlecat-auth",
    JSON.stringify({ clientId: "panther", sessionId: "test", accessToken: "employee" }),
  );
  vi.stubGlobal("localStorage", storage);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("TitleCat links", () => {
  it("resumes the exact workspace TitleCat page without claiming a thread browser", () => {
    const host = EnvironmentId.make("local");
    const thread = scopeThreadRef(host, ThreadId.make("review"));
    const page = workspaceBrowserRef(host);
    using _scope = vi.spyOn(access, "readEnvironmentScope").mockReturnValue(true);
    const panel = useRightPanelStore.getState();
    using _reset = {
      [Symbol.dispose]() {
        resetPreviewStateForTests();
        useRightPanelStore.setState(panel);
      },
    };
    using _runtime = vi.spyOn(previewRuntime, "isPreviewAvailableFor").mockReturnValue(true);
    using open = vi
      .spyOn(browser, "openUrlInPreview")
      .mockResolvedValue(AsyncResult.success(undefined));
    const load = (owner: typeof thread, tabId: string, url: string) => {
      applyPreviewServerSnapshot(owner, {
        threadId: owner.threadId,
        tabId,
        navStatus: { _tag: "Success", url, title: "" },
        canGoBack: false,
        canGoForward: false,
        updatedAt: "2026-01-01T00:00:00.000Z",
      });
      panel.openBrowser(owner, tabId);
    };
    const active = () =>
      selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, thread)?.id;
    load(page, "home", origin);
    load(page, "order", signedOrder);
    load(thread, "order", signedOrder);
    expect(active()).toBe("browser:order");
    expect(launchWorkspacePage(thread, "/titlecat")).toBe(true);
    expect(active()).toBe("panther:browser:order");
    openTitlecatBrowserTab(thread, { reuseExisting: true, url: origin });
    expect(active()).toBe("panther:browser:home");
    openTitlecatBrowserTab(thread, { reuseExisting: true, url: signedOrder });
    expect(active()).toBe("panther:browser:order");
    expect(open).not.toHaveBeenCalled();
    const differentPage = `${signedOrder}#page=2`;
    openTitlecatBrowserTab(thread, { reuseExisting: true, url: differentPage });
    expect(open).toHaveBeenCalledWith(
      expect.objectContaining({ threadRef: page, url: differentPage }),
    );
    openTitlecatBrowserTab(thread);
    expect(open).toHaveBeenCalledWith(
      expect.objectContaining({ threadRef: page, url: origin + "/" }),
    );

    signIn();
    vi.stubGlobal("window", { desktopBridge: { workBrowser: {} } });
    const requested = vi.fn();
    const stop = receiveWorkSites(host, "test", requested);
    try {
      expect(launchWorkspacePage(thread, "/titlecat")).toBe(true);
      expect(active()).toBe("panther:persistent-browser");
      expect(requested).toHaveBeenLastCalledWith({ type: "titlecat" });
      openTitlecatBrowserTab(thread, { url: signedOrder });
      expect(requested).toHaveBeenLastCalledWith({ type: "titlecat", url: signedOrder });
      expect(active()).toBe("panther:persistent-browser");
      expect(open).toHaveBeenCalledTimes(2);
      expect(JSON.stringify(useRightPanelStore.getState().byThreadKey)).not.toContain("signature");
    } finally {
      stop();
    }
  });

  it("deduplicates explicit CRM links without converting file numbers or internal references", () => {
    expect(
      messageRecords(
        `See [order](${signedOrder}) and ${origin}/tc/31. Compare titlecat-record:document:52 and file #99.`,
        `${origin}/title-commitments/31?token=private`,
      ),
    ).toEqual([
      { kind: "commitment", id: "31" },
      { kind: "order", id: uuid },
    ]);
  });

  it("recognizes current, legacy and staff routes without retaining signed parameters or slugs", () => {
    for (const [path, kind, id] of [
      [`/title-commitments/${uuid.toUpperCase()}/17-lake`, "commitment", uuid],
      [`/title-commitments/${uuid}`, "commitment", uuid],
      ["/tc/42", "commitment", "42"],
      ["/title-commitments/42", "commitment", "42"],
      [`/title-search/orders/${uuid}`, "order", uuid],
      [`/property-search/orders/${uuid}?signature=private`, "order", uuid],
      ["/documents/18", "document", "18"],
      ["/documents/18/viewer", "document", "18"],
      ["/feedback-reviews/24/", "feedback", "24"],
      ["/admin/resources/documents/18", "document", "18"],
      ["/admin/resources/title-commitments/42", "commitment", "42"],
      ["/admin/resources/kit-fixes/30", "kit-fix", "30"],
      ["/admin/resources/property-search-orders/20", "order", "20"],
    ]) {
      expect(parseTitlecatRecordUrl(origin + path)).toEqual({ kind, id });
    }
    expect(recordSourceUrl(commitment)).toBe(`${origin}/title-commitments/${uuid}`);
    expect(recordSourceUrl({ kind: "order", id: uuid, url: signedOrder })).toBeUndefined();
    expect(
      recordSourceUrl({ kind: "document", id: "17", url: `${origin}/documents/18` }),
    ).toBeUndefined();
  });

  it("never looks up foreign origins, credentials, malformed IDs or unsupported paths", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    signIn();
    for (const link of [
      `http://${TITLECAT_ADMIN_HOSTNAME}/tc/123`,
      `${origin}.example.org/tc/123`,
      `${origin}:444/tc/123`,
      `https://user@${TITLECAT_ADMIN_HOSTNAME}/tc/123`,
      `https://example.org/ref?next=${origin}/tc/123`,
      `${origin}/tc/0`,
      `${origin}/documents/private/${uuid}/15?signature=private`,
      `${origin}/documents/12/download`,
      `${origin}/feedback-reviews/12/comments`,
      `${origin}/admin/resources/users/12`,
      "titlecat-record:commitment:../12",
    ]) {
      expect(composerRecordLinks(link)).toEqual([]);
      expect((await searchTitlecatRecords(link)).records).toEqual([]);
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("replaces only whole links to the chosen record in prose and Markdown", () => {
    const first = `${origin}/tc/12`;
    const second = `${origin}/tc/123`;
    const prompt = `[File](${first}), ${first}?token=private. Also ${second}.`;
    const locator = { kind: "commitment", id: "12" } as const;
    expect(composerRecordLinks(prompt)).toEqual([
      { locator, hasUrl: true },
      { locator: { kind: "commitment", id: "123" }, hasUrl: true },
    ]);
    const replaced = replaceRecordLinks(prompt, locator);
    expect(replaced).toBe(
      `[File](titlecat-record:commitment:12), titlecat-record:commitment:12. Also ${second}.`,
    );
    expect(composerRecordLinks(replaced)[0]).toEqual({ locator, hasUrl: false });
    expect(recordFromQuery("titlecat-record:commitment:12")).toEqual(locator);
  });
});

describe("TitleCat record access", () => {
  it("sends a locator to the employee API without forwarding the signed URL", async () => {
    signIn();
    const fetch = vi.fn(async (_url: URL, _init?: RequestInit) =>
      Response.json({ record: { kind: "order", id: uuid, title: "Order" } }),
    );
    vi.stubGlobal("fetch", fetch);
    await searchTitlecatRecords(signedOrder);
    const [url, init] = fetch.mock.calls[0]!;
    expect(url.pathname.endsWith("/api/crm")).toBe(true);
    expect(init?.headers).toMatchObject({ Authorization: "Bearer employee" });
    expect(JSON.parse(String(init?.body))).toEqual({
      method: "GET",
      path: `/panther-records/order/${uuid}`,
    });
  });

  it("keeps the company restriction on file searches and rejects an empty company ID", async () => {
    signIn();
    const fetch = vi.fn(async (_url: URL, _init?: RequestInit) =>
      Response.json({ records: [commitment], hasMore: true }),
    );
    vi.stubGlobal("fetch", fetch);
    const result = await listTitlecatRecords("17 Lake", uuid);
    expect(result.hasMore).toBe(true);
    expect(result.records[0]?.url).toBe(`${origin}/title-commitments/${uuid}`);
    expect(result.records[0]).not.toHaveProperty("details");
    expect(result.records[0]).not.toHaveProperty("related");
    expect(JSON.parse(String(fetch.mock.calls[0]![1]?.body)).query).toEqual({
      company: uuid,
      query: "17 Lake",
    });
    await expect(listTitlecatRecords("17 Lake", "")).rejects.toThrow();
    await listTitlecatRecords("rec: 2026-00123", uuid);
    expect(JSON.parse(String(fetch.mock.calls[1]![1]?.body)).query).toEqual({
      company: uuid,
      query: "rec: 2026-00123",
    });
    await searchTitlecatRecords("rec:ab");
    await searchTitlecatRecords("rec:123?signature=private");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("keeps sign-in distinct from access denial and omits backend details on errors", async () => {
    const fetch = vi.fn(async () => Response.json({ error: "Sensitive message" }, { status: 403 }));
    vi.stubGlobal("fetch", fetch);
    vi.stubGlobal("localStorage", createMemoryStorage());
    const error = await getTitlecatRecord(commitment).catch((cause: unknown) => cause);
    expect(isTitlecatSignInRequired(error)).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
    signIn();
    await expect(getTitlecatRecord(commitment)).rejects.toThrow(/^This record is unavailable/);
  });

  it("uses the canonical record ID on session links and includes only selected facts in an excerpt", async () => {
    signIn();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ record: commitment })),
    );
    const file = await getTitlecatRecord({ kind: "commitment", id: "42" });
    const link = recordItemRef(file);
    expect(link.id).toBe(`titlecat-record:commitment:${uuid}`);
    expect(itemHref(link)).toBe(`/records?kind=commitment&id=${uuid}`);
    expect(recordObject(file).body).toContain("17 Lake Avenue");
    const excerpt = recordObject(file, [file.details[1]!]);
    expect(excerpt.fields).toEqual([{ label: "Due", value: "Friday" }]);
    expect(JSON.stringify({ link, excerpt })).not.toMatch(
      /Escrow|Deed|ABC-123|Lake|Generated|private/i,
    );
  });
});
