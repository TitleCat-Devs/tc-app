import { defaultParseSearch } from "@tanstack/react-router";
import { TITLECAT_ADMIN_HOSTNAME, TITLECAT_SLACK_HOSTNAME } from "@t3tools/shared/forkBrand";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render, stubGlobal } from "../../test/render";
import { openCommandPalette } from "../commandPaletteBus";
import { useCommandPaletteStore } from "../commandPaletteStore";
import { CommandPalette } from "../components/CommandPalette";
import { createMemoryStorage } from "../lib/storage";
import { readCache } from "./persistedCache";
import { useSharedTitlecatQuery } from "./useTitlecatQuery";
import {
  canSearchWorkspace,
  directWorkspaceResult,
  searchWorkspace,
  workspaceSearchQuery,
} from "./workspaceSearch";

const STORAGE = "panther:titlecat-auth";

function activeAccount() {
  const local = createMemoryStorage();
  const storage = stubGlobal("localStorage", local);
  function change(sessionId?: string) {
    if (sessionId)
      local.setItem(
        STORAGE,
        JSON.stringify({ clientId: "same-client", sessionId, accessToken: "fixture" }),
      );
    else local.removeItem(STORAGE);
    window.dispatchEvent(new StorageEvent("storage", { key: STORAGE }));
  }
  change("first");
  return {
    change,
    [Symbol.dispose]() {
      change();
      storage[Symbol.dispose]();
    },
  };
}

it("resolves exact work links locally, discards signatures and preserves numeric IDs through the router", async () => {
  const fetch = vi.fn();
  using _fetch = stubGlobal("fetch", fetch);
  const number = "710098765432101999";
  const record = directWorkspaceResult(
    "https://" + TITLECAT_ADMIN_HOSTNAME + "/tc/" + number + "?signature=do-not-forward#token",
  );
  expect(record?.scope).toEqual("files");
  expect(defaultParseSearch(new URL(record!.href, location.origin).search)).toEqual({
    id: number,
    kind: "commitment",
  });
  expect(JSON.stringify(record)).not.toMatch(/signature|token|forward/);
  const path = "/archives/C12345/p1700000000000001";
  expect(
    directWorkspaceResult("https://" + TITLECAT_SLACK_HOSTNAME + path + "?thread_ts=secret")?.href,
  ).toBe("/slack?c=C12345&at=p1700000000000001");
  expect(
    directWorkspaceResult("https://" + TITLECAT_SLACK_HOSTNAME + ".example.test" + path),
  ).toBeNull();
  expect(directWorkspaceResult("tit-23")?.href).toBe("/crm/issues/TIT-23");
  expect(workspaceSearchQuery("Northwind").scope).toBeUndefined();
  expect(workspaceSearchQuery("meetings: Northwind")).toEqual({
    scope: "meetings",
    text: "Northwind",
  });
  expect(canSearchWorkspace("rec: 2026/2718")).toBe(true);
  expect(canSearchWorkspace("rec: " + number)).toBe(true);
  expect(workspaceSearchQuery("titlecat: rec: 2026/2718")).toEqual({
    scope: "files",
    text: "rec: 2026/2718",
  });
  expect(canSearchWorkspace(number, "files")).toBe(true);
  expect(directWorkspaceResult(record!.href)).toEqual(record);
  expect(canSearchWorkspace("team@example.test")).toBe(true);
  for (const text of [
    "src/app.ts",
    "../config",
    "name grn_synthetic",
    "note bearer sample",
    "[private] invoice",
    "rec: ../user",
    "https://example.test/secret",
    "beta api-key 123",
    "token=abc",
    "a\nb",
  ]) {
    expect(await searchWorkspace("titlecat", text, new AbortController().signal)).toEqual({
      results: [],
      incomplete: false,
      moreFiles: false,
    });
  }
  expect(fetch).not.toHaveBeenCalled();
});

it("keeps local palette searches local and removes visible results before another employee’s lookup completes", async () => {
  using account = activeAccount();
  useCommandPaletteStore.setState(useCommandPaletteStore.getInitialState(), true);
  const pending = Promise.withResolvers<Response>();
  const calls: string[] = [];
  let second = false;
  using _fetch = stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    if (
      !new URL(input instanceof Request ? input.url : input, location.origin).pathname.endsWith(
        "/api/crm",
      )
    )
      return new Response(null, { status: 404 });
    const body = JSON.parse(String(init?.body)) as { path: string };
    calls.push(body.path);
    if (body.path === "/directory")
      return second
        ? pending.promise
        : Response.json({ companies: [{ id: "old", name: "Northwind Title" }] });
    return Response.json({}, { status: 403 });
  });
  await using _screen = await render(<CommandPalette>{null}</CommandPalette>);
  openCommandPalette({ query: "Northwind" });
  await expect.element(page.getByRole("option", { name: /Search TitleCat for/ })).toBeVisible();
  expect(calls).toEqual([]);
  await userEvent.fill(page.getByRole("combobox"), "customers: Northwind");
  await expect.element(page.getByRole("option", { name: /Northwind Title/ })).toBeVisible();
  expect(calls.toSorted()).toEqual(["/directory", "/people"]);
  second = true;
  await act(() => account.change("second"));
  expect(page.getByRole("option", { name: /Northwind Title/ }).query()).toBeNull();
  pending.resolve(Response.json({ companies: [{ id: "new", name: "Northwind Closing" }] }));
  await expect.element(page.getByRole("option", { name: /Northwind Closing/ })).toBeVisible();
  await act(() => account.change());
  await expect.element(page.getByRole("option", { name: /Sign in to search/ })).toBeVisible();
  expect(page.getByRole("option", { name: /Northwind Closing/ }).query()).toBeNull();
  await userEvent.keyboard("{Escape}");
});

it("never restores a delayed personal response after a login change or writes a volatile result to disk", async () => {
  using account = activeAccount();
  const delayed = Promise.withResolvers<string>();
  const key = "volatile:fixture";
  const load = vi
    .fn<(_: AbortSignal) => Promise<string>>()
    .mockReturnValueOnce(delayed.promise)
    .mockResolvedValue("Second account");
  function Probe() {
    const state = useSharedTitlecatQuery(key, load);
    return <span>{state.status === "ready" ? state.data : state.status}</span>;
  }
  await using screen = await render(<Probe />);
  await vi.waitFor(() => expect(load).toHaveBeenCalledOnce());
  await act(() => account.change("second"));
  expect(load.mock.calls[0]![0].aborted).toBe(true);
  await expect.element(screen.getByText("Second account")).toBeVisible();
  await act(async () => {
    delayed.resolve("First account");
    await delayed.promise;
  });
  expect(screen.container.textContent).toBe("Second account");
  expect(readCache("query:" + key)).toBeUndefined();
  await act(() => account.change());
  await expect.element(screen.getByText("signed-out")).toBeVisible();
});
