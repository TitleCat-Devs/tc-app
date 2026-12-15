// oxlint-disable effecttsgo/node-builtin-import -- Chrome pairing owns a short-lived native HTTP listener with an exact loopback Host.
import * as NodeHttp from "node:http";
import { fetchRemoteEnvironmentDescriptor } from "@t3tools/client-runtime/environment";
import {
  executeEnvironmentHttpRequest,
  makeEnvironmentHttpApiGroupClient,
} from "@t3tools/client-runtime/rpc";
import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts";
import {
  CHROME_PAIRING_TIMEOUT_MS,
  chromePairingCallbackPath,
  chromePairingVerificationCode,
  readChromePairingLink,
  sealChromePairingResult,
  type ChromePairingRequest,
  type ChromePairingResult,
} from "@t3tools/shared/panther/chromePairing";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { FetchHttpClient } from "effect/http";
import { msg } from "gt-i18n";

import * as DesktopBackendPool from "../backend/DesktopBackendPool.ts";
import * as DesktopLocalEnvironmentAuth from "../backend/DesktopLocalEnvironmentAuth.ts";
import * as ElectronDialog from "../electron/ElectronDialog.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import { m } from "../i18n/messages.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";

const loopback = "127.0.0.1";
const requestTimeoutMs = 5_000;
const unavailable: ChromePairingResult = { status: "unavailable" };

function makeCallbackServer(request: ChromePairingRequest) {
  const path = chromePairingCallbackPath(request);
  const host = `${loopback}:${request.port}`;
  const delivered = Promise.withResolvers<void>();
  let result: Uint8Array<ArrayBuffer> | undefined;
  let sending = false;
  const server = NodeHttp.createServer((incoming, response) => {
    response.setHeader("cache-control", "no-store");
    response.setHeader("connection", "close");
    if (incoming.method !== "GET" || incoming.headers.host !== host || incoming.url !== path) {
      response.writeHead(404).end();
      return;
    }
    if (result === undefined || sending) {
      response.writeHead(204).end();
      return;
    }

    sending = true;
    response.once("finish", () => delivered.resolve());
    response.once("close", () => {
      if (!response.writableFinished) sending = false;
    });
    response
      .writeHead(200, {
        "content-type": "application/octet-stream",
        "content-length": result.byteLength,
        "x-content-type-options": "nosniff",
      })
      .end(result);
  });
  server.setTimeout(requestTimeoutMs);
  return {
    listen: (signal: AbortSignal) =>
      new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen({ host: loopback, port: request.port, exclusive: true, signal }, resolve);
      }),
    deliver: (payload: Uint8Array<ArrayBuffer>) => {
      result = payload;
      return delivered.promise;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

export const openChromePairingCallback = Effect.fn("panther.chromePairing.openCallback")(function* (
  request: ChromePairingRequest,
) {
  const callback = yield* Effect.acquireRelease(
    Effect.sync(() => makeCallbackServer(request)),
    (callback) => Effect.promise(callback.close),
  );
  const listening = yield* Effect.promise((signal) =>
    callback.listen(signal).then(
      () => true,
      () => false,
    ),
  );
  return listening ? callback.deliver : null;
});

const approvePairing = Effect.fn("panther.chromePairing.approve")(function* (
  request: ChromePairingRequest,
) {
  const electronDialog = yield* ElectronDialog.ElectronDialog;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const window = yield* electronWindow.currentMainOrFirst;
  const owner = Option.isSome(window)
    ? window.value
    : yield* (yield* DesktopWindow.DesktopWindow).ensureMain;
  yield* electronWindow.reveal(owner);
  const code = chromePairingVerificationCode(request);
  const { response } = yield* Effect.acquireUseRelease(
    Effect.sync(() => new AbortController()),
    ({ signal }) =>
      electronDialog.showMessageBox(
        {
          type: "question",
          message: m(msg`Connect Chrome to Panther? Code ${{ code }}`),
          detail: m(
            msg(
              "Approve only if Chrome shows the same code. Chrome will be able to read and create Panther threads and run agents on this computer.",
            ),
          ),
          buttons: [m(msg("Connect Chrome")), m(msg("Cancel"))],
          defaultId: 1,
          cancelId: 1,
          signal,
        },
        owner,
      ),
    (controller) => Effect.sync(() => controller.abort()),
  );
  return response === 0;
});

const buildPairingResult = Effect.fn("panther.chromePairing.buildResult")(function* (
  request: ChromePairingRequest,
) {
  const backend = yield* (yield* DesktopBackendPool.DesktopBackendPool).primary;
  if (!(yield* backend.waitForReady(Duration.seconds(30)))) return unavailable;
  const config = yield* backend.currentConfig;
  if (Option.isNone(config)) return unavailable;
  const host = config.value.httpBaseUrl;
  if (host.protocol !== "http:" || host.hostname !== loopback || host.username || host.password) {
    return unavailable;
  }
  const { environmentId } = yield* fetchRemoteEnvironmentDescriptor({
    httpBaseUrl: host.origin,
    timeoutMs: requestTimeoutMs,
  });
  if (!(yield* approvePairing(request))) return { status: "declined" } as const;
  const { getBearerToken } = yield* DesktopLocalEnvironmentAuth.DesktopLocalEnvironmentAuth;
  const token = yield* getBearerToken;
  const currentConfig = yield* backend.currentConfig;
  if (
    Option.isNone(currentConfig) ||
    currentConfig.value !== config.value ||
    !(yield* backend.snapshot).ready
  ) {
    return unavailable;
  }

  const auth = yield* makeEnvironmentHttpApiGroupClient(host.origin, "auth");
  const { credential } = yield* executeEnvironmentHttpRequest(
    new URL("/api/auth/pairing-token", host).href,
    requestTimeoutMs,
    auth.pairingCredential({
      headers: { authorization: `Bearer ${token}` },
      payload: {
        label: "Panther for Chrome",
        scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
      },
    }),
  );
  return { status: "approved", host: host.origin, environmentId, credential } as const;
});

const servePairing = Effect.fn("panther.chromePairing.serve")(
  function* (request: ChromePairingRequest, appReady: Effect.Effect<void>) {
    const deliver = yield* openChromePairingCallback(request);
    if (deliver === null) return;

    yield* appReady;
    const result = yield* buildPairingResult(request).pipe(
      Effect.provide(FetchHttpClient.layer),
      Effect.provideService(FetchHttpClient.RequestInit, {
        credentials: "omit",
        redirect: "error",
        cache: "no-store",
      }),
      Effect.orElseSucceed(() => unavailable),
    );
    const payload = yield* Effect.promise(() => sealChromePairingResult(request, result));
    yield* Effect.promise(() => deliver(payload));
  },
  Effect.scoped,
  (effect) => Effect.timeoutOption(effect, CHROME_PAIRING_TIMEOUT_MS),
);

export const makeChromePairingHandler = Effect.fn("panther.chromePairing.makeHandler")(function* (
  development: boolean,
  appReady: Effect.Effect<void>,
) {
  const scope = yield* Effect.scope;
  const context = yield* Effect.context<Effect.Services<ReturnType<typeof servePairing>>>();
  const runFork = Effect.runForkWith(context);
  let active = false;

  return (value: string) => {
    const request = readChromePairingLink(value, development);
    if (request === null) return false;
    if (active) return true;
    active = true;
    runFork(
      servePairing(request, appReady).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            active = false;
          }),
        ),
        Effect.forkIn(scope),
      ),
    );
    return true;
  };
});
