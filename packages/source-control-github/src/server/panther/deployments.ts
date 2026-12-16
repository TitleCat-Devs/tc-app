import { parsePantherDeploymentReference, type PantherDeploymentResult } from "@t3tools/contracts";
import {
  PANTHER_MAC_RELEASE_URL,
  PANTHER_REPOSITORY,
  TITLECAT_REPOSITORY,
} from "@t3tools/shared/forkBrand";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { HttpClient } from "effect/http";

import * as GitHubHttpClient from "../GitHubHttpClient.ts";
import * as GitHubRest from "../GitHubRest.ts";

type Target = PantherDeploymentResult["targets"][number];
const Revision = Schema.String.check(Schema.isPattern(/^[a-f0-9]{40}$/i));
const Pull = Schema.Struct({
  merged: Schema.Boolean,
  merge_commit_sha: Schema.NullOr(Revision),
  head: Schema.Struct({ sha: Revision }),
});
const Checks = Schema.Struct({
  total_count: Schema.Number,
  check_runs: Schema.Array(
    Schema.Struct({ status: Schema.String, conclusion: Schema.NullOr(Schema.String) }),
  ),
});
const Comparison = Schema.Struct({ status: Schema.String });
const Commit = Schema.Struct({ sha: Revision });
const Deployments = Schema.Array(
  Schema.Struct({
    id: Schema.Number,
    sha: Revision,
    environment: Schema.String,
    production_environment: Schema.optional(Schema.Boolean),
    transient_environment: Schema.optional(Schema.Boolean),
  }),
);
const Statuses = Schema.Array(Schema.Struct({ state: Schema.String }));
const Runs = Schema.Struct({
  workflow_runs: Schema.Array(
    Schema.Struct({
      id: Schema.Number,
      head_sha: Revision,
      event: Schema.String,
    }),
  ),
});
const Jobs = Schema.Struct({
  jobs: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      status: Schema.String,
      conclusion: Schema.NullOr(Schema.String),
    }),
  ),
});

const titlecatJobs = [
  { name: "Web", job: "deploy-web" },
  { name: "Jobs", job: "deploy-job" },
  { name: "NTA jobs", job: "deploy-nta-job" },
  { name: "Scraper", job: "deploy-scraper" },
  { name: "Kit", job: "deploy-kit" },
] as const;

function unknown(name: string, url: string | null = null): Target {
  return { name, state: "unknown", revision: null, url };
}

const noRevision: PantherDeploymentResult = {
  revision: null,
  commitUrl: null,
  checks: "unknown",
  targets: [],
};

export class ProductionDeployments extends Context.Service<
  ProductionDeployments,
  {
    readonly resolveCommit: (reference: string) => Effect.Effect<string | null>;
    readonly pullRevision: (
      repository: string,
      pull: string,
    ) => Effect.Effect<{
      readonly revision: string;
      readonly replaced: ReadonlyArray<string>;
    } | null>;
    readonly read: (reference: string) => Effect.Effect<PantherDeploymentResult>;
  }
>()("@t3tools/source-control-github/server/panther/deployments/ProductionDeployments") {}

