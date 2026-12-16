import { assert, it } from "@effect/vitest";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { afterEach, vi } from "vite-plus/test";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronMenu from "../electron/ElectronMenu.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import { openSlackMessageLink } from "./SlackMessageLinks.ts";
import { titlecatChromeBridge } from "./TitlecatChromeBridge.ts";
import { showTitlecatChromeMenu } from "./TitlecatChromeMenu.ts";

const launch = vi.hoisted(() =>
  vi.fn((_file: string, _args: string[], _options: unknown, done: (error: Error | null) => void) =>
    done(null),
  ),
);
vi.mock("node:child_process", () => ({ execFile: launch }));
vi.mock("electron", () => ({}));

const uuid = "12345678-9abc-4def-9123-456789abcdef";
const commitment = { kind: "commitment", id: uuid } as const;

afterEach(() => {
  launch.mockClear();
  vi.unstubAllGlobals();
});

it.effect(
  "routes ordinary commit links and Slack permalinks through the same browser choices",
  () =>
    Effect.gen(function* () {
      const url = "https://titlecat.slack.com/archives/C0123456789/p1712345678000100?thread_ts=1.2";
      const wrapped = "https://slack-redir.net/link?url=" + encodeURIComponent(url);
      const frame = { url: "panther://app/#/threads/test/example", detached: false };
      const send = vi.fn();
      const window = {
        isDestroyed: () => false,
        webContents: { isDestroyed: () => false, mainFrame: frame, getURL: () => frame.url, send },
      } as unknown as Electron.BrowserWindow;
      const showContextMenu = vi.fn((_menu: ElectronMenu.ElectronMenuContextInput) =>
        Effect.succeedSome("persistent"),
      );
      const services = Layer.mergeAll(
        Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
          platform: "darwin",
        } as DesktopEnvironment.DesktopEnvironment["Service"]),
        Layer.mock(ElectronWindow.ElectronWindow, {
          main: Effect.succeedSome(window),
          focusedMainOrFirst: Effect.succeedSome(window),
        }),
        Layer.mock(ElectronMenu.ElectronMenu, { showContextMenu }),
        Layer.mock(ElectronShell.ElectronShell, {}),
      );
      const request = (target: "persistent" | "chrome", action: unknown, href = wrapped) =>
        openSlackMessageLink
          .handler({ url: href, action }, { sender: { id: 1 }, senderFrame: frame })
          .pipe(
            Effect.provide(
              Layer.merge(
                services,
                Layer.mock(DesktopClientSettings.DesktopClientSettings, {
                  get: Effect.succeedSome({
                    ...DEFAULT_CLIENT_SETTINGS,
                    pantherSlackLinkTarget: target,
                  }),
                }),
              ),
            ),
          );
      const click = { type: "click", alternate: false };
      const commandClick = { type: "click", alternate: true };
      const commit = "https://github.com/acme/app/commit/" + "a".repeat(40);
      assert.strictEqual(
        yield* request("chrome", click, "https://outside.example/oauth/authorize"),
        "cancelled",
      );
      assert.strictEqual(yield* request("chrome", click, "https://localhost:3000"), "cancelled");
      assert.strictEqual(yield* request("persistent", commandClick, commit), "opened");
      assert.strictEqual(yield* request("chrome", commandClick, commit), "opened");
      assert.strictEqual(
        yield* request(
          "chrome",
          { type: "menu", position: { x: 10, y: 10 }, source: "mouse" },
          commit,
        ),
        "opened",
      );
      assert.strictEqual(yield* request("chrome", click), "opened");
      assert.strictEqual(yield* request("persistent", commandClick), "opened");
      assert.strictEqual(yield* request("persistent", click), "opened");
      assert.strictEqual(yield* request("chrome", commandClick), "opened");
      assert.strictEqual(
        yield* request("chrome", { type: "menu", position: { x: 10, y: 10 }, source: "mouse" }),
        "opened",
      );
      showContextMenu.mockReturnValueOnce(Effect.succeedSome("link-to-thread"));
      assert.strictEqual(
        yield* request(
          "chrome",
          {
            type: "menu",
            position: { x: 10, y: 10 },
            source: "mouse",
            contextActions: ["open-in-preview", "link-to-thread"],
          },
          "https://github.com/acme/app/pull/42",
        ),
        "link-to-thread",
      );
      assert.deepStrictEqual(
        showContextMenu.mock.lastCall?.[0].items.map((item) => item.label),
        [
          "Open in Google Chrome (default)",
          "Open in Persistent browser (⌘-click)",
          "Open in integrated browser",
          "Link to thread",
          "Copy Link",
        ],
      );
      assert.deepStrictEqual(
        launch.mock.calls.map(([, args]) => args),
        [
          ["-b", "com.google.Chrome", commit],
          ["-b", "com.google.Chrome", url],
          ["-b", "com.google.Chrome", url],
        ],
      );
      assert.deepStrictEqual(send.mock.calls, [
        ...Array.from({ length: 2 }, () => ["panther:open-web-link", commit, "persistent-browser"]),
        ...Array.from({ length: 3 }, () => ["panther:open-web-link", url, "persistent-browser"]),
      ]);
      assert.deepStrictEqual(
        showContextMenu.mock.calls[0]?.[0].items.map((item) => item.label),
        ["Open in Google Chrome (default)", "Open in Persistent browser (⌘-click)", "Copy Link"],
      );
    }),
);

