import { BrowserImportFailureReason, type BrowserImportSource } from "@t3tools/contracts";
import { TITLECAT_SLACK_HOSTNAME } from "@t3tools/shared/forkBrand";
import { CalendarIcon, CircleCheckIcon, DownloadIcon, HashIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import {
  BrowserImportWizard,
  type WizardTarget,
} from "../../components/settings/BrowserImportWizard";
import type { ImportOutcome } from "../../components/settings/browserImportWizard.logic";
import { SettingsRow } from "../../components/settings/settingsLayout";
import { Button } from "../../components/ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuTrigger,
} from "../../components/ui/menu";
import { Spinner } from "../../components/ui/spinner";
import { toastManager } from "../../components/ui/toast";
import { isElectron } from "../../env";
import { readLocalApi } from "../../localApi";

interface WebAppSignInStatus {
  readonly slack: boolean;
  readonly google: boolean;
}

type WebApp = "google" | "slack";
type WebAppImportTarget = "both" | "google" | "slack";

const IMPORT_TARGETS = [
  { id: "both", name: "Calendar, Meet & Slack" },
  { id: "google", name: "Calendar & Google Meet" },
  { id: "slack", name: "Slack" },
] as const;

const ROW_COPY: Readonly<
  Record<
    WebApp,
    {
      readonly title: string;
      readonly description: string;
      readonly icon: ReactNode;
      readonly buttonLabel: string;
    }
  >
> = {
  google: {
    title: "Calendar & Google Meet",
    description:
      "Signs in to your Google account inside Panther once, shared by Calendar and Google Meet windows.",
    icon: <CalendarIcon className="size-4 text-muted-foreground" />,
    buttonLabel: "Sign in to Google",
  },
  slack: {
    title: "Slack app",
    description: `Signs in to ${TITLECAT_SLACK_HOSTNAME} inside Panther for live Slack, huddles and session overlays.`,
    icon: <HashIcon className="size-4 text-muted-foreground" />,
    buttonLabel: "Sign in to Slack",
  },
};

function importFailureReason(cause: unknown): BrowserImportFailureReason {
  const message = String((cause as { message?: unknown } | undefined)?.message ?? "");
  return (
    BrowserImportFailureReason.literals.find((reason) => message.includes(`failed: ${reason}.`)) ??
    "readFailed"
  );
}

