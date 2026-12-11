import { ArrowLeftIcon, ArrowRightIcon, ExternalLinkIcon } from "lucide-react";
import { use, useEffect } from "react";

import { BrowserSurfaceSlot } from "../../browser/BrowserSurfaceSlot";
import { HiddenThreadContext } from "../../components/chat/backgroundThread";
import { previewBridge } from "../../components/preview/previewBridge";
import { Button } from "../../components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../../components/ui/empty";
import { RefreshIcon } from "../../components/ui/refresh-icon";
import { Spinner } from "../../components/ui/spinner";
import { isElectron } from "../../env";
import { usePantherPanelHost } from "../panel/pantherRouter";
import { PantherPage } from "../PantherPage";
import {
  activatePantherWebview,
  pantherWebviewGoBack,
  pantherWebviewGoForward,
  pantherWebviewReload,
  pantherWebviewTabId,
  usePantherWebviewStore,
} from "../webview/pantherWebviewStore";

const CALENDAR_EXTERNAL_URL = "https://calendar.google.com";

/**
 * Google Calendar inside Panther. Desktop displays the persistent app-root calendar webview sharing
 * the `panther-meetings` browser profile with Google Meet; the web build links out instead.
 */
export function CalendarPage() {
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
                onClick={() => pantherWebviewGoBack("calendar")}
              >
                <ArrowLeftIcon />
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Forward"
                onClick={() => pantherWebviewGoForward("calendar")}
              >
                <ArrowRightIcon />
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Reload"
                onClick={() => pantherWebviewReload("calendar")}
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
        <CalendarWebviewBody />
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

function CalendarWebviewBody() {
  const panelHost = usePantherPanelHost();
  const hiddenThread = use(HiddenThreadContext);
  const visible = !hiddenThread && (panelHost === null || panelHost.active);
  const domReady = usePantherWebviewStore((state) => Boolean(state.domReady.calendar));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- activates the persistent app-root calendar webview on first open
  useEffect(() => {
    activatePantherWebview("calendar");
  }, []);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <BrowserSurfaceSlot
        tabId={pantherWebviewTabId("calendar")}
        visible={visible}
        className="flex min-h-0 flex-1 bg-white"
      />
      {!domReady ? (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-background/80">
          <Spinner />
        </div>
      ) : null}
    </div>
  );
}
