import { type ComponentProps, useEffect, useState } from "react";

import { Button } from "../../components/ui/button";
import { resolvePantherConnectUrl } from "../titlecat/connectConfig";
import {
  getChromeTitlecatSession,
  isChromeTitlecatPermissionDenied,
  signInToChromeTitlecat,
  signOutOfChromeTitlecat,
  subscribeChromeTitlecatSession,
} from "./chromeTitlecatAccount";
import { chromeSidePanel } from "./runtime";

type SignInProps = {
  readonly variant?: ComponentProps<typeof Button>["variant"];
  readonly purpose?: "workspace";
};

export function ChromeTitlecatSignIn(props: SignInProps) {
  if (
    (!resolvePantherConnectUrl() && props.purpose !== "workspace") ||
    !chromeSidePanel()?.identity
  )
    return null;
  return <ChromeTitlecatAccountButton {...props} />;
}

function ChromeTitlecatAccountButton({ variant = "outline", purpose }: SignInProps) {
  const [session, setSession] = useState<Awaited<ReturnType<typeof getChromeTitlecatSession>>>();
  const [operation, setOperation] = useState<"signIn" | "signOut" | null>(null);
  const [error, setError] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Observe the Chrome profile’s account state in IndexedDB.
  useEffect(() => {
    let generation = 0;
    const update = () => {
      generation += 1;
      const current = generation;
      void getChromeTitlecatSession().then(
        (next) => {
          if (current === generation) setSession(next);
        },
        () => {
          if (current !== generation) return;
          setSession(null);
          setError("Couldn’t read this Chrome profile’s TitleCat sign-in.");
        },
      );
    };
    const unsubscribe = subscribeChromeTitlecatSession(update);
    update();
    return () => {
      generation += 1;
      unsubscribe();
    };
  }, []);

  const upgrading = !!session && !session.workspace;
  const showSignOut = !!session && purpose !== "workspace";
  const signingOut = showSignOut && !upgrading;
  const changeSignIn = async (signingOut: boolean) => {
    setOperation(signingOut ? "signOut" : "signIn");
    setError(null);
    try {
      if (signingOut) {
        if (!(await signOutOfChromeTitlecat())) {
          setError("Signed out in Chrome. TitleCat couldn’t revoke the session.");
        }
      } else {
        await signInToChromeTitlecat();
      }
    } catch (error) {
      setError(
        isChromeTitlecatPermissionDenied(error)
          ? error.message
          : signingOut
            ? "Couldn’t sign out of TitleCat. Try again."
            : upgrading || purpose === "workspace"
              ? "Couldn’t enable TitleCat workspace access. Try again."
              : "Couldn’t sign in with TitleCat. Try again or use a pairing link.",
      );
    }
    setOperation(null);
  };

  if (session === undefined || (purpose === "workspace" && session?.workspace)) return null;
  const action = signingOut
    ? "Sign out of TitleCat"
    : upgrading
      ? "Enable workspace access"
      : "Sign in with TitleCat";
  return (
    <div className="space-y-2">
      <div className="inline-flex flex-wrap items-center gap-1">
        <Button
          variant={variant}
          disabled={operation !== null}
          aria-busy={operation !== null}
          onClick={() => void changeSignIn(signingOut)}
        >
          {operation === "signIn"
            ? "Signing in…"
            : signingOut && operation === "signOut"
              ? "Signing out…"
              : action}
        </Button>
        {showSignOut && upgrading ? (
          <Button
            variant="ghost"
            disabled={operation !== null}
            onClick={() => void changeSignIn(true)}
          >
            {operation === "signOut" ? "Signing out…" : "Sign out"}
          </Button>
        ) : null}
      </div>
      {error && (
        <p role="alert" className="text-sm text-muted-foreground">
          {error}
        </p>
      )}
    </div>
  );
}
