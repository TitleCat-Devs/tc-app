import {
  BrowserImportFailureReason,
  type BrowserImportSource,
  type DesktopWebApp as WebApp,
  type DesktopWebAppSignInStatus,
} from "@t3tools/contracts";
import { TITLECAT_SLACK_HOSTNAME } from "@t3tools/shared/forkBrand";
import { CalendarIcon, CircleCheckIcon, DownloadIcon, HashIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import {
  BrowserImportWizard,
  type WizardTarget,
} from "../../components/settings/BrowserImportWizard";
import type { ImportOutcome } from "../../components/settings/browserImportWizard.logic";
import { SettingsRow, SettingsSection } from "../../components/settings/settingsLayout";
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
import { requestConfirmDialog } from "../../confirmDialog";
import { readLocalApi } from "../../localApi";
import { titlecatSessionId } from "../titlecat/titlecatAdmin";
import { titlecatSessionEpoch } from "../titlecat/titlecatSession";
import { forgetPantherWebview } from "../webview/pantherWebviewStore";

type LoginAction = { readonly app: WebApp; readonly kind: "sign-in" | "sign-out" };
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
    description: "One Google sign-in for the Calendar and Meet windows.",
    icon: <CalendarIcon className="size-4 text-muted-foreground" />,
    buttonLabel: "Sign in to Google",
  },
  slack: {
    title: "Slack app",
    description: `Open ${TITLECAT_SLACK_HOSTNAME} and join huddles inside Panther.`,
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
  app,
  signedIn,
  busy,
  onSignIn,
  onSignOut,
}: {
  readonly app: WebApp;
  readonly signedIn: boolean;
  readonly busy: LoginAction | null;
  readonly onSignIn: () => void;
  readonly onSignOut: (() => void) | null;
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
        signedIn ? (
          <span className="inline-flex items-center gap-1.5">
            <CircleCheckIcon className="size-3.5 text-success" />
            Signed in on this device
          </span>
        ) : null
      }
      control={
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={busy !== null}
            aria-label={signedIn ? `${copy.buttonLabel} again` : copy.buttonLabel}
            onClick={onSignIn}
          >
            {busy?.app === app && busy.kind === "sign-in" ? <Spinner /> : null}
            {signedIn ? "Sign in again" : copy.buttonLabel}
          </Button>
          {signedIn && onSignOut ? (
            <Button
              size="sm"
              variant="ghost-destructive"
              disabled={busy !== null}
              aria-label={`Sign out of ${copy.title} on this device`}
              onClick={onSignOut}
            >
              {busy?.app === app && busy.kind === "sign-out" ? <Spinner /> : null}
              Sign out
            </Button>
          ) : null}
        </div>
      }
    />
  );
}

/**
 * Desktop onboarding & settings rows for importing or signing into Panther's embedded Google
 * Calendar/Meet (`panther-meetings`) and TitleCat Slack (`panther-slack`) browser sessions.
 */
