import { normalizeSecureRelayUrl } from "@t3tools/shared/relayUrl";

export function resolvePantherConnectUrl(): string | null {
  const setting = import.meta.env.VITE_PANTHER_CONNECT_BUNDLE_VALUE ?? "";
  return normalizeSecureRelayUrl(setting.replace(/^panther-connect-runtime=/, ""));
}
