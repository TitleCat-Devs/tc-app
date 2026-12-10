import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  CommandId,
  type EnvironmentId,
  isProviderAvailable,
  isProviderTextGenerationCapable,
  type MessageId,
  type ModelSelection,
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2Command,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadShell,
  type ProviderInstanceId,
  resolveProjectProviderInstanceEnabled,
  type ServerProvider,
  type ServerSettings,
  textGeneratorForSelection,
  type ThreadId,
  WS_METHODS,
} from "@t3tools/contracts";
import { fallbackTextGenerationModelSelection } from "@t3tools/shared/serverSettings";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";

import { connectionAtomRuntime } from "../../connection/runtime";
import { newMessageId, newThreadId, randomUUID } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { readEnvironment, readEnvironmentProviders } from "../../state/environments";
import { environmentThreadStateAtom, threadEnvironment } from "../../state/threads";
import {
  BRIEF_THREAD_TAG,
  buildBriefPrompt,
  isBriefThread,
  PANTHER_BRIEF_OUTPUT_SCHEMA,
  type PantherBrief,
  type PantherBriefInput,
  readBrief,
} from "./briefPrompt";

const RETENTION_MS = 7 * 86_400_000;
const MAX_KEPT_THREADS = 50;
const SWEEP_INTERVAL_MS = 6 * 3_600_000;
const BRIEF_TIMEOUT_MS = 5 * 60_000;

/** The thread that wrote a brief, while it is kept. */
export interface BriefSession {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly at: number;
}

export type BriefRun =
  | { readonly _tag: "brief"; readonly brief: PantherBrief; readonly session: BriefSession }
  | { readonly _tag: "unavailable" }
  | { readonly _tag: "failed" }
  | { readonly _tag: "aborted" };

const ensureScratchCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:panther:brief-scratch",
  tag: WS_METHODS.projectsEnsureScratch,
});
const launchCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:panther:brief-launch",
  tag: ORCHESTRATION_V2_WS_METHODS.launchThread,
});
const dispatchCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:panther:brief-dispatch",
  tag: ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
});
const archivedThreadsCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:panther:brief-archived-threads",
  tag: ORCHESTRATION_V2_WS_METHODS.getArchivedShellSnapshot,
});

const newCommandId = () => CommandId.make(randomUUID());

export const isBriefSessionKept = (session: BriefSession, now = Date.now()) =>
  now - session.at < RETENTION_MS;

/**
 * The model text generation uses, as the server's TextGeneration would pick it: the configured
 * one, else the first ready provider's text model. API-only text generators cannot run a thread.
 */
function briefModelSelection(
  settings: ServerSettings,
  providers: ReadonlyArray<ServerProvider>,
): ModelSelection | null {
  const usable = (instanceId: ProviderInstanceId, model: string) => {
    if (textGeneratorForSelection(settings, instanceId) !== undefined) return false;
    if (!resolveProjectProviderInstanceEnabled(settings, null, instanceId)) return false;
    const provider = providers.find((candidate) => candidate.instanceId === instanceId);
    return (
      provider !== undefined &&
      provider.enabled &&
      provider.installed &&
      provider.auth.status !== "unauthenticated" &&
      provider.status !== "error" &&
      isProviderAvailable(provider) &&
      isProviderTextGenerationCapable(provider) &&
      provider.models.find((candidate) => candidate.slug === model)?.supportsTextGeneration !==
        false
    );
  };
  const configured = settings.textGenerationModelSelection;
  if (usable(configured.instanceId, configured.model)) return configured;
  return fallbackTextGenerationModelSelection(
    settings.providerInstances,
    (instanceId, _driver, model) => usable(instanceId, model),
    { defaultModelSelection: settings.defaultModelSelection },
  );
}

const dispatch = (environmentId: EnvironmentId, command: OrchestrationV2Command) =>
  runAtomCommand(
    appAtomRegistry,
    dispatchCommand,
    { environmentId, input: command },
    {
      reportFailure: false,
    },
  );

const archive = (environmentId: EnvironmentId, threadId: ThreadId) =>
  dispatch(environmentId, { type: "thread.archive", commandId: newCommandId(), threadId });

const TERMINAL_RUN = new Set<OrchestrationV2Run["status"]>([
  "completed",
  "interrupted",
  "failed",
  "cancelled",
  "rolled_back",
]);

type RunWait =
  | { readonly _tag: "done"; readonly run: OrchestrationV2Run; readonly reply: string | undefined }
  | { readonly _tag: "stuck" }
  | { readonly _tag: "aborted" };

