import type { ItemSession, SessionStatus } from "./itemSessionsApi";

export interface SessionDisplay {
  readonly name: string;
  readonly status: SessionStatus;
  readonly statusLabel: string;
  /** Another employee's private session shows only that they're on it. */
  readonly title: string;
  readonly hidden: boolean;
  /** This employee's own session, which opens in the session panel. */
  readonly thread: { readonly environmentId: string; readonly threadId: string } | null;
}

const ownerName = (session: ItemSession) =>
  session.mine ? "You" : session.ownerName?.trim() || session.owner;

export function sessionDisplay(session: ItemSession): SessionDisplay {
  const status: SessionStatus =
    session.status === "working" || session.status === "needs-you" ? session.status : "idle";
  const hidden = session.private && !session.mine;
  return {
    name: ownerName(session),
    status,
    statusLabel:
      status === "working"
        ? "Working"
        : status === "needs-you"
          ? session.mine
            ? "Needs you"
            : "Waiting on them"
          : "Idle",
    title: hidden ? "Private session" : session.title?.trim() || "Untitled session",
    hidden,
    thread:
      session.mine && session.environmentId !== null && session.threadId !== null
        ? { environmentId: session.environmentId, threadId: session.threadId }
        : null,
  };
}

/** "You and Ana Lee are on this", naming at most two people. */
export function presenceSummary(sessions: ReadonlyArray<ItemSession>): string {
  const names = [
    ...new Set(sessions.toSorted((a, b) => Number(b.mine) - Number(a.mine)).map(ownerName)),
  ];
  if (names.length === 0) return "";
  const verb = names.length === 1 && names[0] !== "You" ? "is" : "are";
  if (names.length === 1) return `${names[0]} ${verb} on this`;
  if (names.length === 2) return `${names[0]} and ${names[1]} are on this`;
  const others = names.length - 1;
  return `${names[0]} and ${others} others are on this`;
}
