import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import {
  getEnvironmentSpeechModels,
  getEnvironmentSpeechStatus,
} from "@t3tools/client-runtime/voice-input";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import { speechModelDownloadPercent } from "@t3tools/shared/speech";
import { Link } from "@tanstack/react-router";
import * as Option from "effect/Option";
import { MicIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "../../components/ui/button";
import { useClientSettings, useClientSettingsHydrated } from "../../hooks/useSettings";
import {
  resolveAppleSpeechLocale,
  supportsAppleSpeechLocale,
  useAppleSpeechLocales,
} from "../../speech/appleSpeech";
import { runEnvironmentSpeech } from "../../speech/runEnvironmentSpeech";
import { useVoiceTranscriptionDestination } from "../../speech/useEnvironmentSpeechInput";
import { useEnvironmentScope, usePreparedConnection } from "../../state/session";
import { ConnectionRow, ConnectionStatus } from "./ConnectionLayout";

async function checkModel(prepared: PreparedConnection, signal: AbortSignal) {
  const status = await runEnvironmentSpeech(getEnvironmentSpeechStatus(prepared), { signal });
  if (!status.supported)
    return { state: "warn", text: "Transcription isn’t available on this computer." } as const;
  if (status.state !== "missing-model") return { state: "ok", text: status.model } as const;
  const { models } = await runEnvironmentSpeech(getEnvironmentSpeechModels(prepared), { signal });
  const download = models.find(
    (model) => model.state === "downloading" || model.state === "verifying",
  );
  if (download) {
    const progress =
      download.state === "verifying"
        ? "Verifying…"
        : `${speechModelDownloadPercent(download.downloaded ?? 0, download.size)}% downloaded`;
    return { state: "progress", text: `${download.name} · ${progress}` } as const;
  }
  return { state: "warn", text: `Download ${status.model} or select an installed model.` } as const;
}

function ModelStatus({ prepared }: { readonly prepared: PreparedConnection }) {
  const [check, setCheck] = useState<{
    readonly prepared: PreparedConnection;
    readonly result: Awaited<ReturnType<typeof checkModel>> | null;
  } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- check the chosen model on return from Voice and follow an active download only.
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number | undefined;
    const read = async () => {
      const result = await checkModel(prepared, signal).catch(() => null);
      if (signal.aborted) return;
      setCheck({ prepared, result });
      if (result?.state === "progress") timer = window.setTimeout(() => void read(), 1_000);
    };
    void read();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [prepared]);
  if (check?.prepared !== prepared) return <span role="status">Checking voice model…</span>;
  const result = check.result;
  if (!result)
    return <ConnectionStatus tone="warn">Couldn’t check your voice model.</ConnectionStatus>;
  if (result.state === "progress") return <span role="status">{result.text}</span>;
  return <ConnectionStatus tone={result.state}>{result.text}</ConnectionStatus>;
}

function DictationStatus() {
  const destination = useVoiceTranscriptionDestination();
  const localId = destination.localDefaultEnvironmentId ?? null;
  const local = Option.getOrNull(usePreparedConnection(localId));
  const canDictate = useEnvironmentScope(localId, AuthOrchestrationOperateScope);
  const hydrated = useClientSettingsHydrated();
  const language = useClientSettings((settings) => settings.speechLanguage);
  const locales = useAppleSpeechLocales();
  if (!hydrated) return "Checking voice settings…";
  if (destination.device) {
    const locale =
      resolveAppleSpeechLocale(
        locales,
        language,
        window.desktopBridge?.getPreferredSystemLanguages?.() ?? [],
      ) ?? navigator.language;
    return destination.onDevice && supportsAppleSpeechLocale(locales, locale) ? (
      <ConnectionStatus tone="ok">Apple Speech · {locale}</ConnectionStatus>
    ) : (
      <ConnectionStatus tone="warn">
        Apple Speech isn’t available for this language on this Mac.
      </ConnectionStatus>
    );
  }
  if (destination.offerFirstRunSetup) {
    if (local && canDictate) return <ModelStatus prepared={local} />;
    return locales.length > 0
      ? "Choose Apple Speech or download a local model."
      : "Choose where to transcribe your voice.";
  }
  if (!destination.environmentId) return "Off";
  if (!destination.prepared)
    return (
      <ConnectionStatus tone="warn">
        Transcription is unavailable on the selected computer.
      </ConnectionStatus>
    );
  if (destination.cloudProvider) return destination.label;
  return <ModelStatus prepared={destination.prepared} />;
}

export function DictationRow() {
  return (
    <ConnectionRow
      icon={MicIcon}
      title="Dictation"
      status={<DictationStatus />}
      control={
        <Button
          size="sm"
          variant="outline"
          render={<Link to="/settings/voice" hash="voice-transcription-destination" />}
        >
          Voice settings
        </Button>
      }
    />
  );
}
