import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthSessionId,
  EnvironmentAuthenticatedAuth,
  EnvironmentAuthenticatedPrincipal,
  EnvironmentHttpApi,
  PantherMailSuggestion,
  ProviderInstanceId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientResponse,
  HttpRouter,
  HttpServer,
} from "effect/http";
import { HttpApi, HttpApiBuilder } from "effect/http-api";
import { expect, vi } from "vite-plus/test";

import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGenerators from "../textGeneration/TextGenerators.ts";
import * as MailHttp from "./mailHttp.ts";
import { managedMail } from "./managedMail.ts";

const instanceId = ProviderInstanceId.make("composer");
const selection = { instanceId, model: "test-writer" };
const input = { ...selection, instruction: "Confirm Friday", draft: "We can help." };

it.effect("only an authorized request can send draft text to the selected generator", () =>
  Effect.scoped(
    Effect.gen(function* () {
      let allowed = false;
      const calls: string[] = [];
      let reply = Response.json({
        choices: [{ message: { content: '{"body":"Friday works."}' } }],
      });
      const http = HttpClient.make((request) =>
        Effect.sync(() => {
          expect(request.url).toBe("https://writer.test/v1/chat/completions");
          if (request.body._tag === "Uint8Array")
            calls.push(new TextDecoder().decode(request.body.body));
          return HttpClientResponse.fromWeb(request, reply);
        }),
      );
      const routes = HttpApiBuilder.layer(
        HttpApi.make("environment").add(EnvironmentHttpApi.groups.pantherMail),
      ).pipe(
        Layer.provide(MailHttp.layer),
        Layer.provide(TextGenerators.layer),
        Layer.provide(
          ServerSettings.layerTest({
            textGenerationModelSelection: selection,
            textGenerators: {
              [instanceId]: {
                kind: "openaiCompatible",
                baseUrl: "https://writer.test/v1",
                apiKey: "",
              },
            },
          }),
        ),
        Layer.provide(ProviderInstallationGate.layer),
        Layer.provide(ProviderInstanceRegistry.layerEmpty),
        Layer.provide(Layer.succeed(HttpClient.HttpClient, http)),
        Layer.provide(
          Layer.succeed(EnvironmentAuthenticatedAuth, (effect) =>
            Effect.suspend(() =>
              effect.pipe(
                Effect.provideService(EnvironmentAuthenticatedPrincipal, {
                  sessionId: AuthSessionId.make("test-session"),
                  subject: "test",
                  method: "bearer-access-token",
                  scopes: new Set(allowed ? [AuthOrchestrationOperateScope] : []),
                }),
              ),
            ),
          ),
        ),
        Layer.provide(HttpServer.layerServices),
        Layer.provide(NodeServices.layer),
        Layer.provide(NodeCrypto.layer),
      );
      const { handler, dispose } = HttpRouter.toWebHandler(routes, { disableLogger: true });
      yield* Effect.addFinalizer(() => Effect.promise(dispose));
      const post = (body: unknown) =>
        Effect.promise(() =>
          handler(
            new Request("http://localhost/api/panther/mail/write", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(body),
            }),
          ),
        );
      expect((yield* post(input)).status).toBe(403);
      allowed = true;
      const stale = yield* post({ ...input, model: "other" });
      expect(yield* Effect.promise(() => stale.json())).toEqual({ status: "unavailable" });
      expect((yield* post({ ...input, draft: "a".repeat(32_001) })).ok).toBe(false);
      expect(calls).toHaveLength(0);
      const ok = yield* post({ ...input, to: "stranger@example.org", attachment: "secret.pdf" });
      expect(yield* Effect.promise(() => ok.json())).toEqual({
        status: "ready",
        body: "Friday works.",
      });
      expect(calls).toHaveLength(1);
      expect(calls[0]).toContain(input.instruction);
      expect(calls[0]).toContain(input.draft);
      expect(calls[0]).not.toMatch(/stranger|secret.pdf/);
      reply = Response.json({ error: { message: "private diagnostic" } }, { status: 500 });
      const failure = yield* post(input);
      expect(yield* Effect.promise(() => failure.json())).toEqual({ status: "failed" });
      expect(calls).toHaveLength(2);
    }),
  ),
);

it.effect("managed ChatGPT accepts only the current profile's completed tool-free response", () =>
  Effect.gen(function* () {
    const http = yield* HttpClient.HttpClient;
    const upstream = vi.fn<typeof fetch>();
    const message = {
      type: "message",
      status: "completed",
      role: "assistant",
      content: [{ type: "output_text", text: '{"body":"Friday works."}' }],
    };
    const streamed = (output: unknown[]) =>
      new Response(
        'event: response.output_text.delta\ndata: {"delta":"Partial"}\n\n' +
          "event: response.completed\ndata: " +
          JSON.stringify({
            type: "response.completed",
            response: { status: "completed", output },
          }) +
          "\n\n",
      );
    const send = (profileId: string) =>
      managedMail(
        {
          operation: "generateMail",
          cwd: "/unused",
          prompt: "Confirm Friday",
          modelSelection: selection,
          outputSchema: PantherMailSuggestion,
        },
        Effect.succeed({ accessToken: "fake-token", clientId: "current" }),
        Effect.succeed({ auth: { status: "authenticated", subscriptionSharing: true, profileId } }),
        http,
      ).pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));
    yield* Effect.flip(send("previous"));
    expect(upstream).not.toHaveBeenCalled();
    upstream.mockResolvedValueOnce(streamed([{ type: "reasoning" }, message]));
    expect(yield* send("current")).toEqual({ body: "Friday works." });
    const [url, init] = upstream.mock.calls[0]!;
    expect(String(url)).toBe("https://api.openai.com/v1/responses");
    expect(init?.redirect).toBe("error");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer fake-token");
    expect(JSON.parse(String(init?.body))).toMatchObject({
      model: selection.model,
      input: [{ role: "user", content: "Confirm Friday" }],
      stream: true,
      store: false,
      tools: [],
      tool_choice: "none",
      text: { format: { type: "json_schema", strict: true } },
    });
    upstream.mockResolvedValueOnce(streamed([{ type: "function_call" }, message]));
    yield* Effect.flip(send("current"));
    upstream.mockResolvedValueOnce(
      new Response('data: {"type":"response.output_text.delta","delta":"Hi"}\n\n'),
    );
    yield* Effect.flip(send("current"));
  }).pipe(Effect.provide(FetchHttpClient.layer)),
);
