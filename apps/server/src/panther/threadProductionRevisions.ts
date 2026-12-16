import { parsePantherDeploymentReference } from "@t3tools/contracts";
import { parseGitRemoteRepository } from "@t3tools/shared/git";
import { isPushCommand } from "../orchestration-v2/PullRequestSyncReactor.ts";

type GitCommand = { readonly input: string; readonly output: string };
const maxRevisions = 20;

export function commitsRecordedByGit(commands: ReadonlyArray<GitCommand>): ReadonlyArray<string> {
  const found = new Set<string>();
  for (const { input, output } of commands) {
    if (isPushCommand(input)) {
      let destination: string | undefined;
      const revisions: string[] = [];
      for (const line of output.split(/\r?\n/)) {
        const remote = /^To (\S+)\s*$/.exec(line)?.[1];
        if (remote) {
          const parsed = parseGitRemoteRepository(remote);
          destination = parsed?.host === "github.com" ? parsed.path : undefined;
        }
        const human = /^\s*\+?\s*[a-f0-9]{7,40}\.{2,3}([a-f0-9]{7,40})\s+(\S+)\s+->\s+\S+/i.exec(
          line,
        );
        const porcelain = /^[ +]\t([^:]+):[^\t]+\t[a-f0-9]{7,40}\.{2,3}([a-f0-9]{7,40})\b/i.exec(
          line,
        );
        const update = human ?? (porcelain ? [line, porcelain[2], porcelain[1]] : null);
        if (!destination) continue;
        const newBranch = /^\s*\*\s*\[new branch\]\s+([a-f0-9]{7,40})\s+->\s+\S+/i.exec(line);
        const summary = update?.[1] ?? newBranch?.[1];
        const explicit = update?.[2];
        if (!summary) continue;
        const sha =
          explicit &&
          /^[a-f0-9]{7,40}$/i.test(explicit) &&
          explicit.toLowerCase().startsWith(summary.toLowerCase())
            ? explicit
            : summary;
        const reference = parsePantherDeploymentReference(
          `https://github.com/${destination}/commit/${sha}`,
        );
        if (reference) revisions.push(reference.url.toLowerCase());
      }
      for (const revision of revisions.reverse()) found.add(revision);
    }
  }
  return [...found].slice(0, maxRevisions);
}
