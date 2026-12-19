import {
  PREVIEW_AUTOMATION_SERVER_OPERATIONS,
  type EnvironmentId,
  type PreviewAutomationClickInput,
  type PreviewAutomationConsoleEntry,
  type PreviewAutomationDialogInput,
  type PreviewAutomationDragInput,
  type PreviewAutomationHoverInput,
  type PreviewAutomationNavigateInput,
  type PreviewAutomationNetworkEntry,
  type PreviewAutomationOpenInput,
  type PreviewAutomationPressInput,
  type PreviewAutomationRequest,
  type PreviewAutomationScrollInput,
  type PreviewAutomationSelectInput,
  type PreviewAutomationSnapshotInput,
  type PreviewAutomationStatus,
  type PreviewAutomationTypeInput,
  type PreviewAutomationWaitForInput,
  type PreviewTabId,
  type ThreadId,
} from "@t3tools/contracts";
import { createCdpRelayConnection } from "@t3tools/shared/cdpRelay";
import { normalizePreviewUrl } from "@t3tools/shared/preview";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { constVoid } from "effect/Function";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Socket from "effect/socket/Socket";
import type { Browser, CDPSession, ConnectOverCDPTransport, Dialog, Page } from "playwright-core";

import * as PreviewAutomationBroker from "../mcp/PreviewAutomationBroker.ts";
import { loadPlaywright } from "../preview/ServerBrowserContexts.ts";
import * as ServerBrowserPage from "../preview/ServerBrowserPage.ts";
import type { ChromeShareAuthorization } from "./ChromeShareAuthorization.ts";

const MAX_FRAME_SIZE = 24 * 1024 * 1024;
const READY_TIMEOUT = "20 seconds";
const HEARTBEAT_INTERVAL = "15 seconds";

const ChromeTabId = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const tabLabelFields = {
  url: Schema.String.check(Schema.isMaxLength(8192)),
  title: Schema.String.check(Schema.isMaxLength(512)),
};
const TabDetails = Schema.Struct({
  targetId: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(128)),
  ...tabLabelFields,
});
type TabDetails = typeof TabDetails.Type;

const TabReady = Schema.Struct({ type: Schema.Literal("ready"), ...TabDetails.fields });
const BrowserReady = Schema.Struct({ type: Schema.Literal("browserReady") });
type ShareReady = typeof TabReady.Type | typeof BrowserReady.Type;

const ChromeTab = Schema.Struct({ id: ChromeTabId, active: Schema.Boolean, ...tabLabelFields });
type ChromeTab = typeof ChromeTab.Type;
const decodeChromeTab = Schema.decodeUnknownOption(ChromeTab);
const decodeChromeTabs = Schema.decodeUnknownOption(
  Schema.Struct({ tabs: Schema.Array(ChromeTab).check(Schema.isMaxLength(4096)) }),
);
const decodeTabDetails = Schema.decodeUnknownOption(TabDetails);

const BrowserResponse = Schema.Struct({
  type: Schema.Literal("response"),
  id: Schema.Int,
  result: Schema.optional(Schema.Unknown),
  error: Schema.optional(Schema.String.check(Schema.isMaxLength(512))),
});
const BrowserEvent = Schema.Struct({
  type: Schema.Literal("event"),
  tabId: Schema.optional(ChromeTabId),
  method: Schema.String.check(Schema.isMaxLength(128)),
  params: Schema.optional(Schema.Unknown),
  sessionId: Schema.optional(Schema.String.check(Schema.isMaxLength(128))),
});
const decodeFrame = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Union([
      TabReady,
      BrowserReady,
      BrowserResponse,
      BrowserEvent,
      Schema.Struct({ type: Schema.Literal("tabDetached"), tabId: ChromeTabId }),
      Schema.Struct({ type: Schema.Literal("pong") }),
    ]),
  ),
);

function webUrl(url: string) {
  const parsed = URL.parse(url);
  return parsed &&
    (parsed.protocol === "http:" || parsed.protocol === "https:") &&
    !parsed.username &&
    !parsed.password
    ? parsed
    : null;
}

const isAllowedTabUrl = (url: string) => url === "about:blank" || webUrl(url) !== null;

