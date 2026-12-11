import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts";

import { stackedThreadToast, toastManager } from "../../components/ui/toast";
import { m } from "../../i18n/messages";
import { newMessageId } from "../../lib/utils";
import { readThreadShell } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import type { SessionStatus } from "../links/itemSessionsApi";
import { linkItemsToSession } from "../links/itemSessionsStore";
import { recordHandoff } from "../links/sessionStart";
import { sessionMessage } from "../objects/workObject";
import type { SelectableItem } from "../selection/selectionStore";
import { useStartPantherSession } from "../sessions/startSession";
import { loadSelection } from "./selectionPrompt";

const FALLBACK_CONTEXT_PROMPT = "Added context from Panther";

function warnUnloaded(failed: ReadonlyArray<string>) {
  if (failed.length === 0) return;
  toastManager.add({
    type: "warning",
    title:
      failed.length === 1 ? "One item couldn't be read" : `${failed.length} items couldn't be read`,
    description: `Sent by title only: ${failed.join(", ")}`,
  });
}

/**
 * Starts a session about the selected items: the request, with each item as a `panther-item` chip
 * whose content the agent reads, linked to them and opened in the right panel.
 */
export function useStartSelectionSession() {
  const startSession = useStartPantherSession();

  return async (
    request: string,
    items: ReadonlyArray<SelectableItem>,
  ): Promise<ScopedThreadRef | null> => {
    const { sent, refs, failed } = await loadSelection(items);
    warnUnloaded(failed);
    return startSession({
      prompt: request,
      objects: sent.map((item) => item.object),
      links: refs,
    });
  };
}

/**
 * Sends a message with the selected items as real `panther-item` chips to an existing session,
 * linking the items and recording the handoff.
 */
export function useSendSelectionToSession() {
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });

  return async (
    target: ScopedThreadRef,
    request: string,
    items: ReadonlyArray<SelectableItem>,
    session: { readonly title: string; readonly status: SessionStatus },
  ): Promise<boolean> => {
    const trimmed = request.trim();
    if (trimmed.length === 0 && items.length === 0) return false;
    const { sent, refs, failed } = await loadSelection(items);
    warnUnloaded(failed);
    const prompt = trimmed || FALLBACK_CONTEXT_PROMPT;
    const { text, context } = sessionMessage(
      prompt,
      sent.map((item) => item.object),
      target,
    );
    const shell = readThreadShell(target);
    const result = await startTurn({
      environmentId: target.environmentId,
      input: {
        threadId: target.threadId,
        message: {
          messageId: newMessageId(),
          role: "user",
          text,
          context,
          attachments: [],
        },
        runtimeMode: shell?.runtimeMode ?? "approval-required",
        interactionMode: shell?.interactionMode ?? "default",
        createdAt: new Date().toISOString(),
      },
    });
    if (result._tag === "Failure") {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Could not send to the session",
          description:
            thrownErrorMessage(squashAtomCommandFailure(result), m) ?? "An error occurred.",
        }),
      );
      return false;
    }
    if (refs.length > 0) {
      linkItemsToSession(target, refs, session);
      recordHandoff(target, prompt, refs);
    }
    return true;
  };
}
