import { type EnvironmentId } from "@t3tools/contracts";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { toastManager } from "../../components/ui/toast";
import { readEnvironment, readPrimaryEnvironmentId } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { requestTitlecat, signOutOfTitlecat } from "../titlecat/titlecatAdmin";
import { titlecatSessionEpoch } from "../titlecat/titlecatSession";
import { isLocalAgentHost } from "./PantherAgentSetup";
import { titlecatMcpPlan, workspaceAgentGrant } from "./titlecatMcp";

function localTools(id: EnvironmentId) {
  const host = readEnvironment(id);
  const config = host?.serverConfig;
  return (
    !!config &&
    isLocalAgentHost(host) &&
    host?.connection.phase === "connected" &&
    titlecatMcpPlan(config.settings, config.managedPolicy).kind === "ready"
  );
}

function useClearAgentLogin() {
  const clear = useAtomCommand(serverEnvironment.mcpGatewaySignOut, { reportFailure: false });
  return async (environmentId: EnvironmentId) => {
    if (!localTools(environmentId)) return;
    const result = await clear({ environmentId, input: { server: "titlecat" } });
    if (result._tag === "Failure")
      toastManager.add({
        type: "warning",
        title: "Check TitleCat in Settings → Tools",
        description: "Panther couldn’t clear the saved agent sign-in on this computer.",
      });
  };
}

export function useTitlecatSignOut() {
  const clear = useClearAgentLogin();
  return () => {
    const id = readPrimaryEnvironmentId();
    const epoch = titlecatSessionEpoch();
    const onLinked =
      id && localTools(id)
        ? () => {
            if (titlecatSessionEpoch() === epoch + 1) void clear(id);
          }
        : undefined;
    void signOutOfTitlecat(onLinked).then((revoked) => {
      if (!revoked)
        toastManager.add({
          type: "warning",
          title: "Signed out on this device",
          description:
            "Couldn’t confirm remote sign-out. Check your connection and sign out of TitleCat in Settings → Tools.",
        });
    });
  };
}

async function disconnectGrant(environmentId: EnvironmentId, epoch: number) {
  if (
    !localTools(environmentId) ||
    !(await workspaceAgentGrant()) ||
    titlecatSessionEpoch() !== epoch
  )
    return false;
  const result = await requestTitlecat<{ connected: boolean }>("/api/agent-tools/disconnect", {
    method: "POST",
    body: {},
  });
  if (result.connected !== false) throw new Error();
  return true;
}

export function DisconnectAgentTools({
  environmentId,
  onDisconnected,
}: {
  readonly environmentId: EnvironmentId;
  readonly onDisconnected: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const clear = useClearAgentLogin();
  const disconnect = async () => {
    if (busy) return;
    setBusy(true);
    const epoch = titlecatSessionEpoch();
    try {
      if ((await disconnectGrant(environmentId, epoch)) && titlecatSessionEpoch() === epoch)
        await clear(environmentId);
    } catch {
      if (titlecatSessionEpoch() === epoch)
        toastManager.add({
          type: "error",
          title: "Couldn’t confirm disconnection",
          description: "Check your connection and try again.",
        });
    }
    if (titlecatSessionEpoch() === epoch) onDisconnected();
    setBusy(false);
  };
  return (
    <Button size="sm" variant="outline" onClick={() => void disconnect()} disabled={busy}>
      {busy ? "Disconnecting…" : "Disconnect"}
    </Button>
  );
}