function makeCommandChannel(send: (frame: object) => void) {
  let connected = true;
  let sequence = 0;
  const commands = new Map<
    number,
    {
      readonly resolve: (value: unknown) => void;
      readonly reject: (error: Error) => void;
      readonly tabId: number | undefined;
      readonly received?: () => void;
    }
  >();
  return {
    request: (
      method: string,
      params?: unknown,
      options?: {
        readonly tabId?: number | undefined;
        readonly sessionId?: string | undefined;
        readonly received?: (() => void) | undefined;
        readonly signal?: AbortSignal;
      },
    ) => {
      const { tabId, sessionId, received, signal } = options ?? {};
      if (!connected || commands.size >= 256) {
        return Promise.reject(chromeOperationUnavailable("The Chrome share is unavailable."));
      }
      if (signal?.aborted) return Promise.reject(signal.reason);
      return new Promise<unknown>((resolve, reject) => {
        const id = ++sequence;
        const abort = () => {
          commands.delete(id);
          reject(signal?.reason);
        };
        signal?.addEventListener("abort", abort, { once: true });
        commands.set(id, {
          resolve: (value) => {
            signal?.removeEventListener("abort", abort);
            resolve(value);
          },
          reject: (error) => {
            signal?.removeEventListener("abort", abort);
            reject(error);
          },
          tabId,
          ...(received ? { received } : {}),
        });
        send({ type: "command", id, method, params, tabId, sessionId });
      });
    },
    receive: (frame: typeof BrowserResponse.Type) => {
      const command = commands.get(frame.id);
      if (!command) return;
      commands.delete(frame.id);
      command.received?.();
      if (frame.error !== undefined) command.reject(new Error(frame.error));
      else command.resolve(frame.result ?? {});
    },
    detachTab: (tabId: number) => {
      for (const [id, command] of commands) {
        if (command.tabId !== tabId) continue;
        commands.delete(id);
        command.reject(chromeTabNotFound());
      }
    },
    disconnect: () => {
      connected = false;
      const error = chromeOperationUnavailable("The Chrome share ended.");
      for (const command of commands.values()) command.reject(error);
      commands.clear();
    },
  };
}

type CommandChannel = ReturnType<typeof makeCommandChannel>;

function makeTransport(
  tab: TabDetails,
  commands: CommandChannel,
  onClosed: () => void,
  tabId: number | undefined,
) {
  let connected = true;
  const frames = new Map<string, string>();
  const disconnect = () => {
    if (!connected) return false;
    connected = false;
    const error = new Error("The shared Chrome tab disconnected.");
    transport.onclose?.(error.message);
    return true;
  };
  const close = () => {
    if (disconnect()) onClosed();
  };
  const relay = createCdpRelayConnection(
    {
      targetId: async () => tab.targetId,
      frameSession: (targetId) => frames.get(targetId),
      url: () => tab.url,
      title: () => tab.title,
      userAgent: () => "",
      product: "Chrome",
      setDownloadDirectory: constVoid,
      receivesScreencast: () => false,
      ackScreencastFrame: constVoid,
      send: (method, params, sessionId, _owner, received) => {
        // Playwright's bootstrap must leave the user's profile and window as it found them.
        if (["Page.setDownloadBehavior", "Page.bringToFront"].includes(method)) {
          return Promise.resolve({});
        }
        if (!connected) return Promise.reject(chromeTabNotFound());
        return commands.request(method, params, { tabId, sessionId, received });
      },
    },
    (raw) => {
      if (connected) transport.onmessage?.(JSON.parse(raw) as object);
    },
    close,
  );
  const transport: ConnectOverCDPTransport = {
    send: (message) => relay.receive(JSON.stringify(message)),
    close,
  };
  return {
    transport,
    disconnect,
    receive: (frame: typeof BrowserEvent.Type) => {
      if (!connected) return;
      if (frame.method === "Target.attachedToTarget") {
        const opened = frame.params as {
          sessionId?: string;
          targetInfo?: { targetId?: string; type?: string };
        } | null;
        if (
          opened?.targetInfo?.type === "iframe" &&
          typeof opened.sessionId === "string" &&
          typeof opened.targetInfo.targetId === "string"
        ) {
          frames.set(opened.targetInfo.targetId, opened.sessionId);
        }
      } else if (frame.method === "Target.detachedFromTarget") {
        const closed = (frame.params as { sessionId?: string } | null)?.sessionId;
        for (const [targetId, sessionId] of frames) {
          if (sessionId === closed) frames.delete(targetId);
        }
      }
      relay.event(frame.method, frame.params, frame.sessionId);
    },
  };
}

