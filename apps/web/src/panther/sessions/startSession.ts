import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { PROMPT_LINK_MAX_PROMPT_LENGTH } from "@t3tools/shared/promptLinks";
import { useNavigate } from "@tanstack/react-router";

import { stackedThreadToast, toastManager } from "../../components/ui/toast";
import { useScratchProject } from "../../hooks/useScratchProject";
import { m } from "../../i18n/messages";
import { newMessageId, newThreadId } from "../../lib/utils";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { resolveLaunch } from "../ai/askThread";
import { sessionLinkRules } from "../links/sessionStart";

/**
 * Starts a session from a typed prompt in the scratch project, with the model a new thread there
 * starts with. Without a ready model it opens a draft with the prompt instead, so the user can pick
 * one there; it resolves to null then, and when the start fails.
 */
export function useStartSession() {
  const navigate = useNavigate();
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const { scratchEnvironmentId, openScratchProject } = useScratchProject();

  return async (prompt: string): Promise<ScopedThreadRef | null> => {
    const environmentId = scratchEnvironmentId(null);
    const project = environmentId === null ? null : await openScratchProject(environmentId);
    const launch = project === null ? null : resolveLaunch(project);
    if (project === null || launch === null) {
      const search = new URLSearchParams({
        prompt: prompt.slice(0, PROMPT_LINK_MAX_PROMPT_LENGTH),
      });
      await navigate({ href: `/new?${search.toString()}` });
      return null;
    }
    const threadId = newThreadId();
    const createdAt = new Date().toISOString();
    const result = await startTurn({
      environmentId: project.environmentId,
      input: {
        threadId,
        message: {
          messageId: newMessageId(),
          role: "user",
          // The session id lets the agent link the items it works on (link_session_items).
          text: [
            prompt,
            "",
            ...sessionLinkRules(scopeThreadRef(project.environmentId, threadId)),
          ].join("\n"),
          attachments: [],
        },
        modelSelection: launch.modelSelection,
        runtimeMode: launch.runtimeMode,
        interactionMode: "default",
        titleSeed: prompt,
        bootstrap: {
          createThread: {
            projectId: project.id,
            title: prompt.slice(0, 80),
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
    return scopeThreadRef(project.environmentId, threadId);
  };
}
