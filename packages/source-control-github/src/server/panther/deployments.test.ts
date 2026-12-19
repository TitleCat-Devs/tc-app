import { expect, it } from "@effect/vitest";
import { TITLECAT_REPOSITORY } from "@t3tools/shared/forkBrand";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { FetchHttpClient } from "effect/http";

import { GitHubRest, type GitHubRestResponse } from "../GitHubRest.ts";
import { layer, ProductionDeployments } from "./deployments.ts";

const revision = "a".repeat(40);
const descendant = "b".repeat(40);
const older = "c".repeat(40);
const repo = "repos/owner/repo";
const reference = "https://github.com/owner/repo/pull/42";

function withGitHub(responses: Record<string, unknown>, calls?: string[]) {
  const api = Layer.succeed(GitHubRest, {
    credential: () => Effect.succeed({ fingerprint: "test", token: Redacted.make("test") }),
    appCredential: () => Effect.die("Unexpected app credential lookup"),
    rest: ({ path, accept }) =>
      Effect.sync(() => {
        calls?.push(path);
        return {
          status: 200,
          headers: {},
          body:
            accept === "application/vnd.github.raw+json"
              ? String(responses[path] ?? "")
              : JSON.stringify(responses[path] ?? null),
          truncated: false,
          invalidUtf8: false,
        } satisfies GitHubRestResponse;
      }),
  });
  return layer.pipe(Layer.provide([api, FetchHttpClient.layer]));
}

function read(responses: Record<string, unknown>) {
  return Effect.flatMap(ProductionDeployments, (service) => service.read(reference)).pipe(
    Effect.provide(withGitHub(responses)),
  );
}

const checksPassed = {
  total_count: 1,
  check_runs: [{ status: "completed", conclusion: "success" }],
};

it.effect("shares production feed and job requests across commits in one refresh", () => {
  const calls: string[] = [];
  const root = `repos/${TITLECAT_REPOSITORY}`;
  const feed = `${root}/actions/workflows/deploy.yml/runs?branch=main&per_page=5`;
  const jobs = `${root}/actions/runs/99/jobs?per_page=30`;
  return Effect.gen(function* () {
    const service = yield* ProductionDeployments;
    const result = yield* service.readBatch(
      [revision, descendant].map((sha) => ({
        reference: `https://github.com/${TITLECAT_REPOSITORY}/commit/${sha}`,
        includeWorkflows: false,
      })),
    );
    expect(result.map(({ targets }) => targets[0]?.state)).toEqual(["verified", "verified"]);
    expect(calls.filter((path) => path === feed || path === jobs)).toEqual([feed, jobs]);
    calls.length = 0;
    const [details] = yield* service.readBatch([
      {
        reference: `https://github.com/${TITLECAT_REPOSITORY}/commit/${revision}`,
        includeWorkflows: true,
        workflowsOnly: true,
      },
    ]);
    expect(details?.workflows?.[0]?.stages[0]?.target).toBe("Web");
    expect(calls).toEqual([
      `${root}/actions/runs?head_sha=${revision}&per_page=6`,
      `${root}/contents/.github/workflows/deploy.yml?ref=${descendant}`,
    ]);
  }).pipe(
    Effect.provide(
      withGitHub(
        {
          [feed]: { workflow_runs: [{ id: 99, head_sha: descendant, event: "push" }] },
          [jobs]: { jobs: [{ name: "deploy-web", status: "completed", conclusion: "success" }] },
          [`${root}/compare/${revision}...${descendant}?per_page=1`]: { status: "ahead" },
        },
        calls,
      ),
    ),
  );
});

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

