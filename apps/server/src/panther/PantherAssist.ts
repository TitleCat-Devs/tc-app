import {
  isProviderAvailable,
  isProviderTextGenerationCapable,
  PantherAssistUnavailableError,
  type PantherBrief,
  PantherBriefGenerationError,
  type PantherBriefInput,
  type ServerProvider,
  type ServerSettings as ServerSettingsValue,
  textGeneratorForSelection,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import { buildBriefPrompt, tidyBrief } from "./briefPrompt.ts";

export class PantherAssist extends Context.Service<
  PantherAssist,
  {
    /** A short structured brief of one workspace item, written by the user's own provider. */
    readonly brief: (
      input: PantherBriefInput,
    ) => Effect.Effect<PantherBrief, PantherAssistUnavailableError | PantherBriefGenerationError>;
  }
>()("t3/panther/PantherAssist") {}

// TextGeneration falls back across providers on its own; this only spots the case where none could run.
function canWriteBriefs(settings: ServerSettingsValue, providers: ReadonlyArray<ServerProvider>) {
  if (textGeneratorForSelection(settings, settings.textGenerationModelSelection.instanceId)) {
    return true;
  }
  return providers.some(
    (provider) =>
      provider.enabled &&
      provider.installed &&
      provider.auth.status !== "unauthenticated" &&
      provider.status !== "error" &&
      isProviderAvailable(provider) &&
      isProviderTextGenerationCapable(provider),
  );
}

const make = Effect.gen(function* () {
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const textGeneration = yield* TextGeneration.TextGeneration;
  const fileSystem = yield* FileSystem.FileSystem;

  const brief = Effect.fn("PantherAssist.brief")(function* (input: PantherBriefInput) {
    yield* Effect.annotateCurrentSpan({
      "panther.brief.kind": input.kind,
      "panther.brief.context_length": input.context.length,
    });
    const settings = yield* settingsService.getSettings.pipe(
      Effect.mapError((cause) => new PantherBriefGenerationError({ cause })),
    );
    const providers = yield* providerRegistry.getProviders;
    if (!canWriteBriefs(settings, providers)) return yield* new PantherAssistUnavailableError();
    // Providers run in a working directory; a brief must not read a checkout.
    const cwd = yield* fileSystem
      .makeTempDirectoryScoped({ prefix: "panther-brief-" })
      .pipe(Effect.mapError((cause) => new PantherBriefGenerationError({ cause })));
    const generated = yield* textGeneration
      .generateItemBrief({
        cwd,
        prompt: buildBriefPrompt(input),
        modelSelection: settings.textGenerationModelSelection,
      })
      .pipe(Effect.mapError((cause) => new PantherBriefGenerationError({ cause })));
    return tidyBrief(generated);
  }, Effect.scoped);

  return PantherAssist.of({ brief });
});

export const layer = Layer.effect(PantherAssist, make);
