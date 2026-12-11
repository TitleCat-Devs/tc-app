import { useAtomValue } from "@effect/atom-react";
import { type DesktopPreviewWebviewConfig, EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { ArrowLeftIcon, ArrowRightIcon, ExternalLinkIcon } from "lucide-react";
import { useRef } from "react";

import { PreviewWebviewConfigLoadError } from "../../browser/previewWebviewConfigState";
import { previewBridge } from "../../components/preview/previewBridge";
import { Button } from "../../components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../../components/ui/empty";
import { RefreshIcon } from "../../components/ui/refresh-icon";
import { Spinner } from "../../components/ui/spinner";
import { isElectron } from "../../env";
import { PantherPage } from "../PantherPage";

const CALENDAR_URL = "https://calendar.google.com/calendar/u/0/r";
const CALENDAR_EXTERNAL_URL = "https://calendar.google.com";
/** Matches `MEETING_BROWSER_SCOPE` in `apps/desktop/src/panther/MeetingWindow.ts`. */
const MEETING_BROWSER_SCOPE = EnvironmentId.make("panther-meetings");

const CONFIG_STALE_TIME_MS = 5 * 60_000;
const CONFIG_IDLE_TTL_MS = 10 * 60_000;

// Same partition as MeetingWindow (`getBrowserSession("panther-meetings", true)`, namespace=undefined).
// `tunnelLoopback = false` keeps this non-environment scope off the loopback proxy.
const calendarWebviewConfigAtom = Atom.make(() => {
  const bridge = previewBridge;
  if (bridge === null) return Effect.succeed<DesktopPreviewWebviewConfig | null>(null);
  return Effect.tryPromise({
    try: () => bridge.getPreviewConfig(MEETING_BROWSER_SCOPE, undefined, false),
    catch: (cause) =>
      new PreviewWebviewConfigLoadError({ environmentId: MEETING_BROWSER_SCOPE, cause }),
  });
}).pipe(
  Atom.swr({ staleTime: CONFIG_STALE_TIME_MS, revalidateOnMount: true }),
  Atom.setIdleTTL(CONFIG_IDLE_TTL_MS),
  Atom.withLabel("panther:calendar-webview-config"),
);

type CalendarWebview = HTMLElementTagNameMap["webview"] & {
  readonly canGoBack: () => boolean;
  readonly canGoForward: () => boolean;
  readonly goBack: () => void;
  readonly goForward: () => void;
  readonly reload: () => void;
};

/**
 * Google Calendar inside Panther. Desktop embeds it in a guest webview sharing the `panther-meetings`
 * browser profile with Google Meet so signing in once covers both; the web build links out instead.
 */
export function CalendarPage() {
  const webviewRef = useRef<CalendarWebview | null>(null);
  const canEmbed = isElectron && previewBridge !== null;
  return (
    <PantherPage
      title="Calendar"
      actions={
        <>
          {canEmbed ? (
            <>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Back"
                onClick={() => {
                  if (webviewRef.current?.canGoBack()) webviewRef.current.goBack();
                }}
              >
                <ArrowLeftIcon />
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Forward"
                onClick={() => {
                  if (webviewRef.current?.canGoForward()) webviewRef.current.goForward();
                }}
              >
                <ArrowRightIcon />
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Reload"
                onClick={() => webviewRef.current?.reload()}
              >
                <RefreshIcon size="md" />
              </Button>
            </>
          ) : null}
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Open in browser"
            render={<a href={CALENDAR_EXTERNAL_URL} target="_blank" rel="noreferrer" />}
          >
            <ExternalLinkIcon />
          </Button>
        </>
      }
    >
      {canEmbed ? (
        <CalendarWebviewBody
          onWebview={(webview) => {
            webviewRef.current = webview;
          }}
        />
      ) : (
        <Empty className="flex-1">
          <EmptyHeader>
            <EmptyTitle>Calendar opens in the desktop app</EmptyTitle>
            <EmptyDescription>
              Google Calendar can’t be embedded in a browser tab, so it opens in a new one here.
            </EmptyDescription>
          </EmptyHeader>
          <Button
            size="sm"
            render={<a href={CALENDAR_EXTERNAL_URL} target="_blank" rel="noreferrer" />}
          >
            Open Google Calendar
            <ExternalLinkIcon />
          </Button>
        </Empty>
      )}
    </PantherPage>
  );
}

function CalendarWebviewBody({
  onWebview,
}: {
  readonly onWebview: (webview: CalendarWebview | null) => void;
}) {
  const config = AsyncResult.getOrElse(useAtomValue(calendarWebviewConfigAtom), () => null);
  if (config === null) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <Spinner />
      </div>
    );
  }
  return (
    <webview
      ref={(element) => onWebview(element as CalendarWebview | null)}
      // Electron needs allowpopups at attachment so Meet links and auth popups reach main.
      {...({ allowpopups: "true" } as unknown as { readonly allowpopups?: boolean })}
      src={CALENDAR_URL}
      partition={config.partition}
      webpreferences={config.webPreferences}
      {...(config.preloadUrl ? { preload: config.preloadUrl } : {})}
      className="flex min-h-0 flex-1 bg-background"
    />
  );
}
