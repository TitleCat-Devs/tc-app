import { AuthSettingsWriteScope, type PantherVoiceHostEngine } from "@t3tools/contracts";
import { useEffect } from "react";

import { useClientSettingsHydrated } from "../../hooks/useSettings";
import { useAudioChoice } from "../../speech/voiceConsent";
import { useIsClientHostEnvironment } from "../../state/clientHostEnvironment";
import { usePrimaryEnvironment } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";

export function PantherVoiceHostSelection() {
  const host = usePrimaryEnvironment();
  const hostId = host?.environmentId ?? null;
  const connected = host?.connection.phase === "connected";
  const local = useIsClientHostEnvironment(hostId);
  const canWrite = useEnvironmentScope(hostId, AuthSettingsWriteScope);
  const hydrated = useClientSettingsHydrated();
  const choice = useAudioChoice();
  const save = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const recorded = host?.serverConfig?.settings.pantherVoiceHostEngine;
  // Only mirror the desktop choice for audio handled by this host.
  const selected: PantherVoiceHostEngine | null =
    choice === null
      ? null
      : choice === "off"
        ? { kind: "off" }
        : choice.destination.kind === "device"
          ? { kind: "apple" }
          : choice.destination.environmentId !== hostId
            ? { kind: "native" }
            : choice.destination.kind === "environment"
              ? { kind: "native" }
              : choice.destination.provider === "openrouter"
                ? { kind: "cloud", provider: "openrouter", model: choice.destination.model }
                : { kind: "cloud", provider: choice.destination.provider };
  const next = selected ? JSON.stringify(selected) : null;
  const current = recorded ? JSON.stringify(recorded) : JSON.stringify({ kind: "native" });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- advertises the confirmed desktop engine on this server for paired Chrome clients
  useEffect(() => {
    if (
      !local ||
      !connected ||
      !canWrite ||
      !hydrated ||
      !hostId ||
      !next ||
      next === current ||
      !host?.serverConfig?.environment.capabilities.pantherVoiceHost
    )
      return;
    void save({
      environmentId: hostId,
      input: { patch: { pantherVoiceHostEngine: JSON.parse(next) as PantherVoiceHostEngine } },
    });
  }, [
    local,
    connected,
    canWrite,
    hydrated,
    hostId,
    next,
    current,
    host?.serverConfig?.environment.capabilities.pantherVoiceHost,
    save,
  ]);
  return null;
}
