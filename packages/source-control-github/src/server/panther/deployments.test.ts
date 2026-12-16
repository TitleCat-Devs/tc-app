import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { FetchHttpClient } from "effect/http";

import { GitHubRest, type GitHubRestResponse } from "../GitHubRest.ts";
import { layer, ProductionDeployments } from "./deployments.ts";

const revision = "a".repeat(40);
const descendant = "b".repeat(40);
const older = "c".repeat(40);
const repo = "repos/owner/repo";
const reference = "https://github.com/owner/repo/pull/42";

function read(responses: Record<string, unknown>) {
  const api = Layer.succeed(GitHubRest, {
    credential: () => Effect.die("Unexpected credential lookup"),
    appCredential: () => Effect.die("Unexpected app credential lookup"),
    rest: ({ path }) =>
      Effect.succeed({
        status: 200,
        headers: {},
        body: JSON.stringify(responses[path] ?? null),
        truncated: false,
        invalidUtf8: false,
      } satisfies GitHubRestResponse),
  });
  return Effect.flatMap(ProductionDeployments, (service) => service.read(reference)).pipe(
    Effect.provide(layer.pipe(Layer.provide([api, FetchHttpClient.layer]))),
  );
}

const checksPassed = {
  total_count: 1,
  check_runs: [{ status: "completed", conclusion: "success" }],
};

it.effect("separates checks on the squash merge commit from production evidence", () =>
  Effect.gen(function* () {
    const result = yield* read({
      [`${repo}/pulls/42`]: { merged: true, merge_commit_sha: revision, head: { sha: older } },
      [`${repo}/commits/${revision}/check-runs?per_page=100`]: checksPassed,
      [`${repo}/deployments?per_page=40`]: [
        { id: 12, sha: revision, environment: "production", transient_environment: true },
        { id: 11, sha: revision, environment: "staging" },
      ],
    });
    expect(result).toEqual({
      revision,
      commitUrl: `https://github.com/owner/repo/commit/${revision}`,
      checks: "passed",
      targets: [],
    });
  }),
);

it.effect("tracks a verified descendant and a rollback independently by target", () =>
  Effect.gen(function* () {
    const result = yield* read({
      [`${repo}/pulls/42`]: { merged: true, merge_commit_sha: revision, head: { sha: older } },
      [`${repo}/deployments?per_page=40`]: [
        { id: 14, sha: descendant, environment: "production web" },
        { id: 13, sha: older, environment: "production jobs" },
        { id: 12, sha: revision, environment: "production jobs" },
      ],
      [`${repo}/deployments/14/statuses?per_page=10`]: [{ state: "success" }],
      [`${repo}/deployments/13/statuses?per_page=10`]: [{ state: "success" }],
      [`${repo}/deployments/12/statuses?per_page=10`]: [
        { state: "inactive" },
        { state: "success" },
      ],
      [`${repo}/compare/${revision}...${descendant}?per_page=1`]: { status: "ahead" },
      [`${repo}/compare/${revision}...${older}?per_page=1`]: { status: "behind" },
    });
    expect(result.targets.map(({ name, revision, state }) => ({ name, revision, state }))).toEqual([
      { name: "production web", revision: descendant, state: "live" },
      { name: "production jobs", revision: older, state: "rolled_back" },
    ]);
  }),
);