function chromeTabNotFound() {
  return new ServerBrowserPage.ServerBrowserOperationError({
    tag: "PreviewAutomationTabNotFoundError",
    message: "The shared Chrome tab is no longer available.",
  });
}

function chromeOperationUnavailable(message: string) {
  return new ServerBrowserPage.ServerBrowserOperationError({
    tag: "PreviewAutomationChromeTabActionUnavailable",
    message,
  });
}

function diagnosticUrl(value: string) {
  const url = URL.parse(value);
  if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) {
    return ServerBrowserPage.withoutDataPayload(value).slice(0, 2048);
  }
  return (url.origin + url.pathname).slice(0, 2048);
}

function sharedPageOperations(
  page: Page,
  cdp: CDPSession,
  tabId: PreviewTabId,
  initial: TabDetails,
) {
  let title = initial.title;
  let dialog: Dialog | null = null;
  const consoleEntries: PreviewAutomationConsoleEntry[] = [];
  const networkEntries: PreviewAutomationNetworkEntry[] = [];
  const record = <Entry>(buffer: Entry[], entry: Entry) => {
    buffer.push(entry);
    if (buffer.length > ServerBrowserPage.DIAGNOSTIC_BUFFER_LIMIT) buffer.shift();
  };
  page.setDefaultTimeout(10_000);
  page.on("console", (message) => {
    record(consoleEntries, {
      level: message.type(),
      text: ServerBrowserPage.consoleText(message).slice(0, 2000),
      timestamp: DateTime.formatIso(DateTime.nowUnsafe()),
    });
  });
  page.on("response", (response) => {
    record(networkEntries, {
      url: diagnosticUrl(response.url()),
      method: response.request().method(),
      status: response.status(),
      failed: false,
      timestamp: DateTime.formatIso(DateTime.nowUnsafe()),
    });
  });
  page.on("requestfailed", (request) => {
    record(networkEntries, {
      url: diagnosticUrl(request.url()),
      method: request.method(),
      status: null,
      failed: true,
      errorText: request.failure()?.errorText.slice(0, 512) ?? "",
      timestamp: DateTime.formatIso(DateTime.nowUnsafe()),
    });
  });
  page.on("dialog", (opened) => {
    dialog = opened;
  });
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) {
      dialog = null;
      title = "";
      ServerBrowserPage.invalidateRefs(page);
    }
  });
  page.on("domcontentloaded", () => {
    const url = page.url();
    void page
      .title()
      .then((next) => {
        if (page.url() === url) title = next.slice(0, 512);
      })
      .catch(constVoid);
  });

  const status = (): PreviewAutomationStatus => {
    const url = isAllowedTabUrl(page.url()) ? page.url() : null;
    return {
      available: true,
      visible: false,
      notVisibleReason:
        "This tab is shared from Chrome. Watch it in the Panther side panel’s Chrome window.",
      tabId,
      url,
      title: title || null,
      loading: false,
      dialog: dialog
        ? { type: dialog.type(), message: dialog.message(), defaultValue: dialog.defaultValue() }
        : null,
      tabs: [{ tabId, url }],
    };
  };

  const navigate = async (
    rawUrl: string,
    input: Pick<PreviewAutomationNavigateInput, "readiness">,
    timeout: number,
  ) => {
    const url = normalizePreviewUrl(rawUrl);
    if (!webUrl(url))
      throw chromeOperationUnavailable("Share an HTTP or HTTPS tab to navigate in Chrome.");
    await page.goto(url, {
      timeout,
      waitUntil:
        input.readiness === "none"
          ? "commit"
          : input.readiness === "domContentLoaded"
            ? "domcontentloaded"
            : "load",
    });
    return status();
  };

  const run = async (request: PreviewAutomationRequest) => {
    const { input, operation, timeoutMs } = request;
    if (dialog && operation !== "status" && operation !== "dialog") {
      throw new ServerBrowserPage.ServerBrowserOperationError({
        tag: "PreviewAutomationControlInterruptedError",
        message: "A Chrome dialog is open.",
        detail: "dialogPending",
      });
    }
    switch (operation) {
      case "status":
        return status();
      case "open": {
        const open = input as PreviewAutomationOpenInput;
        if (open.reuseExistingTab === false || open.profileId !== undefined) {
          throw chromeOperationUnavailable(
            "Share another tab from the Panther side panel to change Chrome tabs.",
          );
        }
        return open.url === undefined ? status() : navigate(open.url, {}, timeoutMs);
      }
      case "navigate": {
        const navigation = input as PreviewAutomationNavigateInput;
        const rawUrl =
          navigation.url ?? (navigation.target?.kind === "url" ? navigation.target.url : undefined);
        if (rawUrl === undefined) {
          throw chromeOperationUnavailable(
            "Use a URL that this Chrome tab can reach. Environment port targets refer to the Panther server.",
          );
        }
        return navigate(rawUrl, navigation, timeoutMs);
      }
      case "snapshot": {
        const snapshot = input as PreviewAutomationSnapshotInput | undefined;
        const rendering = {
          page,
          cdp,
          renderScale: "display" as const,
          fullScreenshot: snapshot?.fullScreenshot,
          consoleEntries,
          networkEntries,
          actionTimeline: [],
        };
        return snapshot?.pixelsRequired === false
          ? ServerBrowserPage.snapshotMetadata(rendering)
          : ServerBrowserPage.snapshot(rendering);
      }
      case "click":
        return ServerBrowserPage.click(page, {
          ...(input as PreviewAutomationClickInput),
          timeoutMs,
        });
      case "hover":
        return ServerBrowserPage.hover(page, input as PreviewAutomationHoverInput);
      case "drag":
        return ServerBrowserPage.drag(page, input as PreviewAutomationDragInput);
      case "select":
        return ServerBrowserPage.select(page, input as PreviewAutomationSelectInput);
      case "type":
        return ServerBrowserPage.type(page, {
          ...(input as PreviewAutomationTypeInput),
          timeoutMs,
        });
      case "press":
        return ServerBrowserPage.press(page, input as PreviewAutomationPressInput);
      case "scroll":
        return ServerBrowserPage.scroll(page, input as PreviewAutomationScrollInput);
      case "waitFor":
        return ServerBrowserPage.waitFor(page, input as PreviewAutomationWaitForInput);
      case "dialog": {
        const pending = dialog;
        if (!pending) return status();
        const { accept, promptText } = input as PreviewAutomationDialogInput;
        if (accept) await pending.accept(promptText);
        else await pending.dismiss();
        if (dialog === pending) dialog = null;
        ServerBrowserPage.invalidateRefs(page);
        return status();
      }
      default:
        throw chromeOperationUnavailable(
          "This action is unavailable on a shared Chrome tab. Use the Panther side panel to stop sharing or switch tabs.",
        );
    }
  };
  return { run, status };
}