function importPolicyRefusal(cause: unknown): string | undefined {
  const message = String((cause as { message?: unknown } | undefined)?.message ?? "");
  return (
    /The managed policy at .* importing browser cookies is not allowed\./u.exec(message)?.[0] ??
    /(?:^|: )([^:]*'s policy does not allow importing browser cookies\.)/u.exec(message)?.[1]
  );
}

function toImportTarget(target: WizardTarget): WebAppImportTarget {
  if (target.kind === "existing") {
    if (target.profileId === "google" || target.profileId === "slack") {
      return target.profileId;
    }
  }
  return "both";
}

function AppSignInRow({
  mode,
  app,
  signedIn,
  signingIn,
  onSignIn,
}: {
  readonly mode: "setup" | "settings";
  readonly app: WebApp;
  readonly signedIn: boolean | undefined;
  readonly signingIn: boolean;
  readonly onSignIn: () => void;
}) {
  const copy = ROW_COPY[app];
  return (
    <SettingsRow
      title={
        <span className="inline-flex items-center gap-2">
          {copy.icon}
          {copy.title}
        </span>
      }
      description={copy.description}
      status={
        signedIn === undefined ? (
          <span className="inline-flex items-center gap-1.5">
            <Spinner className="size-3" />
            Checking…
          </span>
        ) : signedIn ? (
          <span className="inline-flex items-center gap-1.5">
            <CircleCheckIcon className="size-3.5 text-success" />
            Signed in
          </span>
        ) : (
          <span>Not signed in</span>
        )
      }
      control={
        signedIn === undefined ? null : signedIn ? (
          mode === "settings" ? (
            <Button size="sm" variant="outline" disabled={signingIn} onClick={onSignIn}>
              {signingIn ? <Spinner /> : null}
              Sign in again
            </Button>
          ) : null
        ) : (
          <Button size="sm" disabled={signingIn} onClick={onSignIn}>
            {signingIn ? <Spinner /> : null}
            {copy.buttonLabel}
          </Button>
        )
      }
    />
  );
}

/**
 * Desktop onboarding & settings rows for importing or signing into Panther's embedded Google
 * Calendar/Meet (`panther-meetings`) and TitleCat Slack (`panther-slack`) browser sessions.
 */
export function WebAppSignInRows({ mode }: { readonly mode: "setup" | "settings" }) {
  const [status, setStatus] = useState<WebAppSignInStatus | null>(null);
  const [signingIn, setSigningIn] = useState<WebApp | null>(null);
  const [sources, setSources] = useState<ReadonlyArray<BrowserImportSource> | null>(null);
  const [importSource, setImportSource] = useState<BrowserImportSource | null>(null);
  const supported =
    isElectron &&
    window.desktopBridge?.getWebAppSignInStatus !== undefined &&
    window.desktopBridge?.signInWebApp !== undefined;
  const previewBridge = window.desktopBridge?.preview;
  const importSupported =
    supported &&
    previewBridge?.listBrowserImportSources !== undefined &&
    window.desktopBridge?.importWebAppCookies !== undefined;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads cookie sign-in status from Electron browser partitions on mount
  useEffect(() => {
    if (!supported) return;
    let cancelled = false;
    void window.desktopBridge
      ?.getWebAppSignInStatus?.()
      .then((next) => {
        if (!cancelled) setStatus(next);
      })
      .catch(() => {
        if (!cancelled) setStatus({ slack: false, google: false });
      });
    return () => {
      cancelled = true;
    };
  }, [supported]);

  if (!supported) return null;

  const signIn = (app: WebApp) => {
    if (signingIn !== null) return;
    setSigningIn(app);
    void window.desktopBridge
      ?.signInWebApp?.(app)
      .then((next) => {
        if (next) setStatus(next);
      })
      .catch(() => undefined)
      .finally(() => setSigningIn(null));
  };

  const loadSources = () => {
    if (!previewBridge) return;
    void previewBridge
      .listBrowserImportSources()
      .then(setSources)
      .catch(() => setSources((previous) => previous ?? []));
  };

  const refreshImportSource = async (
    sourceId: BrowserImportSource["id"],
  ): Promise<BrowserImportSource | undefined> => {
    if (!previewBridge) return undefined;
    try {
      const latest = await previewBridge.listBrowserImportSources();
      setSources(latest);
      return latest.find((source) => source.id === sourceId);
    } catch {
      return undefined;
    }
  };

  const runBrowserImport = async (
    source: BrowserImportSource,
    input: { readonly sourceProfileDirectory: string; readonly target: WizardTarget },
  ): Promise<ImportOutcome> => {
    const importer = window.desktopBridge?.importWebAppCookies;
    if (!importer) return { kind: "blocked", reason: "sessionUnavailable" };
    try {
      const target = toImportTarget(input.target);
      const response = await importer({
        sourceId: source.id,
        sourceProfileDirectory: input.sourceProfileDirectory,
        target,
      });
      setStatus(response.status);
      const targetName =
        IMPORT_TARGETS.find((candidate) => candidate.id === target)?.name ?? "Panther";
      return {
        kind: "imported",
        imported: response.result.imported,
        skipped: response.result.skipped,
        skippedDomains: response.result.skippedDomains,
        targetName,
      };
    } catch (cause) {
      const policyRefusal = importPolicyRefusal(cause);
      return policyRefusal !== undefined
        ? { kind: "blocked", reason: "readFailed", message: policyRefusal }
        : { kind: "blocked", reason: importFailureReason(cause) };
    }
  };

  const importableSources = (sources ?? []).filter(
    (source) =>
      source.unavailable !== "notInstalled" && source.unavailable !== "unsupportedPlatform",
  );
  const showImportRow =
    importSupported && (mode === "settings" || status === null || !status.google || !status.slack);

  return (
    <>
      {showImportRow ? (
        <SettingsRow
          title={
            <span className="inline-flex items-center gap-2">
              <DownloadIcon className="size-4 text-muted-foreground" />
              Import browser logins
            </span>
          }
          description="Copy your existing Google and Slack sessions from Chrome, Arc, Safari, or another browser. Skips re-signing in and works with passkey-only accounts."
          control={
            <Menu onOpenChange={(open) => open && loadSources()}>
              <MenuTrigger
                render={<Button size="sm" variant="outline" disabled={signingIn !== null} />}
              >
                Import from browser
              </MenuTrigger>
              <MenuPopup align="end">
                <MenuGroup>
                  <MenuGroupLabel>Copy Google &amp; Slack cookies from</MenuGroupLabel>
                  {sources === null ? (
                    <MenuItem disabled>Looking for browsers…</MenuItem>
                  ) : importableSources.length === 0 ? (
                    <MenuItem disabled>No supported browsers found</MenuItem>
                  ) : (
                    importableSources.map((source) => (
                      <MenuItem key={source.id} onClick={() => setImportSource(source)}>
                        {source.name}
                      </MenuItem>
                    ))
                  )}
                </MenuGroup>
              </MenuPopup>
            </Menu>
          }
        />
      ) : null}
      <AppSignInRow
        mode={mode}
        app="google"
        signedIn={status?.google}
        signingIn={signingIn === "google"}
        onSignIn={() => signIn("google")}
      />
      <AppSignInRow
        mode={mode}
        app="slack"
        signedIn={status?.slack}
        signingIn={signingIn === "slack"}
        onSignIn={() => signIn("slack")}
      />
      {importSource ? (
        <BrowserImportWizard
          source={importSource}
          destinationEnvironmentName="Panther"
          targetProfiles={IMPORT_TARGETS}
          canCreateProfile={false}
          onImport={(input) => runBrowserImport(importSource, input)}
          onRefreshSource={() => refreshImportSource(importSource.id)}
          onCheckFullDiskAccess={
            window.desktopBridge
              ? () => window.desktopBridge!.checkSystemPermission("full-disk-access")
              : undefined
          }
          onOpenFullDiskAccessSettings={async () => {
            await readLocalApi()
              ?.shell.openSystemSettings("full-disk-access")
              .catch(() => {
                toastManager.add({
                  type: "error",
                  title: "Could not open System Settings",
                  description: "Open Privacy & Security → Full Disk Access manually.",
                });
              });
          }}
          onClose={() => setImportSource(null)}
        />
      ) : null}
    </>
  );
}