/** Follows the thread until the run for `messageId` ends, takes too long, or is abandoned. */
function waitForRun(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  messageId: MessageId,
  signal: AbortSignal,
): Promise<RunWait> {
  return new Promise((resolve) => {
    let done = false;
    const answered = new Set<string>();
    let unsubscribe: (() => void) | undefined;
    const finish = (result: RunWait) => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      unsubscribe?.();
      resolve(result);
    };
    const onAbort = () => finish({ _tag: "aborted" });
    const timer = window.setTimeout(() => finish({ _tag: "stuck" }), BRIEF_TIMEOUT_MS);
    signal.addEventListener("abort", onAbort);
    unsubscribe = appAtomRegistry.subscribe(
      environmentThreadStateAtom(environmentId, threadId),
      (result) => {
        if (!AsyncResult.isSuccess(result)) return;
        if (result.value.status === "deleted") return finish({ _tag: "stuck" });
        const projection = Option.getOrUndefined(result.value.data);
        const run = projection?.runs.find((candidate) => candidate.userMessageId === messageId);
        if (projection === undefined || run === undefined) return;
        if (TERMINAL_RUN.has(run.status)) {
          const reply = projection.messages.findLast(
            (message) => message.runId === run.id && message.role === "assistant",
          )?.text;
          return finish({ _tag: "done", run, reply });
        }
        // No one answers a brief's approvals or questions: turn them down so the agent goes on
        // to submit, as models sometimes reach for another tool first (Codex: delegate_task).
        for (const request of projection.runtimeRequests) {
          if (request.status !== "pending" || answered.has(request.id)) continue;
          answered.add(request.id);
          void dispatch(
            environmentId,
            request.kind === "user_input"
              ? {
                  type: "thread.user-input.dismiss",
                  commandId: newCommandId(),
                  threadId,
                  requestId: request.id,
                }
              : {
                  type: "runtime-request.respond",
                  commandId: newCommandId(),
                  threadId,
                  requestId: request.id,
                  decision: "decline",
                  feedback: "This brief runs unattended. Use no other tools: submit the brief now.",
                },
          );
        }
      },
      { immediate: true },
    );
    if (done) unsubscribe();
  });
}

/**
 * Writes a brief of `item` in an ordinary T3 thread in the environment's No project, so it gets
 * an empty folder and the user's own provider. The thread is tagged, snoozed while it runs (no
 * completion notification, off the active list), archived once read, and deleted after a while.
 */
export async function runBriefThread(
  item: PantherBriefInput,
  environmentId: EnvironmentId,
  signal: AbortSignal,
): Promise<BriefRun> {
  const settings = readEnvironment(environmentId)?.serverConfig?.settings;
  const modelSelection =
    settings === undefined
      ? null
      : briefModelSelection(settings, readEnvironmentProviders(environmentId) ?? []);
  if (modelSelection === null) return { _tag: "unavailable" };

  const scratch = await runAtomCommand(
    appAtomRegistry,
    ensureScratchCommand,
    { environmentId, input: {} },
    { reportFailure: false, signal },
  );
  if (signal.aborted) return { _tag: "aborted" };
  if (scratch._tag === "Failure") return { _tag: "failed" };

  const threadId = newThreadId();
  const launched = await runAtomCommand(
    appAtomRegistry,
    launchCommand,
    {
      environmentId,
      input: {
        commandId: newCommandId(),
        threadId,
        projectId: scratch.value.projectId,
        title: `Brief: ${item.title.trim() || item.kind}`.slice(0, 80),
        modelSelection,
        runtimeMode: "approval-required",
        interactionMode: "default",
        workspaceStrategy: { type: "root" },
      },
    },
    { reportFailure: false },
  );
  if (launched._tag === "Failure") return { _tag: "failed" };

  await dispatch(environmentId, {
    type: "thread.tag.set",
    commandId: newCommandId(),
    threadId,
    tag: BRIEF_THREAD_TAG,
    tagged: true,
  });
  const messageId = newMessageId();
  const sent = signal.aborted
    ? null
    : await dispatch(environmentId, {
        type: "message.dispatch",
        commandId: newCommandId(),
        createdBy: "user",
        creationSource: "web",
        threadId,
        messageId,
        text: buildBriefPrompt(item),
        attachments: [],
        outputSchema: PANTHER_BRIEF_OUTPUT_SCHEMA,
        dispatchMode: { type: "start_immediately" },
      });
  if (sent === null || sent._tag === "Failure") {
    void archive(environmentId, threadId);
    return { _tag: sent === null ? "aborted" : "failed" };
  }
  // Sending a message wakes a snoozed thread, so the snooze follows it.
  void dispatch(environmentId, {
    type: "thread.snooze",
    commandId: newCommandId(),
    threadId,
    snoozedUntil: new Date(Date.now() + 86_400_000).toISOString(),
  });

  const wait = await waitForRun(environmentId, threadId, messageId, signal);
  if (wait._tag !== "done") {
    await runAtomCommand(
      appAtomRegistry,
      threadEnvironment.interruptTurn,
      { environmentId, input: { threadId } },
      { reportFailure: false },
    );
  }
  // Someone watching the brief being written keeps it as an ordinary session; archiving it would
  // pull the open thread out from under them. Thread routes carry the id in the URL on every client.
  if (window.location.href.includes(threadId)) {
    void adoptBriefSession({ environmentId, threadId, at: Date.now() });
  } else {
    void archive(environmentId, threadId).then(() => sweepBriefThreads(environmentId));
  }
  if (wait._tag === "aborted") return { _tag: "aborted" };
  const brief = wait._tag === "done" ? readBrief(wait.run.output?.value, wait.reply) : undefined;
  return brief === undefined
    ? { _tag: "failed" }
    : { _tag: "brief", brief, session: { environmentId, threadId, at: Date.now() } };
}

