import {
  CommandId,
  DEFAULT_MODEL_BY_PROVIDER,
  isProviderAvailable,
  isRuntimeModeAbove,
  latestProviderTurnForAttempt,
  MessageId,
  type ModelSelection,
  type OrchestrationV2ProviderFailure,
  type OrchestrationV2Run,
  parseGoalCommand,
  type ProjectId,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
  ThreadId,
} from "@t3tools/contracts";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import { latestRootProviderFailure } from "@t3tools/shared/orchestrationV2ThreadError";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { isNativeMaintenanceCommand } from "../../orchestration-v2/CommandPolicy.ts";
import * as CommandReceiptStore from "../../orchestration-v2/CommandReceiptStore.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProviderSessionManager from "../../orchestration-v2/ProviderSessionManager.ts";
import {
  latestRestartContinuation,
  neverStarted,
  runOutcome,
} from "../../orchestration-v2/RestartBackgroundNote.ts";
import * as RuntimePolicy from "../../orchestration-v2/RuntimePolicy.ts";
import * as ThreadLaunch from "../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { kitActivity } from "./activity.ts";
import type { KitRequest, KitResponse } from "./protocol.ts";

const origin = { createdBy: "system", creationSource: "server" } as const;
const creationId = (id: ThreadId) => CommandId.make(`panther:kit:${id}`);
// Kit's socket reader rejects larger frames. Return a small, definitive outcome on overflow.
const maxReplyBytes = 8 * 1024 * 1024;
const encodeReply = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

// A caller-supplied ID or project membership alone is not evidence that Kit launched a thread.
const kitThread = Effect.fnUntraced(function* (projectId: ProjectId, threadId: ThreadId) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
  const shell = yield* threads.getThreadShell(threadId);
  const receipt = yield* receipts.getByCommandId(creationId(threadId));
  if (shell === null && Option.isNone(receipt)) return "absent" as const;
  if (
    shell === null ||
    shell.projectId !== projectId ||
    shell.createdBy !== origin.createdBy ||
    shell.creationSource !== origin.creationSource ||
    shell.deletedAt !== null ||
    shell.archivedAt !== null ||
    Option.isNone(receipt) ||
    receipt.value.threadId !== threadId ||
    receipt.value.commandType !== "thread.create" ||
    receipt.value.status !== "accepted"
  )
    return "denied" as const;
  return shell;
});

const messageReceipt = Effect.fnUntraced(function* (threadId: ThreadId, id: MessageId) {
  const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
  const receipt = yield* receipts.getByCommandId(CommandId.make(id));
  if (Option.isNone(receipt)) return "absent" as const;
  return receipt.value.threadId === threadId &&
    receipt.value.commandType === "message.dispatch" &&
    receipt.value.status === "accepted"
    ? ("accepted" as const)
    : ("denied" as const);
});

const attemptRecords = Effect.fnUntraced(function* (projectId: ProjectId, run: OrchestrationV2Run) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const attempts = run.activeAttemptId === null ? [] : [run.activeAttemptId];
  const status = runOutcome(run);
  const records = yield* threads.getProjectThreadRecords(
    { projectId, threadId: run.threadId },
    ["turnItems", "attempts", "providerThreads", "providerTurns"],
    {
      turnItemRunId: run.id,
      turnItemTypes:
        status === "running"
          ? ["run_interrupt_request"]
          : status === "completed"
            ? ["assistant_message"]
            : status === "failed"
              ? ["error"]
              : [],
      attemptIds: attempts,
      providerTurnAttemptIds: attempts,
      providerThreadIds: run.providerThreadId === null ? [] : [run.providerThreadId],
    },
  );
  const turn = latestProviderTurnForAttempt(records.providerTurns, run.activeAttemptId);
  const providerThread = records.providerThreads.find(
    (t) => t.lastRunOrdinal === run.ordinal && t.ownerNodeId === null,
  );
  return { turn, providerThread, attempt: records.attempts[0], turnItems: records.turnItems };
});

