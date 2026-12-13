import { ArrowLeftIcon, KeyRoundIcon } from "lucide-react";
import { lazy, Suspense, useState } from "react";

import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../../components/ui/dialog";
import { supportsWorkBrowser } from "../panel/pantherSurface";
import { titlecatSessionId } from "../titlecat/titlecatAdmin";
import { useOnePasswordSetup } from "../work-browser/onePasswordSetup";
import { ConnectionRow, ConnectionStatus } from "./ConnectionLayout";

const Browser = lazy(async () => ({
  default: (await import("../work-browser/WorkBrowserPage")).WorkBrowserPage,
}));

export function OnePasswordRow({
  mode,
  signedIn,
}: {
  readonly mode: "settings" | "setup";
  readonly signedIn: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [configured] = useOnePasswordSetup(titlecatSessionId());
  if (!supportsWorkBrowser()) return null;
  const ready = signedIn && configured;
  return (
    <ConnectionRow
      icon={KeyRoundIcon}
      title="1Password"
      description={
        signedIn
          ? "Fill logins and use saved passkeys in Persistent browser on this Mac."
          : "Sign in to TitleCat first to set up 1Password for your browser profile."
      }
      status={ready && <ConnectionStatus tone="ok">Ready in Persistent browser</ConnectionStatus>}
      control={
        <Dialog open={signedIn && open} onOpenChange={setOpen}>
          {!ready && (
            <DialogTrigger disabled={!signedIn} render={<Button size="sm" variant="outline" />}>
              Set up 1Password
            </DialogTrigger>
          )}
          <DialogPopup
            showCloseButton={false}
            bottomStickOnMobile={false}
            className="h-[85dvh] max-w-5xl overflow-hidden"
          >
            <div className="flex items-center gap-3 border-b border-border/60 px-3 py-2">
              <DialogClose render={<Button size="sm" variant="ghost-muted" />}>
                <ArrowLeftIcon />
                {mode === "setup" ? "Back to setup" : "Back to Accounts"}
              </DialogClose>
              <DialogTitle>{ready ? "1Password is ready" : "Set up 1Password"}</DialogTitle>
            </div>
            <Suspense
              fallback={
                <div role="status" className="m-auto text-sm text-muted-foreground">
                  Opening 1Password…
                </div>
              }
            >
              <Browser setup />
            </Suspense>
          </DialogPopup>
        </Dialog>
      }
    />
  );
}
