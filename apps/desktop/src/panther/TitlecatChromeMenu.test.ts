import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { afterEach, vi } from "vite-plus/test";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronMenu from "../electron/ElectronMenu.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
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