/** Match a tool caller to the active Kit request, never just the last request on this thread. */
export const activeKitRequest = Effect.fn("Kit.activeRequest")(function* (
  projectId: ProjectId,
  id: string,
) {
  const threadId = ThreadId.make(id);
  const shell = yield* kitThread(projectId, threadId);
  if (typeof shell === "string" || shell.activeRunId === null) return null;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const target = { threadId, projectId };
  const [active] = (yield* threads.getProjectThreadRecords(target, ["runs"], {
    runIds: [shell.activeRunId],
  })).runs;
  if (active?.status !== "running") return null;
  let run: OrchestrationV2Run = active;
  while (run.restartContinuationOfRunId !== undefined) {
    const [parent] = (yield* threads.getProjectThreadRecords(target, ["runs"], {
      runIds: [run.restartContinuationOfRunId],
    })).runs;
    if (parent === undefined || parent.ordinal >= run.ordinal) return null;
    run = parent;
  }
  const prefix = `${creationId(threadId)}:`;
  const requestId = run.userMessageId.slice(prefix.length);
  if (!run.userMessageId.startsWith(prefix) || !/^[0-9a-f]{32}$/u.test(requestId)) return null;
  if ((yield* messageReceipt(threadId, run.userMessageId)) !== "accepted") return null;
  const { turn, providerThread, attempt, turnItems } = yield* attemptRecords(projectId, active);
  if (
    attempt?.status !== "running" ||
    attempt.runId !== active.id ||
    turnItems.some((item) => item.status !== "cancelled")
  )
    return null;
  // Codex hooks identify a native turn. Never use a previous attempt's session as authorization.
  const threadRef = providerThread?.nativeThreadRef;
  const turnRef = turn?.nativeTurnRef;
  if (
    turn?.status === "running" &&
    turn.providerThreadId === attempt.providerThreadId &&
    providerThread?.id === attempt.providerThreadId &&
    providerThread.driver === "codex" &&
    threadRef?.driver === "codex" &&
    threadRef.strength === "strong" &&
    threadRef.nativeId &&
    turnRef?.driver === "codex" &&
    turnRef.strength === "strong" &&
    turnRef.nativeId
  )
    return {
      threadId,
      requestId,
      nativeThreadId: threadRef.nativeId,
      nativeTurnId: turnRef.nativeId,
    };
  return { threadId, requestId };
});

// Report only safe codes. Provider diagnostics can contain prompts, filesystem paths or account data.
function failureDetail(failure: OrchestrationV2ProviderFailure | null) {
  if (failure === null) return "provider_error";
  if (failure.class === "usage_limit") return "usage_limit";
  if (
    /^(?:api_error_529|overloaded(?:_error)?|server_(?:is_)?overloaded)$/iu.test(
      failure.code ?? "",
    ) ||
    /server_is_overloaded|selected model is at capacity|servers? (?:is|are) currently overloaded|Claude API is overloaded \(529\)/iu.test(
      failure.message,
    )
  )
    return "overloaded";
  if (
    failure.code === "session_not_found" ||
    failure.message.startsWith("Claude Code could not find this conversation to resume.") ||
    (failure.code === "error_during_execution" &&
      failure.message.startsWith("No conversation found with session ID:"))
  )
    return "missing_session";
  return failure.class;
}