it.effect("keeps the original commits when they are already in the merge ancestry", () =>
  Effect.gen(function* () {
    const service = yield* ProductionDeployments;
    expect(yield* service.pullRevision("owner/repo", "42")).toEqual({
      revision,
      replaced: [older, descendant],
    });
    expect(yield* service.pullRevision("owner/repo", "43")).toEqual({
      revision,
      replaced: [],
    });
  }).pipe(
    Effect.provide(
      withGitHub({
        [`${repo}/pulls/42`]: { merged: true, merge_commit_sha: revision, head: { sha: older } },
        [`${repo}/pulls/42/commits?per_page=100`]: [{ sha: descendant }, { sha: older }],
        [`${repo}/compare/${older}...${revision}?per_page=1`]: { status: "diverged" },
        [`${repo}/pulls/43`]: {
          merged: true,
          merge_commit_sha: revision,
          head: { sha: descendant },
        },
        [`${repo}/pulls/43/commits?per_page=100`]: [{ sha: descendant }],
        [`${repo}/compare/${descendant}...${revision}?per_page=1`]: { status: "ahead" },
      }),
    ),
  ),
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

it.effect("uses observed job outcomes and dependencies from the run's revision", () =>
  Effect.gen(function* () {
    const service = yield* ProductionDeployments;
    const result = yield* service.read(`https://github.com/owner/repo/commit/${revision}`, true);
    expect(result.title).toBe("Update the worker");
    expect(result.workflows).toEqual([
      {
        name: "Release",
        url: "https://github.com/owner/repo/actions/runs/99",
        stages: [
          {
            id: "101",
            name: "Build bundle",
            state: "passed",
            needs: [],
            url: "https://github.com/owner/repo/actions/runs/99/job/101",
          },
          {
            id: "102",
            name: "Publish",
            state: "running",
            needs: ["101"],
            url: "https://github.com/owner/repo/actions/runs/99/job/102",
          },
        ],
      },
    ]);
    expect(result.targets).toEqual([]);
  }).pipe(
    Effect.provide(
      withGitHub({
        [`${repo}/commits/${revision}`]: {
          sha: revision,
          commit: { message: "Update the worker\n\nDetails" },
        },
        [`${repo}/actions/runs?head_sha=${revision}&per_page=6`]: {
          workflow_runs: [
            {
              id: 99,
              head_sha: revision,
              event: "push",
              name: "Release",
              path: ".github/workflows/release.yml",
            },
            {
              id: 100,
              head_sha: older,
              event: "push",
              name: "Unrelated release",
              path: ".github/workflows/release.yml",
            },
          ],
        },
        [`${repo}/actions/runs/99/jobs?per_page=30`]: {
          jobs: [
            { id: 101, name: "Build bundle", status: "completed", conclusion: "success" },
            { id: 102, name: "Publish", status: "in_progress", conclusion: null },
          ],
        },
        [`${repo}/contents/.github/workflows/release.yml?ref=${revision}`]:
          "jobs:\n  bundle:\n    name: Build bundle\n  publish:\n    name: Publish\n    needs: bundle\n",
      }),
    ),
  ),
);

it.effect("uses the applicable production jobs and keeps Kit unverified without a receipt", () =>
  Effect.gen(function* () {
    const root = `repos/${TITLECAT_REPOSITORY}`;
    const result = yield* Effect.flatMap(ProductionDeployments, (service) =>
      service.read(`https://github.com/${TITLECAT_REPOSITORY}/commit/${revision}`),
    ).pipe(
      Effect.provide(
        withGitHub({
          [`${root}/actions/workflows/deploy.yml/runs?branch=main&per_page=5`]: {
            workflow_runs: [{ id: 99, head_sha: revision, event: "push" }],
          },
          [`${root}/actions/runs/99/jobs?per_page=30`]: {
            jobs: [
              {
                name: "deploy-web",
                status: "completed",
                conclusion: "success",
                completed_at: "2026-12-19T02:05:00Z",
              },
              { name: "deploy-job", status: "completed", conclusion: "skipped" },
              { name: "deploy-nta-job", status: "completed", conclusion: "skipped" },
              { name: "deploy-scraper", status: "completed", conclusion: "skipped" },
              { name: "deploy-kit", status: "completed", conclusion: "success" },
            ],
          },
        }),
      ),
    );
    expect(result.targets).toContainEqual({
      name: "Web",
      url: `https://github.com/${TITLECAT_REPOSITORY}/actions/runs/99`,
      revision,
      state: "verified",
      observedAt: "2026-12-19T02:05:00Z",
    });
    expect(result.targets.find(({ name }) => name === "Kit")?.state).toBe("unknown");
    expect(result.targets.map(({ name }) => name)).toEqual(["Web", "Kit"]);
    expect(result.workflows).toBeUndefined();
  }),
);
