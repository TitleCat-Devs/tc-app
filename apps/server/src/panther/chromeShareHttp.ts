import {
  AuthOrchestrationOperateScope,
  EnvironmentHttpApi,
  PANTHER_CHROME_SHARE_SOCKET_PATH,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { HttpEffect, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import { annotateEnvironmentRequest, requireEnvironmentScope } from "../auth/http.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { requestUrl } from "../requestUrl.ts";
import { ChromeShareAuthorization } from "./ChromeShareAuthorization.ts";
import { serveChromeSharedPage } from "./ChromeSharedPage.ts";

export const ticketLayer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "pantherChromeShare",
  Effect.fnUntraced(function* (handlers) {
    const authorization = yield* ChromeShareAuthorization;
    return handlers.handle(
      "ticket",
      Effect.fn("environment.pantherChromeShare.ticket")(function* (args) {
        yield* annotateEnvironmentRequest(args.endpoint.identifier);
        const request = yield* HttpServerRequest.HttpServerRequest;
        const session = yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
        yield* HttpEffect.appendPreResponseHandler((_request, response) =>
          Effect.succeed(HttpServerResponse.setHeader(response, "cache-control", "no-store")),
        );
        return yield* authorization.issue(args.payload.threadId, session, request.headers.origin);
      }),
    );
  }),
);

const shareSocket = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (request.headers.upgrade?.toLowerCase() !== "websocket") {
    return HttpServerResponse.text("WebSocket upgrade required.", { status: 400 });
  }
  const url = Option.getOrUndefined(requestUrl(request));
  const authorization = yield* ChromeShareAuthorization;
  const grant = yield* authorization.redeem(
    url?.searchParams.get("wsTicket") ?? null,
    request.headers.origin,
  );
  if (grant === null)
    return HttpServerResponse.text("Chrome share ticket rejected.", { status: 401 });

  const sessions = yield* SessionStore.SessionStore;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const environmentId = yield* environment.getEnvironmentId;
  const { threadId, proofKeyThumbprint } = grant;
  let browserAccess;
  if (threadId !== undefined) {
    browserAccess = { environmentId, threadId };
  } else {
    if (proofKeyThumbprint === undefined) {
      return HttpServerResponse.text("Chrome share ticket rejected.", { status: 401 });
    }
    browserAccess = {
      environmentId,
      proofKeyThumbprint,
      authorizeThread: authorization.authorizeThread,
    };
  }
  const accessLost =
    threadId === undefined ? Effect.never : yield* authorization.watchAccessLoss(threadId);
  const socket = yield* request.upgrade;
  yield* Effect.raceFirst(
    serveChromeSharedPage(socket, browserAccess),
    Effect.raceFirst(
      sessions.awaitInvalidation(grant.sessionId, grant.proofKeyThumbprint),
      accessLost,
    ),
  ).pipe(Effect.ignoreCause);
  return HttpServerResponse.empty();
}).pipe(Effect.scoped);

export const socketLayer = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const services =
      yield* Effect.context<
        Exclude<Effect.Services<typeof shareSocket>, HttpServerRequest.HttpServerRequest>
      >();
    yield* router.add(
      "GET",
      PANTHER_CHROME_SHARE_SOCKET_PATH,
      shareSocket.pipe(Effect.provideContext(services)),
    );
  }),
);
