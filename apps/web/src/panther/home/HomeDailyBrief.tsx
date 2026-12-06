import { contentHash } from "../ai/briefStore";
import { ItemBrief } from "../ai/ItemBrief";
import { useHomeCalendarEvents, useHomeUnreadInbox } from "./homeData";
import { dailyBriefInput, type AttentionGroup } from "./homeLogic";

/**
 * "Your day", written by the user's own agent once Home's data has settled. Cached for the day
 * and rewritten only when the work or the day's meetings change, or on "Write again".
 */
export function DailyBrief({
  groups,
  now,
}: {
  readonly groups: ReadonlyArray<AttentionGroup>;
  readonly now: Date;
}) {
  const events = useHomeCalendarEvents();
  const inbox = useHomeUnreadInbox();
  if (events.status === "loading" || inbox.status === "loading") return null;
  const input = dailyBriefInput({
    now,
    groups,
    events: events.status === "ready" && events.data.connected ? events.data.data : null,
    unreadInbox: inbox.status === "ready" && inbox.data.connected ? inbox.data.data : null,
  });
  return (
    <ItemBrief
      label="Your day"
      item={{
        id: input.id,
        version: contentHash(input.signature),
        kind: "daily",
        title: input.title,
        context: input.context,
      }}
    />
  );
}
