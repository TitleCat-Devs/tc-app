import { previewBridge } from "../../components/preview/previewBridge";
import { isElectron } from "../../env";
import { useNowMinute } from "../../hooks/useNowMinute";
import { cn } from "../../lib/utils";
import { HomeToday } from "../home/HomeToday";
import { PANTHER_PAGE_CONTENT, PantherPage } from "../PantherPage";
import { GuestPage } from "../webview/GuestPage";
import { CalendarWebview } from "./CalendarWebview";

const CALENDAR_EXTERNAL_URL = "https://calendar.google.com";

/**
 * Google Calendar inside Panther. Desktop displays the persistent app-root calendar webview sharing
 * the `panther-meetings` browser profile with Google Meet; the web build shows the work agenda.
 */
export function CalendarPage() {
  const canEmbed = isElectron && previewBridge !== null;
  if (!canEmbed) return <CalendarAgenda />;
  return (
    <GuestPage id="calendar" externalUrl={CALENDAR_EXTERNAL_URL}>
      <CalendarWebview />
    </GuestPage>
  );
}

function CalendarAgenda() {
  const now = new Date(`${useNowMinute()}Z`);
  return (
    <PantherPage title="Calendar">
      <div className="@container/home min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
        <div className={cn(PANTHER_PAGE_CONTENT, "flex flex-col gap-5 pt-3 pb-12 @2xl/home:pt-5")}>
          <HomeToday now={now} query="" externalCalendarUrl={CALENDAR_EXTERNAL_URL} />
        </div>
      </div>
    </PantherPage>
  );
}
