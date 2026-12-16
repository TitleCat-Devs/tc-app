import { makeAppleSpeech } from "@t3tools/shared/panther/appleSpeech";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";

export function appleSpeechHelperPath(
  environment: DesktopEnvironment.DesktopEnvironment["Service"],
) {
  return environment.platform !== "darwin"
    ? undefined
    : environment.isPackaged
      ? environment.path.join(environment.resourcesPath, "apple-speech", "t3-apple-speech")
      : environment.path.join(
          environment.rootDir,
          "native",
          "apple-speech",
          "build",
          environment.processArch,
          "t3-apple-speech",
        );
}

export class AppleSpeech extends Context.Service<
  AppleSpeech,
  Effect.Success<ReturnType<typeof makeAppleSpeech>>
>()("@t3tools/desktop/speech/AppleSpeech") {}

export const layer = Layer.effect(
  AppleSpeech,
  Effect.gen(function* () {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    return yield* makeAppleSpeech(appleSpeechHelperPath(environment));
  }),
);