export function WebAppSignInRows({ mode }: { readonly mode: "setup" | "settings" }) {
  const [loginState, setStatus] = useState<DesktopWebAppSignInStatus | "loading" | "failed">(
    "loading",
  );
  const status = typeof loginState === "string" ? null : loginState;
  const checkFailed = loginState === "failed";
  const [busy, setBusy] = useState<LoginAction | null>(null);
  const [sources, setSources] = useState<ReadonlyArray<BrowserImportSource> | null>(null);
  const [importSource, setImportSource] = useState<BrowserImportSource | null>(null);
  const supported =
    window.desktopBridge?.getWebAppSignInStatus !== undefined &&
    window.desktopBridge?.signInWebApp !== undefined;
  const previewBridge = window.desktopBridge?.preview;
  const importSupported =
    supported &&
    previewBridge?.listBrowserImportSources !== undefined &&
    window.desktopBridge?.importWebAppCookies !== undefined;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads cookie sign-in status from Electron browser partitions on mount
  useEffect(() => {
    if (!supported || loginState !== "loading") return;
    let cancelled = false;
    void window.desktopBridge
      ?.getWebAppSignInStatus?.()
      .then((next) => {
        if (!cancelled) setStatus(next);
      })
      .catch(() => {
        if (!cancelled) setStatus("failed");
      });
    return () => {
      cancelled = true;
    };
  }, [supported, loginState]);

  if (!supported) return null;

  const signIn = (app: WebApp) => {
    if (busy !== null) return;
    setBusy({ app, kind: "sign-in" });
    void window.desktopBridge
      ?.signInWebApp?.(app)
      .then((next) => {
        if (next) setStatus(next);
      })
      .catch(() => {
        toastManager.add({
          type: "error",
          title: `Couldn't open ${ROW_COPY[app].title}. Try again.`,
        });
      })
      .finally(() => setBusy(null));
  };

  const signOut = async (app: WebApp, loginId: string) => {
    const clear = window.desktopBridge?.signOutWebApp;
    if (busy || !clear) return;
    const sessionId = titlecatSessionId();
    const epoch = titlecatSessionEpoch();
    const title = ROW_COPY[app].title;
    const consequence =
      app === "google"
        ? "This closes Calendar and ends any Meet calls in Panther."
        : "This closes Slack and ends any huddles in Panther.";
    setBusy({ app, kind: "sign-out" });
    try {
      const confirmed = await requestConfirmDialog(
        `Sign out of ${title} on this device? ${consequence} Your workspace connections, other apps and browser logins stay unchanged.`,
        { variant: "destructive" },
      );
      if (!confirmed || epoch !== titlecatSessionEpoch() || sessionId !== titlecatSessionId()) {
        setBusy(null);
        return;
      }
      const cleared = await clear({ app, loginId });
      if (cleared) {
        forgetPantherWebview(app === "google" ? "calendar" : "slack");
      } else {
        toastManager.add({
          type: "warning",
          title: "The login changed. Check the account and try again.",
        });
      }
      setStatus("loading");
    } catch {
      // The desktop may have closed a guest before failing to clear its storage.
      forgetPantherWebview(app === "google" ? "calendar" : "slack");
      setStatus("loading");
      toastManager.add({
        type: "error",
        title: `Couldn't finish signing out of ${title}. Try again.`,
      });
    }
    setBusy(null);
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
  const setup = mode === "setup";
  const showImportRow =
    importSupported && status !== null && (!setup || !status.google || !status.slack);
  if (setup && !showImportRow && !importSource) return null;
  const missingApp =
    status && status.google !== status.slack ? (status.google ? "slack" : "google") : null;

  return (
    <SettingsSection
      id="desktop-apps"
      title="Desktop apps"
      hideTitle={setup}
      description="These logins open Calendar, Meet and Slack inside Panther on this device. They’re separate from the permissions you grant to your workspace."
    >
      {status === null ? (
        <SettingsRow
          title={checkFailed ? "Couldn't check desktop logins" : "Checking desktop logins…"}
          control={
            checkFailed ? (
              <Button size="sm" variant="outline" onClick={() => setStatus("loading")}>
                Check again
              </Button>
            ) : (
              <Spinner />
            )
          }
        />
      ) : null}
      {showImportRow ? (
        <SettingsRow
          title={
            <span className="inline-flex items-center gap-2">
              <DownloadIcon className="size-4 text-muted-foreground" />
              {setup ? "Desktop apps" : "Browser logins"}
            </span>
          }
          description={
            setup
              ? missingApp
                ? `Use your browser login for ${ROW_COPY[missingApp].title} inside Panther, or sign in later.`
                : "Use your browser logins for Calendar, Meet and Slack inside Panther, or sign in later."
              : "Copy existing logins from a browser on this device, including accounts that use passkeys."
          }
          control={
            <Menu onOpenChange={(open) => open && loadSources()}>
              <MenuTrigger render={<Button size="sm" variant="outline" disabled={busy !== null} />}>
                Import from browser
              </MenuTrigger>
              <MenuPopup align="end">
                <MenuGroup>
                  <MenuGroupLabel>Copy login cookies from</MenuGroupLabel>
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
      {!setup && status
        ? (["google", "slack"] as const).map((app) => {
            const loginId = status.loginIds?.[app];
            return (
              <AppSignInRow
                key={app}
                app={app}
                signedIn={status[app]}
                busy={busy}
                onSignIn={() => signIn(app)}
                onSignOut={
                  loginId && window.desktopBridge?.signOutWebApp
                    ? () => void signOut(app, loginId)
                    : null
                }
              />
            );
          })
        : null}
      {importSource ? (
        <BrowserImportWizard
          source={importSource}
          destinationEnvironmentName="Panther"
          targetProfiles={
            setup && missingApp
              ? IMPORT_TARGETS.filter((target) => target.id === missingApp)
              : IMPORT_TARGETS
          }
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
    </SettingsSection>
  );
}
