import {
  AuthOrchestrationOperateScope,
  type AuthSessionId,
  type AuthWebSocketTicketResult,
  EnvironmentHttpForbiddenError,
  type EnvironmentInternalError,
  type EnvironmentSessionPrincipalShape,
  linkOriginIsFenced,
  type ThreadId,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import { CLOUD_CONNECT_SUBJECT, PAIRING_LINK_SUBJECT } from "../auth/EnvironmentAuth.ts";
import { failEnvironmentInternal } from "../auth/http.ts";
import { base64UrlEncode } from "../auth/utils.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import { AuthSessionRepository } from "../persistence/AuthSessions.ts";
import { OrchestrationEventStore } from "../persistence/OrchestrationEventStore.ts";
import { ServerSettingsService } from "../serverSettings.ts";

const TICKET_TTL_MS = 30_000;
const MAX_PENDING_TICKETS = 256;
const CHROME_EXTENSION_ORIGIN = /^chrome-extension:\/\/[a-p]{32}$/;
const TICKET_TOKEN = /^[\w-]{43}$/;

interface ChromeShareGrant {
  readonly sessionId: AuthSessionId;
  readonly threadId?: ThreadId;
  readonly proofKeyThumbprint?: string;
}

interface ChromeShareTicket extends ChromeShareGrant {
  readonly origin: string;
  readonly expiresAt: DateTime.Utc;
  readonly subject: string;
  readonly method: EnvironmentSessionPrincipalShape["method"];
}

type AuthorizationError = EnvironmentHttpForbiddenError | EnvironmentInternalError;

export class ChromeShareAuthorization extends Context.Service<
  ChromeShareAuthorization,
  {
    readonly issue: (
      threadId: ThreadId | undefined,
      session: EnvironmentSessionPrincipalShape,
      origin: string | undefined,
    ) => Effect.Effect<AuthWebSocketTicketResult, AuthorizationError>;
    readonly redeem: (
      ticket: string | null,
      origin: string | undefined,
    ) => Effect.Effect<ChromeShareGrant | null, EnvironmentInternalError>;
    readonly authorizeThread: (threadId: ThreadId) => Effect.Effect<void, AuthorizationError>;
    readonly watchAccessLoss: (
      threadId: ThreadId,
    ) => Effect.Effect<Effect.Effect<void>, AuthorizationError, Scope.Scope>;
  }
>()("t3/panther/ChromeShareAuthorization") {}

const make = Effect.gen(function* () {
  const authSessions = yield* AuthSessionRepository;
  const events = yield* OrchestrationEventStore;
  const projection = yield* ProjectionStoreV2;
  const settings = yield* ServerSettingsService;
  const random = yield* SecureRandom.SecureRandom;
  const tickets = new Map<string, ChromeShareTicket>();

  const authorizeThread = Effect.fn("ChromeShareAuthorization.authorizeThread")(function* (
    threadId: ThreadId,
  ) {
    const thread = yield* projection
      .findThread(threadId)
      .pipe(Effect.catch((error) => failEnvironmentInternal("internal_error", error)));
    if (
      thread === null ||
      thread.archivedAt !== null ||
      thread.deletedAt !== null ||
      thread.handoff?.state === "departing" ||
      thread.handoff?.state === "departed" ||
      (thread.linkOrigin !== undefined && linkOriginIsFenced(thread.linkOrigin))
    ) {
      return yield* new EnvironmentHttpForbiddenError({
        message: "Chrome can only connect to a writable Panther thread.",
      });
    }

    const current = yield* settings.getSettings.pipe(
      Effect.catch((error) => failEnvironmentInternal("internal_error", error)),
    );
    if (!resolveProjectSettings(current, thread.projectId).settings.enableAgentBrowserAccess) {
      return yield* new EnvironmentHttpForbiddenError({
        message: "Agent browser access is turned off for this project.",
      });
    }
  });

  const issue: ChromeShareAuthorization["Service"]["issue"] = Effect.fn(
    "ChromeShareAuthorization.issue",
  )(function* (threadId, session, origin) {
    if (
      origin === undefined ||
      !CHROME_EXTENSION_ORIGIN.test(origin) ||
      session.method === "browser-session-cookie" ||
      !session.scopes.has(AuthOrchestrationOperateScope)
    ) {
      return yield* new EnvironmentHttpForbiddenError({
        message: "Use a paired Panther Chrome extension to connect the browser.",
      });
    }
    if (threadId === undefined) {
      if (
        session.method !== "dpop-access-token" ||
        !session.proofKeyThumbprint ||
        (session.subject !== PAIRING_LINK_SUBJECT && session.subject !== CLOUD_CONNECT_SUBJECT)
      ) {
        return yield* new EnvironmentHttpForbiddenError({
          message: "Pair the Panther Chrome extension with its device key to connect Chrome.",
        });
      }
    } else {
      yield* authorizeThread(threadId);
    }

    const token = yield* random.randomBytes(32).pipe(Effect.map(base64UrlEncode));
    const now = yield* DateTime.now;
    for (const [token, ticket] of tickets) {
      if (ticket.expiresAt.epochMilliseconds <= now.epochMilliseconds) tickets.delete(token);
    }
    if (tickets.size >= MAX_PENDING_TICKETS) {
      return yield* new EnvironmentHttpForbiddenError({
        message: "Too many Chrome connections are starting. Try again shortly.",
      });
    }

    const expiresAt = DateTime.add(now, { milliseconds: TICKET_TTL_MS });
    tickets.set(token, {
      sessionId: session.sessionId,
      subject: session.subject,
      method: session.method,
      ...(session.proofKeyThumbprint ? { proofKeyThumbprint: session.proofKeyThumbprint } : {}),
      ...(threadId === undefined ? {} : { threadId }),
      origin,
      expiresAt,
    });
    return { ticket: Redacted.make(token), expiresAt };
  });

  const redeem: ChromeShareAuthorization["Service"]["redeem"] = Effect.fn(
    "ChromeShareAuthorization.redeem",
  )(function* (token, origin) {
    if (token === null || !TICKET_TOKEN.test(token)) return null;
    const ticket = tickets.get(token);
    if (ticket === undefined || ticket.origin !== origin) return null;
    tickets.delete(token);

    const now = yield* DateTime.now;
    if (ticket.expiresAt.epochMilliseconds <= now.epochMilliseconds) return null;
    const row = yield* authSessions
      .getById({ sessionId: ticket.sessionId })
      .pipe(Effect.catch((error) => failEnvironmentInternal("internal_error", error)));
    if (
      Option.isNone(row) ||
      row.value.revokedAt !== null ||
      row.value.expiresAt.epochMilliseconds <= now.epochMilliseconds ||
      row.value.subject !== ticket.subject ||
      row.value.method !== ticket.method ||
      !row.value.scopes.includes(AuthOrchestrationOperateScope)
    ) {
      return null;
    }
    if (ticket.proofKeyThumbprint !== undefined) {
      const currentKey = yield* authSessions
        .getProofKeyThumbprint({ sessionId: ticket.sessionId })
        .pipe(Effect.catch((error) => failEnvironmentInternal("internal_error", error)));
      if (Option.getOrUndefined(currentKey) !== ticket.proofKeyThumbprint) return null;
    }
    return {
      sessionId: ticket.sessionId,
      ...(ticket.threadId === undefined ? {} : { threadId: ticket.threadId }),
      ...(ticket.proofKeyThumbprint ? { proofKeyThumbprint: ticket.proofKeyThumbprint } : {}),
    };
  });

  const watchAccessLoss: ChromeShareAuthorization["Service"]["watchAccessLoss"] = Effect.fn(
    "ChromeShareAuthorization.watchAccessLoss",
  )(function* (threadId) {
    const settingsChanges = yield* settings.subscribeChanges;
    // Retain changes that commit after authorization and before the socket starts.
    const afterSequence = yield* events.latestApplicationSequence.pipe(
      Effect.catch((error) => failEnvironmentInternal("internal_error", error)),
    );
    yield* authorizeThread(threadId);
    const threadChanges = events
      .streamProjectedApplicationEvents({
        afterSequence,
        project: ({ sequence }) => ({ sequence }),
        filter: (stored) =>
          "event" in stored &&
          stored.event.threadId === threadId &&
          (stored.event.type === "thread.archived" ||
            stored.event.type === "thread.deleted" ||
            stored.event.type === "thread.metadata-updated"),
      })
      .pipe(Stream.map(() => undefined));
    return Stream.merge(settingsChanges.pipe(Stream.map(() => undefined)), threadChanges).pipe(
      Stream.runForEach(() => authorizeThread(threadId)),
      Effect.ignoreCause,
    );
  });

  return ChromeShareAuthorization.of({ issue, redeem, authorizeThread, watchAccessLoss });
});

export const layer = Layer.effect(ChromeShareAuthorization, make);