function connectPage(
  details: TabDetails,
  previewId: PreviewTabId,
  commands: CommandChannel,
  onClosed: () => void,
  tabId?: number,
) {
  const relay = makeTransport(details, commands, onClosed, tabId);
  let browser: Browser | undefined;
  let disconnected = false;
  const disconnect = () => {
    disconnected = true;
    relay.disconnect();
    if (browser) void browser.close().catch(constVoid);
  };
  const operations = (async () => {
    browser = await loadPlaywright().chromium.connectOverCDP(relay.transport, {
      noDefaults: true,
      timeout: 15_000,
    });
    if (disconnected) {
      await browser.close().catch(constVoid);
      throw chromeTabNotFound();
    }
    const page = browser.contexts()[0]?.pages()[0];
    if (!page || !(tabId === undefined ? webUrl(page.url()) : isAllowedTabUrl(page.url())))
      throw chromeTabNotFound();
    page.once("close", onClosed);
    browser.once("disconnected", onClosed);
    const cdp = await page.context().newCDPSession(page);
    return sharedPageOperations(page, cdp, previewId, details);
  })();
  return { receive: relay.receive, disconnect, operations };
}

type ChromePage = ReturnType<typeof connectPage>;
type ChromePageOperations = Awaited<ChromePage["operations"]>;
interface TabConnection {
  readonly tab: ChromeTab;
  page?: ChromePage;
  operations?: ChromePageOperations;
}

const UNAVAILABLE_CHROME_OPERATIONS = new Set([
  "evaluate",
  "upload",
  "resize",
  "setColorScheme",
  "recordingStart",
  "recordingStop",
]);

