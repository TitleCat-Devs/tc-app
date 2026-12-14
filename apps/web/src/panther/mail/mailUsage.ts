import type { WorkspaceRequest } from "../titlecat/workspaceApi";

// https://developers.google.com/workspace/gmail/api/guides/quotas
// Estimates are per request, including rejected attempts. Never retain identifiers or payloads.
const units = {
  "threads.list": 10,
  "threads.metadata": 40,
  "threads.full": 120,
  "threads.modify": 10,
  "threads.trash": 20,
  "threads.untrash": 10,
  "messages.metadata": 20,
  "messages.full": 60,
  "messages.list": 5,
  "messages.send": 100,
  "attachments.get": 20,
  "labels.list": 1,
  "labels.get": 1,
  "history.list": 2,
  "drafts.create": 10,
  "drafts.update": 15,
  "drafts.delete": 10,
  "drafts.list": 5,
  "drafts.metadata": 20,
  "drafts.full": 60,
  "drafts.send": 100,
  "sendAs.list": 1,
  getProfile: 1,
  other: 0,
  "sync.page": 0,
  "cache.read": 0,
};

type Operation = keyof typeof units;

export function gmailOperation({ path, method = "GET", query }: WorkspaceRequest): Operation {
  const [resource, id, action] = path.replace(/^\/gmail\/v1\/users\/me\//, "").split("/");
  const metadata = query?.format === "metadata" || query?.format === "minimal";
  if (resource === "profile") return "getProfile";
  if (resource === "settings" && id === "sendAs") return "sendAs.list";
  if (resource === "labels") return id ? "labels.get" : "labels.list";
  if (resource === "history") return "history.list";
  if (resource === "threads") {
    if (!id) return "threads.list";
    if (action === "modify" || action === "trash" || action === "untrash")
      return `threads.${action}`;
    return metadata ? "threads.metadata" : "threads.full";
  }
  if (resource === "messages") {
    if (!id) return "messages.list";
    if (action === "attachments") return "attachments.get";
    if (id === "send") return "messages.send";
    return metadata ? "messages.metadata" : "messages.full";
  }
  if (resource === "drafts") {
    if (method === "PUT") return "drafts.update";
    if (method === "DELETE") return "drafts.delete";
    if (method === "POST") return id === "send" ? "drafts.send" : "drafts.create";
    if (!id) return "drafts.list";
    return metadata ? "drafts.metadata" : "drafts.full";
  }
  return "other";
}

interface Metrics {
  attempts: number;
  estimatedUnits: number;
  throttles: number;
  elapsedMs: number;
  maxMs: number;
}

const totals = new Map<Operation, Metrics>();
const minute: { at: number; cost: number }[] = [];
let pausedUntil = 0;

export function resetMailUsage() {
  minute.length = 0;
  totals.clear();
  pausedUntil = 0;
}

function trim(now: number) {
  while (minute.length && minute[0]!.at <= now - 60_000) minute.shift();
}

/** Reserve more than half the per-user minute for clicks, writes, other devices and the service. */
export function canPrefetchMail() {
  const now = Date.now();
  trim(now);
  return now >= pausedUntil && minute.reduce((sum, item) => sum + item.cost, 0) < 2_400;
}

export function mailUsageSnapshot() {
  return Array.from(totals, ([operation, metrics]) => ({ operation, ...metrics }));
}

export function measureMailAttempt(operation: Operation) {
  const metrics = totals.get(operation) ?? {
    attempts: 0,
    estimatedUnits: 0,
    throttles: 0,
    elapsedMs: 0,
    maxMs: 0,
  };
  totals.set(operation, metrics);
  const started = performance.now();
  const cost = units[operation];
  metrics.attempts++;
  metrics.estimatedUnits += cost;
  if (cost) {
    const at = Date.now();
    trim(at);
    minute.push({ at, cost });
  }
  return (retryMs?: number) => {
    const duration = performance.now() - started;
    metrics.elapsedMs += duration;
    metrics.maxMs = Math.max(metrics.maxMs, duration);
    if (retryMs !== undefined && totals.get(operation) === metrics) {
      metrics.throttles++;
      pausedUntil = Math.max(pausedUntil, Date.now() + Math.max(60_000, retryMs));
    }
  };
}
