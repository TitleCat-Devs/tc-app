import {
  PantherMailSuggestion,
  type ProviderSetupError,
  type ServerProvider,
  TextGenerationError,
} from "@t3tools/contracts";
import type { ProviderTextGeneration } from "@t3tools/provider-core/server/textGeneration";
import { toJsonSchemaObject } from "@t3tools/provider-core/server/textGenerationUtils";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Sse from "effect/encoding/Sse";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import type { CodexChatGptCredentials } from "../provider/CodexChatGptAuth.ts";

const decodeSuggestion = Schema.decodeEffect(Schema.fromJsonString(PantherMailSuggestion));
const completed = Schema.decodeResult(
  Schema.fromJsonString(
    Schema.Struct({
      type: Schema.Literal("response.completed"),
      response: Schema.Struct({
        status: Schema.Literal("completed"),
        output: Schema.Array(
          Schema.Union([
            Schema.Struct({ type: Schema.Literal("reasoning") }),
            Schema.Struct({
              type: Schema.Literal("message"),
              role: Schema.Literal("assistant"),
              status: Schema.Literal("completed"),
              content: Schema.Array(
                Schema.Struct({
                  type: Schema.Literal("output_text"),
                  text: Schema.String,
                }),
              ),
            }),
          ]),
        ),
      }),
    }),
  ),
);

const failure = () =>
  new TextGenerationError({
    operation: "generateMail",
    detail: "ChatGPT could not provide a writing suggestion.",
  });

// The Codex CLI can load local instructions and tools even in ephemeral mode. A managed
// ChatGPT profile grants direct inference, with no CLI session, agent or project involved.
export const managedMail = Effect.fn("PantherMail.managed")(function* (
  request: Parameters<NonNullable<ProviderTextGeneration["generateMail"]>>[0],
  access: Effect.Effect<
    Pick<CodexChatGptCredentials, "clientId" | "accessToken">,
    ProviderSetupError
  >,
  snapshot: Effect.Effect<Pick<ServerProvider, "auth">>,
  http: HttpClient.HttpClient,
) {
  const credentials = yield* access;
  const { auth } = yield* snapshot;
  if (
    !auth.subscriptionSharing ||
    auth.status !== "authenticated" ||
    auth.profileId !== credentials.clientId
  )
    return yield* failure();

  const response = yield* http
    .execute(
      HttpClientRequest.post("https://api.openai.com/v1/responses").pipe(
        HttpClientRequest.bearerToken(credentials.accessToken),
        HttpClientRequest.bodyJsonUnsafe({
          model: request.modelSelection.model,
          input: [{ role: "user", content: request.prompt }],
          stream: true,
          store: false,
          tools: [],
          tool_choice: "none",
          text: {
            format: {
              type: "json_schema",
              name: "email",
              strict: true,
              schema: toJsonSchemaObject(request.outputSchema),
            },
          },
        }),
      ),
    )
    .pipe(
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
      Effect.provideService(HttpClient.TracerPropagationEnabled, false),
    );
  if (response.status !== 200) return yield* failure();

  const result = yield* response.stream.pipe(
    Stream.decodeText,
    Stream.pipeThroughChannel(Sse.decode()),
    Stream.filter((event) => event.event === "response.completed" || event.event === "message"),
    Stream.filterMap((event) => completed(event.data)),
    Stream.runHead,
  );
  if (Option.isNone(result)) return yield* failure();
  const text = result.value.response.output
    .flatMap((item) => (item.type === "message" ? item.content.map((part) => part.text) : []))
    .join("");
  return yield* decodeSuggestion(text);
}, Effect.mapError(failure));
