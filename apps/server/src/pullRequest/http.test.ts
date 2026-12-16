import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthSessionId,
  type AuthEnvironmentScope,
  EnvironmentAuthenticatedAuth,
  EnvironmentAuthenticatedPrincipal,
  EnvironmentHttpApi,
  PullRequestDiffResult,
} from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Etag from "effect/http/Etag";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import { ProductionDeployments } from "@t3tools/source-control-github/server/panther/deployments";

import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import { commitsRecordedByGit } from "../panther/threadProductionRevisions.ts";
import { ProjectService } from "../project/ProjectService.ts";
import * as PullRequestHttp from "./http.ts";
import * as PullRequestService from "./PullRequestService.ts";

class PullRequestTestApi extends HttpApi.make("environment").add(
  EnvironmentHttpApi.groups.pullRequests,
) {}

const decodeDiff = Schema.decodeUnknownSync(Schema.toCodecJson(PullRequestDiffResult));

it.effect("returns 200 JSON without 304 on POST pull request diffs and enforces read scope", () =>
  Effect.scoped(
    Effect.gen(function* () {
      let allowed = true;
      const currentDiff: PullRequestDiffResult = {
        patch: "diff --git a/a.ts b/a.ts\n+export const x = 1;\n",
        truncated: false,
        nextCursor: null,
      };
      const routes = HttpApiBuilder.layer(PullRequestTestApi).pipe(
        Layer.provide(PullRequestHttp.layer),
        Layer.provide(
          Layer.succeed(ProductionDeployments, {
            read: () =>
              Effect.succeed({ revision: null, commitUrl: null, checks: "unknown", targets: [] }),
          }),
        ),
        Layer.provide(
          Layer.mock(PullRequestService.PullRequestService)({
            diff: () => Effect.succeed(currentDiff),
          }),
        ),
        Layer.provide(Layer.mock(ProjectService)({})),
        Layer.provide(Layer.mock(ProjectionStoreV2)({})),
        Layer.provide(
          Layer.succeed(EnvironmentAuthenticatedAuth, (effect) =>
            Effect.suspend(() =>
              effect.pipe(
                Effect.provideService(EnvironmentAuthenticatedPrincipal, {
                  sessionId: AuthSessionId.make("test-session"),
                  subject: "test",
                  method: "bearer-access-token",
                  scopes: new Set<AuthEnvironmentScope>(allowed ? ["orchestration:read"] : []),
                }),
              ),
            ),
          ),
        ),
        Layer.provide(HttpPlatform.layer),
        Layer.provide(Etag.layerWeak),
        Layer.provide(NodeServices.layer),
      );
      const { handler, dispose } = HttpRouter.toWebHandler(routes, { disableLogger: true });
      yield* Effect.addFinalizer(() => Effect.promise(dispose));

      const postDiff = (headers?: Record<string, string>) =>
        Effect.promise(() =>
          handler(
            new Request("http://localhost/api/pull-requests/diff", {
              method: "POST",
              headers: { "content-type": "application/json", ...headers },
              body: JSON.stringify({
                projectId: "project-1",
                repository: "owner/repo",
                number: 42,
              }),
            }),
          ),
        );

      const initial = yield* postDiff();
      expect(initial.status).toBe(200);
      expect(initial.headers.get("content-type")).toBe("application/json");
      expect(decodeDiff(yield* Effect.promise(() => initial.json()))).toEqual(currentDiff);

      // RFC 9110 §13.1.2 forbids 304 Not Modified responses to POST requests.
      for (const ifNoneMatch of ['"stale"', "*"]) {
        const response = yield* postDiff({ "if-none-match": ifNoneMatch });
        expect(response.status).toBe(200);
        expect(decodeDiff(yield* Effect.promise(() => response.json()))).toEqual(currentDiff);
      }

      allowed = false;
      const forbidden = yield* postDiff();
      expect(forbidden.status).toBe(403);
    }),
  ),
);

it("records local commit output and exact direct pushes without matching arbitrary hashes", () => {
  const full = "e492034cc".padEnd(40, "1");
  expect(
    commitsRecordedByGit(
      [
        {
          input: 'sha=$(git commit-tree "$tree" -p "$base"); git push origin "$sha:main"',
          output: `To git@github.com:Owner/Repo.git\n   12c567891..e492034cc  ${full} -> main`,
        },
        { input: "git commit -m change", output: "[main e492034] change" },
        { input: "git commit -m first", output: "[main (root-commit) 12c567891] first" },
        { input: "git log", output: "[main ffffffff] unrelated history" },
        {
          input: "git push",
          output: "To git@gitlab.com:Owner/Repo.git\n   abcdef0..abcdef1  HEAD -> main",
        },
        {
          input: "git push",
          output: "To git@github.com:Owner/Repo.git\n ! [rejected] main -> main",
        },
      ],
      "owner/repo",
    ),
  ).toEqual([
    `https://github.com/owner/repo/commit/${full}`,
    "https://github.com/owner/repo/commit/12c567891",
  ]);
});
