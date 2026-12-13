import { AuthOrchestrationOperateScope, EnvironmentHttpApi } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import { annotateEnvironmentRequest, requireEnvironmentScope } from "../auth/http.ts";
import * as MailWriting from "./MailWriting.ts";

export const layer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "pantherMail",
  Effect.fnUntraced(function* (handlers) {
    const writing = yield* MailWriting.MailWriting;
    return handlers.handle(
      "write",
      Effect.fn("environment.pantherMail.write")(function* (args) {
        yield* annotateEnvironmentRequest(args.endpoint.identifier);
        yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
        return yield* writing.write(args.payload);
      }),
    );
  }),
).pipe(Layer.provide(MailWriting.layer));
