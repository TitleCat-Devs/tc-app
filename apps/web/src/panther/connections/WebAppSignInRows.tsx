import { TITLECAT_SLACK_HOSTNAME } from "@t3tools/shared/forkBrand";
import { CalendarIcon, CircleCheckIcon, HashIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { SettingsRow } from "../../components/settings/settingsLayout";
import { Button } from "../../components/ui/button";
import { Spinner } from "../../components/ui/spinner";
import { isElectron } from "../../env";

interface WebAppSignInStatus {
  readonly slack: boolean;
  readonly google: boolean;
}

type WebApp = "google" | "slack";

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
 * Desktop onboarding & settings rows for signing into Panther's embedded Google Calendar/Meet
 * (`panther-meetings`) and TitleCat Slack (`panther-slack`) browser sessions.
 */
export function WebAppSignInRows({ mode }: { readonly mode: "setup" | "settings" }) {
  const [status, setStatus] = useState<WebAppSignInStatus | null>(null);
  const [signingIn, setSigningIn] = useState<WebApp | null>(null);
  const supported =
    isElectron &&
    window.desktopBridge?.getWebAppSignInStatus !== undefined &&
    window.desktopBridge?.signInWebApp !== undefined;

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

  return (
    <>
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
    </>
  );
}
