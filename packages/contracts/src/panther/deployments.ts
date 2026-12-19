import * as Schema from "effect/Schema";
import { ThreadId } from "../baseSchemas.ts";

const Reference = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(350));
export const PantherDeploymentRequest = Schema.Union([
  Schema.Struct({
    threadId: ThreadId,
    reference: Schema.optionalKey(Reference),
    fallbackReference: Schema.optionalKey(Reference),
  }),
  Schema.Struct({ reference: Reference }),
]);

const DeploymentState = Schema.Literals([
  "unknown",
  "queued",
  "deploying",
  "live",
  "verified",
  "failed",
  "rolled_back",
]);

const WorkflowStage = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  state: Schema.Literals(["passed", "queued", "running", "skipped", "failed", "unknown"]),
  needs: Schema.Array(Schema.String),
  url: Schema.NullOr(Schema.String),
  target: Schema.optionalKey(Schema.String),
});

export const PantherDeploymentResult = Schema.Struct({
  revision: Schema.NullOr(Schema.String),
  commitUrl: Schema.NullOr(Schema.String),
  title: Schema.optionalKey(Schema.String),
  recordedCommits: Schema.optionalKey(Schema.Array(Schema.String)),
  checks: Schema.Literals(["unknown", "checking", "passed", "failed"]),
  targets: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      state: DeploymentState,
      revision: Schema.NullOr(Schema.String),
      url: Schema.NullOr(Schema.String),
      observedAt: Schema.optionalKey(Schema.String),
    }),
  ),
  workflows: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        name: Schema.String,
        url: Schema.String,
        stages: Schema.Array(WorkflowStage),
      }),
    ),
  ),
});

export const PantherProductionLinkEvent = Schema.Struct({
  type: Schema.Literal("production-links.updated"),
  threadId: ThreadId,
});
export type PantherProductionLinkEvent = typeof PantherProductionLinkEvent.Type;

export const PantherThreadProduction = Schema.Struct({
  commits: Schema.Array(
    Schema.Struct({
      url: Schema.String,
      replacedBy: Schema.NullOr(Schema.String),
      replacementPull: Schema.optionalKey(Schema.String),
      evidence: PantherDeploymentResult,
    }),
  ),
});
export type PantherThreadProduction = typeof PantherThreadProduction.Type;

export type PantherDeploymentResult = typeof PantherDeploymentResult.Type;

export function parsePantherDeploymentReference(reference: string) {
  const url = URL.parse(reference.trim());
  if (!url || url.origin !== "https://github.com" || url.username || url.password) return null;
  const [, repository, kind, value] =
    /^\/([\w-]+\/[\w.-]+)\/(commit|pull)\/([\da-f]+)\/?$/i.exec(url.pathname) ?? [];
  if (!repository || !value || repository.split("/").some((part) => part === "." || part === ".."))
    return null;
  if (kind === "commit" && /^[a-f0-9]{7,40}$/i.test(value)) {
    const revision = value.toLowerCase();
    return {
      repository,
      revision,
      pull: null,
      url: `https://github.com/${repository}/commit/${revision}`,
    };
  }
  return kind === "pull" && /^[1-9]\d{0,9}$/.test(value)
    ? {
        repository,
        revision: null,
        pull: value,
        url: `https://github.com/${repository}/pull/${value}`,
      }
    : null;
}