export const handleKitRequest = Effect.fn("Kit.handleRequest")(function* (
  projectId: ProjectId,
  input: KitRequest,
) {
  const threadId = ThreadId.make(input.threadId);
  const target = { projectId, threadId };
  const messageId = MessageId.make(`${creationId(threadId)}:${input.requestId}`);
  const response = { threadId, requestId: input.requestId, runId: null };
  const reject = (detail: string): KitResponse => ({ ...response, status: "failed", detail });
  const threads = yield* ThreadManagement.ThreadManagementService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const shell = yield* kitThread(projectId, threadId);
  if (shell === "denied") return reject("ownership_mismatch");
  const receipt = yield* messageReceipt(threadId, messageId);
  if (receipt === "denied") return reject("message_rejected");

  // The message and command use the same deterministic key. A lost socket response, even on
  // the first turn, can be retried without starting another run or steering a later turn.
  let original: OrchestrationV2Run | undefined;
  if (receipt === "accepted") {
    if (shell === "absent") return reject("ownership_mismatch");
    const { runs } = yield* threads.getProjectThreadRecords(target, ["runs"], {
      runForMessageId: messageId,
    });
    original = runs.find((run) => run.userMessageId === messageId);
    if (original === undefined) return reject("missing_run");
  } else {
    if (input.op !== "turn") return { ...response, status: "unknown" } satisfies KitResponse;
    if (!input.prompt.trim() || input.prompt.length > PROVIDER_SEND_TURN_MAX_INPUT_CHARS)
      return reject("invalid_prompt");
    const message = { text: input.prompt, attachments: [] };
    if (isNativeMaintenanceCommand(message) || parseGoalCommand(message) !== null)
      return reject("unsupported_command");
    const records =
      shell === "absent"
        ? undefined
        : yield* threads.getProjectThreadRecords(target, ["runs"], {
            runStatuses: ["queued", ...ThreadManagement.ACTIVE_RUN_STATUSES],
            includeLatestRun: true,
          });
    const latest = records?.runs.at(-1);
    if (
      shell !== "absent" &&
      (records?.runs.some((run) => !ThreadManagement.isTerminalRunStatus(run.status)) ||
        (latest !== undefined && (yield* orchestrator.restartContinuationPending(latest))) ||
        (shell.runningSubagentCount ?? 0) > 0 ||
        backgroundWorkHoldsCompletion(shell.pendingBackgroundTasks ?? []))
    )
      return reject("busy");

    // Kit owns quota fallback. T3's automatic resume would run the same request again later.
    const settings = yield* ServerSettings.ServerSettingsService;
    if ((yield* settings.getSettings).autoResumeLimitedThreads)
      return reject("auto_resume_enabled");
    if (isRuntimeModeAbove("full-access", settings.managedPolicy?.limits?.maxRuntimeMode))
      return reject("provider_unavailable");
    const registry = yield* ProviderRegistry.ProviderRegistry;
    const driver = input.backend === "claude" ? "claudeAgent" : input.backend;
    const provider = (yield* registry.getProviders).find(
      (candidate) =>
        candidate.instanceId === input.providerInstanceId && candidate.driver === driver,
    );
    if (
      !provider?.enabled ||
      !provider.installed ||
      provider.status === "error" ||
      provider.status === "disabled" ||
      provider.auth.status === "unauthenticated" ||
      !isProviderAvailable(provider) ||
      provider.supportedRuntimeModes?.includes("full-access") === false ||
      !(yield* threads.isProviderInstanceEnabledForProject({
        projectId,
        instanceId: provider.instanceId,
      }))
    )
      return reject("provider_unavailable");
    const requestedModel = input.model.trim();
    const model =
      requestedModel ||
      provider.models.find((m) => m.isDefault)?.slug ||
      provider.models[0]?.slug ||
      DEFAULT_MODEL_BY_PROVIDER[provider.driver];
    if (!model) return reject("missing_model");
    const effort = input.effort.trim();
    if (driver === "antigravity" && !requestedModel) return reject("missing_model");
    if (driver === "antigravity" && !effort) return reject("unsupported_effort");
    const advertised =
      provider.models.find((m) => m.slug === model) ??
      provider.models.find((m) =>
        m.aliases?.some((alias) => alias.toLowerCase() === model.toLowerCase()),
      );
    const reasoning = advertised?.capabilities?.optionDescriptors?.find(
      (option) => option.type === "select" && option.role === "reasoning",
    );
    const effortId = reasoning?.id ?? (input.backend === "claude" ? "effort" : "reasoningEffort");
    const modelSelection: ModelSelection = {
      instanceId: provider.instanceId,
      // Antigravity accepts an effort-qualified model ID directly. It validates the
      // exact choice against the signed-in account before accepting the prompt.
      model: driver === "antigravity" ? `${model}-${effort}` : model,
      ...(effort && driver !== "antigravity" ? { options: [{ id: effortId, value: effort }] } : {}),
    };
    if (records === undefined) {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      yield* launches.launch({
        ...target,
        ...origin,
        commandId: creationId(threadId),
        title: "Kit",
        titleRenamed: true,
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        workspaceStrategy: { type: "root" },
      });
    } else if (
      (latest?.status === "failed" ||
        (latest?.status === "interrupted" && driver === "claudeAgent")) &&
      latest.modelSelection.instanceId === provider.instanceId
    ) {
      const { providerThread, turn, attempt, turnItems } = yield* attemptRecords(projectId, latest);
      if (
        providerThread?.providerSessionId &&
        providerThread.driver === driver &&
        providerThread.providerInstanceId === provider.instanceId
      ) {
        const missingSession =
          latest.status === "failed" &&
          failureDetail(latestRootProviderFailure(latest, turnItems)) === "missing_session";
        const nativeId = providerThread.nativeThreadRef?.nativeId;
        const attemptedNativeId = turn?.nativeThreadRef?.nativeId ?? attempt?.nativeThreadId;
        // An early Stop can settle the run before the provider turn is stored or ended.
        const turnStillSettling =
          latest.status === "interrupted" &&
          attempt?.providerThreadId === providerThread.id &&
          attempt.nativeThreadId === nativeId &&
          (turn === undefined || turn.status === "running");
        const checkClaudeTranscript =
          driver === "claudeAgent" &&
          nativeId != null &&
          (attemptedNativeId === undefined || attemptedNativeId === nativeId) &&
          (turn === undefined || turn.providerThreadId === providerThread.id) &&
          (turn?.promptDropped === true || turnStillSettling);
        if (missingSession || checkClaudeTranscript) {
          // Claude may write its transcript before the adapter sees init. A cached load skips
          // the resume check, which can resume saved history or trigger a handoff.
          const sessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
          const policy = yield* RuntimePolicy.RuntimePolicyV2;
          yield* sessions.forgetLoadedProviderThread({
            providerSessionId: providerThread.providerSessionId,
            threadId,
            providerThread,
            modelSelection: latest.modelSelection,
            runtimePolicy: yield* policy.resolve({
              thread: records.thread,
              modelSelection: latest.modelSelection,
            }),
          });
        }
      }
    }
    original = (yield* threads.sendToThread({
      ...target,
      ...origin,
      ...message,
      modelSelection,
      commandId: CommandId.make(messageId),
      messageId,
      mode: "queue",
    })).run;
  }

  const result = { ...response, runId: original.id };
  // Follow only explicit restart links. Background notifications can belong to a newer request.
  const currentRun = Effect.gen(function* () {
    const { runs } = yield* threads.getProjectThreadRecords(target, ["runs"], {
      runIds: [original.id],
      includeRestartContinuations: true,
    });
    const source = runs.find((run) => run.id === original.id);
    if (!source)
      return yield* new ThreadManagement.ThreadManagementRunNotFoundError({
        threadId,
        runId: original.id,
      });
    return latestRestartContinuation(runs, source);
  });
  let run = original;
  if (input.op === "interrupt") {
    if (ThreadManagement.isTerminalRunStatus(run.status)) run = yield* currentRun;
    yield* threads
      .interruptThread({
        ...target,
        commandId: CommandId.make(`${messageId}:interrupt:${run.id}`),
        runId: run.id,
        followRestart: true,
        reason: "Kit requested cancellation",
      })
      .pipe(Effect.catchTags({ ThreadManagementThreadNotInterruptibleError: () => Effect.void }));
    run = yield* currentRun;
  }
  // Read the chain after the pending flag clears: the worker can commit a successor between
  // our first read and the flag check. Every pass advances to another explicit restart.
  while (ThreadManagement.isTerminalRunStatus(run.status)) {
    if (yield* orchestrator.restartContinuationPending(run))
      return { ...result, status: "running" } satisfies KitResponse;
    const latest = yield* currentRun;
    if (latest.id === run.id) break;
    run = latest;
  }
  const status = runOutcome(run);
  if (!ThreadManagement.isTerminalRunStatus(status)) {
    const pending = status === "queued" || status === "preparing" || status === "starting";
    let activity: string | undefined;
    if ((status === "running" || status === "waiting") && input.op === "status") {
      const { turnItems } = yield* threads.getProjectThreadRecords(target, ["turnItems"], {
        turnItemRunId: run.id,
        turnItemTypes: [
          "assistant_message",
          "command_execution",
          "dynamic_tool",
          "file_search",
          "file_change",
          "web_search",
          "subagent",
        ],
      });
      activity = kitActivity(run, turnItems);
    }
    return {
      ...result,
      status: pending ? "pending" : "running",
      ...(activity ? { activity } : {}),
    } satisfies KitResponse;
  }

  const { turn, attempt, providerThread, turnItems } = yield* attemptRecords(projectId, run);
  const nativeSessionId =
    turn?.nativeThreadRef?.nativeId ??
    providerThread?.nativeThreadRef?.nativeId ??
    attempt?.nativeThreadId;
  const usage: Record<string, number> = {};
  for (const key of [
    "inputTokens",
    "outputTokens",
    "cachedInputTokens",
    "cacheCreationTokens",
    "reasoningTokens",
  ] as const) {
    const value = turn?.turnTokenUsage?.[key];
    if (value !== undefined) usage[key] = value;
  }
  const detail =
    status === "failed" ? failureDetail(latestRootProviderFailure(run, turnItems)) : undefined;
  const terminal: KitResponse = {
    ...result,
    status,
    ...(nativeSessionId ? { nativeSessionId } : {}),
    ...(Object.keys(usage).length > 0 ? { usage } : {}),
    // A failed resume can precede any provider turn. A dropped restart prompt
    // never establishes that the original request was safe to repeat.
    ...(status === "failed" &&
    run.id === original.id &&
    (turn?.promptDropped === true || neverStarted(run) || detail === "missing_session")
      ? { promptDropped: true }
      : {}),
    ...(detail ? { detail } : {}),
  };
  if (status !== "completed") return terminal;
  // An assistant message has its own execution node. Match its provider turn so a
  // child, a previous attempt or a mid-turn notification cannot become the answer.
  const last = turnItems.findLast(
    (item) =>
      item.runId === run.id &&
      item.providerThreadId === run.providerThreadId &&
      item.providerTurnId === turn?.id &&
      item.type === "assistant_message" &&
      item.status !== "cancelled" &&
      (item.streaming || item.text.trim().length > 0) &&
      item.delivery !== "async",
  );
  if (
    last?.type !== "assistant_message" ||
    last.streaming ||
    last.status !== "completed" ||
    (last.phase !== undefined && last.phase !== "final_answer")
  )
    return { ...terminal, status: "failed", detail: "missing_final_answer" } satisfies KitResponse;
  const answer = { ...terminal, text: last.text };
  if (Buffer.byteLength(yield* encodeReply(answer)) > maxReplyBytes)
    return { ...terminal, status: "failed", detail: "answer_too_large" } satisfies KitResponse;
  return answer;
});
