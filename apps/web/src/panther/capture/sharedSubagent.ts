import { threadKey } from "@t3tools/client-runtime/state/entities";
import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import type { OrchestrationV2ThreadShell, ScopedThreadRef, ThreadId } from "@t3tools/contracts";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { orchestrationEnvironment } from "../../state/orchestration";
import { environmentThreadShells } from "../../state/threads";
import { isPrivateItemSession, isPrivateWithdrawalPending } from "./threadVisibility";

export function sharedSubagentScope(root: ScopedThreadRef, signal: AbortSignal) {
  let older: Promise<ReadonlyMap<ThreadId, OrchestrationV2ThreadShell>> | undefined;
  let family: ReadonlyMap<ThreadId, OrchestrationV2ThreadShell> | undefined;

  function read(path: readonly ThreadId[]) {
    if (!path.length) return root;
    const hidden = appAtomRegistry.get(environmentThreadShells.hiddenThreadKeysAtom);
    const seen = new Set([root.threadId]);
    let parent = root;
    for (const threadId of path) {
      if (seen.has(threadId)) return;
      seen.add(threadId);
      const child = { environmentId: root.environmentId, threadId };
      if (
        hidden.has(threadKey(child)) ||
        isPrivateItemSession(child) ||
        isPrivateWithdrawalPending(child)
      )
        return;
      const current = appAtomRegistry.get(environmentThreadShells.quietThreadShellAtom(child));
      const shell = current ?? family?.get(threadId);
      if (
        !shell ||
        shell.deletedAt ||
        shell.id !== threadId ||
        shell.lineage.relationshipToParent !== "subagent" ||
        shell.lineage.parentThreadId !== parent.threadId
      )
        return;
      parent = child;
    }
    return parent;
  }

  async function resolve(path: readonly ThreadId[]) {
    const known = read(path);
    if (known || family) return known;
    // Older settled threads can fall out of the shell. Read the published root's family,
    // never the requested id, then check every parent-to-child relationship.
    older ??= executeAtomQuery(
      appAtomRegistry,
      orchestrationEnvironment.threadFamily({
        environmentId: root.environmentId,
        input: { threadId: root.threadId },
      }),
      { signal, refresh: true, reportDefect: false, reportFailure: false },
    ).then((result) => {
      if (result._tag !== "Success") throw new Error("Couldn’t load the shared thread’s family");
      return new Map(result.value.threads.map((thread) => [thread.id, thread]));
    });
    family = await older;
    signal.throwIfAborted();
    return read(path);
  }

  return { read, resolve };
}
