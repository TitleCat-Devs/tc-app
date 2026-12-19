import { executeConnectedEnvironmentHttpRequest } from "@t3tools/client-runtime/state/environmentHttpAuth";
import { createEnvironmentQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";
import type { ThreadId } from "@t3tools/contracts";

import { connectionAtomRuntime } from "../../connection/runtime";

export const productionQuery = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "panther:production",
  staleTimeMs: 15_000,
  execute: ({
    threadId,
    workflowFor,
  }: {
    readonly threadId: ThreadId;
    readonly linkedRevision?: string;
    readonly workflowFor?: string;
  }) =>
    executeConnectedEnvironmentHttpRequest({
      group: "pantherProduction",
      method: "POST",
      timeoutMs: 65_000,
      url: (urls) => urls.read(),
      request: ({ client, headers }) =>
        client.read({
          headers,
          payload: workflowFor ? { threadId, includeWorkflows: true, workflowFor } : { threadId },
        }),
    }),
});
