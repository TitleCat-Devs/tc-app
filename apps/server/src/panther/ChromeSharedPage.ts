import {
  PREVIEW_AUTOMATION_SERVER_OPERATIONS,
  PreviewTabId,
  type EnvironmentId,
  type PreviewAutomationClickInput,
  type PreviewAutomationDialogInput,
  type PreviewAutomationDragInput,
  type PreviewAutomationHoverInput,
  type PreviewAutomationNavigateInput,
  type PreviewAutomationOpenInput,
  type PreviewAutomationPressInput,
  type PreviewAutomationRequest,
  type PreviewAutomationScrollInput,
  type PreviewAutomationSelectInput,
  type PreviewAutomationSnapshotInput,
  type PreviewAutomationStatus,
  type PreviewAutomationTypeInput,
  type PreviewAutomationWaitForInput,
  type ThreadId,
} from "@t3tools/contracts";
import { createCdpRelayConnection } from "@t3tools/shared/cdpRelay";
import { normalizePreviewUrl } from "@t3tools/shared/preview";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { constVoid } from "effect/Function";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Socket from "effect/socket/Socket";
import type { CDPSession, ConnectOverCDPTransport, Dialog, Page } from "playwright-core";

import * as PreviewAutomationBroker from "../mcp/PreviewAutomationBroker.ts";
import { loadPlaywright } from "../preview/ServerBrowserContexts.ts";
import * as ServerBrowserPage from "../preview/ServerBrowserPage.ts";

const MAX_FRAME_SIZE = 24 * 1024 * 1024;
const READY_TIMEOUT = "20 seconds";
const HEARTBEAT_INTERVAL = "15 seconds";

const TabReady = Schema.Struct({
  type: Schema.Literal("ready"),
  targetId: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(128)),
  url: Schema.String.check(Schema.isMaxLength(8192)),
  title: Schema.String.check(Schema.isMaxLength(512)),
});
type TabReady = typeof TabReady.Type;

