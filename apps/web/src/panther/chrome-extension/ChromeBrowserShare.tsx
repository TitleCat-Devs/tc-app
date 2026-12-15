import { useRouter } from "@tanstack/react-router";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { executeConnectedEnvironmentHttpRequest } from "@t3tools/client-runtime/state/environmentHttpAuth";
import {
  type AtomCommandResult,
  createEnvironmentCommand,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type AuthWebSocketTicketResult,
  EnvironmentId,
  linkOriginIsFenced,
  PANTHER_CHROME_SHARE_SOCKET_PATH,
  type ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import { isLocalLoopbackHost } from "@t3tools/shared/hostClassification";
import * as Cause from "effect/Cause";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { MonitorUpIcon } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { Button } from "../../components/ui/button";
import { connectionAtomRuntime } from "../../connection/runtime";
import { useThreadRouteRef } from "../../hooks/useThreadRouteTarget";
import type { AppRouter } from "../../router";
import { readThreadShell, useQuietThreadShell } from "../../state/entities";
import {
  readEnvironmentScope,
  readPreparedConnection,
  useEnvironmentScope,
} from "../../state/session";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { resolveThreadRouteRef } from "../../threadRoutes";
import { errorMessage } from "../errorMessage";
import { chromeSidePanel } from "./runtime";

const mintShareTicket = createEnvironmentCommand(connectionAtomRuntime, {
  label: "panther:chrome-share:ticket",
  execute: (threadId: ThreadId) =>
    executeConnectedEnvironmentHttpRequest({
      group: "pantherChromeShare",
      method: "POST",
      url: (urls) => urls.ticket(),
      timeoutMs: 10_000,
      requestInit: { credentials: "omit", redirect: "error", cache: "no-store" },
      request: ({ client, headers }) => client.ticket({ headers, payload: { threadId } }),
    }),
});

const SharedChromeTab = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
  title: Schema.String,
  url: Schema.String,
});
type SharedChromeTab = typeof SharedChromeTab.Type;
const isSharedChromeTab = Schema.is(SharedChromeTab);

const isWorkerResponse = Schema.is(
  Schema.Union([
    Schema.Struct({
      ok: Schema.Literal(true),
      share: Schema.optional(Schema.NullOr(SharedChromeTab)),
    }),
    Schema.Struct({ ok: Schema.Literal(false), error: Schema.String }),
  ]),
);

function readWorkerResponse(response: unknown) {
  if (!isWorkerResponse(response)) throw new Error("Chrome sharing is unavailable.");
  if (!response.ok) throw new Error(response.error);
  return response;
}

type ChromePanel = NonNullable<ReturnType<typeof chromeSidePanel>>;

async function sendShareMessage(chrome: ChromePanel, message: unknown) {
  return readWorkerResponse(await chrome.runtime.sendMessage(message));
}

function isShareableThread(thread: ReturnType<typeof readThreadShell>) {
  return (
    thread !== null &&
    thread.archivedAt === null &&
    !thread.deletedAt &&
    thread.handoff?.state !== "departing" &&
    thread.handoff?.state !== "departed" &&
    !(thread.linkOrigin && linkOriginIsFenced(thread.linkOrigin))
  );
}

async function startChromeShare(input: {
  readonly chrome: ChromePanel;
  readonly router: AppRouter;
  readonly threadRef: ScopedThreadRef;
  readonly windowId: number;
  readonly mintTicket: (params: {
    readonly environmentId: EnvironmentId;
    readonly input: ThreadId;
  }) => Promise<AtomCommandResult<AuthWebSocketTicketResult, unknown>>;
}) {
  const { chrome, router, threadRef, windowId, mintTicket } = input;
  const { environmentId, threadId } = threadRef;
  const pathname = router.latestLocation.pathname;
  const prepared = readPreparedConnection(environmentId);
  if (!prepared) throw new Error("The Panther environment disconnected.");
  const socket = new URL(PANTHER_CHROME_SHARE_SOCKET_PATH, prepared.httpBaseUrl);
  if (socket.protocol !== "https:" && !isLocalLoopbackHost(socket.hostname)) {
    throw new Error(
      "Connect to this Panther instance over HTTPS or a local tunnel to share a tab.",
    );
  }
  socket.protocol = socket.protocol === "https:" ? "wss:" : "ws:";
  const [tab] = await chrome.tabs.query({ windowId, active: true });
  if (tab?.id === undefined) throw new Error("Open a webpage in this Chrome window first.");
  const result = await mintTicket({ environmentId, input: threadId });
  if (result._tag === "Failure") throw Cause.squash(result.cause);

  const current = resolveThreadRouteRef(router.state.matches.at(-1)?.params ?? {});
  if (
    router.latestLocation.pathname !== pathname ||
    current?.environmentId !== environmentId ||
    current.threadId !== threadId ||
    !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope) ||
    !isShareableThread(readThreadShell(threadRef))
  ) {
    throw new Error("Open a writable thread to share this Chrome tab.");
  }
  if (readPreparedConnection(environmentId)?.httpBaseUrl !== prepared.httpBaseUrl) {
    throw new Error("The Panther connection changed. Try sharing again.");
  }
  socket.searchParams.set("wsTicket", Redacted.value(result.value.ticket));
  return sendShareMessage(chrome, {
    type: "pantherChromeShareStart",
    threadId,
    environmentId,
    windowId,
    tabId: tab.id,
    socketUrl: socket.href,
  });
}