const ACTIVE_THREAD = new Set<OrchestrationV2ThreadShell["status"]>([
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
]);
const lastSweep = new Map<EnvironmentId, number>();

/**
 * Archives brief threads a closed app left behind and deletes archived ones past the retention
 * window or cap. Runs at most every few hours per environment.
 */
async function sweepBriefThreads(environmentId: EnvironmentId) {
  const now = Date.now();
  if (now - (lastSweep.get(environmentId) ?? 0) < SWEEP_INTERVAL_MS) return;
  lastSweep.set(environmentId, now);
  const live = appAtomRegistry.get(threadEnvironment.snapshotAtom(environmentId))?.threads ?? [];
  for (const thread of live) {
    // A finished one has nothing left to write; a running one may be another device's.
    if (isBriefThread(thread) && thread.archivedAt === null && !ACTIVE_THREAD.has(thread.status)) {
      await archive(environmentId, thread.id);
    }
  }
  const archived = await runAtomCommand(
    appAtomRegistry,
    archivedThreadsCommand,
    { environmentId, input: {} },
    { reportFailure: false },
  );
  if (archived._tag === "Failure") return;
  const stale = archived.value.threads
    .filter((thread) => isBriefThread(thread) && thread.archivedAt !== null)
    .map((thread) => ({ id: thread.id, createdAt: DateTime.toEpochMillis(thread.createdAt) }))
    .toSorted((left, right) => right.createdAt - left.createdAt)
    .filter((thread, index) => index >= MAX_KEPT_THREADS || now - thread.createdAt > RETENTION_MS);
  for (const thread of stale) {
    await dispatch(environmentId, {
      type: "thread.delete",
      commandId: newCommandId(),
      threadId: thread.id,
    });
  }
}

/**
 * Makes a brief's thread an ordinary session the user can open, since archived threads do not:
 * back from the archive, awake, and untagged so the sweep leaves it alone. Resolves once the
 * thread is listed again, or false when it is gone.
 */
export async function adoptBriefSession(session: BriefSession): Promise<boolean> {
  const { environmentId, threadId } = session;
  await dispatch(environmentId, { type: "thread.unarchive", commandId: newCommandId(), threadId });
  await Promise.all([
    dispatch(environmentId, {
      type: "thread.unsnooze",
      commandId: newCommandId(),
      threadId,
      reason: "user",
    }),
    dispatch(environmentId, {
      type: "thread.tag.set",
      commandId: newCommandId(),
      threadId,
      tag: BRIEF_THREAD_TAG,
      tagged: false,
    }),
  ]);
  const listed = () =>
    appAtomRegistry
      .get(threadEnvironment.snapshotAtom(environmentId))
      ?.threads.some((thread) => thread.id === threadId && thread.archivedAt === null) === true;
  return new Promise((resolve) => {
    if (listed()) return resolve(true);
    const timer = window.setTimeout(() => {
      unsubscribe();
      resolve(false);
    }, 5_000);
    const unsubscribe = appAtomRegistry.subscribe(
      threadEnvironment.snapshotAtom(environmentId),
      () => {
        if (!listed()) return;
        window.clearTimeout(timer);
        unsubscribe();
        resolve(true);
      },
    );
  });
}
