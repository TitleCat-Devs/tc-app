import { ArrowUpRightIcon, CircleCheckIcon, NotebookPenIcon } from "lucide-react";
import { useId, useRef, useState } from "react";

import { SettingsRow } from "../../components/settings/settingsLayout";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { Spinner } from "../../components/ui/spinner";
import { toastManager } from "../../components/ui/toast";
import { requestConfirmDialog } from "../../confirmDialog";
import { readLocalApi } from "../../localApi";
import { useTitlecatSignedIn } from "../useTitlecatQuery";
import {
  captureGranolaConnection,
  connectGranola,
  disconnectGranola,
  granolaMessage,
  hasGranolaBridge,
  useGranolaConnection,
} from "./granola";

export function openGranola(url = "https://grano.la/app") {
  const shell = readLocalApi()?.shell;
  if (!shell) {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  void shell.openExternal(url).catch(() => {
    toastManager.add({ type: "error", title: "Couldn’t open Granola in your browser" });
  });
}

export function ConnectGranolaButton({
  replace = false,
  compact = false,
  setup = false,
}: {
  readonly replace?: boolean;
  readonly compact?: boolean;
  readonly setup?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const isCurrent = useRef<(() => boolean) | null>(null);
  const id = useId();
  const changeOpen = (next: boolean) => {
    if (busy) return;
    isCurrent.current = next ? captureGranolaConnection() : null;
    if (field.current) field.current.value = "";
    setError("");
    setOpen(next);
  };
  const submit = () => {
    if (busy || !field.current) return;
    if (!isCurrent.current?.()) {
      changeOpen(false);
      return;
    }
    const key = field.current.value.trim();
    field.current.value = "";
    setBusy(true);
    setError("");
    void connectGranola(key).then(
      () => {
        setBusy(false);
        setOpen(false);
        toastManager.add({ type: "success", title: "Granola connected on this device" });
      },
      (reason: unknown) => {
        setError(granolaMessage(reason));
        setBusy(false);
      },
    );
  };
  return (
    <>
      <Button
        size="sm"
        aria-label={replace ? "Replace Granola key" : "Connect Granola"}
        variant={compact ? "outline" : "default"}
        onClick={() => changeOpen(true)}
      >
        {replace ? "Replace key" : compact && !setup ? "Connect" : "Connect Granola"}
      </Button>
      <Dialog open={open} onOpenChange={changeOpen}>
        <DialogPopup initialFocus={field} showCloseButton={!busy}>
          <DialogHeader>
            <DialogTitle>{replace ? "Replace your Granola key" : "Connect Granola"}</DialogTitle>
            <DialogDescription>
              In Granola, open Connect → Personal API keys. Create a key with Personal notes access.
              Panther only reads your meetings.
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <form
              id={id}
              autoComplete="off"
              onSubmit={(event) => {
                event.preventDefault();
                submit();
              }}
            >
              <label className="flex flex-col gap-1.5 font-medium text-sm">
                Personal API key
                <Input
                  nativeInput
                  type="password"
                  ref={field}
                  required
                  maxLength={1024}
                  autoComplete="off"
                  spellCheck={false}
                  autoCapitalize="none"
                  disabled={busy}
                  aria-invalid={!!error}
                  placeholder="grn_…"
                />
              </label>
              <p className="mt-2 text-muted-foreground text-xs leading-relaxed">
                Your key is encrypted on this device for your TitleCat sign-in. You choose what goes
                into a thread.
              </p>
              {error && (
                <p role="alert" className="mt-2 text-destructive-foreground text-sm">
                  {error}
                </p>
              )}
            </form>
          </DialogPanel>
          <DialogFooter>
            <Button
              size="sm"
              variant="ghost"
              className="sm:mr-auto"
              onClick={() =>
                openGranola("https://docs.granola.ai/introduction#get-a-personal-api-key")
              }
            >
              Key instructions <ArrowUpRightIcon />
            </Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => changeOpen(false)}>
              Cancel
            </Button>
            <Button size="sm" type="submit" form={id} disabled={busy}>
              {busy && <Spinner />}
              {busy ? "Checking key…" : replace ? "Replace key" : "Connect"}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );
}

function DisconnectButton() {
  const [busy, setBusy] = useState(false);
  const disconnect = async () => {
    const isCurrent = captureGranolaConnection();
    const confirmed = await requestConfirmDialog(
      "Disconnect Granola? This removes the key from this device and clears unsent Granola attachments. To revoke it everywhere, open Connect → Personal API keys in Granola.",
      { variant: "destructive" },
    );
    if (!confirmed || !isCurrent()) return;
    setBusy(true);
    await disconnectGranola().then(
      () => toastManager.add({ type: "success", title: "Granola disconnected" }),
      (reason: unknown) => toastManager.add({ type: "error", title: granolaMessage(reason) }),
    );
    setBusy(false);
  };
  return (
    <Button
      size="sm"
      variant="ghost-destructive"
      aria-label="Disconnect Granola"
      disabled={busy}
      onClick={() => void disconnect()}
    >
      {busy && <Spinner />}Disconnect
    </Button>
  );
}

const granolaTitle = (
  <span className="inline-flex items-center gap-2">
    <NotebookPenIcon className="size-4 text-muted-foreground" />
    Granola
  </span>
);

function GranolaSettings({ mode }: { readonly mode: "settings" | "setup" }) {
  const status = useGranolaConnection();
  const connected = status.status === "ready" && status.data;
  return (
    <SettingsRow
      title={granolaTitle}
      description="Search your meeting notes and transcripts with a personal API key."
      status={
        status.status === "loading" ? (
          "Checking connection…"
        ) : status.status === "error" ? (
          status.message
        ) : connected && status.rejected ? (
          "Granola rejected this key. Replace it to reconnect."
        ) : connected ? (
          <span className="inline-flex items-center gap-1.5">
            <CircleCheckIcon className="size-3.5 text-success" />
            Connected on this device
          </span>
        ) : undefined
      }
      control={
        <div key={status.generation} className="flex flex-wrap gap-2">
          {status.status === "error" && (
            <Button size="sm" variant="outline" onClick={status.reload}>
              Retry
            </Button>
          )}
          {status.status === "ready" && (!connected || status.rejected || mode === "settings") && (
            <ConnectGranolaButton compact replace={connected} setup={mode === "setup"} />
          )}
          {mode === "settings" && (connected || status.status === "error") && <DisconnectButton />}
        </div>
      }
    />
  );
}

export function GranolaAccountRow({ mode = "settings" }: { readonly mode?: "settings" | "setup" }) {
  const signedIn = useTitlecatSignedIn();
  if (!hasGranolaBridge() || !signedIn) {
    return (
      <SettingsRow
        title={granolaTitle}
        description={
          hasGranolaBridge()
            ? "Sign in with TitleCat to connect your personal Granola key."
            : "Open Panther desktop to connect your personal Granola key on this device."
        }
      />
    );
  }
  return <GranolaSettings mode={mode} />;
}
