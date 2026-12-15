import { useAtomValue } from "@effect/atom-react";
import { managedRelaySessionAtom } from "@t3tools/client-runtime/relay";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  AuthRelayConfigureScope,
  AuthRelayReadScope,
  AuthRelayWriteScope,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { useEffect } from "react";

import { linkEnvironment, readLinkState } from "../../cloud/linkEnvironmentAtoms";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import {
  readEnvironment,
  readPrimaryEnvironmentId,
  usePrimaryEnvironment,
} from "../../state/environments";
import { relayEnvironmentDiscovery } from "../../state/relay";
import {
  readEnvironmentScope,
  readPreparedConnection,
  useEnvironmentScope,
  usePreparedConnection,
} from "../../state/session";
import { isLocalAgentHost } from "../connections/titlecatMcp";
import { autoLinkAction, autoLinkAttempt } from "./autoLinkState";
import { resolvePantherConnectUrl } from "./connectConfig";
import { titlecatSessionId } from "./titlecatAdmin";

const markerPrefix = "panther:connect:auto-link:";
const quiet = { reportFailure: false, reportDefect: false };

export function PantherAutoLinkEnvironment() {
  const primary = usePrimaryEnvironment();
  const local =
    primary?.connection.phase === "connected" && isLocalAgentHost(primary) ? primary : null;
  const environmentId = local?.environmentId ?? null;
  const localTarget = local?.entry.target ?? null;
  const prepared = usePreparedConnection(environmentId);
  const localTransport =
    prepared._tag === "Some" && isLocalAgentHost({ entry: { target: prepared.value.target } });
  const session = useAtomValue(managedRelaySessionAtom);
  const relayUrl = resolvePantherConnectUrl();
  const canRead = useEnvironmentScope(environmentId, AuthRelayReadScope);
  const canWrite = useEnvironmentScope(environmentId, AuthRelayWriteScope);
  const canConfigure = useEnvironmentScope(environmentId, AuthRelayConfigureScope);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- enroll the verified local host when its owner session and permissions are ready
  useEffect(() => {
    const login = titlecatSessionId();
    if (
      !environmentId ||
      !localTransport ||
      !login ||
      !session ||
      !relayUrl ||
      !canRead ||
      !canWrite ||
      !canConfigure
    )
      return;
    const { accountId } = session;
    if (!/^titlecat:[1-9]\d*$/u.test(accountId)) return;
    const controller = new AbortController();
    const target = { environmentId };
    const storageKey = markerPrefix + environmentId;
    const pending = autoLinkAttempt({ accountId, relayUrl });

    const isCurrent = () => {
      if (
        controller.signal.aborted ||
        titlecatSessionId() !== login ||
        appAtomRegistry.get(managedRelaySessionAtom) !== session ||
        readPrimaryEnvironmentId() !== environmentId
      )
        return false;
      const current = readEnvironment(environmentId);
      const prepared = readPreparedConnection(environmentId);
      return (
        current?.connection.phase === "connected" &&
        current.entry.target === localTarget &&
        isLocalAgentHost(current) &&
        prepared !== null &&
        isLocalAgentHost({ entry: { target: prepared.target } }) &&
        readEnvironmentScope(environmentId, AuthRelayReadScope) &&
        readEnvironmentScope(environmentId, AuthRelayWriteScope) &&
        readEnvironmentScope(environmentId, AuthRelayConfigureScope)
      );
    };

    const attempt = async (signal: AbortSignal) => {
      const marker = localStorage.getItem(storageKey);
      if (marker === "observed" || !isCurrent()) return;
      const options = { ...quiet, signal };
      const state = await runAtomCommand(appAtomRegistry, readLinkState, { target }, options);
      if (!isCurrent()) return;
      if (state._tag !== "Success" || state.value === null)
        throw new Error("Could not check the Panther link.");
      const { linked } = state.value;
      const enrollment = { accountId, relayUrl, marker };
      const action = autoLinkAction(state.value, enrollment);
      if (action === "remember") {
        localStorage.setItem(storageKey, "observed");
        return;
      }
      if (action !== "link") return;

      const token = await Effect.runPromise(session.readClerkToken(), { signal });
      if (!isCurrent()) return;
      if (!token) throw new Error("Could not authorize the Panther link.");
      localStorage.setItem(storageKey, pending);
      const result = await runAtomCommand(
        appAtomRegistry,
        linkEnvironment,
        {
          target,
          clerkToken: token,
          automatic: {
            relayUrl,
            accountId,
            isCurrent,
            canLink: (current) =>
              current.linked === linked && autoLinkAction(current, enrollment) === "link",
          },
        },
        options,
      );
      if (!isCurrent()) return;
      if (result._tag !== "Success") throw new Error("Could not finish the Panther link.");
      localStorage.setItem(storageKey, "observed");
      void runAtomCommand(
        appAtomRegistry,
        relayEnvironmentDiscovery.refreshAfterMutation,
        undefined,
        options,
      );
    };

    const run = Effect.tryPromise({
      try: (signal) =>
        navigator.locks
          ? navigator.locks.request(storageKey, { signal }, () => attempt(signal))
          : attempt(signal),
      catch: () => undefined,
    }).pipe(Effect.retry({ times: 2, schedule: Schedule.exponential("2 seconds") }), Effect.ignore);
    void Effect.runPromise(run, { signal: controller.signal }).catch(() => undefined);
    return () => controller.abort();
  }, [
    environmentId,
    localTarget,
    localTransport,
    session,
    relayUrl,
    canRead,
    canWrite,
    canConfigure,
  ]);

  return null;
}
