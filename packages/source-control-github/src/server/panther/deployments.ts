import { parsePantherDeploymentReference, type PantherDeploymentResult } from "@t3tools/contracts";
import {
  PANTHER_MAC_RELEASE_URL,
  PANTHER_REPOSITORY,
  TITLECAT_REPOSITORY,
} from "@t3tools/shared/forkBrand";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { HttpClient } from "effect/http";
import { parse as parseYaml } from "yaml";

import * as GitHubHttpClient from "../GitHubHttpClient.ts";
import { PinnedGitHubCredential } from "../GitHubRequestPolicy.ts";
import * as GitHubRest from "../GitHubRest.ts";

type Target = PantherDeploymentResult["targets"][number];
type Workflow = NonNullable<PantherDeploymentResult["workflows"]>[number];
type Stage = Workflow["stages"][number];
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
const Commit = Schema.Struct({
  sha: Revision,
  commit: Schema.optionalKey(Schema.Struct({ message: Schema.String })),
});
const Deployments = Schema.Array(
  Schema.Struct({
    id: Schema.Number,
    sha: Revision,
    environment: Schema.String,
    production_environment: Schema.optional(Schema.Boolean),
    transient_environment: Schema.optional(Schema.Boolean),
  }),
);
const Statuses = Schema.Array(
  Schema.Struct({
    state: Schema.String,
    created_at: Schema.optionalKey(Schema.String),
  }),
);
const Runs = Schema.Struct({
  workflow_runs: Schema.Array(
    Schema.Struct({
      id: Schema.Number,
      head_sha: Revision,
      event: Schema.String,
      path: Schema.optionalKey(Schema.String),
      name: Schema.optionalKey(Schema.String),
    }),
  ),
});
const Jobs = Schema.Struct({
  jobs: Schema.Array(
    Schema.Struct({
      id: Schema.optionalKey(Schema.Number),
      name: Schema.String,
      status: Schema.String,
      conclusion: Schema.NullOr(Schema.String),
      completed_at: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
  ),
});

const WorkflowDefinition = Schema.Struct({
  jobs: Schema.Record(
    Schema.String,
    Schema.Struct({
      name: Schema.optionalKey(Schema.String),
      needs: Schema.optionalKey(Schema.Union([Schema.String, Schema.Array(Schema.String)])),
    }),
  ),
});
const decodeWorkflow = Schema.decodeUnknownOption(WorkflowDefinition);

function workflowDefinition(body: string) {
  try {
    const definition = decodeWorkflow(parseYaml(body, { maxAliasCount: 0 }));
    return definition._tag === "Some" ? definition.value.jobs : {};
  } catch {
    return {};
  }
}

function stageState(status: string, conclusion: string | null): Stage["state"] {
  switch (conclusion) {
    case "success":
      return "passed";
    case "failure":
    case "timed_out":
    case "action_required":
      return "failed";
    case "neutral":
    case "cancelled":
    case "skipped":
      return "skipped";
  }
  if (status === "in_progress") return "running";
  if (["queued", "waiting", "pending", "requested"].includes(status)) return "queued";
  return "unknown";
}

const titlecatJobs = [
  { name: "Web", job: "deploy-web" },
  { name: "Jobs", job: "deploy-job" },
  { name: "NTA jobs", job: "deploy-nta-job" },
  { name: "Scraper", job: "deploy-scraper" },
  { name: "Kit", job: "deploy-kit", requiresReceipt: true },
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
type DeploymentRead = {
  readonly reference: string;
  readonly includeWorkflows: boolean;
  readonly workflowsOnly?: boolean;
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
    readonly read: (
      reference: string,
      includeWorkflows?: boolean,
    ) => Effect.Effect<PantherDeploymentResult>;
    readonly readBatch: (
      entries: ReadonlyArray<DeploymentRead>,
    ) => Effect.Effect<ReadonlyArray<PantherDeploymentResult>>;
  }
>()("@t3tools/source-control-github/server/panther/deployments/ProductionDeployments") {}

const make = Effect.gen(function* () {
  const github = yield* GitHubRest.GitHubRest;
  const http = yield* HttpClient.HttpClient;

  const load = Effect.fn("ProductionDeployments.github")(
    function* (path: string) {
      const raw = path.includes("/contents/");
      return yield* github.rest({
        host: "github.com",
        operation: raw ? "productionWorkflowDefinition" : "productionDeployments",
        path,
        ...(raw ? { accept: "application/vnd.github.raw+json" } : {}),
        allowReserve: false,
        maxResponseBytes: raw ? 256 * 1024 : 2 * 1024 * 1024,
        timeout: raw ? "6 seconds" : "8 seconds",
      });
    },
    Effect.orElseSucceed(() => null),
  );

  const recent = yield* Cache.makeWith((key: string) => load(key.slice(key.indexOf("\n") + 1)), {
    capacity: 256,
    requireServicesAt: "lookup",
    timeToLive: (result, key) => {
      if (
        !Exit.isSuccess(result) ||
        !result.value ||
        result.value.truncated ||
        result.value.body.length > 128 * 1024
      )
        return 0;
      return /\/(?:commits\/[a-f0-9]{40}$|compare\/|contents\/)/i.test(key)
        ? "3 minutes"
        : "10 seconds";
    },
  });
  const requestLookup = Effect.gen(function* () {
    const credential = yield* github
      .credential("github.com")
      .pipe(Effect.orElseSucceed(() => null));
    // App requests can fall back to a different account. Keep those responses local to a batch.
    if (!credential || credential.source === "app") return load;
    return (path: string) =>
      Cache.get(recent, `${credential.fingerprint}\n${path}`).pipe(
        Effect.provideService(PinnedGitHubCredential, {
          host: "github.com",
          token: credential.token,
          credentialFingerprint: credential.fingerprint,
          ...(credential.source === undefined ? {} : { source: credential.source }),
          ...(credential.account === undefined ? {} : { account: credential.account }),
        }),
      );
  });

  const decoder = (lookup: typeof load) =>
    Effect.fn("ProductionDeployments.decode")(
      function* <A>(path: string, schema: Schema.Codec<A, unknown>) {
        const response = yield* lookup(path);
        if (!response || response.truncated) return null;
        return yield* Schema.decodeEffect(Schema.fromJsonString(schema))(response.body);
      },
      Effect.orElseSucceed(() => null),
    );
  const decode = decoder(load);

  const resolveCommit = Effect.fn("ProductionDeployments.resolveCommit")(function* (
    reference: string,
  ) {
    const link = parsePantherDeploymentReference(reference);
    if (!link?.revision) return null;
    const commit = yield* decode(`repos/${link.repository}/commits/${link.revision}`, Commit);
    return commit?.sha.toLowerCase().startsWith(link.revision) ? commit.sha.toLowerCase() : null;
  });

  const pullRevision = Effect.fn("ProductionDeployments.pullRevision")(function* (
    repository: string,
    pull: string,
  ) {
    const root = `repos/${repository}/pulls/${pull}`;
    const pullRequest = yield* decode(root, Pull);
    if (!pullRequest) return null;
    if (!pullRequest.merged || !pullRequest.merge_commit_sha) {
      return { revision: pullRequest.head.sha, replaced: [] };
    }
    const revision = pullRequest.merge_commit_sha.toLowerCase();
    const [commits, relation] = yield* Effect.all(
      [
        decode(`${root}/commits?per_page=100`, Schema.Array(Commit)),
        decode(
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

  const read = Effect.fn("ProductionDeployments.read")(function* (
    reference: string,
    includeWorkflows = false,
    lookup: typeof load = load,
    workflowsOnly = false,
  ) {
    const json = decoder(lookup);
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
            const status = history?.[0]?.state;
            const observedAt = history?.[0]?.created_at;
            const evidence = { name, url, revision: latest.sha, ...(observedAt && { observedAt }) };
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

    type Run = (typeof Runs.Type.workflow_runs)[number];
    type Job = (typeof Jobs.Type.jobs)[number];
    type Attempt = { readonly run: Run; readonly jobs: ReadonlyArray<Job> };
    const listJobs = Effect.fn("ProductionDeployments.listJobs")(function* (run: Run) {
      const result = yield* json(`${root}/actions/runs/${run.id}/jobs?per_page=30`, Jobs);
      return { run, jobs: result?.jobs ?? [] } satisfies Attempt;
    });
    const runUrl = (run: Run) => `${site}/actions/runs/${run.id}`;

    const titlecatRollouts = Effect.fn("ProductionDeployments.titlecatRollouts")(function* (
      workflow: string,
      jobs: ReadonlyArray<{
        readonly name: string;
        readonly job: string;
        readonly requiresReceipt?: boolean;
      }>,
    ) {
      const runs = yield* json(
        `${root}/actions/workflows/${workflow}/runs?branch=main&per_page=5`,
        Runs,
      );
      const production = (runs?.workflow_runs ?? []).filter(
        ({ event }) => event === "push" || event === "workflow_dispatch",
      );
      const attempts = yield* Effect.forEach(
        production.map((run) => ({ ...run, path: run.path ?? `.github/workflows/${workflow}` })),
        listJobs,
        { concurrency: 3 },
      );
      const exact = attempts.find(
        ({ run }) => run.head_sha.toLowerCase() === revision.toLowerCase(),
      );
      const exactUrl = exact ? runUrl(exact.run) : null;
      const comparisons = new Map<string, string>();
      const targets = yield* Effect.forEach(jobs, ({ name, job, requiresReceipt }) =>
        Effect.gen(function* () {
          const exactJob = exact?.jobs.find((stage) => stage.name === job);
          if (exactJob?.conclusion === "skipped") return null;
          let latest: { url: string; revision: string } | null = null;
          for (const attempt of attempts) {
            const target = attempt.jobs.find(
              ({ name, conclusion }) => name === job && conclusion !== "skipped",
            );
            if (!target) continue;
            const published = attempt.run.head_sha;
            const relation = comparisons.get(published) ?? (yield* compare(published));
            comparisons.set(published, relation);
            const url = runUrl(attempt.run);
            if (latest) {
              if (!requiresReceipt && includes(relation) && target.conclusion === "success") {
                return { name, ...latest, state: "rolled_back" } satisfies Target;
              }
              continue;
            }
            if (!includes(relation)) {
              if (
                target.conclusion !== "success" ||
                (relation !== "behind" && relation !== "diverged")
              )
                return exactJob ? unknown(name, exactUrl) : null;
              latest = { url, revision: published };
              continue;
            }
            // Kit's job can succeed during a deployment hold without updating the host.
            const state =
              target.conclusion === "success"
                ? requiresReceipt
                  ? "unknown"
                  : "verified"
                : stageState(target.status, target.conclusion) === "failed"
                  ? "failed"
                  : target.status === "in_progress"
                    ? "deploying"
                    : stageState(target.status, target.conclusion) === "queued"
                      ? "queued"
                      : "unknown";
            const observedAt = target.completed_at;
            return {
              name,
              url,
              revision: published,
              state,
              ...(observedAt && { observedAt }),
            } satisfies Target;
          }
          return exactJob ? unknown(name, exactUrl) : null;
        }),
      );
      return {
        targets: targets.filter((target) => target !== null),
        attempts,
        jobs,
      };
    });

    const isTitlecat = repository.toLowerCase() === TITLECAT_REPOSITORY.toLowerCase();
    const [checks, targets, mac, titlecat, plugin, commit, exactRuns] = yield* Effect.all(
      [
        workflowsOnly
          ? Effect.succeed(null)
          : json(`${root}/commits/${revision}/check-runs?per_page=100`, Checks),
        workflowsOnly ? Effect.succeed([]) : githubTargets,
        !workflowsOnly && repository.toLowerCase() === PANTHER_REPOSITORY.toLowerCase()
          ? macTarget
          : Effect.succeed(null),
        isTitlecat ? titlecatRollouts("deploy.yml", titlecatJobs) : Effect.succeed(null),
        isTitlecat
          ? titlecatRollouts("deploy-titlecat-plugin.yml", [
              { name: "TitleCat Admin", job: "deploy" },
            ])
          : Effect.succeed(null),
        workflowsOnly || resolved
          ? Effect.succeed(resolved)
          : json(`${root}/commits/${revision}`, Commit),
        includeWorkflows
          ? json(`${root}/actions/runs?head_sha=${revision}&per_page=6`, Runs)
          : Effect.succeed(null),
      ],
      { concurrency: "unbounded" },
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
    const rollouts = [titlecat, plugin].filter((rollout) => rollout !== null);
    const productionTargets = [
      ...(mac ? [mac] : []),
      ...targets,
      ...rollouts.flatMap((rollout) => rollout.targets),
    ];
    const readWorkflows = Effect.fn("ProductionDeployments.readWorkflows")(function* () {
      const attempts = new Map<number, Attempt>();
      const deploymentJobs = new Map<number, ReadonlyMap<string, string>>();
      for (const rollout of rollouts) {
        for (const attempt of rollout.attempts) {
          const applicable = rollout.targets.filter(
            (target) => target.url === runUrl(attempt.run) && target.state !== "unknown",
          );
          if (applicable.length === 0) continue;
          attempts.set(attempt.run.id, attempt);
          deploymentJobs.set(
            attempt.run.id,
            new Map(
              rollout.jobs
                .filter(({ name }) => applicable.some((target) => target.name === name))
                .map(({ job, name }) => [job, name]),
            ),
          );
        }
      }
      const remaining = (exactRuns?.workflow_runs ?? []).filter(
        (run) => run.head_sha.toLowerCase() === revision.toLowerCase() && !attempts.has(run.id),
      );
      for (const attempt of yield* Effect.forEach(remaining.slice(0, 6), listJobs, {
        concurrency: 3,
      })) {
        attempts.set(attempt.run.id, attempt);
      }
      const workflows = yield* Effect.forEach(
        [...attempts.values()].slice(0, 8),
        Effect.fnUntraced(function* ({ run, jobs }) {
          if (jobs.length === 0) return null;
          const path = run.path?.split("@")[0];
          const file =
            path && /^\.github\/workflows\/[\w.-]+\.ya?ml$/.test(path)
              ? yield* lookup(`${root}/contents/${path}?ref=${run.head_sha}`)
              : null;
          const definitions =
            file && !file.truncated && !file.invalidUtf8 ? workflowDefinition(file.body) : {};
          const indexed = jobs.map((job, index) => {
            const possible = Object.entries(definitions).filter(([id, definition]) => {
              const label = definition.name ?? id;
              return job.name === label || job.name.startsWith(label + " (");
            });
            return {
              job,
              id: String(job.id ?? index),
              definition: possible.length === 1 ? possible[0] : undefined,
            };
          });
          const bound = deploymentJobs.get(run.id);
          const stages = indexed.map(({ job, id, definition }): Stage => {
            const names = definition?.[1].needs;
            const dependencies = typeof names === "string" ? [names] : (names ?? []);
            const target = bound?.get(job.name);
            return {
              id,
              name: target ?? job.name,
              state: stageState(job.status, job.conclusion),
              needs: indexed
                .filter((item) => item.definition && dependencies.includes(item.definition[0]))
                .map((item) => item.id),
              url: job.id === undefined ? null : `${runUrl(run)}/job/${job.id}`,
              ...(target === undefined ? {} : { target }),
            };
          });
          return {
            name:
              run.name ||
              path
                ?.split("/")
                .at(-1)
                ?.replace(/\.ya?ml$/, "") ||
              "GitHub Actions",
            url: runUrl(run),
            stages,
          } satisfies Workflow;
        }),
        { concurrency: 3 },
      );
      return workflows.filter((workflow) => workflow !== null);
    });
    const title = commit?.commit?.message.split("\n", 1)[0]?.trim().slice(0, 200);
    return {
      revision,
      commitUrl: `${site}/commit/${revision}`,
      ...(title ? { title } : {}),
      checks: checkState,
      targets: productionTargets,
      ...(includeWorkflows ? { workflows: yield* readWorkflows() } : {}),
    } satisfies PantherDeploymentResult;
  });
  const readBatch = Effect.fn("ProductionDeployments.readBatch")(function* (
    entries: Parameters<ProductionDeployments["Service"]["readBatch"]>[0],
  ) {
    // Repository feeds and job statuses are shared across revisions in one refresh.
    const lookup = yield* requestLookup;
    const cache = yield* Cache.makeWith(lookup, { capacity: 256 });
    return yield* Effect.forEach(
      entries,
      ({ reference, includeWorkflows, workflowsOnly }) =>
        read(reference, includeWorkflows, (path) => Cache.get(cache, path), workflowsOnly),
      { concurrency: 3 },
    );
  });
  return ProductionDeployments.of({ read, readBatch, resolveCommit, pullRevision });
});

export const layer = Layer.effect(ProductionDeployments, make);
export const layerWithDependencies = layer.pipe(
  Layer.provide(GitHubRest.layerWithDependencies.pipe(Layer.provide(GitHubHttpClient.layer))),
);
