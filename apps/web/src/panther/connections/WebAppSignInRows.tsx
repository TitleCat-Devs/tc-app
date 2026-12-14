import {
  BrowserImportFailureReason,
  type BrowserImportSource,
  type DesktopWebApp as WebApp,
} from "@t3tools/contracts";
import { TITLECAT_SLACK_HOSTNAME, TITLECAT_SLACK_WORKSPACE_URL } from "@t3tools/shared/forkBrand";
import { CalendarIcon, DownloadIcon, HashIcon, MonitorIcon, type LucideIcon } from "lucide-react";
import { useState } from "react";

import {
  BrowserImportWizard,
  type WizardTarget,
} from "../../components/settings/BrowserImportWizard";
import type { ImportOutcome } from "../../components/settings/browserImportWizard.logic";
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
import {
  forgetPantherWebview,
  pantherWebviewLoadUrl,
  usePantherWebviewStore,
} from "../webview/pantherWebviewStore";
import { ConnectionRow, ConnectionStatus } from "./ConnectionLayout";
import { openSignedInSlack, type DesktopLogins } from "./slackSignIn";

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
      readonly icon: LucideIcon;
      readonly buttonLabel: string;
      readonly browserUrl: string;
    }
  >
> = {
  google: {
    title: "Calendar & Google Meet",
    description: "Sign in separately to open Calendar and join Meet calls in Panther.",
    icon: CalendarIcon,
    buttonLabel: "Sign in to Google",
    browserUrl: "https://calendar.google.com/calendar/u/0/r",
  },
  slack: {
    title: "Slack app",
    description: `Open ${TITLECAT_SLACK_HOSTNAME} and join huddles inside Panther.`,
    icon: HashIcon,
    buttonLabel: "Sign in to Slack",
    browserUrl: TITLECAT_SLACK_WORKSPACE_URL,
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
  setup,
  busy,
  onSignIn,
  onSignOut,
}: {
  readonly app: WebApp;
  readonly signedIn: boolean;
  readonly setup: boolean;
  readonly busy: DesktopLogins["busy"];
  readonly onSignIn: () => void;
  readonly onSignOut: (() => void) | null;
}) {
  const copy = ROW_COPY[app];
  return (
    <ConnectionRow
      icon={copy.icon}
      title={copy.title}
      description={signedIn ? null : copy.description}
      status={
        signedIn ? <ConnectionStatus tone="ok">Login found on this device</ConnectionStatus> : null
      }
      control={
        setup && signedIn ? null : (
          <>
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
            {!signedIn ? (
              <Button
                size="sm"
                variant="ghost-muted"
                aria-label={`Open ${copy.title} in browser`}
                render={<a href={copy.browserUrl} target="_blank" rel="noreferrer" />}
              >
                Open in browser
              </Button>
            ) : null}
            {onSignOut ? (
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
          </>
        )
      }
    />
  );
}

export async function signOutWebApp(logins: DesktopLogins, app: WebApp, loginId: string) {
  const { busy, setBusy, setStatus } = logins;
  const clear = window.desktopBridge?.signOutWebApp;
  if (busy || !clear || logins.epoch !== titlecatSessionEpoch()) return;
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
    if (epoch !== titlecatSessionEpoch()) return;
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
    if (epoch !== titlecatSessionEpoch()) return;
    // The desktop may have closed a guest before failing to clear its storage.
    forgetPantherWebview(app === "google" ? "calendar" : "slack");
    setStatus("loading");
    toastManager.add({
      type: "error",
      title: `Couldn't finish signing out of ${title}. Try again.`,
    });
  }
  setBusy(null);
}

export function WebAppSignInRows({
  mode,
  logins,
  showSlack,
}: {
  readonly mode: "setup" | "settings";
  readonly logins: DesktopLogins;
  readonly showSlack: boolean;
}) {
  const { supported, status, checkFailed, busy, setBusy, setStatus } = logins;
  const [sources, setSources] = useState<ReadonlyArray<BrowserImportSource> | null>(null);
  const [importSource, setImportSource] = useState<BrowserImportSource | null>(null);
  const previewBridge = window.desktopBridge?.preview;
  const importSupported =
    supported &&
    previewBridge?.listBrowserImportSources !== undefined &&
    window.desktopBridge?.importWebAppCookies !== undefined;

  if (!supported) return null;

  const applyLogins = (next: NonNullable<DesktopLogins["status"]>) => {
    if (logins.epoch !== titlecatSessionEpoch()) return;
    setStatus(next);
    if (next.slack && status?.slack === false) openSignedInSlack();
    if (
      next.google &&
      status?.google === false &&
      usePantherWebviewStore.getState().activated.calendar
    ) {
      pantherWebviewLoadUrl("calendar", ROW_COPY.google.browserUrl);
    }
  };

  const signIn = (app: WebApp) => {
    if (busy !== null || logins.epoch !== titlecatSessionEpoch()) return;
    setBusy({ app, kind: "sign-in" });
    void window.desktopBridge
      ?.signInWebApp?.(app)
      .then((next) => {
        if (next) applyLogins(next);
      })
      .catch(() => {
        if (logins.epoch !== titlecatSessionEpoch()) return;
        toastManager.add({
          type: "error",
          title: `Couldn't open ${ROW_COPY[app].title}. Try again.`,
        });
      })
      .finally(() => setBusy(null));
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
    if (!importer || logins.epoch !== titlecatSessionEpoch())
      return { kind: "blocked", reason: "sessionUnavailable" };
    try {
      const target = toImportTarget(input.target);
      const response = await importer({
        sourceId: source.id,
        sourceProfileDirectory: input.sourceProfileDirectory,
        target,
      });
      applyLogins(response.status);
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
  const missingApp =
    status && status.google !== status.slack ? (status.google ? "slack" : "google") : null;

  return (
    <>
      {status === null ? (
        <ConnectionRow
          icon={MonitorIcon}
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
        <ConnectionRow
          icon={DownloadIcon}
          title={setup ? "Desktop apps" : "Browser logins"}
          description={
            <>
              {setup
                ? missingApp
                  ? `Use your browser login for ${ROW_COPY[missingApp].title} on this device.`
                  : "Use your browser logins for Calendar, Meet and Slack on this device."
                : "Copy logins for Calendar, Meet and Slack from a browser. Workspace permissions stay the same."}{" "}
              You may need to quit Chrome before importing.
            </>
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
      {status
        ? (showSlack ? (["google", "slack"] as const) : (["google"] as const)).map((app) => {
            const loginId = status.loginIds?.[app];
            return (
              <AppSignInRow
                key={app}
                app={app}
                signedIn={status[app]}
                setup={setup}
                busy={busy}
                onSignIn={() => signIn(app)}
                onSignOut={
                  !setup && loginId && window.desktopBridge?.signOutWebApp
                    ? () => void signOutWebApp(logins, app, loginId)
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
    </>
  );
}
