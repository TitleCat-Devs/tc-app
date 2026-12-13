import { use, useEffect, useEffectEvent } from "react";

import { BrowserSurfaceSlot } from "../../browser/BrowserSurfaceSlot";
import { composerTargetKey } from "../../composerDraftStore";
import { HiddenThreadContext } from "../../components/chat/backgroundThread";
import { Spinner } from "../../components/ui/spinner";
import { toastManager } from "../../components/ui/toast";
import { onAccountChange } from "../connections/accountChanges";
import { CALENDAR_EVENT_FIELDS } from "../home/homeData";
import { attendedEvents, type CalendarEvent } from "../home/homeLogic";
import { meetingAttachment } from "../home/HomeNextUp";
import { usePantherPanelHost } from "../panel/pantherRouter";
import { useAddItemsToThread } from "../panel/useAddItemsToThread";
import { isTitlecatNotConnected, titlecatSessionId } from "../titlecat/titlecatAdmin";
import { onTitlecatSessionReset } from "../titlecat/titlecatSession";
import { workspaceRequest } from "../titlecat/workspaceApi";
import {
  activatePantherWebview,
  getCalendarWebview,
  pantherWebviewTabId,
  usePantherWebviewStore,
  type PantherWebviewElement,
} from "../webview/pantherWebviewStore";

function calendarDocument(guest: PantherWebviewElement) {
  try {
    const url = URL.parse(guest.getURL());
    return url?.origin === "https://calendar.google.com" &&
      /^\/calendar\/(?:u\/\d+\/)?r(?:\/|$)/.test(url.pathname)
      ? url.href
      : null;
  } catch {
    return null;
  }
}

// A Calendar eid encodes the occurrence ID and the calendar it was opened on.
function parseEventId(eid: unknown) {
  if (typeof eid !== "string" || eid.length > 2048 || !/^[\w+/-]+={0,2}$/.test(eid)) return null;
  try {
    const decoded = atob(eid.replaceAll("-", "+").replaceAll("_", "/"));
    const match = /^([\w-]+) ([\w.+%-]+@[\w.-]+)$/.exec(decoded);
    return match
      ? { id: match[1]!, calendar: match[2]!.toLowerCase().replace(/@m$/, "@gmail.com") }
      : null;
  } catch {
    return null;
  }
}

async function readOccurrence(
  selection: NonNullable<ReturnType<typeof parseEventId>>,
  signal: AbortSignal,
) {
  const event = await workspaceRequest<CalendarEvent & { readonly recurrence?: readonly string[] }>(
    {
      service: "calendar",
      path: `/calendar/v3/calendars/primary/events/${selection.id}`,
      query: { fields: `${CALENDAR_EVENT_FIELDS},recurrence` },
      signal,
    },
  );
  const url = event.htmlLink && URL.parse(event.htmlLink);
  if (
    !url ||
    (url.origin !== "https://www.google.com" && url.origin !== "https://calendar.google.com") ||
    !/^\/calendar\/(?:u\/\d+\/)?event\/?$/.test(url.pathname)
  )
    return null;
  const source = parseEventId(url.searchParams.get("eid"));
  // The same meeting can appear on several accounts. Never substitute another copy or the series.
  if (
    event.id !== selection.id ||
    source?.id !== selection.id ||
    source.calendar !== selection.calendar ||
    event.recurrence?.length
  )
    return null;
  return attendedEvents([event])[0];
}

type AddToThread = ReturnType<typeof useAddItemsToThread>;

function listenForCalendarActions(addToThread: AddToThread) {
  const guest = getCalendarWebview();
  if (!guest) return;
  const pending = new Map<string, AbortController>();
  const cancel = () => {
    for (const controller of pending.values()) controller.abort();
    pending.clear();
  };
  const ready = () => {
    if (calendarDocument(guest)) guest.send("panther:calendar-ready");
  };
  const onMessage = async (raw: Event) => {
    const { channel, args } = raw as Event & { channel?: string; args?: readonly unknown[] };
    const source = calendarDocument(guest);
    if (channel !== "panther:calendar-ask" || !source || guest !== getCalendarWebview()) return;
    const data = args?.[0];
    if (!data || typeof data !== "object" || !("eid" in data) || !("newThread" in data)) return;
    const { eid, newThread } = data;
    if (typeof eid !== "string" || typeof newThread !== "boolean" || pending.has(eid)) return;
    const selection = parseEventId(eid);
    if (!selection) return;
    const login = titlecatSessionId();
    if (!login) {
      toastManager.add({ type: "info", title: "Sign in with TitleCat to add this invitation." });
      return;
    }
    const controller = new AbortController();
    pending.set(eid, controller);
    const stopAccount = onAccountChange((provider) => {
      if (provider === "google") controller.abort();
    });
    const stopSession = onTitlecatSessionReset(() => controller.abort());
    const isCurrent = () =>
      !controller.signal.aborted &&
      login === titlecatSessionId() &&
      guest === getCalendarWebview() &&
      source === calendarDocument(guest);
    try {
      const event = await readOccurrence(
        selection,
        AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]),
      );
      if (!isCurrent()) return;
      if (!event?.start) {
        toastManager.add({
          type: "warning",
          title: "Open an invitation on your connected work calendar.",
        });
        return;
      }
      // Opening a new draft can unmount this page. Keep checking the account until insertion.
      pending.delete(eid);
      await addToThread({ ...meetingAttachment(event, event.start), newThread, isCurrent });
    } catch (error) {
      if (isCurrent())
        toastManager.add({
          type: "error",
          title: "Couldn’t add the invitation",
          description: isTitlecatNotConnected(error)
            ? "Connect Google in Settings and try again."
            : "Check that the event is on your connected work calendar and try again.",
        });
    } finally {
      if (pending.get(eid) === controller) pending.delete(eid);
      stopAccount();
      stopSession();
    }
  };
  guest.addEventListener("ipc-message", onMessage);
  guest.addEventListener("dom-ready", ready);
  guest.addEventListener("did-navigate", cancel);
  ready();
  return () => {
    cancel();
    guest.removeEventListener("ipc-message", onMessage);
    guest.removeEventListener("dom-ready", ready);
    guest.removeEventListener("did-navigate", cancel);
  };
}

export function CalendarWebview() {
  const panelHost = usePantherPanelHost();
  const hiddenThread = use(HiddenThreadContext);
  const visible = !hiddenThread && (panelHost === null || panelHost.active);
  const domReady = usePantherWebviewStore((state) => Boolean(state.domReady.calendar));
  const addToThread = useAddItemsToThread();
  const target = panelHost?.composerDraftTarget && composerTargetKey(panelHost.composerDraftTarget);
  const addInvitation = useEffectEvent((owner: typeof target, input: Parameters<AddToThread>[0]) =>
    visible && owner === target ? addToThread(input) : Promise.resolve(null),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reopens a fresh calendar guest when the user returns after signing out
  useEffect(() => {
    if (visible) activatePantherWebview("calendar");
  }, [visible]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep guest actions bound to the visible composer and cancel lookups when it changes
  useEffect(() => {
    if (visible && domReady)
      return listenForCalendarActions((input) => addInvitation(target, input));
  }, [visible, domReady, target]);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <BrowserSurfaceSlot
        tabId={pantherWebviewTabId("calendar")}
        visible={visible}
        className="flex min-h-0 flex-1"
      />
      {!domReady ? (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-background/80">
          <Spinner />
        </div>
      ) : null}
    </div>
  );
}
