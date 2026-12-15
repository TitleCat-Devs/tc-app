import type { EnvironmentCloudLinkStateResult } from "@t3tools/contracts";

interface LinkOwner {
  readonly accountId: string;
  readonly relayUrl: string;
}

export function autoLinkAttempt({ accountId, relayUrl }: LinkOwner) {
  return `attempt:${accountId}:${relayUrl}`;
}

export function autoLinkAction(
  state: EnvironmentCloudLinkStateResult,
  input: LinkOwner & { readonly marker: string | null },
): "link" | "remember" | "skip" {
  if (!state.linkableHere || input.marker === "observed") return "skip";
  if (state.linkRevoked) return "remember";
  const retrying = input.marker === autoLinkAttempt(input);
  if (state.linked) {
    return retrying &&
      state.cloudUserId === input.accountId &&
      state.relayUrl === input.relayUrl &&
      state.managedTunnelActive === false
      ? "link"
      : "remember";
  }
  return input.marker === null || retrying ? "link" : "skip";
}
