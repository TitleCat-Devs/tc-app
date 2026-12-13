import type { ResizeSession } from "../../hooks/useResizeDrag";

export const PANTHER_CHAT_MIN_WIDTH = 500;

// Like the thread list, snap shut only after dragging through three quarters of its minimum width.
export function threadDivider(
  container: HTMLElement | null | undefined,
  close: (() => void) | undefined,
) {
  if (!container || !close) return undefined;
  return (session: ResizeSession): ResizeSession => {
    let collapsing = false;
    return {
      ...session,
      cancelOnInterrupt: true,
      resize(width, rawWidth) {
        const row = container.clientWidth;
        collapsing =
          row > 0 && rawWidth > session.width && row - rawWidth < PANTHER_CHAT_MIN_WIDTH / 4;
        return session.resize(collapsing ? row : width, rawWidth);
      },
      finish(width, moved) {
        // Restore the last split instead of committing the full window width.
        session.finish(width, moved && !collapsing);
        if (moved && collapsing) close();
      },
    };
  };
}