const BrowserResponse = Schema.Struct({
  type: Schema.Literal("response"),
  id: Schema.Int,
  result: Schema.optional(Schema.Unknown),
  error: Schema.optional(Schema.String.check(Schema.isMaxLength(512))),
});
const BrowserEvent = Schema.Struct({
  type: Schema.Literal("event"),
  method: Schema.String.check(Schema.isMaxLength(128)),
  params: Schema.optional(Schema.Unknown),
  sessionId: Schema.optional(Schema.String.check(Schema.isMaxLength(128))),
});
const decodeFrame = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Union([
      TabReady,
      BrowserResponse,
      BrowserEvent,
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

function makeTransport(tab: TabReady, send: (frame: object) => void, endShare: () => void) {
  let connected = true;
  let sequence = 0;
  const frames = new Map<string, string>();
  const commands = new Map<
    number,
    {
      readonly resolve: (value: unknown) => void;
      readonly reject: (error: Error) => void;
      readonly received?: () => void;
    }
  >();
  const disconnect = () => {
    if (!connected) return;
    connected = false;
    const error = new Error("The shared Chrome tab disconnected.");
    for (const command of commands.values()) command.reject(error);
    commands.clear();
    transport.onclose?.(error.message);
  };
  const close = () => {
    disconnect();
    endShare();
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
        if (!connected || commands.size >= 256) {
          close();
          return Promise.reject(new Error("The Chrome share is unavailable."));
        }
        return new Promise((resolve, reject) => {
          const id = ++sequence;
          commands.set(id, { resolve, reject, ...(received ? { received } : {}) });
          send({ type: "command", id, method, params, sessionId });
        });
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
    receive: (frame: typeof BrowserResponse.Type | typeof BrowserEvent.Type) => {
      if (!connected) return;
      if (frame.type === "event") {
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
        return;
      }
      const command = commands.get(frame.id);
      if (!command) return;
      commands.delete(frame.id);
      command.received?.();
      if (frame.error !== undefined) command.reject(new Error(frame.error));
      else command.resolve(frame.result ?? {});
    },
  };
}

function chromeOperationUnavailable(message: string) {
  return new ServerBrowserPage.ServerBrowserOperationError({
    tag: "PreviewAutomationChromeTabActionUnavailable",
    message,
  });
}

function sharedPageOperations(page: Page, cdp: CDPSession, tabId: PreviewTabId, initial: TabReady) {
  let title = initial.title;
  let dialog: Dialog | null = null;
  page.setDefaultTimeout(10_000);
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
    const url = webUrl(page.url())?.href ?? null;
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

  return async (request: PreviewAutomationRequest) => {
    if (request.tabId !== tabId) {
      throw chromeOperationUnavailable(
        "This thread can use only its shared Chrome tab. Omit tabId to use it.",
      );
    }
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
          consoleEntries: [],
          networkEntries: [],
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
}

export const serveChromeSharedPage = Effect.fn("ChromeSharedPage.serve")(function* (
  socket: Socket.Socket,
  input: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId },
) {
  const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
  const random = yield* SecureRandom.SecureRandom;
  yield* Effect.gen(function* () {
    const reader = yield* socket.reader;
    const writer = yield* socket.writer;
    const ready = yield* Deferred.make<TabReady>();
    const ended = yield* Deferred.make<void>();
    const outbox = yield* Queue.dropping<string>(128);
    const endShare = () => {
      Deferred.doneUnsafe(ended, Effect.void);
    };
    const send = (frame: object) => {
      if (!Queue.offerUnsafe(outbox, JSON.stringify(frame))) endShare();
    };
    let relay: ReturnType<typeof makeTransport> | undefined;
    let receivedPong = true;
    const decoder = new TextDecoder();
    yield* Effect.addFinalizer(() => Effect.sync(() => relay?.disconnect()));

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
            case "pong":
              receivedPong = true;
              break;
            default:
              relay?.receive(frame.value);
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
      const tab = yield* Deferred.await(ready).pipe(Effect.timeout(READY_TIMEOUT));
      const transport = makeTransport(tab, send, endShare);
      relay = transport;
      const chromium = loadPlaywright().chromium;
      const browser = yield* Effect.tryPromise({
        try: () =>
          chromium.connectOverCDP(transport.transport, { noDefaults: true, timeout: 15_000 }),
        catch: ServerBrowserPage.toOperationError,
      });
      yield* Effect.addFinalizer(() =>
        Effect.promise(() => {
          transport.disconnect();
          return browser.close().catch(constVoid);
        }),
      );
      const page = browser.contexts()[0]?.pages()[0];
      if (!page || !webUrl(page.url())) return;
      page.once("close", endShare);
      browser.once("disconnected", endShare);
      const cdp = yield* Effect.tryPromise({
        try: () => page.context().newCDPSession(page),
        catch: ServerBrowserPage.toOperationError,
      });
      const tabId = PreviewTabId.make(yield* random.uuidV4());
      const run = sharedPageOperations(page, cdp, tabId, tab);
      const clientId = PreviewAutomationBroker.chromeShareClientId(input.threadId);
      const requests = yield* broker.connect(
        {
          clientId,
          environmentId: input.environmentId,
          supportedOperations: PREVIEW_AUTOMATION_SERVER_OPERATIONS,
        },
        { chromeShare: { threadId: input.threadId, tabId } },
      );
      yield* Stream.runForEach(requests, (event) => {
        if (event.type === "connected") return Effect.sync(() => send({ type: "connected" }));
        const { request } = event;
        return Effect.tryPromise({
          try: () => run(request),
          catch: (cause) => ServerBrowserPage.toOperationError(cause, request.timeoutMs),
        }).pipe(
          Effect.timeoutOrElse({
            duration: request.timeoutMs,
            orElse: () =>
              Effect.sync(endShare).pipe(
                Effect.andThen(
                  Effect.fail(
                    new ServerBrowserPage.ServerBrowserOperationError({
                      tag: "PreviewAutomationTimeoutError",
                      message: "The shared Chrome tab stopped responding.",
                    }),
                  ),
                ),
              ),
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
