import type { LiveEvent, LiveNotice } from "./liveEvents";

type SlackNotice = Extract<LiveNotice, { source: "slack" }>;

export interface LiveActions {
  /** `historyId` is null when the sync must ask Gmail for it. */
  readonly syncMail: (historyId: string | null) => Promise<unknown>;
  readonly syncCalendar: () => Promise<unknown>;
  readonly syncSlackConversation: (
    channel: string,
    notices: ReadonlyArray<SlackNotice>,
  ) => Promise<unknown>;
  readonly syncSlackMentions: () => Promise<unknown>;
  readonly syncSlack: () => Promise<unknown>;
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
const SLACK_CONVERSATION: Timing = { delayMs: 300, minGapMs: 0 };
// Mentions come from Slack's search API, which Slack rate-limits hardest.
const SLACK_MENTIONS: Timing = { delayMs: 2_000, minGapMs: 30_000 };
const SLACK_ALL: Timing = { delayMs: 300, minGapMs: 10_000 };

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
    run: (notices: ReadonlyArray<LiveNotice | null>) => Promise<unknown>,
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
  const mentions = () => queue("slack:mentions", SLACK_MENTIONS, null, actions.syncSlackMentions);

  return (event: LiveEvent) => {
    if (event.kind === "resync") {
      mail(null);
      calendar(null);
      queue("slack", SLACK_ALL, null, actions.syncSlack);
      return;
    }
    const { notice } = event;
    switch (notice.source) {
      case "gmail":
        return mail(notice);
      case "calendar":
        return calendar(notice);
      case "slack":
        queue(`slack:${notice.channel}`, SLACK_CONVERSATION, notice, (notices) =>
          actions.syncSlackConversation(
            notice.channel,
            notices.filter((entry): entry is SlackNotice => entry?.source === "slack"),
          ),
        );
        if (notice.type === "message") mentions();
    }
  };
}
