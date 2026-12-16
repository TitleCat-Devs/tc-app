import { managedRelaySessionAtom, setManagedRelaySession } from "@t3tools/client-runtime/relay";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { cleanUpManagedRelayAccount } from "../../cloud/managedAuth";
import {
  getChromeTitlecatSession,
  subscribeChromeTitlecatSession,
} from "../chrome-extension/chromeTitlecatAccount";
import {
  getChromeManagedRelayAssertion,
  pantherRelayAccountId,
  resolveChromeRelayAccount,
} from "../chrome-extension/managedConnectorAuth";
import { chromeSidePanel } from "../chrome-extension/runtime";
import { resolvePantherConnectUrl } from "./connectConfig";
import { requestTitlecat, subscribeTitlecatAuth, titlecatSessionId } from "./titlecatAdmin";

const rememberedAccount = "panther:connect-account";

interface AccountSession {
  readonly id: string;
  readonly readAssertion: (signal?: AbortSignal) => Promise<string | null>;
}

async function currentAccount(chrome: boolean): Promise<AccountSession | null> {
  if (chrome) {
    const session = await getChromeTitlecatSession();
    return (
      session && {
        id: session.id,
        readAssertion: (signal) => getChromeManagedRelayAssertion(session.id, signal),
      }
    );
  }
  const id = titlecatSessionId();
  if (!id) return null;
  return {
    id,
    readAssertion: async (signal) => {
      if (titlecatSessionId() !== id) return null;
      const grant = await requestTitlecat<{ readonly access_token?: unknown }>(
        "/api/panther-connect/token",
        { method: "POST", body: {}, signal: signal ?? AbortSignal.timeout(15_000) },
      );
      return titlecatSessionId() === id && typeof grant.access_token === "string"
        ? grant.access_token
        : null;
    },
  };
}

export function startPantherConnectSession() {
  const relay = resolvePantherConnectUrl();
  if (!relay) return;
  const audience = new URL(relay).origin;
  const chrome = chromeSidePanel() !== null;
  let cancel: AbortController | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let queue = Promise.resolve();
  let activeLocalId: string | null = null;

  function refresh() {
    if (retry !== undefined) clearTimeout(retry);
    cancel?.abort();
    const abort = new AbortController();
    cancel = abort;
    queue = queue
      .catch(() => undefined)
      .then(async () => {
        const session = await currentAccount(chrome);
        abort.signal.throwIfAborted();
        if (session?.id === activeLocalId && appAtomRegistry.get(managedRelaySessionAtom)) return;
        activeLocalId = null;
        setManagedRelaySession(appAtomRegistry, null);
        const previous = localStorage.getItem(rememberedAccount);
        if (!session) {
          if (previous) {
            await cleanUpManagedRelayAccount();
            localStorage.removeItem(rememberedAccount);
          }
          return;
        }
        const accountId = chrome
          ? await resolveChromeRelayAccount(session.id, audience, abort.signal)
          : await session
              .readAssertion(abort.signal)
              .then((assertion) => (assertion ? pantherRelayAccountId(assertion, audience) : null));
        abort.signal.throwIfAborted();
        if (!accountId) throw new Error("Panther Connect is waiting for TitleCat sign-in.");
        if (previous && previous !== accountId) await cleanUpManagedRelayAccount();
        abort.signal.throwIfAborted();
        localStorage.setItem(rememberedAccount, accountId);
        activeLocalId = session.id;
        setManagedRelaySession(appAtomRegistry, {
          accountId,
          readClerkToken: async () => {
            const token = await session.readAssertion();
            return token && pantherRelayAccountId(token, audience) === accountId ? token : null;
          },
        });
      })
      .catch(() => {
        if (!abort.signal.aborted) retry = setTimeout(refresh, 15_000);
      });
  }

  const accountChanged = () => {
    activeLocalId = null;
    setManagedRelaySession(appAtomRegistry, null);
    refresh();
  };
  if (chrome) subscribeChromeTitlecatSession(accountChanged);
  else subscribeTitlecatAuth(accountChanged);
  refresh();
}
