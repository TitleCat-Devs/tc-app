import type { AttentionItem } from "../titlecat/workspaceApi";
import { attentionChip, type AttentionGroup } from "./homeLogic";
import type { SupportRow, WorkPage } from "./workApi";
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

export const PRIORITY = {
  delivery: 0,
  overdue: 1,
  decision: 2,
  review: 3,
  triage: 4,
};

export function supportPriority(item: SupportRow, now: Date) {
  if (hasDeliveryIssue(item)) return PRIORITY.delivery;
  if (
    item.status !== "resolved" &&
    item.nextActionDue &&
    Date.parse(item.nextActionDue) <= now.getTime()
  ) {
    return PRIORITY.overdue;
  }
  return item.mine || item.status === "needs_reply" ? PRIORITY.review : PRIORITY.triage;
}

export function issuePriority(
  item: AttentionItem,
  linked: readonly SupportRow[] | undefined,
  now: Date,
) {
  const chip = attentionChip(item, now);
  const priority =
    chip?.tone === "error" || (item.review_at && Date.parse(item.review_at) <= now.getTime())
      ? PRIORITY.overdue
      : item.input_question?.trim() || item.priority_group === "now"
        ? PRIORITY.decision
        : PRIORITY.review;
  return (
    linked?.reduce((rank, row) => Math.min(rank, supportPriority(row, now)), priority) ?? priority
  );
}
