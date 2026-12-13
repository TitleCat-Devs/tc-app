import { ipcRenderer } from "electron";

import { installCalendarOverlay } from "./calendarOverlay.ts";
import { PANTHER_CALENDAR_ASK_CHANNEL, PANTHER_CALENDAR_READY_CHANNEL } from "./channels.ts";

// Meet and Google sign-in windows share this profile. Only the Calendar webview opts in.
if (window === window.top && location.origin === "https://calendar.google.com") {
  ipcRenderer.once(PANTHER_CALENDAR_READY_CHANNEL, () => {
    installCalendarOverlay((eid, newThread) => {
      ipcRenderer.sendToHost(PANTHER_CALENDAR_ASK_CHANNEL, { eid, newThread });
    });
  });
}