function makeSharedBrowser(shareId: string, commands: CommandChannel) {
  const connections = new Map<number, TabConnection>();
  const detaching = new Map<number, Promise<unknown>>();
  const previewId = (tabId: number) =>
    PreviewAutomationBroker.chromeShareTabId(`${shareId}:${tabId}`);

  const detach = (tabId: number, notifyWorker: boolean) => {
    const connection = connections.get(tabId);
    if (!connection) return;
    connections.delete(tabId);
    commands.detachTab(tabId);
    connection.page?.disconnect();
    if (notifyWorker) {
      const release = commands.request("Panther.detachTab", { tabId }).catch(constVoid);
      detaching.set(tabId, release);
      void release.then(() => detaching.delete(tabId));
    }
  };

  const attach = async (tab: ChromeTab, signal: AbortSignal) => {
    const connected = connections.get(tab.id)?.operations;
    if (connected) return connected;
    await detaching.get(tab.id);
    signal.throwIfAborted();
    const next: TabConnection = { tab };
    connections.set(tab.id, next);
    const result = await commands.request("Panther.attachTab", { tabId: tab.id }, { signal });
    if (connections.get(tab.id) !== next) throw chromeTabNotFound();
    const details = decodeTabDetails(result);
    if (Option.isNone(details) || !isAllowedTabUrl(details.value.url)) throw chromeTabNotFound();
    next.page = connectPage(
      details.value,
      previewId(tab.id),
      commands,
      () => {
        if (connections.get(tab.id) === next) detach(tab.id, true);
      },
      tab.id,
    );
    next.operations = await next.page.operations;
    return next.operations;
  };

  const status = (tabs: ReadonlyArray<ChromeTab>, tab?: ChromeTab): PreviewAutomationStatus => {
    const attached = tab && connections.get(tab.id)?.operations?.status();
    const tabId = tab ? previewId(tab.id) : null;
    const url = attached?.url ?? tab?.url ?? null;
    const title = attached?.title ?? tab?.title ?? null;
    return {
      ...attached,
      available: true,
      visible: false,
      ...(tab ? { notVisibleReason: "This tab is open in Chrome." } : {}),
      tabId,
      url,
      title,
      loading: false,
      tabs: tabs.map((entry) => ({
        tabId: previewId(entry.id),
        url: entry.id === tab?.id ? url : entry.url,
      })),
    };
  };

  const listTabs = async (signal: AbortSignal) => {
    const listed = decodeChromeTabs(await commands.request("Panther.listTabs", {}, { signal }));
    if (Option.isNone(listed)) {
      throw chromeOperationUnavailable("Chrome returned an invalid tab list.");
    }
    return listed.value.tabs.filter((tab) => isAllowedTabUrl(tab.url));
  };

  const run = async (request: PreviewAutomationRequest, signal: AbortSignal) => {
    if (UNAVAILABLE_CHROME_OPERATIONS.has(request.operation)) {
      throw chromeOperationUnavailable("This action is unavailable on a shared Chrome tab.");
    }
    const returnsStatus =
      request.operation === "status" ||
      request.operation === "open" ||
      request.operation === "navigate" ||
      request.operation === "dialog";
    const attached =
      returnsStatus || request.tabId === undefined
        ? undefined
        : Array.from(connections.values()).find(
            ({ tab, operations }) => operations && previewId(tab.id) === request.tabId,
          );
    const tabs = attached ? [attached.tab] : await listTabs(signal);
    const readCurrentStatus = request.operation === "status" && !request.tabIdExplicit;
    const activeTab = tabs.find((entry) => entry.active) ?? tabs[0];
    const tab =
      (request.tabId === undefined
        ? activeTab
        : tabs.find((entry) => previewId(entry.id) === request.tabId)) ??
      (readCurrentStatus ? activeTab : undefined);
    if (request.tabId !== undefined && tab === undefined) {
      // A stale implicit target must not redirect an action to a different page.
      const openNew =
        request.operation === "open" &&
        !request.tabIdExplicit &&
        (request.input as PreviewAutomationOpenInput).reuseExistingTab === false;
      if (!openNew && !readCurrentStatus) throw chromeTabNotFound();
    }

    if (request.operation === "status") return status(tabs, tab);
    if (request.operation === "open") {
      const open = request.input as PreviewAutomationOpenInput;
      if (open.profileId !== undefined) {
        throw chromeOperationUnavailable(
          "Use the Chrome profile sharing this browser to open a tab.",
        );
      }
      if (!tab || open.reuseExistingTab === false) {
        const url =
          open.url === undefined || open.url === "about:blank"
            ? "about:blank"
            : normalizePreviewUrl(open.url);
        if (!isAllowedTabUrl(url)) {
          throw chromeOperationUnavailable("Open an HTTP or HTTPS URL in Chrome.");
        }
        const created = decodeChromeTab(
          await commands.request(
            "Panther.createTab",
            {
              url,
              active: open.open ?? open.show ?? true,
            },
            { signal },
          ),
        );
        if (Option.isNone(created) || !isAllowedTabUrl(created.value.url)) {
          throw chromeOperationUnavailable("Chrome did not return the tab it opened.");
        }
        return status([...tabs, created.value], created.value);
      }
      if (open.url === undefined) return status(tabs, tab);
    }
    if (!tab) throw chromeTabNotFound();

    if (request.operation === "close") {
      await commands.request("Panther.closeTab", { tabId: tab.id }, { signal });
      detach(tab.id, false);
      return {};
    }

    signal.throwIfAborted();
    const onAbort = () => detach(tab.id, true);
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      const operations = await attach(tab, signal);
      signal.throwIfAborted();
      const result = await operations.run(request);
      if (connections.get(tab.id)?.operations !== operations) throw chromeTabNotFound();
      if (returnsStatus) return status(tabs, tab);
      return { ...(result && typeof result === "object" ? result : {}), tabId: previewId(tab.id) };
    } catch (error) {
      const current = connections.get(tab.id);
      if (!current) throw chromeTabNotFound();
      if (!current.operations) detach(tab.id, true);
      throw error;
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  };

  return {
    run,
    receive: (frame: typeof BrowserEvent.Type) => {
      if (frame.tabId !== undefined) connections.get(frame.tabId)?.page?.receive(frame);
    },
    tabDetached: (tabId: number) => detach(tabId, false),
    disconnect: () => {
      for (const tabId of connections.keys()) detach(tabId, false);
    },
  };
}

