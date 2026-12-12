import type { LiveEvent, LiveNotice } from "./liveEvents";

type SlackNotice = Extract<LiveNotice, { source: "slack" }>;

export interface LiveActions {
  /** `historyId` is null when the sync must ask Gmail for it. */
  readonly syncMail: (historyId: string | null) => Promise<unknown>;
  readonly syncCalendar: () => Promise<unknown>;
  readonly syncTeamInbox: (changedAt: number) => void | Promise<unknown>;
  readonly onSlackNotice?: (
    channel: string,
    notices: ReadonlyArray<SlackNotice>,
  ) => Promise<unknown>;
}

interface Timing {
  /** Notices arriving within this window share one run. */
  readonly delayMs: number;
  /** The least time between the starts of two runs, for calls that cost many requests. */
  readonly minGapMs: number;
}

// Each Mail sync reads several lists and the folder counts, so bursts of Gmail changes share one.
const MAIL: Timing = { delayMs: 1_000, minGapMs: 10_000 };
const CALENDAR: Timing = { delayMs: 1_000, minGapMs: 5_000 };
const TEAM_INBOX: Timing = { delayMs: 200, minGapMs: 0 };
const SLACK_CONVERSATION: Timing = { delayMs: 300, minGapMs: 0 };

/**
 * Turns feed events into section refreshes: notices for one key within a short window share a
 * run, and runs for one key never overlap.
 */
export function createLiveRouter(actions: LiveActions, now: () => number = Date.now) {
  const batches = new Map<string, Array<LiveNotice | null>>();
  const chains = new Map<string, Promise<void>>();
  const startedAt = new Map<string, number>();

  const queue = (
    key: string,
    timing: Timing,
    notice: LiveNotice | null,
    run: (notices: ReadonlyArray<LiveNotice | null>) => void | Promise<unknown>,
  ) => {
    const batch = batches.get(key);
    if (batch !== undefined) {
      batch.push(notice);
      return;
    }
    const notices = [notice];
    batches.set(key, notices);
    const last = startedAt.get(key);
    const wait = Math.max(timing.delayMs, last === undefined ? 0 : last + timing.minGapMs - now());
    setTimeout(() => {
      batches.delete(key);
      const next = (chains.get(key) ?? Promise.resolve())
        .then(() => {
          startedAt.set(key, now());
          return run(notices);
        })
        .then(
          () => undefined,
          () => undefined,
        );
      chains.set(key, next);
      void next.then(() => {
        if (chains.get(key) === next) chains.delete(key);
      });
    }, wait);
  };

  const mail = (notice: LiveNotice | null) =>
    queue("gmail", MAIL, notice, (notices) => {
      const ids = notices.map((entry) => (entry?.source === "gmail" ? entry.historyId : null));
      return actions.syncMail(ids.includes(null) ? null : ids.at(-1)!);
    });
  const calendar = (notice: LiveNotice | null) =>
    queue("calendar", CALENDAR, notice, () => actions.syncCalendar());
  let inboxChangedAt = 0;
  const teamInbox = () => {
    inboxChangedAt = now();
    queue("team-inbox", TEAM_INBOX, null, () => actions.syncTeamInbox(inboxChangedAt));
  };

  return (event: LiveEvent) => {
    if (event.kind === "resync") {
      mail(null);
      calendar(null);
      teamInbox();
      return;
    }
    const { notice } = event;
    switch (notice.source) {
      case "gmail":
        return mail(notice);
      case "calendar":
        return calendar(notice);
      case "team-inbox":
        return teamInbox();
      case "slack":
        if (actions.onSlackNotice === undefined) return;
        queue(`slack:${notice.channel}`, SLACK_CONVERSATION, notice, (notices) =>
          actions.onSlackNotice!(
            notice.channel,
            notices.filter((entry): entry is SlackNotice => entry?.source === "slack"),
          ),
        );
    }
  };
}
