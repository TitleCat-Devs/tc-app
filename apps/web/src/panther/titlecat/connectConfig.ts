import { normalizeSecureRelayUrl } from "@t3tools/shared/relayUrl";

export function resolvePantherConnectUrl(): string | null {
  return normalizeSecureRelayUrl(import.meta.env.VITE_PANTHER_CONNECT_URL ?? "");
}
