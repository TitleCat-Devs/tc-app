import { useState } from "react";
import { useGT } from "gt-react";

import { AddEnvironmentDialog } from "../../components/settings/AddEnvironmentDialog";
import { Button } from "../../components/ui/button";
import { SidebarInset } from "../../components/ui/sidebar";
import pantherMark from "../panther-mark-64.png";
import { ChromeDesktopPairing } from "./ChromeDesktopPairing";
import { ChromeTitlecatSignIn } from "./ChromeTitlecatSignIn";
import { findLocalPanther, LOOPBACK_HTTP } from "./desktopPairing";
import { requestPantherHostAccess } from "./runtime";

export function ChromeConnect() {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [finding, setFinding] = useState(false);
  const [prefill, setPrefill] = useState<Awaited<ReturnType<typeof findLocalPanther>>>(null);
  const [localHelp, setLocalHelp] = useState<string | null>(null);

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
        <h1 className="text-xl font-semibold tracking-tight">{gt`Connect to Panther`}</h1>
        <p className="mt-2 text-pretty text-sm text-muted-foreground">
          Connect Chrome to open your threads here and let Panther use this Chrome profile.
        </p>
        <div className="mt-5 space-y-3">
          <ChromeDesktopPairing />
          <ChromeTitlecatSignIn />
        </div>
        <div className="mt-3 flex flex-wrap justify-center gap-1">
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
