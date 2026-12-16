import type { PantherVoiceHostStatus, SpeechTranscriptionOptions } from "@t3tools/contracts";
import { makeAppleSpeech } from "@t3tools/shared/panther/appleSpeech";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";

import { failEnvironmentInternal, failEnvironmentInvalidRequest } from "../../auth/http.ts";
import { ServerConfig } from "../../config.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import type { CloudSpeech } from "../../speech/CloudSpeech.ts";
import { decodeSpeechPcm } from "../../speech/SpeechService.ts";

export const makeVoiceHost = Effect.fn("PantherVoiceHost.make")(function* () {
  const config = yield* Effect.serviceOption(ServerConfig);
  const settings = yield* Effect.serviceOption(ServerSettingsService);
  const apple = yield* makeAppleSpeech(Option.getOrUndefined(config)?.appleSpeechHelperPath);
  const systemLanguage = Intl.DateTimeFormat().resolvedOptions().locale;
  const appleLanguage = Effect.map(
    apple.supportedLocales,
    (locales) =>
      locales.find((locale) => locale === systemLanguage) ??
      locales.find((locale) => locale.split("-")[0] === systemLanguage.split("-")[0]) ??
      locales[0] ??
      systemLanguage,
  );
  const batchPermit = yield* Semaphore.make(1);
  const engine = Option.match(settings, {
    onNone: () => Effect.undefined,
    onSome: (settings) =>
      settings.getSettings.pipe(
        Effect.map((settings) => settings.pantherVoiceHostEngine),
        Effect.catch((error) => failEnvironmentInternal("internal_error", error)),
      ),
  });

  const status = Effect.fn("PantherVoiceHost.status")(function* (
    cloud: Pick<CloudSpeech["Service"], "configured">,
  ): Effect.fn.Return<
    Exclude<PantherVoiceHostStatus, { kind: "native" }> | null,
    Effect.Error<typeof engine>
  > {
    const selected = yield* engine;
    switch (selected?.kind) {
      case "apple": {
        const languages = yield* apple.supportedLocales;
        return languages.length > 0
          ? { kind: "apple", languages, defaultLanguage: yield* appleLanguage }
          : { kind: "unavailable", reason: "Apple Speech is unavailable on this host." };
      }
      case "cloud": {
        const configured = yield* cloud.configured.pipe(
          Effect.catch((error) => failEnvironmentInternal("internal_error", error)),
        );
        return configured[selected.provider]
          ? selected
          : {
              kind: "unavailable",
              reason: "The host’s cloud transcription provider is unavailable.",
            };
      }
      case "off":
        return { kind: "unavailable", reason: "Dictation is turned off on this host." };
      default:
        return null;
    }
  });

  const transcribeApple = Effect.fn("PantherVoiceHost.transcribeApple")(function* (
    pcm: Uint8Array,
    options: SpeechTranscriptionOptions,
  ) {
    if ((yield* engine)?.kind !== "apple")
      return yield* failEnvironmentInvalidRequest("speech_unavailable");
    const transcript = yield* batchPermit.withPermitsIfAvailable(1)(
      Effect.gen(function* () {
        const validated = yield* Effect.try({
          try: () => decodeSpeechPcm(pcm),
          catch: () => null,
        }).pipe(Effect.catch(() => failEnvironmentInvalidRequest("invalid_audio")));
        const language =
          options.speechLanguage === "auto" ? yield* appleLanguage : options.speechLanguage;
        const prepared = yield* apple.prepare(language);
        if (!prepared.ok) return yield* failEnvironmentInvalidRequest("speech_unavailable");
        const result = yield* apple.transcribe(prepared.value, new Uint8Array(validated.buffer));
        if (!result.ok) return yield* failEnvironmentInvalidRequest("speech_unavailable");
        return result.value;
      }),
    );
    if (Option.isNone(transcript)) return yield* failEnvironmentInvalidRequest("speech_busy");
    return transcript.value;
  });

  return { status, transcribeApple };
});
