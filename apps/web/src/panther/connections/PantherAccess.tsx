import { useRouter } from "@tanstack/react-router";
import { useLayoutEffect, useState, useSyncExternalStore, type ReactNode } from "react";

import { ElectronBrowserHost } from "../../browser/ElectronBrowserHost";
import { Button } from "../../components/ui/button";
import { Spinner } from "../../components/ui/spinner";
import { ToastProvider } from "../../components/ui/toast";
import { useGranolaAgentReads } from "../granola/granolaAgent";
import { PantherAutoLinkEnvironment } from "../titlecat/autoLinkEnvironment";
import { subscribeTitlecatAuth, titlecatSessionId } from "../titlecat/titlecatAdmin";
import { PantherWebviewHost } from "../webview/PantherWebviewHost";
import { useWorkBrowserProfile } from "../work-browser/workBrowserProfile";
import { useTitlecatSignOut } from "./DisconnectAgentTools";
import { PantherAgentSetup } from "./PantherAgentSetup";
import { PantherEntry, TitlecatSignIn } from "./TitlecatSignIn";
import { useConnections } from "./connections";

export interface PantherRouterContext {
  readonly startWorkspace?: () => () => void;
}

export function PantherAccess({ children }: { readonly children: ReactNode }) {
  const session = useSyncExternalStore(subscribeTitlecatAuth, titlecatSessionId);
  // Sign-out can still raise a warning if TitleCat could not confirm revocation.
  if (!session)
    return (
      <ToastProvider>
        <TitlecatSignIn />
      </ToastProvider>
    );
  return <VerifyEmployee key={session}>{children}</VerifyEmployee>;
}

function VerifyEmployee({ children }: { readonly children: ReactNode }) {
  const account = useConnections();
  useWorkBrowserProfile();
  const signOut = useTitlecatSignOut();
  // A transient provider check must not unmount open drafts. The login key resets on every account change.
  const [verified, setVerified] = useState(false);
  const ready = account.status === "ready" && Boolean(account.data.employee.trim());
  const denied =
    account.status === "error" && (account.httpStatus === 401 || account.httpStatus === 403);
  const allowed =
    ready || (verified && !denied && (account.status === "loading" || account.status === "error"));
  if (verified !== allowed) setVerified(allowed);

  if (allowed) return <Workspace>{children}</Workspace>;
  if (account.status === "loading") {
    return (
      <PantherEntry>
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner /> Checking your TitleCat account…
        </p>
      </PantherEntry>
    );
  }
  return (
    <PantherEntry>
      <h1 className="text-balance text-xl font-semibold tracking-tight">
        {denied ? "This account can’t open Panther" : "Couldn’t verify your TitleCat account"}
      </h1>
      <p role="alert" className="mt-2 text-pretty text-sm text-muted-foreground">
        {denied
          ? "Sign out to use a different work account."
          : "Check your connection and try again."}
      </p>
      <div className="mt-5 flex flex-wrap justify-center gap-2">
        <Button onClick={account.reload} variant={denied ? "outline" : "default"}>
          Try again
        </Button>
        <Button onClick={signOut} variant={denied ? "default" : "ghost-muted"}>
          Sign out
        </Button>
      </div>
    </PantherEntry>
  );
}

function Workspace({ children }: { readonly children: ReactNode }) {
  const start = useRouter().options.context?.startWorkspace;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribe to workspace shortcuts and notifications only while an employee is verified
  useLayoutEffect(() => start?.(), [start]);
  useGranolaAgentReads();
  return (
    <>
      <PantherAgentSetup />
      <PantherAutoLinkEnvironment />
      {children}
      <ElectronBrowserHost />
      <PantherWebviewHost />
    </>
  );
}
