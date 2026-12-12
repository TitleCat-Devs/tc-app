import type { AttentionGroup } from "./homeLogic";
import type { WorkPage } from "./workApi";
import { hasDeliveryIssue, linkSupportCases, supportActions, visibleCases } from "./workLogic";

/** Match Needs you, including the controls nested under a linked CRM issue. */
export function supportDecisions(
  groups: ReadonlyArray<AttentionGroup>,
  page: WorkPage | null,
  now: number,
) {
  const { separate, byIssue } = linkSupportCases(groups, visibleCases(page, "", now), "");
  const ids = new Set<string>();
  for (const rows of [separate, ...byIssue.values()]) {
    for (const item of rows) {
      if (!supportActions(item).length) continue;
      const failure = hasDeliveryIssue(item) ? item.deliveryIssueAt : null;
      const due =
        item.status !== "resolved" && item.nextActionDue && Date.parse(item.nextActionDue) <= now
          ? item.nextActionDue
          : null;
      if (
        !failure &&
        !due &&
        !item.awaitingTriageSince &&
        (item.status === "resolved" || item.status === "waiting")
      )
        continue;
      // Kit observations, notes and version bumps alone don't ask for another decision.
      ids.add(
        JSON.stringify([
          item.id,
          item.status,
          item.lastInboundAt,
          item.awaitingTriageSince,
          failure,
          due,
        ]),
      );
    }
  }
  return ids;
}
