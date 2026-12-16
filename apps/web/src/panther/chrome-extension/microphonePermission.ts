import type { EnvironmentId } from "@t3tools/contracts";

import { toastManager } from "../../components/ui/toast";
import { chromeMicrophoneHtml, chromeSidePanel } from "./runtime";

export async function openChromeMicrophoneSetup(destination?: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly engine?: string | null;
  readonly previousGrantId?: string | null;
}) {
  try {
    const chrome = chromeSidePanel();
    const page = chrome?.runtime.getURL?.(chromeMicrophoneHtml);
    if (!page || !chrome?.tabs) throw new Error("Chrome tabs API unavailable");
    const url = new URL(page);
    if (destination) {
      url.searchParams.set("environment", destination.environmentId);
      url.searchParams.set("name", destination.label);
      if (destination.engine) url.searchParams.set("engine", destination.engine);
      if (destination.previousGrantId)
        url.searchParams.set("previousGrant", destination.previousGrantId);
    }
    await chrome.tabs.create({ url: url.href });
  } catch {
    toastManager.add({ type: "error", title: "Couldn’t open microphone setup." });
  }
}

export async function chromeMicrophoneReady() {
  const permission = await navigator.permissions.query({ name: "microphone" }).catch(() => null);
  if (permission === null || permission.state === "granted") return true;
  // Chrome can prompt in an extension tab, but not inside the side panel.
  await openChromeMicrophoneSetup();
  return false;
}
