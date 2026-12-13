import { sessionSource } from "../team-sessions/teamSessionsApi";
import type { ItemSession, SessionStatus } from "./itemSessionsApi";

export interface SessionDisplay {
  readonly name: string;
  readonly status: SessionStatus | "done";
  readonly statusLabel: string;
  readonly title: string;
  readonly hidden: boolean;
  readonly publicThreadId: string | null;
  readonly checkpointId: string | null;
  /** This employee's own session, which opens in the session panel. */
  readonly thread: { readonly environmentId: string; readonly threadId: string } | null;
}

const ownerName = (session: ItemSession) =>
  session.mine ? "You" : session.ownerName?.trim() || session.owner;

function sessionStatus(session: ItemSession): SessionStatus {
  if (session.transferred) return "idle";
  return session.status === "working" || session.status === "needs-you" ? session.status : "idle";
}

export function visibleItemSessions(sessions: ReadonlyArray<ItemSession>) {
  return sessions
    .filter((session) => !session.private)
    .sort(
      (a, b) =>
        Number(sessionStatus(a) === "idle") - Number(sessionStatus(b) === "idle") ||
        (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0),
    );
}

export function sessionDisplay(session: ItemSession): SessionDisplay {
  const activity = sessionStatus(session);
  const hidden = session.private && !session.mine;
  const publicThreadId =
    !session.private &&
    !session.transferred &&
    session.publicThreadId &&
    sessionSource(session.publicThreadId) === "thread"
      ? session.publicThreadId
      : null;
  const checkpointId =
    !session.private &&
    session.sharedSessionId &&
    sessionSource(session.sharedSessionId) === "panther"
      ? session.sharedSessionId
      : null;
  const status =
    activity === "idle" && session.settled && !session.transferred && !session.private
      ? "done"
      : activity;
  return {
    name: ownerName(session),
    status,
    statusLabel:
      status === "working"
        ? "Working"
        : status === "needs-you"
          ? session.mine
            ? "Needs you"
            : "Waiting on owner"
          : status === "done"
            ? "Done"
            : session.transferred && checkpointId
              ? "Handover accepted"
              : "",
    title: hidden
      ? "Private session"
      : (publicThreadId && session.publicThreadTitle?.trim()) ||
        (checkpointId && session.checkpointTitle?.trim()) ||
        (session.mine && !session.transferred && session.title?.trim()) ||
        (checkpointId ? "Shared checkpoint" : session.mine ? "Untitled session" : "Linked thread"),
    hidden,
    checkpointId,
    publicThreadId,
    thread:
      session.mine &&
      !session.transferred &&
      session.environmentId?.trim() &&
      session.threadId?.trim()
        ? { environmentId: session.environmentId, threadId: session.threadId }
        : null,
  };
}

/** Idle links are history, never a claim that someone is currently working. */
export function presenceSummary(sessions: ReadonlyArray<ItemSession>): string {
  const active = sessions.filter((session) => sessionStatus(session) !== "idle");
  if (active.length === 0)
    return sessions.length === 1
      ? "1 linked thread"
      : sessions.length
        ? `${sessions.length} linked threads`
        : "";
  const names = [
    ...new Set(active.toSorted((a, b) => Number(b.mine) - Number(a.mine)).map(ownerName)),
  ];
  if (names.length === 0) return "";
  const verb = names.length === 1 && names[0] !== "You" ? "is" : "are";
  if (names.length === 1) return `${names[0]} ${verb} on this`;
  if (names.length === 2) return `${names[0]} and ${names[1]} are on this`;
  const others = names.length - 1;
  return `${names[0]} and ${others} others are on this`;
}
