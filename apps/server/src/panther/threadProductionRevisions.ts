import { parsePantherDeploymentReference, type ThreadId } from "@t3tools/contracts";
import { parseGitRemoteRepository } from "@t3tools/shared/git";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { ProjectionStoreV2Shape } from "../orchestration-v2/ProjectionStore.ts";
import { ProjectService } from "../project/ProjectService.ts";

type GitCommand = { readonly input: string; readonly output: string };
const maxRevisions = 20;

export function commitsRecordedByGit(
  commands: ReadonlyArray<GitCommand>,
  projectRepository: string | null,
): ReadonlyArray<string> {
  const found: Array<{ repository: string; revision: string; url: string }> = [];
  const add = (repository: string, revision: string) => {
    const reference = parsePantherDeploymentReference(
      `https://github.com/${repository}/commit/${revision}`,
    );
    if (!reference?.revision) return;
    const candidate = { ...reference, revision: reference.revision };
    const index = found.findIndex(
      (entry) =>
        entry.repository.toLowerCase() === candidate.repository.toLowerCase() &&
        (entry.revision.startsWith(candidate.revision) ||
          candidate.revision.startsWith(entry.revision)),
    );
    if (index < 0) found.push(candidate);
    else if (found[index]!.revision.length < candidate.revision.length) found[index] = candidate;
  };
  for (const { input, output } of commands) {
    const pushed = /\bgit\s+push\b/.test(input);
    if (pushed) {
      let destination: string | undefined;
      for (const line of output.split(/\r?\n/)) {
        const remote = /^To (\S+)\s*$/.exec(line)?.[1];
        if (remote) {
          const parsed = parseGitRemoteRepository(remote);
          destination = parsed?.host === "github.com" ? parsed.path : undefined;
        }
        const update = /^\s*\+?\s*[a-f0-9]{7,40}\.{2,3}([a-f0-9]{7,40})\s+(\S+)\s+->\s+\S+/i.exec(
          line,
        );
        if (!destination || !update) continue;
        const [, summary, explicit] = update;
        // Git can print the pushed SHA in full as the source, e.g. git push origin <sha>:main.
        add(
          destination,
          explicit &&
            /^[a-f0-9]{7,40}$/i.test(explicit) &&
            explicit.toLowerCase().startsWith(summary!.toLowerCase())
            ? explicit
            : summary!,
        );
      }
    }
    if (projectRepository && /\bgit\s+commit\b(?!-tree\b)/.test(input)) {
      for (const result of output.matchAll(/^\[[^\]\r\n]+?\s([a-f0-9]{7,40})\] /gim)) {
        add(projectRepository, result[1]!);
      }
    }
  }
  return found.slice(0, maxRevisions).map(({ url }) => url);
}

export const readThreadProductionRevisions = Effect.fn("panther.production.revisions")(
  function* (
    threadId: ThreadId,
    projections: ProjectionStoreV2Shape,
    projects: typeof ProjectService.Service,
  ) {
    const thread = yield* projections.findThread(threadId);
    if (!thread || thread.deletedAt) return [];
    const linked = yield* projections.getThreadProductionCommitLinks(threadId);
    const project = Option.getOrNull(
      yield* projects.getShell(thread.projectId).pipe(Effect.orElseSucceed(Option.none)),
    );
    const key = project?.repositoryIdentity?.canonicalKey;
    const repository = key?.startsWith("github.com/") ? key.slice("github.com/".length) : null;
    const inferred = commitsRecordedByGit(
      yield* projections.getThreadGitCommandResults(threadId),
      repository,
    );
    return [...linked, ...inferred.filter((url) => !linked.some((full) => full.startsWith(url)))];
  },
  Effect.orElseSucceed(() => []),
);
