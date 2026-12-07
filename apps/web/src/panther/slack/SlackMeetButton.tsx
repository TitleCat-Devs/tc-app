import { VideoIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { toastManager } from "~/components/ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";

import { postMessage } from "./slackApi";
import { reportFailure } from "./SlackSidebarMenus";

const NEW_MEETING_URL = "https://meet.google.com/new";

/**
 * Where Slack offers a huddle, which its API can't start: a Google Meet in Panther's meeting
 * window, with its link posted here once Meet has made it. Desktop only, since only the desktop
 * app can see which meeting `/new` made.
 */
export function SlackMeetButton({
  channel,
  size = "xs",
}: {
  readonly channel: string;
  readonly size?: "xs" | "default";
}) {
  const [starting, setStarting] = useState(false);
  const openMeeting = window.desktopBridge?.openMeeting;
  if (openMeeting === undefined) return null;

  const start = async () => {
    setStarting(true);
    const meeting = await openMeeting(NEW_MEETING_URL).catch(() => null);
    if (meeting !== null) {
      await postMessage({ channel, text: `Started a Google Meet: ${meeting}` }).then(
        () => toastManager.add({ type: "success", title: "Meeting link posted" }),
        (error: unknown) => reportFailure("Couldn't post the meeting link", error),
      );
    }
    setStarting(false);
  };

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button size={size} variant="outline" disabled={starting} onClick={() => void start()} />
        }
      >
        {starting ? <Spinner /> : <VideoIcon />}
        Meet
      </TooltipTrigger>
      <TooltipPopup side="bottom">
        {starting
          ? "Waiting for Google Meet to make the meeting"
          : "Start a Google Meet and post its link here"}
      </TooltipPopup>
    </Tooltip>
  );
}
