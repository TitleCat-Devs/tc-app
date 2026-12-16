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
  readonly purpose?: "records";
};

export function ChromeTitlecatSignIn(props: SignInProps) {
  if ((!resolvePantherConnectUrl() && props.purpose !== "records") || !chromeSidePanel()?.identity)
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

  const signingOut = session !== null && session !== undefined && purpose !== "records";
  const changeSignIn = async () => {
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
            : purpose === "records"
              ? "Couldn’t authorize TitleCat records. Try again."
              : "Couldn’t sign in with TitleCat. Try again or use a pairing link.",
      );
    }
    setOperation(null);
  };

  if (session === undefined || (purpose === "records" && session?.records)) return null;
  return (
    <div className="space-y-2">
      <Button
        variant={variant}
        disabled={operation !== null}
        aria-busy={operation !== null}
        onClick={() => void changeSignIn()}
      >
        {operation === "signOut"
          ? "Signing out…"
          : operation === "signIn"
            ? "Signing in…"
            : signingOut
              ? "Sign out of TitleCat"
              : session
                ? "Allow access to TitleCat records"
                : "Sign in with TitleCat"}
      </Button>
      {error && (
        <p role="alert" className="text-sm text-muted-foreground">
          {error}
        </p>
      )}
    </div>
  );
}