export const serveChromeSharedPage = Effect.fn("ChromeSharedPage.serve")(function* (
  socket: Socket.Socket,
  input: { readonly environmentId: EnvironmentId } & (
    | { readonly threadId: ThreadId }
    | {
        readonly proofKeyThumbprint: string;
        readonly authorizeThread: ChromeShareAuthorization["Service"]["authorizeThread"];
      }
  ),
) {
  const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
  const random = yield* SecureRandom.SecureRandom;
  yield* Effect.gen(function* () {
    const reader = yield* socket.reader;
    const writer = yield* socket.writer;
    const ready = yield* Deferred.make<ShareReady>();
    const ended = yield* Deferred.make<void>();
    const outbox = yield* Queue.dropping<string>(128);
    const endShare = () => {
      Deferred.doneUnsafe(ended, Effect.void);
    };
    const send = (frame: object) => {
      if (!Queue.offerUnsafe(outbox, JSON.stringify(frame))) endShare();
    };
    const commands = makeCommandChannel(send);
    let share:
      | (Pick<ChromePage, "receive" | "disconnect"> & {
          readonly tabDetached?: (tabId: number) => void;
        })
      | undefined;
    let receivedPong = true;
    const decoder = new TextDecoder();
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        commands.disconnect();
        share?.disconnect();
      }),
    );

    const receive = Effect.gen(function* () {
      while (true) {
        const batch = yield* reader.pull;
        for (const raw of batch) {
          const text = typeof raw === "string" ? raw : decoder.decode(raw);
          const frame = text.length <= MAX_FRAME_SIZE ? decodeFrame(text) : Option.none();
          if (Option.isNone(frame)) return;
          switch (frame.value.type) {
            case "ready":
              if (!webUrl(frame.value.url) || !(yield* Deferred.succeed(ready, frame.value)))
                return;
              break;
            case "browserReady":
              if (!(yield* Deferred.succeed(ready, frame.value))) return;
              break;
            case "pong":
              receivedPong = true;
              break;
            case "response":
              commands.receive(frame.value);
              break;
            case "event":
              share?.receive(frame.value);
              break;
            case "tabDetached":
              share?.tabDetached?.(frame.value.tabId);
              break;
          }
        }
      }
    });
    const forward = Effect.gen(function* () {
      while (true) yield* writer.write(yield* Queue.take(outbox));
    });
    const heartbeat = Effect.gen(function* () {
      while (true) {
        yield* Effect.sleep(HEARTBEAT_INTERVAL);
        if (!receivedPong) return;
        receivedPong = false;
        send({ type: "ping" });
      }
    });
    const session = Effect.gen(function* () {
      const peer = yield* Deferred.await(ready).pipe(Effect.timeout(READY_TIMEOUT));
      const shareId = yield* random.uuidV4();
      let initialTabId: PreviewTabId | undefined;
      let run: (request: PreviewAutomationRequest, signal: AbortSignal) => Promise<unknown>;
      if (peer.type === "ready") {
        if (!("threadId" in input)) return;
        const tabId = PreviewAutomationBroker.chromeShareTabId(shareId);
        const page = connectPage(peer, tabId, commands, endShare);
        share = page;
        initialTabId = tabId;
        const operations = yield* Effect.tryPromise({
          try: () => page.operations,
          catch: ServerBrowserPage.toOperationError,
        });
        run = async (request) => {
          if (request.tabId !== tabId) {
            throw chromeOperationUnavailable(
              "This thread can use only its shared Chrome tab. Omit tabId to use it.",
            );
          }
          return operations.run(request);
        };
      } else {
        const browser = makeSharedBrowser(shareId, commands);
        share = browser;
        run = browser.run;
      }
      const clientId =
        "threadId" in input
          ? PreviewAutomationBroker.chromeShareClientId(input.threadId)
          : PreviewAutomationBroker.chromeBrowserClientId(input.proofKeyThumbprint);
      const requests = yield* broker.connect(
        {
          clientId,
          environmentId: input.environmentId,
          supportedOperations: PREVIEW_AUTOMATION_SERVER_OPERATIONS,
        },
        {
          chromeShare: {
            ...("threadId" in input ? { threadId: input.threadId } : {}),
            ...(initialTabId === undefined ? {} : { tabId: initialTabId }),
            ...(peer.type === "browserReady"
              ? { tabIdPrefix: PreviewAutomationBroker.chromeShareTabId(`${shareId}:`) }
              : {}),
          },
        },
      );
      yield* Stream.runForEach(requests, (event) => {
        if (event.type === "connected") return Effect.sync(() => send({ type: "connected" }));
        const { request } = event;
        const authorize =
          "authorizeThread" in input
            ? input
                .authorizeThread(request.threadId)
                .pipe(
                  Effect.mapError((error) =>
                    chromeOperationUnavailable(
                      error._tag === "EnvironmentHttpForbiddenError"
                        ? error.message
                        : "Couldn’t verify this Panther thread’s browser access.",
                    ),
                  ),
                )
            : Effect.void;
        return authorize.pipe(
          Effect.andThen(
            Effect.tryPromise({
              try: (signal) => run(request, signal),
              catch: (cause) => ServerBrowserPage.toOperationError(cause, request.timeoutMs),
            }),
          ),
          Effect.timeoutOrElse({
            duration: request.timeoutMs,
            orElse: Effect.fnUntraced(function* () {
              if (peer.type === "ready") yield* Effect.sync(endShare);
              return yield* new ServerBrowserPage.ServerBrowserOperationError({
                tag: "PreviewAutomationTimeoutError",
                message: "The shared Chrome tab stopped responding.",
              });
            }),
          }),
          Effect.match({
            onSuccess: (result) => ({ ok: true as const, result }),
            onFailure: (error) => ({
              ok: false as const,
              error: {
                _tag: error.tag,
                message: error.message,
                ...(error.detail === undefined ? {} : { detail: error.detail }),
              },
            }),
          }),
          Effect.flatMap((outcome) =>
            broker.respond({
              clientId,
              connectionId: event.connectionId,
              requestId: request.requestId,
              ...outcome,
            }),
          ),
          Effect.ignore,
        );
      });
    });
    yield* Effect.raceAllFirst([receive, forward, heartbeat, session, Deferred.await(ended)]).pipe(
      Effect.ignore,
    );
    yield* writer.write(new Socket.CloseEvent(1000, "Chrome share ended")).pipe(Effect.ignore);
  }).pipe(Effect.scoped, Effect.ignore);
});