function desktop({
  platform = "darwin",
  devServer,
  url = "panther://app/#/records",
  choice = "record",
}: {
  platform?: NodeJS.Platform;
  devServer?: string;
  url?: string;
  choice?: string | null;
} = {}) {
  const frame = { url, detached: false };
  const window = {
    isDestroyed: () => false,
    isFocused: () => true,
    webContents: { isDestroyed: () => false, mainFrame: frame },
  };
  const menu = vi.fn(() => Effect.succeed(Option.fromNullishOr(choice)));
  const services = Layer.mergeAll(
    Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
      platform,
      isDevelopment: !!devServer,
      devServerUrl: Option.map(Option.fromUndefinedOr(devServer), (server) => new URL(server)),
    } as DesktopEnvironment.DesktopEnvironment["Service"]),
    Layer.mock(ElectronWindow.ElectronWindow, {
      main: Effect.succeedSome(window as unknown as Electron.BrowserWindow),
    }),
    Layer.mock(ElectronMenu.ElectronMenu, { showContextMenu: menu }),
  );
  const request = (raw: unknown, senderFrame = frame) =>
    showTitlecatChromeMenu
      .handler(raw, { sender: { id: 1 }, senderFrame })
      .pipe(Effect.provide(services));
  return { request, menu, frame };
}

it("offers the bridge only on Mac and requires a focused user gesture before IPC", async () => {
  const ipc = { invoke: vi.fn().mockResolvedValue("cancelled") };
  assert.isUndefined(titlecatChromeBridge("linux", ipc).showTitlecatChromeMenu);
  const showMenu = titlecatChromeBridge("darwin", ipc).showTitlecatChromeMenu!;
  const userActivation = { isActive: false };
  const hasFocus = vi.fn(() => true);
  vi.stubGlobal("navigator", { userActivation });
  vi.stubGlobal("document", { hasFocus });
  await showMenu(commitment);
  userActivation.isActive = true;
  hasFocus.mockReturnValue(false);
  await showMenu(commitment);
  hasFocus.mockReturnValue(true);
  const extra = { ...commitment, title: "Private", url: "https://example.test/?token=private" };
  await showMenu(extra);
  assert.strictEqual(ipc.invoke.mock.calls.length, 0);
  await showMenu(commitment);
  assert.deepStrictEqual(ipc.invoke.mock.calls, [[showTitlecatChromeMenu.channel, commitment]]);
});

it.effect("only launches Chrome with a canonical record or the fixed store listing", () =>
  Effect.gen(function* () {
    const { request } = desktop();
    assert.strictEqual(yield* request(commitment), "opened");
    yield* request({ kind: "order", id: "72" });
    yield* request({ kind: "order", id: uuid });
    yield* desktop({ choice: "extension" }).request(commitment);
    const urls = [
      `https://app.titlecat.com/title-commitments/${uuid}`,
      "https://app.titlecat.com/admin/resources/property-search-orders/72",
      `https://app.titlecat.com/title-search/orders/${uuid}`,
      "https://chromewebstore.google.com/detail/titlecat/apahoieffagkmfloihfbapplcoeihfhn",
    ];
    assert.deepStrictEqual(
      launch.mock.calls.map(([file, args, options]) => [file, args, options]),
      urls.map((url) => [
        "/usr/bin/open",
        ["-b", "com.google.Chrome", url],
        { env: {}, timeout: 10_000 },
      ]),
    );
  }),
);

it.effect("rejects foreign senders, untrusted development origins and non-locator payloads", () =>
  Effect.gen(function* () {
    const { request, menu, frame } = desktop();
    for (const raw of [
      { kind: "document", id: "6" },
      { ...commitment, url: "https://app.titlecat.com/tc/42?signature=private" },
      { ...commitment, title: "Private" },
      { ...commitment, id: "http://localhost:3000" },
      { ...commitment, id: `${uuid}/12-oak-st` },
      { ...commitment, id: "23?signature=private" },
      { ...commitment, id: ["23"] },
      { ...commitment, id: "0" },
      { ...commitment, id: "1234567890123456789" },
    ]) {
      yield* request(raw);
    }
    yield* request(commitment, { ...frame });
    assert.strictEqual(menu.mock.calls.length, 0);
    for (const input of [
      { platform: "linux" as const },
      { url: "panther://app.example/" },
      { url: "https://app.titlecat.com/" },
      { url: "panther-dev://app/", devServer: "https://remote.example" },
    ]) {
      yield* desktop(input).request(commitment);
    }
    assert.strictEqual(launch.mock.calls.length, 0);
  }),
);

it.effect("requires a native selection in the same live frame and redacts launch errors", () =>
  Effect.gen(function* () {
    const { menu, request, frame } = desktop();
    menu.mockImplementationOnce(() => {
      frame.detached = true;
      return Effect.succeedSome("record");
    });
    yield* request(commitment);
    yield* desktop({ choice: null }).request(commitment);
    assert.strictEqual(launch.mock.calls.length, 0);
    launch.mockImplementationOnce((_file, _args, _options, done) => done(new Error("private")));
    assert.strictEqual(yield* desktop().request(commitment), "unavailable");
  }),
);
