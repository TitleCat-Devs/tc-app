import { CLOUD_SPEECH_LABELS, type PantherVoiceHostStatus } from "@t3tools/contracts";
import { toastManager } from "../../components/ui/toast";

export const CHROME_THREAD_HOST_LABEL = "Thread host";

export function voiceHostEngineLabel(status: PantherVoiceHostStatus | null) {
  switch (status?.kind) {
    case "apple":
      return "Apple Speech";
    case "cloud":
      return status.model
        ? `${CLOUD_SPEECH_LABELS[status.provider]} · ${status.model}`
        : CLOUD_SPEECH_LABELS[status.provider];
    case "native":
      return status.status.supported ? status.status.model : null;
    default:
      return null;
  }
}

export function voiceHostUnavailable(status: PantherVoiceHostStatus | null) {
  switch (status?.kind) {
    case "native":
      if (!status.status.supported) return status.status.reason;
      return status.status.state === "missing-model"
        ? `${status.status.model} is not installed on this host.`
        : null;
    case "apple":
      return null;
    case "cloud":
      return `This host uses ${voiceHostEngineLabel(status)}. Choose that provider to allow it to receive your recording.`;
    case "unavailable":
      return status.reason;
    default:
      return "Couldn’t reach the thread’s host.";
  }
}

export function showChromeVoiceDestinationError(description: string, choose: () => void) {
  toastManager.add({
    type: "error",
    title: "Couldn’t start dictation",
    description,
    actionProps: { children: "Choose transcription destination", onClick: choose },
  });
}
