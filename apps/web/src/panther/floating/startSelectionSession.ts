import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { PROMPT_LINK_MAX_PROMPT_LENGTH } from "@t3tools/shared/promptLinks";
import { useNavigate } from "@tanstack/react-router";

import { stackedThreadToast, toastManager } from "../../components/ui/toast";
import { useComposerDraftStore } from "../../composerDraftStore";
import { useScratchProject } from "../../hooks/useScratchProject";
import { m } from "../../i18n/messages";
import { newMessageId, newThreadId } from "../../lib/utils";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { resolveLaunch } from "../ai/askThread";
import type { ItemRef } from "../links/itemRef";
import { MAX_SESSION_ITEMS } from "../links/itemSessionsApi";
import { linkItemsToSession } from "../links/itemSessionsStore";
import type { SessionStatus } from "../links/itemSessionsApi";
import type { SelectableItem } from "../selection/selectionStore";
import { requestTitlecat } from "../titlecat/titlecatAdmin";
import { buildSelectionPrompt, itemFile, loadSelection, type SentItem } from "./selectionPrompt";

const HANDOFF_PROMPT_MAX = 4_000;

function warnUnloaded(failed: ReadonlyArray<string>) {
  if (failed.length === 0) return;
  toastManager.add({
    type: "warning",
    title:
      failed.length === 1 ? "One item couldn't be read" : `${failed.length} items couldn't be read`,
    description: `Sent by title only: ${failed.join(", ")}`,
  });
}

// Teaches the server which prompts this employee hands to agents with which items. Best effort.
function recordHandoff(ref: ScopedThreadRef, prompt: string, items: ReadonlyArray<ItemRef>) {
  if (items.length === 0 || prompt.trim() === "") return;
  void requestTitlecat("/api/handoffs", {
    method: "POST",
    body: {
      environmentId: ref.environmentId,
      threadId: ref.threadId,
      prompt: prompt.trim().slice(0, HANDOFF_PROMPT_MAX),
      items: items.slice(0, MAX_SESSION_ITEMS),
    },
  }).catch(() => undefined);
}

/**
 * Starts a session about the selected items: the request, then every item's content, in the first
 * message, with the session linked to them. Returns the new session, or null when none started
 * (no ready model opens a draft with the prompt instead).
 */
export function useStartSelectionSession() {
  const navigate = useNavigate();
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const { scratchEnvironmentId, openScratchProject } = useScratchProject();

  return async (
    request: string,
    items: ReadonlyArray<SelectableItem>,
  ): Promise<ScopedThreadRef | null> => {
    const { sent, refs, failed } = await loadSelection(items);
    warnUnloaded(failed);
    const environmentId = scratchEnvironmentId(null);
    const project = environmentId === null ? null : await openScratchProject(environmentId);
    const launch = project === null ? null : resolveLaunch(project);
    if (project === null || launch === null) {
      const prompt = buildSelectionPrompt(request, sent, null).slice(
        0,
        PROMPT_LINK_MAX_PROMPT_LENGTH,
      );
      await navigate({ href: `/new?${new URLSearchParams({ prompt }).toString()}` });
      return null;
    }
    const threadId = newThreadId();
    const ref = scopeThreadRef(project.environmentId, threadId);
    const createdAt = new Date().toISOString();
    const title = request.trim().slice(0, 80);
    const result = await startTurn({
      environmentId: project.environmentId,
      input: {
        threadId,
        message: {
          messageId: newMessageId(),
          role: "user",
          text: buildSelectionPrompt(request, sent, ref),
          attachments: [],
        },
        modelSelection: launch.modelSelection,
        runtimeMode: launch.runtimeMode,
        interactionMode: "default",
        titleSeed: request.trim(),
        bootstrap: {
          createThread: {
            projectId: project.id,
            title,
            modelSelection: launch.modelSelection,
            runtimeMode: launch.runtimeMode,
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdAt,
          },
        },
        createdAt,
      },
    });
    if (result._tag === "Failure") {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Could not start the session",
          description:
            thrownErrorMessage(squashAtomCommandFailure(result), m) ?? "An error occurred.",
        }),
      );
      return null;
    }
    linkItemsToSession(ref, refs, { title, status: "working" });
    recordHandoff(ref, request, refs);
    return ref;
  };
}

/**
 * Brings the selected items into an existing session: links them, and puts each into its composer
 * as a file chip, so the next message carries them. Nothing is sent.
 */
export async function addSelectionToSession(
  ref: ScopedThreadRef,
  items: ReadonlyArray<SelectableItem>,
  session: { readonly title: string; readonly status: SessionStatus },
): Promise<ReadonlyArray<SentItem>> {
  const { sent, refs, failed } = await loadSelection(items);
  warnUnloaded(failed);
  linkItemsToSession(ref, refs, session);
  useComposerDraftStore.getState().addFiles(ref, sent.map(itemFile), { appendReference: true });
  return sent;
}