const make = Effect.gen(function* () {
  const github = yield* GitHubRest.GitHubRest;
  const http = yield* HttpClient.HttpClient;

  const json = Effect.fn("ProductionDeployments.github")(
    function* <A>(path: string, schema: Schema.Codec<A, unknown>) {
      const response = yield* github.rest({
        host: "github.com",
        operation: "productionDeployments",
        path,
        allowReserve: false,
        maxResponseBytes: 2 * 1024 * 1024,
        timeout: "8 seconds",
      });
      if (response.truncated) return null;
      return yield* Schema.decodeEffect(Schema.fromJsonString(schema))(response.body);
    },
    Effect.orElseSucceed(() => null),
  );

  const resolveCommit = Effect.fn("ProductionDeployments.resolveCommit")(function* (
    reference: string,
  ) {
    const link = parsePantherDeploymentReference(reference);
    if (!link?.revision) return null;
    const commit = yield* json(`repos/${link.repository}/commits/${link.revision}`, Commit);
    return commit?.sha.toLowerCase().startsWith(link.revision) ? commit.sha.toLowerCase() : null;
  });

  const pullRevision = Effect.fn("ProductionDeployments.pullRevision")(function* (
    repository: string,
    pull: string,
  ) {
    const root = `repos/${repository}/pulls/${pull}`;
    const pullRequest = yield* json(root, Pull);
    if (!pullRequest) return null;
    if (!pullRequest.merged || !pullRequest.merge_commit_sha) {
      return { revision: pullRequest.head.sha, replaced: [] };
    }
    const revision = pullRequest.merge_commit_sha.toLowerCase();
    const [commits, relation] = yield* Effect.all(
      [
        json(`${root}/commits?per_page=100`, Schema.Array(Commit)),
        json(
          `repos/${repository}/compare/${pullRequest.head.sha}...${revision}?per_page=1`,
          Comparison,
        ),
      ],
      { concurrency: 2 },
    );
    const replaced =
      relation?.status === "diverged" || relation?.status === "behind"
        ? [...new Set([pullRequest.head.sha, ...(commits?.map(({ sha }) => sha) ?? [])])].filter(
            (sha) => sha !== revision,
          )
        : [];
    return { revision, replaced };
  });

  const read = Effect.fn("ProductionDeployments.read")(function* (reference: string) {
    const link = parsePantherDeploymentReference(reference);
    if (!link) return noRevision;
    const repository = link.repository;
    const root = `repos/${repository}`;
    const site = `https://github.com/${repository}`;
    const pr = link.pull ? yield* json(`${root}/pulls/${link.pull}`, Pull) : null;
    const short = link.revision !== null && link.revision.length < 40 ? link.revision : null;
    const resolved = short ? yield* json(`${root}/commits/${short}`, Commit) : null;
    const revision = short
      ? resolved?.sha.toLowerCase().startsWith(short)
        ? resolved.sha
        : null
      : (link.revision ?? (pr?.merged ? pr.merge_commit_sha : pr?.head.sha));
    if (!revision) return noRevision;

    const compare = Effect.fn("ProductionDeployments.compare")(function* (published: string) {
      if (published.toLowerCase() === revision.toLowerCase()) return "identical";
      const result = yield* json(
        `${root}/compare/${revision}...${published}?per_page=1`,
        Comparison,
      );
      return result?.status ?? "unknown";
    });
    const includes = (status: string) => status === "ahead" || status === "identical";

    const githubTargets = Effect.gen(function* () {
      const result = yield* json(`${root}/deployments?per_page=40`, Deployments);
      const groups = new Map<string, NonNullable<typeof result>[number][]>();
      for (const deployment of result ?? []) {
        if (
          deployment.transient_environment ||
          (!deployment.production_environment &&
            !/^production(?:$|[ /_-])/i.test(deployment.environment))
        )
          continue;
        const group = groups.get(deployment.environment) ?? [];
        group.push(deployment);
        groups.set(deployment.environment, group);
      }
      return yield* Effect.forEach(
        [...groups].slice(0, 8),
        ([name, group]) =>
          Effect.gen(function* () {
            const [latest, ...previous] = group.sort((a, b) => b.id - a.id);
            if (!latest) return unknown(name);
            const url = `${site}/deployments`;
            const [history, relation] = yield* Effect.all(
              [
                json(`${root}/deployments/${latest.id}/statuses?per_page=10`, Statuses),
                compare(latest.sha),
              ],
              { concurrency: 2 },
            );
            const evidence = { name, url, revision: latest.sha };
            const status = history?.[0]?.state;
            if (includes(relation)) {
              if (status === "success") return { ...evidence, state: "live" } as const;
              if (status === "in_progress") return { ...evidence, state: "deploying" } as const;
              if (status === "queued" || status === "pending")
                return { ...evidence, state: "queued" } as const;
              if (status === "error" || status === "failure")
                return { ...evidence, state: "failed" } as const;
            } else if (status === "success" && (relation === "behind" || relation === "diverged")) {
              for (const deployment of previous) {
                if (!includes(yield* compare(deployment.sha))) continue;
                const old = yield* json(
                  `${root}/deployments/${deployment.id}/statuses?per_page=10`,
                  Statuses,
                );
                if (old?.some(({ state }) => state === "success")) {
                  return { ...evidence, state: "rolled_back" } as const;
                }
              }
            }
            return { ...evidence, state: "unknown" } as const;
          }),
        { concurrency: 3 },
      );
    });

    const macTarget = Effect.gen(function* () {
      const url = `${PANTHER_MAC_RELEASE_URL}/latest-mac.yml`;
      const response = yield* http.get(url);
      const body = response.status === 200 ? yield* response.text : "";
      const published = /^revision: ([a-f0-9]{40})$/m.exec(body)?.[1];
      if (!published) return unknown("Panther stable for Mac", url);
      return {
        name: "Panther stable for Mac",
        revision: published,
        url,
        state: includes(yield* compare(published)) ? "live" : "unknown",
      } as const;
    }).pipe(
      Effect.scoped,
      Effect.timeout("6 seconds"),
      Effect.orElseSucceed(() => unknown("Panther stable for Mac")),
    );

    const titlecatRollouts = Effect.fn("ProductionDeployments.titlecatRollouts")(function* (
      workflow: string,
      jobs: ReadonlyArray<{ readonly name: string; readonly job: string }>,
    ) {
      const runs = yield* json(
        `${root}/actions/workflows/${workflow}/runs?branch=main&per_page=5`,
        Runs,
      );
      const production = (runs?.workflow_runs ?? []).filter(
        ({ event }) => event === "push" || event === "workflow_dispatch",
      );
      const attempts = yield* Effect.forEach(
        production,
        (run) =>
          json(`${root}/actions/runs/${run.id}/jobs?per_page=30`, Jobs).pipe(
            Effect.map((result) => ({ run, jobs: result?.jobs ?? [] })),
          ),
        { concurrency: 3 },
      );
      const comparisons = new Map<string, string>();
      return yield* Effect.forEach(jobs, ({ name, job }) =>
        Effect.gen(function* () {
          let latest: { url: string; revision: string } | null = null;
          for (const attempt of attempts) {
            const target = attempt.jobs.find(
              ({ name, conclusion }) => name === job && conclusion !== "skipped",
            );
            if (!target) continue;
            const published = attempt.run.head_sha;
            const relation = comparisons.get(published) ?? (yield* compare(published));
            comparisons.set(published, relation);
            const url = `${site}/actions/runs/${attempt.run.id}`;
            if (latest) {
              if (includes(relation) && target.conclusion === "success") {
                return { name, ...latest, state: "rolled_back" } satisfies Target;
              }
              continue;
            }
            if (!includes(relation)) {
              if (
                target.conclusion !== "success" ||
                (relation !== "behind" && relation !== "diverged")
              )
                return { ...unknown(name, url), revision: published };
              latest = { url, revision: published };
              continue;
            }
            const state =
              target.conclusion === "success"
                ? "verified"
                : target.conclusion === "failure" || target.conclusion === "timed_out"
                  ? "failed"
                  : target.status === "in_progress"
                    ? "deploying"
                    : target.status === "queued"
                      ? "queued"
                      : "unknown";
            return { name, url, revision: published, state } satisfies Target;
          }
          return latest
            ? { ...unknown(name, latest.url), revision: latest.revision }
            : unknown(name);
        }),
      );
    });

    const isTitlecat = repository.toLowerCase() === TITLECAT_REPOSITORY.toLowerCase();
    const [checks, targets, mac, titlecat, plugin] = yield* Effect.all(
      [
        json(`${root}/commits/${revision}/check-runs?per_page=100`, Checks),
        githubTargets,
        repository.toLowerCase() === PANTHER_REPOSITORY.toLowerCase()
          ? macTarget
          : Effect.succeed(null),
        isTitlecat ? titlecatRollouts("deploy.yml", titlecatJobs) : Effect.succeed([]),
        isTitlecat
          ? titlecatRollouts("deploy-titlecat-plugin.yml", [
              { name: "TitleCat Admin", job: "deploy" },
            ])
          : Effect.succeed([]),
      ],
      { concurrency: 3 },
    );
    const checked = checks?.check_runs ?? [];
    const checkState = checked.some(
      ({ conclusion }) => conclusion === "failure" || conclusion === "timed_out",
    )
      ? "failed"
      : checked.some(({ status }) => status !== "completed")
        ? "checking"
        : checked.length > 0 &&
            checks?.total_count === checked.length &&
            checked.every(
              ({ conclusion }) =>
                conclusion === "success" || conclusion === "neutral" || conclusion === "skipped",
            )
          ? "passed"
          : "unknown";
    return {
      revision,
      commitUrl: `${site}/commit/${revision}`,
      checks: checkState,
      targets: [...(mac ? [mac] : []), ...targets, ...titlecat, ...plugin],
    } satisfies PantherDeploymentResult;
  });
  return ProductionDeployments.of({ read, resolveCommit, pullRevision });
});

export const layer = Layer.effect(ProductionDeployments, make);
export const layerWithDependencies = layer.pipe(
  Layer.provide(GitHubRest.layerWithDependencies.pipe(Layer.provide(GitHubHttpClient.layer))),
);
