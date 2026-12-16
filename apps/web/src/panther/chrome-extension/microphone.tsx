import { EnvironmentId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { MicIcon } from "lucide-react";
import { useState } from "react";
import { createRoot } from "react-dom/client";

import { Button } from "../../components/ui/button";
import { chooseChromeVoiceHost } from "../../speech/voiceConsent";
import { chromeSidePanel } from "./runtime";

import "../../index.css";

const params = new URLSearchParams(location.search);
const environmentId = Schema.decodeUnknownOption(EnvironmentId)(params.get("environment"));
const environmentName = params.get("name");
const engine = params.get("engine");
const previousGrant = params.get("previousGrant");

async function closeSetupTab() {
  const tabs = chromeSidePanel()?.tabs;
  const tab = await tabs?.getCurrent();
  if (tab?.id !== undefined) await tabs?.remove(tab.id);
}

function MicrophoneSetup() {
  const [state, setState] = useState<"idle" | "requesting" | "allowed" | "failed">("idle");

  async function allowMicrophone() {
    setState("requesting");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((track) => track.stop());
      if (environmentId._tag === "Some" && environmentName) {
        chooseChromeVoiceHost(environmentId.value, previousGrant);
      }
    } catch {
      setState("failed");
      return;
    }
    setState("allowed");
    await closeSetupTab().catch(() => undefined);
  }

  return (
    <main className="grid min-h-dvh place-items-center bg-background px-6 text-foreground">
      <div className="w-full max-w-sm space-y-4">
        <MicIcon aria-hidden className="size-6 text-primary" />
        <h1 className="text-xl font-semibold">Enable dictation in Panther</h1>
        <p className="text-sm text-muted-foreground">
          {environmentId._tag === "Some" && environmentName
            ? `Panther will use your Chrome microphone and send audio to ${environmentName}${engine ? ` for transcription with ${engine}` : " for transcription"} when you dictate.`
            : "Allow Chrome to use your microphone when you dictate in Panther."}
        </p>
        {state === "failed" ? (
          <p role="alert" className="text-sm text-destructive">
            Chrome couldn’t access the microphone. Check Chrome’s microphone settings and your
            system permissions, then try again.
          </p>
        ) : null}
        {state === "allowed" ? (
          <p role="status" className="text-sm">
            Microphone enabled. Return to the side panel and press the mic to dictate.
          </p>
        ) : (
          <Button disabled={state === "requesting"} onClick={() => void allowMicrophone()}>
            {state === "requesting" ? "Waiting for Chrome…" : "Allow microphone"}
          </Button>
        )}
      </div>
    </main>
  );
}

document.documentElement.classList.toggle(
  "dark",
  window.matchMedia("(prefers-color-scheme: dark)").matches,
);
const root = document.getElementById("root");
if (root) createRoot(root).render(<MicrophoneSetup />);
