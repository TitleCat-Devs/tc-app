import { ArrowLeftIcon, ArrowRightIcon, ExternalLinkIcon } from "lucide-react";

import { previewBridge } from "../../components/preview/previewBridge";
import { Button } from "../../components/ui/button";
import { RefreshIcon } from "../../components/ui/refresh-icon";
import { isElectron } from "../../env";
import { useNowMinute } from "../../hooks/useNowMinute";
import { HomeToday } from "../home/HomeToday";
import { openExternalSite } from "../panel/pantherSurface";
import { PantherLink, usePantherPanelHost } from "../panel/pantherRouter";
import { PantherPage } from "../PantherPage";
import {
  pantherWebviewGoBack,
  pantherWebviewGoForward,
  pantherWebviewReload,
} from "../webview/pantherWebviewStore";
import { CalendarWebview } from "./CalendarWebview";

const CALENDAR_EXTERNAL_URL = "https://calendar.google.com";

/**
 * Google Calendar inside Panther. Desktop displays the persistent app-root calendar webview sharing
 * the `panther-meetings` browser profile with Google Meet; the web build shows the work agenda.
 */
export function CalendarPage() {
  const canEmbed = isElectron && previewBridge !== null;
  const host = usePantherPanelHost();
  if (!canEmbed) return <CalendarAgenda />;
  const controls = (
    <>
      <Button
        size="sm"
        variant="ghost"
        render={<PantherLink to="/home" search={{ view: "today" }} />}
      >
        Today’s agenda
      </Button>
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
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label="Open in browser"
        render={
          <a
            href={CALENDAR_EXTERNAL_URL}
            onClick={openExternalSite}
            target="_blank"
            rel="noreferrer"
          />
        }
      >
        <ExternalLinkIcon />
      </Button>
    </>
  );
  return (
    <PantherPage title="Calendar" actions={controls}>
      {host && (
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-1 border-b px-2 py-1">
          {controls}
        </div>
      )}
      <CalendarWebview />
    </PantherPage>
  );
}

function CalendarAgenda() {
  const now = new Date(`${useNowMinute()}Z`);
  return (
    <PantherPage title="Calendar">
      <div className="@container/home min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
        <div className="mx-auto flex w-full max-w-[74rem] flex-col gap-5 px-2 pt-3 pb-12 @sm/home:px-2.5 @2xl/home:px-5 @2xl/home:pt-5 @4xl/home:px-8">
          <HomeToday now={now} query="" externalCalendarUrl={CALENDAR_EXTERNAL_URL} />
        </div>
      </div>
    </PantherPage>
  );
}
