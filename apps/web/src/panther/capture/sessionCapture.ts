import type { ScopedThreadRef } from "@t3tools/contracts";

type CaptureStatus = "working" | "needs-you" | "idle";

interface SharedSession extends ScopedThreadRef {
  readonly id: string;
  readonly version: number;
  readonly status: CaptureStatus;
}

interface Progress extends SharedSession {
  readonly updatedAt: string;
}

interface CaptureSource {
  readonly load: (signal: AbortSignal) => Promise<ReadonlyArray<SharedSession>>;
  readonly observe: (ref: ScopedThreadRef, previous: CaptureStatus) => CaptureStatus | undefined;
  readonly post: (
    batch: ReadonlyArray<Progress>,
    signal: AbortSignal,
  ) => Promise<ReadonlyArray<string>>;
  readonly now: () => number;
}

export const HEARTBEAT_MS = 60_000;
const REFRESH_MS = 10 * HEARTBEAT_MS;
const BATCH_SIZE = 100;

/** Serialize writes, resampling after each one so a slower request can't overwrite a later state. */
export function createSessionCapture(source: CaptureSource) {
  const controller = new AbortController();
  const { signal } = controller;
  let sessions: ReadonlyArray<SharedSession> = [];
  const sent = new Map<string, Progress>();
  let refreshAt = 0;
  let retryAt = 0;
  let running = false;
  let pending = false;

  async function sync(refresh = false) {
    if (signal.aborted) return;
    if (refresh) {
      refreshAt = 0;
      retryAt = 0;
    }
    pending = true;
    if (running) return;
    running = true;
    let rechecked = false;
    try {
      while (pending && !signal.aborted && source.now() >= retryAt) {
        pending = false;
        if (source.now() >= refreshAt) {
          refreshAt = source.now() + REFRESH_MS;
          sessions = await source.load(signal);
          sent.clear();
          if (signal.aborted) return;
          if (refreshAt === 0) continue;
        }

        const now = source.now();
        const batch: Progress[] = [];
        for (const session of sessions) {
          const prior = sent.get(session.id);
          const previous = prior?.status ?? session.status;
          const status = source.observe(session, previous);
          if (status === undefined) continue;
          const unchanged = status === previous;
          if (
            unchanged &&
            (status === "idle" || (prior && now - Date.parse(prior.updatedAt) < HEARTBEAT_MS))
          )
            continue;
          if (batch.length === BATCH_SIZE) {
            pending = true;
            break;
          }
          // Both the local shell and the server response can carry private fields.
          batch.push({
            id: session.id,
            version: session.version,
            threadId: session.threadId,
            environmentId: session.environmentId,
            status,
            updatedAt: new Date(now).toISOString(),
          });
        }
        if (batch.length === 0) continue;
        const accepted = new Set(await source.post(batch, signal));
        if (signal.aborted) return;
        const rejected = new Set<string>();
        for (const update of batch) {
          if (accepted.has(update.id)) sent.set(update.id, update);
          else rejected.add(update.id);
        }
        if (rejected.size > 0) {
          sessions = sessions.filter((session) => !rejected.has(session.id));
          // Revoke, transfer, and a newer checkpoint all invalidate an old version.
          if (!rechecked) {
            rechecked = true;
            refreshAt = 0;
            pending = true;
          }
        }
      }
    } catch {
      // Re-read consent before retrying. Never queue offline observations for later upload.
      refreshAt = 0;
      retryAt = source.now() + HEARTBEAT_MS;
    } finally {
      running = false;
    }
    if (signal.aborted) return;
    const now = source.now();
    if (retryAt > now) return retryAt;
    // Detail can catch up after a shell event. Without any shared checkpoints
    // there's nothing to sample until the next grant refresh.
    return sessions.length ? Math.min(refreshAt, now + HEARTBEAT_MS / 6) : refreshAt;
  }

  return { sync, stop: () => controller.abort() };
}