function ChromeShareBar() {
  const router = useRouter();
  const threadRef = useThreadRouteRef();
  const activeThread = useQuietThreadShell(threadRef);
  const canOperate = useEnvironmentScope(
    threadRef?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  const canStart = canOperate && isShareableThread(activeThread);
  const [windowState, setWindowState] = useState<{
    windowId: number;
    share: SharedChromeTab | null;
  } | null>(null);
  const [statusAttempt, setStatusAttempt] = useState(0);
  const [statusFailure, setStatusFailure] = useState<{ attempt: number; message: string } | null>(
    null,
  );
  const [actionError, setActionError] = useState<string | null>(null);
  const [pending, setPending] = useState<"share" | "stop" | null>(null);
  const inFlight = useRef(false);
  const mintTicket = useOrchestrationCommand(mintShareTicket, {
    reportDefect: false,
    reportFailure: false,
  });
  const sharedTab = windowState?.share;
  const sharedThread = useQuietThreadShell(
    sharedTab ? scopeThreadRef(sharedTab.environmentId, sharedTab.threadId) : null,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observe the sharing session owned by Chrome's worker across routes and panel reopen
  useEffect(() => {
    const chrome = chromeSidePanel();
    if (!chrome) return;
    let active = true;
    let unsubscribe: (() => void) | undefined;
    void chrome.windows
      .getCurrent()
      .then(({ id }) => {
        if (!active) return;
        if (id === undefined) throw new Error("Couldn’t find this Chrome window.");
        const key = `pantherChromeShare:${id}`;
        let changed = false;
        const show = (value: unknown) => {
          setStatusFailure(null);
          setWindowState({ windowId: id, share: isSharedChromeTab(value) ? value : null });
        };
        const onChanged = (changes: Readonly<Record<string, { readonly newValue?: unknown }>>) => {
          if (!active || !Object.hasOwn(changes, key)) return;
          changed = true;
          show(changes[key]?.newValue);
        };
        chrome.storage.session.onChanged.addListener(onChanged);
        unsubscribe = () => chrome.storage.session.onChanged.removeListener(onChanged);
        return sendShareMessage(chrome, { type: "pantherChromeShareStatus", windowId: id }).then(
          (response) => {
            if (active && !changed) show(response.share);
          },
          () => {
            if (active && !changed) {
              setStatusFailure({
                attempt: statusAttempt,
                message: "Couldn’t read Chrome sharing status.",
              });
            }
          },
        );
      })
      .catch(() => {
        if (active) {
          setStatusFailure({
            attempt: statusAttempt,
            message: "Couldn’t find this Chrome window.",
          });
        }
      });
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [statusAttempt]);

  function toggleShare() {
    const chrome = chromeSidePanel();
    if (!chrome || !windowState || inFlight.current) return;
    const { windowId, share } = windowState;
    const request = share
      ? sendShareMessage(chrome, { type: "pantherChromeShareStop", windowId })
      : threadRef && canStart
        ? startChromeShare({ chrome, router, threadRef, windowId, mintTicket })
        : null;
    if (!request) return;
    inFlight.current = true;
    setPending(share ? "stop" : "share");
    setActionError(null);
    const finish = () => {
      inFlight.current = false;
      setPending(null);
    };
    void request.then(finish, (error: unknown) => {
      setActionError(errorMessage(error));
      finish();
    });
  }

  if (!sharedTab && !canStart && !pending) return null;
  const hostname = sharedTab ? URL.parse(sharedTab.url)?.hostname : null;
  const pageLabel = sharedTab?.title.trim() || hostname || "Chrome tab";
  const sharingLabel = sharedThread
    ? `Shared with ${sharedThread.title}`
    : "Shared with a Panther thread";
  const statusError = statusFailure?.attempt === statusAttempt ? statusFailure.message : null;
  const error = statusError ?? actionError;

  return (
    <aside aria-label="Chrome tab sharing" className="shrink-0 border-t bg-background px-3 py-1.5">
      <div className="flex min-w-0 items-center gap-2">
        <MonitorUpIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <div className="min-w-0 flex-1 text-xs" role="status">
          {sharedTab ? (
            <>
              <p className="truncate font-medium">{pageLabel}</p>
              <p className="truncate text-muted-foreground">{sharingLabel}</p>
            </>
          ) : (
            <p className="text-muted-foreground">Let this thread read and control this tab.</p>
          )}
        </div>
        {statusError ? (
          <Button
            size="xs"
            variant="outline"
            onClick={() => setStatusAttempt((attempt) => attempt + 1)}
          >
            Retry
          </Button>
        ) : (
          <Button
            size="xs"
            variant="outline"
            disabled={!windowState || pending !== null}
            onClick={toggleShare}
          >
            {pending === "share"
              ? "Sharing…"
              : pending === "stop"
                ? "Stopping…"
                : sharedTab
                  ? "Stop sharing"
                  : "Share this tab"}
          </Button>
        )}
      </div>
      {error ? (
        <p role="alert" className="mt-1 text-xs text-destructive-foreground">
          {error}
        </p>
      ) : null}
    </aside>
  );
}

export function ChromeSidePanelLayout({ children }: { readonly children: ReactNode }) {
  return (
    <div className="flex h-dvh flex-col">
      <div className="relative min-h-0 flex-1 [&_[data-slot=sidebar-wrapper]]:relative [&_[data-slot=sidebar-wrapper]]:h-full! [&_[data-slot=sidebar-wrapper]]:min-h-0! [&_[data-slot=sidebar-inset]]:h-full! [&_[data-slot=sidebar-container]]:absolute! [&_[data-slot=sidebar-container]]:h-full!">
        {children}
      </div>
      <ChromeShareBar />
    </div>
  );
}
