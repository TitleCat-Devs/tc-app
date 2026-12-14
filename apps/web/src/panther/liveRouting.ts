import type { LiveEvent } from "./liveEvents";
import { newerRevision } from "./mail/mailModel";
import { titlecatSessionEpoch } from "./titlecat/titlecatSession";

export interface LiveActions {
  /** `historyId` is null when the sync must ask Gmail for it. */
  readonly syncMail: (historyId: string | null) => Promise<unknown>;
  readonly syncMailCache: () => Promise<unknown>;
  readonly syncCalendar: () => Promise<unknown>;
  readonly syncTeamInbox: (changedAt: number) => void | Promise<unknown>;
}

interface Pending<A> {
  value: A;
  readyAt: number;
}

// Each source needs at most one follow-up during a slow read. A new login must
// neither inherit a pending history ID nor wait on the previous employee's request.
function batch<A>(
  run: (value: A) => void | Promise<unknown>,
  delay: number,
  minGap: number,
  merge: (previous: A, next: A) => A,
  now: () => number,
  login: () => number,
) {
  let epoch = login();
  let nextStart = 0;
  let queued: Pending<A> | undefined;
  let busy = false;

  function schedule() {
    if (busy || !queued) return;
    busy = true;
    const owner = epoch;
    setTimeout(
      async () => {
        if (!queued || owner !== login() || owner !== epoch) return;
        const { value } = queued;
        queued = undefined;
        nextStart = now() + minGap;
        try {
          await run(value);
        } catch {
          // The regular refresh will catch up.
        }
        if (owner !== epoch) return;
        busy = false;
        schedule();
      },
      Math.max(0, Math.max(queued.readyAt, nextStart) - now()),
    );
  }
  return (value: A) => {
    if (epoch !== login()) {
      epoch = login();
      busy = false;
      queued = undefined;
      nextStart = 0;
    }
    if (queued) queued.value = merge(queued.value, value);
    else queued = { value, readyAt: now() + delay };
    schedule();
  };
}

export function createLiveRouter(
  actions: LiveActions,
  now: () => number = Date.now,
  login = titlecatSessionEpoch,
) {
  const mail = batch(
    actions.syncMail,
    1000,
    10_000,
    (prior, next) =>
      prior === null || next === null ? null : newerRevision(next, prior) ? next : prior,
    now,
    login,
  );
  const cache = batch<void>(actions.syncMailCache, 250, 2_000, () => undefined, now, login);
  const calendar = batch<void>(actions.syncCalendar, 1000, 5000, () => undefined, now, login);
  const inbox = batch(actions.syncTeamInbox, 200, 0, (_, next) => next, now, login);
  return (event: LiveEvent) => {
    if (event.kind === "resync") {
      mail(null);
      cache();
      calendar();
      inbox(now());
      return;
    }
    switch (event.notice.source) {
      case "gmail-cache":
        return cache();
      case "gmail":
        return mail(event.notice.historyId);
      case "calendar":
        return calendar();
      case "team-inbox":
        return inbox(now());
    }
  };
}
