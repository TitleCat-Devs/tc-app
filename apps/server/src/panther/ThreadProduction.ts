import {
  parsePantherDeploymentReference,
  type ThreadId,
  type PantherThreadProduction,
} from "@t3tools/contracts";
import { visibleThreadPullRequests } from "@t3tools/shared/threadPullRequests";
import { ProductionDeployments } from "@t3tools/source-control-github/server/panther/deployments";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import { PullRequestService } from "../pullRequest/PullRequestService.ts";
import { ProductionCommitStore } from "./ProductionCommitStore.ts";
import { commitsRecordedByGit } from "./threadProductionRevisions.ts";

const emptyEvidence = { revision: null, commitUrl: null, checks: "unknown", targets: [] } as const;

const make = Effect.gen(function* () {
  const links = yield* ProductionCommitStore;
  const projections = yield* ProjectionStoreV2;
  const deployments = yield* ProductionDeployments;
  const forge = yield* PullRequestService;
  const commitUrl = (repository: string, sha: string) =>
    `https://github.com/${repository.toLowerCase()}/commit/${sha.toLowerCase()}`;
  const published = Effect.fn("PantherProduction.published")(function* (
    url: string,
    hasRepository: typeof forge.hasGitHubRepository = forge.hasGitHubRepository,
  ) {
    const ref = parsePantherDeploymentReference(url);
    if (!ref?.revision || !(yield* hasRepository(ref.repository))) return null;
    const sha = yield* deployments.resolveCommit(ref.url);
    return sha ? commitUrl(ref.repository, sha) : null;
  });

  const read = Effect.fn("PantherProduction.read")(function* (
    threadId: ThreadId,
    includeWorkflows = false,
    workflowFor?: string,
  ): Effect.fn.Return<PantherThreadProduction> {
    const thread = yield* projections.findThread(threadId).pipe(Effect.orElseSucceed(() => null));
    if (!thread || thread.deletedAt) return { commits: [] };
    const stored = yield* links.list(threadId).pipe(Effect.orElseSucceed(() => []));
    const linked =
      workflowFor === undefined ? undefined : stored.find(({ url }) => url === workflowFor);
    if (linked) {
      const ref = parsePantherDeploymentReference(linked.url);
      const allowed = ref && (yield* forge.hasGitHubRepository(ref.repository));
      return {
        commits: [
          {
            ...linked,
            evidence: allowed
              ? ((yield* deployments.readBatch([
                  { reference: linked.url, includeWorkflows: true, workflowsOnly: true },
                ]))[0] ?? emptyEvidence)
              : emptyEvidence,
          },
        ],
      };
    }
    const coverage = yield* Cache.makeWith(forge.hasGitHubRepository, { capacity: 64 });
    const hasRepository = (repository: string) => Cache.get(coverage, repository.toLowerCase());
    const commits = new Map(stored.map(({ url, replacedBy }) => [url, replacedBy]));
    const replacementPulls = new Map<string, string>();
    // Before link_commits shipped, the only attributable Git output was a successful push.
    if (stored.length === 0) {
      const commands = yield* links.legacyPushOutput(threadId).pipe(Effect.orElseSucceed(() => []));
      const recovered = yield* Effect.forEach(
        commitsRecordedByGit(commands),
        (url) => published(url, hasRepository),
        {
          concurrency: 4,
        },
      );
      for (const url of recovered) if (url) commits.set(url, null);
    }

    const prs = new Set(visibleThreadPullRequests(thread.pullRequests ?? []).map(({ url }) => url));
    if (thread.linkedPullRequest?.url) prs.add(thread.linkedPullRequest.url);
    const pullRevisions = yield* Effect.forEach(
      [...prs],
      Effect.fnUntraced(function* (url) {
        const ref = parsePantherDeploymentReference(url);
        if (!ref?.pull || !(yield* hasRepository(ref.repository))) return null;
        const pull = yield* deployments.pullRevision(ref.repository, ref.pull);
        return (
          pull && {
            url: commitUrl(ref.repository, pull.revision),
            pullUrl: ref.url,
            replaced: pull.replaced.map((sha) => commitUrl(ref.repository, sha)),
          }
        );
      }),
      { concurrency: 3 },
    );
    const reaches = (from: string, target: string) => {
      const visited = new Set<string>();
      for (
        let revision: string | null | undefined = from;
        revision;
        revision = commits.get(revision)
      ) {
        if (revision === target || visited.has(revision)) return true;
        visited.add(revision);
      }
      return false;
    };
    for (const pull of pullRevisions) {
      if (!pull) continue;
      if (!commits.has(pull.url)) commits.set(pull.url, null);
      for (const before of pull.replaced) {
        if (commits.get(before) === null && !reaches(pull.url, before))
          commits.set(before, pull.url);
        if (commits.get(before) === pull.url) replacementPulls.set(before, pull.pullUrl);
      }
    }

    const requested = [...commits].filter(
      ([url]) => workflowFor === undefined || url === workflowFor,
    );
    const entries = yield* Effect.forEach(
      requested,
      Effect.fnUntraced(function* ([url, replacedBy]) {
        const ref = parsePantherDeploymentReference(url);
        const checked = ref && (yield* hasRepository(ref.repository));
        const replacementPull = replacementPulls.get(url);
        return {
          checked: !!checked,
          url,
          replacedBy,
          ...(replacementPull === undefined ? {} : { replacementPull }),
        };
      }),
      { concurrency: 3 },
    );
    const evidence = yield* deployments.readBatch(
      entries.map(({ checked, url, replacedBy }) => ({
        reference: checked ? url : "",
        includeWorkflows: workflowFor !== undefined || (includeWorkflows && !replacedBy),
        workflowsOnly: workflowFor !== undefined,
      })),
    );
    return {
      commits: entries.map(({ checked: _, ...entry }, index) => ({
        ...entry,
        evidence: evidence[index] ?? emptyEvidence,
      })),
    };
  });

  const legacyRead = Effect.fn("PantherProduction.legacyRead")(function* (reference: string) {
    const ref = parsePantherDeploymentReference(reference);
    return ref && (yield* forge.hasGitHubRepository(ref.repository))
      ? yield* deployments.read(ref.url)
      : emptyEvidence;
  });

  return { published, read, legacyRead };
});

export class ThreadProduction extends Context.Service<
  ThreadProduction,
  Effect.Success<typeof make>
>()("t3/panther/ThreadProduction") {}

export const layer = Layer.effect(ThreadProduction, make);
