import type { PantherChromeExtensionState } from "@t3tools/contracts";
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@ui-sdk/react/dialog";
import { PuzzleIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { toastManager } from "../../components/ui/toast";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { ConnectionRow, ConnectionStatus } from "./ConnectionLayout";

export function ChromeExtensionRow() {
  const setup = window.desktopBridge?.pantherChromeExtension;
  const [state, setState] = useState<PantherChromeExtensionState | "preparing">("preparing");
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onError: () => toastManager.add({ type: "error", title: "Couldn't copy the folder path." }),
  });
  if (!setup) return null;

  async function prepare() {
    if (!setup) return;
    setState("preparing");
    try {
      setState(await setup("prepare"));
    } catch {
      setState({ status: "unavailable" });
    }
  }

  const ready = state !== "preparing" && state.status === "ready" ? state : null;
  return (
    <ConnectionRow
      icon={PuzzleIcon}
      title="Panther for Chrome"
      description="Open Panther threads and add pages from your work Chrome profile."
      status={ready && <ConnectionStatus tone="ok">Version {ready.version} ready</ConnectionStatus>}
      control={
        <Dialog
          onOpenChange={(open) => {
            if (open) void prepare();
          }}
        >
          <DialogTrigger render={<Button size="sm" variant="outline" />}>
            Set up Chrome
          </DialogTrigger>
          <DialogBackdrop className="fixed inset-0 z-50 bg-black/50" />
          <DialogContent className="fixed top-1/2 left-1/2 z-50 max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 space-y-4 overflow-y-auto rounded-xl border bg-popover p-5 text-popover-foreground shadow-xl">
            <div className="space-y-1">
              <DialogTitle className="font-semibold">Set up Panther for Chrome</DialogTitle>
              <DialogDescription className="text-sm text-muted-foreground">
                Chrome requires you to approve the extension once in your work profile.
              </DialogDescription>
            </div>
            {state === "preparing" ? (
              <p role="status" className="text-sm text-muted-foreground">
                Preparing the extension…
              </p>
            ) : ready ? (
              <>
                <ol className="list-decimal space-y-2 ps-5 text-sm">
                  <li>
                    In your work Chrome profile, open <code>chrome://extensions</code> and turn on{" "}
                    <strong>Developer mode</strong>.
                  </li>
                  <li>
                    Click <strong>Load unpacked</strong>. Drag the highlighted{" "}
                    <strong>Panther for Chrome</strong> folder from Finder into Chrome’s folder
                    picker, then click <strong>Select</strong>.
                  </li>
                  <li>Open the sidebar and sign in with TitleCat.</li>
                </ol>
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-sm font-medium">Extension folder</p>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => copyToClipboard(ready.directory, undefined)}
                    >
                      {isCopied ? "Copied" : "Copy folder path"}
                    </Button>
                  </div>
                  <code className="block rounded-md bg-muted px-2.5 py-2 text-xs wrap-anywhere select-all">
                    {ready.directory}
                  </code>
                  <p className="text-xs text-muted-foreground">
                    To paste the path, press <kbd>⌘⇧G</kbd> in Chrome’s picker to open Go to Folder.
                  </p>
                </div>
                <p className="text-sm text-muted-foreground">
                  Panther downloads updates automatically. They apply after you close the sidebar
                  and browser work finishes.
                </p>
              </>
            ) : (
              <p role="status" className="text-sm text-muted-foreground">
                The extension download is unavailable. Try again in a moment.
              </p>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <DialogClose render={<Button variant="ghost-muted" size="sm" />}>Close</DialogClose>
              {ready ? (
                <Button size="sm" onClick={() => void setup("open").catch(() => undefined)}>
                  Open Chrome and show folder
                </Button>
              ) : state !== "preparing" ? (
                <Button size="sm" onClick={() => void prepare()}>
                  Try again
                </Button>
              ) : null}
            </div>
          </DialogContent>
        </Dialog>
      }
    />
  );
}
