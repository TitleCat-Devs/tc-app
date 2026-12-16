import type { EnvironmentId, TitlecatCloneAccess } from "@t3tools/contracts";
import {
  TITLECAT_REMOTE_URL,
  TITLECAT_REPOSITORY,
  TITLECAT_REPOSITORY_URL,
  TITLECAT_SSH_REMOTE_URL,
} from "@t3tools/shared/forkBrand";
import { useEffect, useRef, useState } from "react";

import { InlineButton } from "../../components/ui/button";
import { readEnvironment, readPrimaryEnvironmentId } from "../../state/environments";
import { isLocalAgentHost } from "../connections/titlecatMcp";
import { onTitlecatSessionReset } from "../titlecat/titlecatSession";

type Status =
  | Exclude<TitlecatCloneAccess, "https" | "ssh" | "cancelled">
  | "checking"
  | "computer-required"
  | "waiting"
  | "sign-in-failed";

function localDesktop(id: EnvironmentId) {
  const host = readEnvironment(id);
  const bridge = window.desktopBridge;
  return bridge?.checkTitlecatCloneAccess &&
    id === readPrimaryEnvironmentId() &&
    host?.connection.phase === "connected" &&
    isLocalAgentHost(host) &&
    host.serverConfig?.environment.platform.os === bridge.getClientPlatform()
    ? bridge.checkTitlecatCloneAccess
    : undefined;
}

export function useTitlecatCloneAccess(requirePersonalAccess: boolean) {
  const [status, setStatus] = useState<Status | null>(null);
  const pending = useRef<(() => void) | null>(null);
  const clear = () => setStatus(null);
  const cancel = () => pending.current?.();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stop the native sign-in when setup closes or the workspace changes.
  useEffect(() => {
    const unsubscribe = onTitlecatSessionReset(() => {
      pending.current?.();
      setStatus(null);
    });
    return () => {
      unsubscribe();
      pending.current?.();
    };
  }, []);

  const check = async (id: EnvironmentId, signIn: boolean) => {
    const desktop = localDesktop(id);
    if (!desktop) {
      if (requirePersonalAccess) setStatus("computer-required");
      return requirePersonalAccess || signIn ? null : TITLECAT_REMOTE_URL;
    }
    const stop = () => {
      pending.current = null;
      void desktop("cancel").catch(() => undefined);
    };
    pending.current = stop;
    setStatus(signIn ? "waiting" : "checking");
    const result = await desktop(signIn ? "sign-in" : "check").catch(() => "unavailable" as const);
    const current = pending.current === stop && !!localDesktop(id);
    pending.current = null;
    clear();
    if (!current || result === "cancelled") return null;
    if (result === "https") return TITLECAT_REMOTE_URL;
    if (result === "ssh") return TITLECAT_SSH_REMOTE_URL;
    setStatus(signIn && result === "sign-in" ? "sign-in-failed" : result);
    return null;
  };
  return {
    status,
    check,
    canCheck: (id: EnvironmentId | null) => id !== null && localDesktop(id) !== undefined,
    cancel,
    clear,
  };
}

export function CloneAccessNotice({
  status,
  onSignIn,
  onCancel,
}: {
  readonly status: Status;
  readonly onSignIn: () => void;
  readonly onCancel: () => void;
}) {
  if (status === "checking" || status === "waiting") {
    return (
      <span role="status">
        {status === "checking"
          ? "Checking repository access…"
          : "Finish signing in to GitHub in your browser."}{" "}
        <InlineButton onClick={onCancel}>Cancel</InlineButton>
      </span>
    );
  }
  if (status === "sign-in") {
    return (
      <span>
        Use your GitHub account with read access to TitleCat.{" "}
        <InlineButton onClick={onSignIn}>Sign in to GitHub</InlineButton>
      </span>
    );
  }
  if (status === "computer-required") {
    return <span>Open Panther on your computer to check your GitHub access.</span>;
  }
  if (status === "sign-in-failed") {
    return (
      <span>
        Git couldn’t finish signing in. <InlineButton onClick={onSignIn}>Try again</InlineButton> or{" "}
        <InlineButton
          render={
            <a
              href="https://docs.github.com/en/get-started/git-basics/caching-your-github-credentials-in-git"
              target="_blank"
              rel="noopener noreferrer"
            />
          }
        >
          check GitHub setup
        </InlineButton>
        .
      </span>
    );
  }
  if (status === "install-git" || status === "install-helper") {
    const git = status === "install-git";
    const url = git
      ? "https://git-scm.com/downloads"
      : "https://github.com/git-ecosystem/git-credential-manager/releases/latest";
    return (
      <span>
        <InlineButton render={<a href={url} target="_blank" rel="noopener noreferrer" />}>
          {git ? "Install Git" : "Install Git Credential Manager"}
        </InlineButton>{" "}
        {git ? "and try again." : "to sign in through your browser, then try again."}
      </span>
    );
  }
  return status === "denied" ? (
    <span>
      Check your GitHub account or ask a TitleCat administrator for read access to{" "}
      <InlineButton
        render={<a href={TITLECAT_REPOSITORY_URL} target="_blank" rel="noopener noreferrer" />}
      >
        {TITLECAT_REPOSITORY}
      </InlineButton>
      .
    </span>
  ) : (
    <span>Couldn’t check GitHub access. Check your connection and try again.</span>
  );
}
