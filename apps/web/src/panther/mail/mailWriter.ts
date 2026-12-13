import { executeConnectedEnvironmentHttpRequest } from "@t3tools/client-runtime/state/environmentHttpAuth";
import { createEnvironmentCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type PantherMailWritingRequest,
  type PantherMailWritingResult,
} from "@t3tools/contracts";

import { connectionAtomRuntime } from "../../connection/runtime";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import {
  readEnvironment,
  readPrimaryEnvironmentId,
  usePrimaryEnvironment,
} from "../../state/environments";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";

const write = createEnvironmentCommand(connectionAtomRuntime, {
  label: "panther:mail:write",
  execute: (payload: PantherMailWritingRequest) =>
    executeConnectedEnvironmentHttpRequest({
      group: "pantherMail",
      method: "POST",
      timeoutMs: 125_000,
      url: (urls) => urls.write(),
      requestInit: { redirect: "error", cache: "no-store" },
      request: ({ client, headers }) => client.write({ headers, payload }),
    }),
});

export function useMailWriter() {
  const environment = usePrimaryEnvironment();
  const id = environment?.environmentId ?? null;
  const allowed = useEnvironmentScope(id, AuthOrchestrationOperateScope);
  const settings = environment?.serverConfig?.settings;
  if (!id || !allowed || !settings || environment?.connection.phase !== "connected") return null;
  const { instanceId, model } = settings.textGenerationModelSelection;
  const provider =
    settings.textGenerators[instanceId]?.label ??
    settings.providerInstances[instanceId]?.displayName ??
    instanceId;
  return {
    model: `${model} (${provider})`,
    generate: async (
      input: Pick<PantherMailWritingRequest, "instruction" | "draft">,
      signal: AbortSignal,
    ): Promise<PantherMailWritingResult> => {
      const current = () => {
        const target = readEnvironment(id)?.serverConfig?.settings.textGenerationModelSelection;
        return (
          !signal.aborted &&
          readPrimaryEnvironmentId() === id &&
          readEnvironmentScope(id, AuthOrchestrationOperateScope) &&
          target?.instanceId === instanceId &&
          target.model === model
        );
      };
      if (!current()) return { status: "unavailable" };
      const result = await runAtomCommand(
        appAtomRegistry,
        write,
        { environmentId: id, input: { ...input, instanceId, model } },
        { signal, reportDefect: false, reportFailure: false },
      );
      return current() && result._tag === "Success" ? result.value : { status: "failed" };
    },
  };
}
