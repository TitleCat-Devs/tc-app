import { RegistryContext, useAtomValue } from "@effect/atom-react";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import { AuthSettingsWriteScope, type EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { Atom, AtomRegistry } from "effect/reactivity";
import { useContext, useEffect, useRef, useSyncExternalStore } from "react";

import { readEnvironment, useEnvironment, usePrimaryEnvironment } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope, useEnvironmentSessionState } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { isTitlecatSignedIn } from "../titlecat/titlecatAdmin";
import { onTitlecatSessionReset, titlecatSessionEpoch } from "../titlecat/titlecatSession";
import { useTitlecatSignedIn } from "../useTitlecatQuery";
import {
  finishAgentSetupIntent,
  readAutomaticAgentAccess,
  setAgentToolsDisconnected,
  useAgentSetupIntent,
} from "./agentSetupIntent";
import {
  agentToolsMessage,
  isLocalAgentHost,
  titlecatMcpPlan,
  titlecatSignIn,
} from "./titlecatMcp";

export { isLocalAgentHost } from "./titlecatMcp";

// Setup continues when the login screen closes. Keep only the current attempt's progress and safe error.
const setupAtom = Atom.make<{
  readonly environmentId: EnvironmentId;
  readonly epoch: number;
  readonly busy: boolean;
  readonly error: string | null;
} | null>(null).pipe(Atom.keepAlive);

function value<A>(result: AtomCommandResult<A, unknown>) {
  if (result._tag === "Failure") throw new Error();
  return result.value;
}

const quiet = { reportFailure: false, reportDefect: false };

export function useTitlecatGateway(environmentId: EnvironmentId) {
  const registry = useContext(RegistryContext);
  const environment = useEnvironment(environmentId);
  const epoch = useSyncExternalStore(onTitlecatSessionReset, titlecatSessionEpoch);
  const signedIn = useTitlecatSignedIn();
  const workspace = signedIn && isLocalAgentHost(environment);
  const config = environment?.serverConfig;
  const plan = config ? titlecatMcpPlan(config.settings, config.managedPolicy) : null;
  const canManage = useAtomValue(
    serverEnvironment.mcpGatewaySignInStart.permissionAtom(environmentId),
  );
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canEnable = canManage && (plan?.kind === "ready" || (plan?.kind === "enable" && canWrite));
  const save = useAtomCommand(serverEnvironment.updateSettings, quiet);
  const start = useAtomCommand(serverEnvironment.mcpGatewaySignInStart, quiet);
  const complete = useAtomCommand(serverEnvironment.mcpGatewaySignInComplete, quiet);
  const query = serverEnvironment.mcpGatewayServers({ environmentId, input: {} });
  const signIn = titlecatSignIn(
    {
      current: () => {
        const current = readEnvironment(environmentId);
        if (!canEnable || current?.connection.phase !== "connected" || !current.serverConfig)
          return false;
        if (workspace && (!isTitlecatSignedIn() || !isLocalAgentHost(current))) return false;
        const { settings, managedPolicy } = current.serverConfig;
        const next = titlecatMcpPlan(settings, managedPolicy);
        return next.kind === "ready" || (plan?.kind === "enable" && next.kind === "enable");
      },
      save: (patch) => save({ environmentId, input: { patch } }).then(value),
      servers: () => {
        registry.refresh(query);
        return Effect.runPromise(
          AtomRegistry.getResult(registry, query, { suspendOnWaiting: true }).pipe(
            Effect.timeout("30 seconds"),
          ),
        );
      },
      start: () =>
        start({ environmentId, input: { server: "titlecat" } }).then(
          (result) => value(result).authorizationUrl,
        ),
      complete: (callbackUrl) =>
        complete({ environmentId, input: { server: "titlecat", callbackUrl } }).then(value),
    },
    workspace,
    epoch,
  );

  const setup = useAtomValue(setupAtom);
  const progress =
    workspace && setup?.environmentId === environmentId && setup.epoch === epoch ? setup : null;
  const activate = (automatic = false) => {
    const active = registry.get(setupAtom);
    if (!workspace || !plan || !canEnable || (active?.busy && active.epoch === epoch)) return;
    if (
      automatic &&
      (!readAutomaticAgentAccess() || config?.settings.mcpServers.titlecat?.enabled === false)
    )
      return;
    const run = { environmentId, epoch, busy: true, error: null };
    registry.set(setupAtom, run);
    const settle = (error: string | null) => {
      if (registry.get(setupAtom) !== run || titlecatSessionEpoch() !== epoch) return;
      if (!automatic && error === null) setAgentToolsDisconnected(false);
      registry.set(setupAtom, { ...run, busy: false, error });
    };
    void signIn.begin(plan).then(
      () => settle(null),
      (error: unknown) => settle(agentToolsMessage(error)),
    );
  };
  return { workspace, plan, canEnable, query, signIn, progress, activate };
}

export function PantherAgentSetup() {
  const intent = useAgentSetupIntent();
  const primary = usePrimaryEnvironment();
  return intent !== null &&
    primary?.connection.phase === "connected" &&
    isLocalAgentHost(primary) ? (
    <ActivateOnce environmentId={primary.environmentId} intent={intent} />
  ) : null;
}

function ActivateOnce({
  environmentId,
  intent,
}: {
  readonly environmentId: EnvironmentId;
  readonly intent: string;
}) {
  const { workspace, plan, activate } = useTitlecatGateway(environmentId);
  const { data: session } = useEnvironmentSessionState(environmentId);
  const attempted = useRef<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- consume one approved login once the local environment and its permissions arrive
  useEffect(() => {
    if (!workspace || !plan || !session?.authenticated || attempted.current === intent) return;
    attempted.current = intent;
    finishAgentSetupIntent(intent);
    activate(true);
  }, [workspace, plan, session, intent, activate]);
  return null;
}
