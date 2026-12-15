import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  EnvironmentHttpForbiddenError,
  ProviderInstanceId,
  ThreadId,
  type PreviewAutomationStatus,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Socket from "effect/socket/Socket";

import * as PreviewAutomationBroker from "../mcp/PreviewAutomationBroker.ts";
import { serveChromeSharedPage } from "./ChromeSharedPage.ts";

const scope = {
  environmentId: EnvironmentId.make("panther"),
  requestNamespace: "provider-session",
  thread: {
    threadId: ThreadId.make("thread"),
    providerSessionId: "provider-session",
    providerInstanceId: ProviderInstanceId.make("provider"),
  },
  client: undefined,
  capabilities: new Set(["preview"] as const),
  issuedAt: 1,
};

const layer = PreviewAutomationBroker.layer.pipe(Layer.provideMerge(NodeCrypto.layer));

it.effect("lists and opens Chrome tabs without attaching, then fences a vanished target", () =>
  Effect.gen(function* () {
    const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
    const incoming = yield* Queue.unbounded<string>();
    const outgoing = yield* Queue.unbounded<{
      type: string;
      id: number;
      method?: string;
      params?: unknown;
    }>();
    const socket = Socket.make({
      reader: Effect.succeed({
        pull: Queue.take(incoming).pipe(Effect.map((frame) => [frame] as const)),
        upgrade: () => Effect.void,
      }),
      writer: Effect.succeed({
        write: (frame) =>
          typeof frame === "string"
            ? Queue.offer(outgoing, JSON.parse(frame)).pipe(Effect.asVoid)
            : Effect.void,
        writeAll: () => Effect.void,
      }),
    });
    const emit = (frame: object) => Queue.offer(incoming, JSON.stringify(frame));
    const reply = (method: string, params: unknown, result: unknown) =>
      Effect.gen(function* () {
        const request = yield* Queue.take(outgoing);
        expect(request).toMatchObject({ type: "command", method, params });
        yield* emit({ type: "response", id: request.id, result });
      });
    const anotherThreadId = ThreadId.make("another-thread");
    const allowed = new Set([scope.thread.threadId, anotherThreadId]);
    yield* serveChromeSharedPage(socket, {
      environmentId: scope.environmentId,
      proofKeyThumbprint: "paired-profile",
      authorizeThread: (threadId) =>
        Effect.suspend(() =>
          allowed.has(threadId)
            ? Effect.void
            : Effect.fail(new EnvironmentHttpForbiddenError({ message: "Browser access is off." })),
        ),
    }).pipe(Effect.forkScoped);
    yield* emit({ type: "browserReady" });
    expect(yield* Queue.take(outgoing)).toEqual({ type: "connected" });

    const first = { id: 1, title: "First", url: "https://first.example/", active: true };
    const second = { id: 2, title: "Second", url: "https://second.example/", active: false };
    const background = { id: 3, title: "New tab", url: "about:blank", active: false };
    const tabs = [first, second];
    const status = () =>
      broker
        .invoke<PreviewAutomationStatus>({ scope, operation: "status", input: {} })
        .pipe(Effect.forkChild);

    const initialRequest = yield* status();
    yield* reply("Panther.listTabs", {}, { tabs });
    const initial = yield* Fiber.join(initialRequest);
    expect(initial).toMatchObject({
      url: first.url,
      tabs: [{ url: first.url }, { url: second.url }],
    });
    const [firstTab, secondTab] = initial.tabs ?? [];
    if (!firstTab || !secondTab) throw new Error("Both Chrome tabs should be listed.");
    expect(firstTab.tabId).toBe(initial.tabId);
    expect(secondTab.tabId).not.toBe(initial.tabId);

    const open = yield* broker
      .invoke<PreviewAutomationStatus>({
        scope,
        operation: "open",
        input: { open: false, reuseExistingTab: false },
      })
      .pipe(Effect.forkChild);
    yield* reply("Panther.listTabs", {}, { tabs });
    yield* reply("Panther.createTab", { url: "about:blank", active: false }, background);
    const opened = yield* Fiber.join(open);
    expect(opened.tabId).not.toBe(initial.tabId);

    const pinned = yield* status();
    yield* reply("Panther.listTabs", {}, { tabs: [...tabs, background] });
    expect((yield* Fiber.join(pinned)).tabId).toBe(opened.tabId);

    const refreshed = yield* status();
    yield* reply("Panther.listTabs", {}, { tabs });
    expect(yield* Fiber.join(refreshed)).toMatchObject({
      tabs: initial.tabs,
      tabId: firstTab.tabId,
    });

    for (let attempt = 0; attempt < 2; attempt++) {
      const click = yield* broker
        .invoke({ scope, operation: "click", input: {} })
        .pipe(Effect.result, Effect.forkChild);
      yield* reply("Panther.listTabs", {}, { tabs: [second] });
      expect(yield* Fiber.join(click)).toMatchObject({
        _tag: "Failure",
        failure: { _tag: "PreviewAutomationTabNotFoundError" },
      });
    }

    const close = yield* broker
      .invoke({ scope, operation: "close", input: {}, tabId: secondTab.tabId })
      .pipe(Effect.forkChild);
    yield* reply("Panther.listTabs", {}, { tabs });
    yield* emit({ type: "tabDetached", tabId: second.id });
    yield* reply("Panther.closeTab", { tabId: second.id }, {});
    yield* Fiber.join(close);

    const remaining = yield* status();
    yield* reply("Panther.listTabs", {}, { tabs: [first] });
    expect((yield* Fiber.join(remaining)).tabs).toEqual([firstTab]);

    const otherScope = { ...scope, thread: { ...scope.thread, threadId: anotherThreadId } };
    const otherStatus = () =>
      broker.invoke<PreviewAutomationStatus>({ scope: otherScope, operation: "status", input: {} });
    const other = yield* otherStatus().pipe(Effect.forkChild);
    yield* reply("Panther.listTabs", {}, { tabs: [first] });
    expect((yield* Fiber.join(other)).tabId).toBe(firstTab.tabId);

    allowed.delete(anotherThreadId);
    expect(yield* otherStatus().pipe(Effect.result)).toMatchObject({
      _tag: "Failure",
      failure: { _tag: "PreviewAutomationExecutionError", reason: "Browser access is off." },
    });
    const stillConnected = yield* status();
    yield* reply("Panther.listTabs", {}, { tabs: [first] });
    expect((yield* Fiber.join(stillConnected)).tabId).toBe(firstTab.tabId);
  }).pipe(Effect.provide(layer)),
);
