import type { PantherDeploymentResult, PantherThreadProduction } from "@t3tools/contracts";

type Target = PantherDeploymentResult["targets"][number];
export type ProductionTone = "live" | "pending" | "failed" | "unknown";

export const productionDot: Record<ProductionTone, string> = {
  live: "bg-success-foreground",
  pending: "bg-warning-foreground",
  failed: "bg-destructive",
  unknown: "bg-muted-foreground",
};

export const productionText: Record<ProductionTone, string> = {
  live: "text-success-foreground",
  pending: "text-warning-foreground",
  failed: "text-destructive",
  unknown: "text-muted-foreground",
};

export const targetStatus: Record<Target["state"], { tone: ProductionTone; word: string }> = {
  unknown: { tone: "unknown", word: "Unverified" },
  queued: { tone: "pending", word: "Queued" },
  deploying: { tone: "pending", word: "Deploying" },
  live: { tone: "live", word: "Live" },
  verified: { tone: "live", word: "Live" },
  failed: { tone: "failed", word: "Failed" },
  rolled_back: { tone: "failed", word: "Rolled back" },
};

export function commitStatus(evidence: PantherDeploymentResult): {
  tone: ProductionTone;
  word: string;
} {
  const targets = evidence.targets.map(({ state }) => targetStatus[state]);
  const failure = targets.find(({ tone }) => tone === "failed");
  if (failure) return failure;
  const live = targets.filter(({ tone }) => tone === "live").length;
  if (live > 0 && live === targets.length) return { tone: "live", word: "Live" };
  const pending = targets.find(({ tone }) => tone === "pending");
  if (pending) return live ? { tone: "pending", word: "Rolling out" } : pending;
  if (live > 0) return { tone: "unknown", word: `${live} of ${targets.length} live` };
  if (evidence.checks === "failed") return { tone: "failed", word: "Checks failed" };
  if (evidence.checks === "checking") return { tone: "pending", word: "Checking" };
  return { tone: "unknown", word: "Unverified" };
}

export function productionSummary(commits: PantherThreadProduction["commits"]) {
  const current = commits.filter(({ replacedBy }) => !replacedBy);
  const counts = { live: 0, pending: 0, failed: 0, unknown: 0 };
  for (const { evidence } of current) counts[commitStatus(evidence).tone]++;
  const tone: ProductionTone = counts.failed
    ? "failed"
    : counts.pending
      ? "pending"
      : counts.unknown || !counts.live
        ? "unknown"
        : "live";
  const text = [
    counts.live && `${counts.live} live`,
    counts.pending && `${counts.pending} in progress`,
    counts.failed && `${counts.failed} failed or rolled back`,
    counts.unknown && `${counts.unknown} unverified`,
  ]
    .filter(Boolean)
    .join(" · ");
  return { tone, text: text || "No commits linked yet" };
}

export function groupProductionCommits(commits: PantherThreadProduction["commits"]) {
  const groups = new Map(
    commits.map((commit) => [commit.url, { commit, history: [] as (typeof commits)[number][] }]),
  );
  const attached = new Set<string>();
  for (const commit of commits) {
    if (!commit.replacedBy) continue;
    const visited = new Set([commit.url]);
    let destination = groups.get(commit.replacedBy);
    while (destination?.commit.replacedBy && !visited.has(destination.commit.url)) {
      visited.add(destination.commit.url);
      destination = groups.get(destination.commit.replacedBy);
    }
    if (!destination || visited.has(destination.commit.url)) continue;
    destination.history.push(commit);
    attached.add(commit.url);
  }
  return [...groups.values()].filter(({ commit }) => !attached.has(commit.url));
}
