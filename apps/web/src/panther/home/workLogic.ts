import { matchesAttentionItem, matchesFilter, type AttentionGroup } from "./homeLogic";
import type { SupportAction, SupportRow, WorkPage } from "./workApi";

type SupportCase = Pick<SupportRow, "mine" | "ownerId" | "status"> &
  Partial<
    Pick<SupportRow, "awaitingTriageSince" | "deliveryIssueAt" | "lastOutboundAt" | "resolvedAt">
  >;

const STATUS = {
  needs_review: "Needs review",
  needs_reply: "Needs reply",
  waiting: "Waiting",
  resolved: "Resolved",
};
const ACTION = {
  claim: "Claim",
  release: "Release",
  waiting: "Mark waiting",
  needs_reply: "Mark as needing a reply",
  resolve: "Resolve",
  reopen: "Reopen",
};

export function hasDeliveryIssue(item: SupportCase) {
  if (!item.deliveryIssueAt) return false;
  const failure = Date.parse(item.deliveryIssueAt);
  return (
    Number.isFinite(failure) &&
    (item.status !== "resolved" || !item.resolvedAt || failure > Date.parse(item.resolvedAt)) &&
    (!item.lastOutboundAt || failure >= Date.parse(item.lastOutboundAt))
  );
}

export function supportStatusLabel(item: SupportCase) {
  if (hasDeliveryIssue(item)) return "Delivery issue";
  if (item.awaitingTriageSince)
    return item.status === "resolved" ? "New reply after resolution" : "New message";
  return STATUS[item.status];
}

export function supportActionLabel(item: SupportCase, action: SupportAction) {
  if (action === "resolve" && item.status === "resolved") return "Keep resolved";
  return ACTION[action];
}

export function supportActions(item: SupportCase): ReadonlyArray<SupportAction> {
  if (!item.mine) return item.ownerId ? [] : ["claim"];
  if (item.status === "resolved") {
    return item.awaitingTriageSince && !hasDeliveryIssue(item)
      ? ["reopen", "resolve", "release"]
      : ["reopen", "release"];
  }
  const actions: SupportAction[] = [];
  if (item.status !== "needs_reply" || item.awaitingTriageSince) actions.push("needs_reply");
  if (item.status !== "waiting" && !hasDeliveryIssue(item)) actions.push("waiting");
  actions.push("resolve", "release");
  return actions;
}

const clock = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });
const date = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });

export function workTime(value: string | null | undefined, now: Date) {
  if (!value) return null;
  const when = new Date(value);
  if (!Number.isFinite(when.getTime())) return null;
  if (when.toDateString() === now.toDateString()) return clock.format(when);
  return when.getFullYear() === now.getFullYear() ? date.format(when) : when.toLocaleDateString();
}

export function caseSummary(item: SupportRow, now: Date) {
  const status = supportStatusLabel(item);
  const due = item.status !== "resolved" ? workTime(item.nextActionDue, now) : null;
  const overdue =
    item.nextActionDue !== null && due !== null && Date.parse(item.nextActionDue) <= now.getTime();
  const owner = item.mine ? "Yours" : item.ownerId || "Unassigned";
  const updated = workTime(item.updatedAt, now);
  const check = due && (overdue ? "Follow-up due" : `Follow up ${due}`);
  const kit = item.lastKitAction;
  const action =
    kit?.action === "note_added"
      ? "Kit added a note"
      : kit?.action === "updated"
        ? "Kit updated the status"
        : "Kit updated the case";
  const at = workTime(kit?.occurredAt, now);
  return {
    status,
    owner,
    check,
    overdue,
    updated,
    lastAction: kit ? [action, at].filter(Boolean).join(" · ") : null,
  };
}

function caseTerms(item: SupportRow) {
  return [
    "support",
    item.subject,
    item.mine ? "yours" : (item.ownerId ?? "unassigned"),
    supportStatusLabel(item),
    kitPauseReason(item) ?? "",
  ];
}

export function matchesCase(item: SupportRow, query: string) {
  if (!query.trim()) return true;
  return matchesFilter(query, ...caseTerms(item));
}

export function kitPauseReason(item: SupportRow) {
  if (item.holdReason === "invalid_checkpoint")
    return "Kit paused because it couldn’t read its saved progress. Review this case manually.";
  if (item.holdReason !== "no_progress") return null;
  const attempts =
    item.attempts && item.attempts > 1 ? `${item.attempts} attempts` : "repeated checks";
  return `Kit paused after ${attempts} without progress. New mail or a case change can restart checks.`;
}

const KIT_EVIDENCE_TTL = 15 * 60_000;

function kitExpiry(item: SupportRow, now: number) {
  if (!item.observedAt || item.observedVersion !== item.version || item.version < 1) return null;
  const observed = Date.parse(item.observedAt);
  const expires = observed + KIT_EVIDENCE_TTL;
  return observed <= now && now < expires ? expires : null;
}

export function kitHasCurrentVersion(item: SupportRow, now: number) {
  return kitExpiry(item, now) !== null;
}

export function nextKitDeadline(rows: readonly SupportRow[] | undefined, now: number) {
  let next = Infinity;
  for (const row of rows ?? []) {
    const expires = kitExpiry(row, now);
    if (expires === null) continue;
    next = Math.min(next, expires);
    const due = row.nextActionDue ? Date.parse(row.nextActionDue) : null;
    if (due !== null && due > now) next = Math.min(next, due);
  }
  return Number.isFinite(next) ? next : null;
}

export function visibleCases(page: WorkPage | null, query: string, now: number) {
  if (!page?.supportEnabled) return [];
  const inProgress = new Set(page.inProgressIds);
  const visible: SupportRow[] = [];
  for (const item of page.cases) {
    if (
      !item.mine &&
      item.ownerId === null &&
      item.status === "needs_review" &&
      !item.holdReason &&
      inProgress.has(item.id) &&
      kitHasCurrentVersion(item, now) &&
      !hasDeliveryIssue(item) &&
      (item.nextActionDue === null || Date.parse(item.nextActionDue) > now)
    )
      continue;
    const row =
      item.holdReason && !kitHasCurrentVersion(item, now) ? { ...item, holdReason: null } : item;
    if (matchesCase(row, query)) visible.push(row);
  }
  return visible;
}

// Keep each case's controls on the first visible linked issue, retaining every distinct CRM action.
export function linkSupportCases(
  groups: ReadonlyArray<AttentionGroup>,
  cases: ReadonlyArray<SupportRow>,
  query: string,
) {
  const links = new Map<string, SupportRow[]>();
  for (const row of cases) {
    for (const id of row.issueIds ?? []) {
      const linked = links.get(id);
      if (linked) linked.push(row);
      else links.set(id, [row]);
    }
  }
  const attached = new Set<string>();
  const byIssue = new Map<string, ReadonlyArray<SupportRow>>();
  const selected: AttentionGroup[] = [];
  for (const group of groups) {
    const items = group.items.filter((item) => {
      const linked = links.get(item.id) ?? [];
      if (query.trim() && !matchesAttentionItem(item, query, linked.flatMap(caseTerms))) {
        return false;
      }
      const rows = linked.filter((row) => {
        if (attached.has(row.id)) return false;
        attached.add(row.id);
        return true;
      });
      if (rows.length) byIssue.set(item.id, rows);
      return true;
    });
    if (items.length) selected.push({ ...group, items });
  }
  return {
    groups: selected,
    byIssue,
    separate: cases.filter((row) => !attached.has(row.id) && matchesCase(row, query)),
  };
}
