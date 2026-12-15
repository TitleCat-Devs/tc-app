import { useEffect, useRef, useState } from "react";
import { useGT } from "gt-react";
import {
  chromePairingLink,
  chromePairingVerificationCode,
  newChromePairingRequest,
  type ChromePairingRequest,
} from "@t3tools/shared/panther/chromePairing";

import { Button } from "../../components/ui/button";
import { connectPairing } from "../../connection/onboarding";
import { useAtomCommand } from "../../state/use-atom-command";
import { awaitDesktopPairing, isChromePairingHost, LOOPBACK_HTTP } from "./desktopPairing";
import { requestPantherHostAccess } from "./runtime";

type PairingState =
  | { status: "idle" | "permission" | "connecting" }
  | { status: "ready" | "waiting"; request: ChromePairingRequest }
  | { status: "error"; message: string };

export function ChromeDesktopPairing({ onConnected }: { readonly onConnected?: () => void }) {
  const gt = useGT();
  const connect = useAtomCommand(connectPairing, { reportFailure: false });
  const [state, setState] = useState<PairingState>({ status: "idle" });
  const pending = useRef<AbortController | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Cancel the loopback request when the pairing UI closes.
  useEffect(() => () => pending.current?.abort(), []);

  const openDesktop = async (request: ChromePairingRequest) => {
    const controller = new AbortController();
    pending.current = controller;
    setState({ status: "waiting", request });
    const waitAndConnect = async () => {
      window.location.assign(chromePairingLink(request));
      const result = await awaitDesktopPairing(request, controller.signal);
      if (controller.signal.aborted) return;
      if (!result || result.status === "unavailable") {
        setState({
          status: "error",
          message: gt`Open or update Panther Desktop and try again, or pair with a code.`,
        });
        return;
      }
      if (result.status !== "approved") {
        setState({
          status: "error",
          message: gt`The pairing request was declined in Panther Desktop.`,
        });
        return;
      }
      if (!isChromePairingHost(result.host)) throw new Error("Invalid Desktop address.");
      setState({ status: "connecting" });
      const connected = await connect({
        host: result.host,
        pairingCode: result.credential,
        expectedEnvironmentId: result.environmentId,
        requireDpop: true,
      });
      if (controller.signal.aborted) return;
      if (connected._tag !== "Success") throw new Error("Pairing failed.");
      setState({ status: "idle" });
      onConnected?.();
    };
    await waitAndConnect()
      .catch(() => {
        if (controller.signal.aborted) return;
        setState({
          status: "error",
          message: gt`Couldn’t finish connecting to Panther. Try again or pair with a code.`,
        });
      })
      .finally(() => {
        if (pending.current === controller) pending.current = null;
      });
  };

  const begin = async () => {
    setState({ status: "permission" });
    try {
      await requestPantherHostAccess(LOOPBACK_HTTP);
    } catch {
      setState({
        status: "error",
        message: gt`Allow Panther to reach this device when Chrome asks.`,
      });
      return;
    }
    const request = newChromePairingRequest();
    if (navigator.userActivation.isActive) void openDesktop(request);
    else setState({ status: "ready", request });
  };

  if (state.status === "waiting") {
    const code = chromePairingVerificationCode(state.request);
    return (
      <div className="space-y-2">
        <p role="status" className="text-sm">
          {gt`Approve the request in Panther Desktop if the codes match.`}
          <strong className="mt-2 block font-mono text-lg tracking-widest">{code}</strong>
        </p>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            pending.current?.abort();
            setState({ status: "idle" });
          }}
        >
          {gt`Cancel`}
        </Button>
      </div>
    );
  }

  const busy = state.status === "permission" || state.status === "connecting";
  return (
    <div className="space-y-2">
      <Button
        disabled={busy}
        onClick={() => {
          if (state.status === "ready") void openDesktop(state.request);
          else void begin();
        }}
      >
        {state.status === "ready"
          ? gt`Open Panther Desktop`
          : state.status === "connecting"
            ? gt`Connecting…`
            : gt`Connect on this device`}
      </Button>
      {state.status === "error" && (
        <p role="alert" className="text-sm text-muted-foreground">
          {state.message}
        </p>
      )}
    </div>
  );
}
