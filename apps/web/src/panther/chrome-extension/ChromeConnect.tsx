import { Link } from "@tanstack/react-router";
import * as Option from "effect/Option";
import { useState, useSyncExternalStore } from "react";
import { useGT } from "gt-react";

import { AddEnvironmentDialog } from "../../components/settings/AddEnvironmentDialog";
import { Button } from "../../components/ui/button";
import { SidebarInset } from "../../components/ui/sidebar";
import { useRelayEnvironmentDiscovery } from "../../state/environments";
import { relayEnvironmentDiscovery } from "../../state/relay";
import { useAtomCommand } from "../../state/use-atom-command";
import pantherMark from "../panther-mark-64.png";
import { subscribeTitlecatAuth, titlecatSessionId } from "../titlecat/titlecatAdmin";
import { ChromeTitlecatSignIn } from "./ChromeTitlecatSignIn";
import { findLocalPanther, LOOPBACK_HTTP } from "./desktopPairing";
import { requestPantherHostAccess } from "./runtime";

export function ChromeConnect({
  hasSavedEnvironments,
}: {
  readonly hasSavedEnvironments: boolean;
}) {
  const gt = useGT();
  const signedIn = useSyncExternalStore(subscribeTitlecatAuth, titlecatSessionId) !== null;
  const discovery = useRelayEnvironmentDiscovery();
  const refresh = useAtomCommand(relayEnvironmentDiscovery.refresh);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [finding, setFinding] = useState(false);
  const [prefill, setPrefill] = useState<Awaited<ReturnType<typeof findLocalPanther>>>(null);
  const [localHelp, setLocalHelp] = useState<string | null>(null);
  const discovering = signedIn && discovery.refreshing;
  const noneLinked = signedIn && discovery.listed && discovery.environments.size === 0;
  const discoveryFailed = signedIn && (discovery.offline || Option.isSome(discovery.error));

  const openCode = async () => {
    setFinding(true);
    setLocalHelp(null);
    try {
      await requestPantherHostAccess(LOOPBACK_HTTP);
      const local = await findLocalPanther();
      if (local) {
        setPrefill(local);
        setError(null);
        setOpen(true);
      } else {
        setLocalHelp(gt`Open Panther Desktop and try again, or use a pairing link.`);
      }
    } catch {
      setLocalHelp(gt`Allow Panther to reach this device when Chrome asks.`);
    }
    setFinding(false);
  };

  return (
    <SidebarInset className="h-dvh">
      <main className="m-auto flex w-full max-w-sm flex-col items-center px-6 text-center">
        <img alt="" src={pantherMark} className="mb-5 size-12 rounded-xl" />
        <h1 className="text-xl font-semibold tracking-tight">
          {discovering
            ? gt`Finding your projects…`
            : noneLinked
              ? gt`No Panther environments found`
              : discoveryFailed
                ? gt`Couldn’t find your Panther environments`
                : gt`Connect to Panther`}
        </h1>
        <p className="mt-2 text-pretty text-sm text-muted-foreground">
          {signedIn
            ? gt`Make sure Panther Desktop is running and signed in to the same TitleCat account.`
            : gt`Use the same TitleCat account as Panther Desktop to find your projects.`}
        </p>
        <div className="mt-5 space-y-3">
          {signedIn && (
            <Button disabled={discovering} onClick={() => void refresh(undefined)}>
              {gt`Try again`}
            </Button>
          )}
          <ChromeTitlecatSignIn variant={signedIn ? "ghost-muted" : "default"} />
        </div>
        <div className="mt-3 flex flex-wrap justify-center gap-1">
          {hasSavedEnvironments && (
            <Button size="sm" variant="ghost-muted" render={<Link to="/settings/connections" />}>
              {gt`Manage environments`}
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost-muted"
            disabled={finding}
            onClick={() => void openCode()}
          >
            {finding ? gt`Finding Panther…` : gt`Enter a local code`}
          </Button>
          <Button
            size="sm"
            variant="ghost-muted"
            onClick={() => {
              setPrefill(null);
              setError(null);
              setOpen(true);
            }}
          >
            {gt`Use a pairing link`}
          </Button>
        </div>
        {localHelp && (
          <p role="alert" className="mt-2 text-sm text-muted-foreground">
            {localHelp}
          </p>
        )}
      </main>
      <AddEnvironmentDialog
        key={prefill?.host ?? "link"}
        open={open}
        error={error}
        prefill={prefill}
        hideTrigger
        routeTarget={null}
        savedEnvironments={[]}
        onOpenChange={setOpen}
        onErrorChange={setError}
      />
    </SidebarInset>
  );
}
