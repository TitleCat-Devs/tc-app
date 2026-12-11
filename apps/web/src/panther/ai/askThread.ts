import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { PROMPT_LINK_MAX_PROMPT_LENGTH } from "@t3tools/shared/promptLinks";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";
import { useNavigate } from "@tanstack/react-router";

import { stackedThreadToast, toastManager } from "../../components/ui/toast";
import { useScratchProject } from "../../hooks/useScratchProject";
import { m } from "../../i18n/messages";
import { newMessageId, newThreadId } from "../../lib/utils";
import { resolveProjectDefaultProviderModelSelection } from "../../providerInstances";
import { readProject } from "../../state/entities";
import { readEnvironment, readEnvironmentProviders } from "../../state/environments";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import type { ItemKind, ItemRef } from "../links/itemRef";
import { linkItemsToSession } from "../links/itemSessionsStore";
import { recordHandoff } from "../links/sessionStart";
import { draftPrompt, sessionMessage, workObject, type WorkObject } from "../objects/workObject";
import { openSessionInPanel } from "../sessions/sessionPanelStore";
import { PANTHER_BRIEF_CONTEXT_MAX_LENGTH, type PantherBriefKind } from "./briefPrompt";
import type { BriefItem } from "./briefStore";

export const ITEM_NOUN: Record<PantherBriefKind, string> = {
  "mail-thread": "email",
  "calendar-event": "meeting",
  "slack-catch-up": "conversation",
  issue: "issue",
  company: "company",
  daily: "day",
};

export interface AskThreadOptions {
  /** How the agent should behave; replaces the read-only workspace rules. */
  readonly rules?: ReadonlyArray<string>;
  /** The thread title; defaults to the question. */
  readonly title?: string;
  /** Work items the session is about, so teammates see who is on them. */
  readonly links?: ReadonlyArray<ItemRef>;
  /** What the first message carries; defaults to the item as one object. */
  readonly objects?: ReadonlyArray<WorkObject>;
}

const BRIEF_ITEM_KINDS: Record<PantherBriefKind, ItemKind> = {
  "mail-thread": "email",
  "calendar-event": "calendar-event",
  "slack-catch-up": "slack-conversation",
  issue: "crm-issue",
  company: "crm-company",
  daily: "day",
};

/** A brief item as the object a session carries, named by the work item it is about. */
function briefObject(item: BriefItem, ref: ItemRef | null): WorkObject {
  const noun = ITEM_NOUN[item.kind];
  return workObject({
    kind: ref?.kind ?? BRIEF_ITEM_KINDS[item.kind],
    title: item.title || "(untitled)",
    ref,
    body: item.context.slice(-PANTHER_BRIEF_CONTEXT_MAX_LENGTH),
    details: { source: noun.charAt(0).toUpperCase() + noun.slice(1) },
  });
}

// The model and mode a new thread in `project` starts with, as the composer would pick them.
export function resolveLaunch(project: EnvironmentProject) {
  const projectRef = scopeProjectRef(project.environmentId, project.id);
  const settings = readEnvironment(project.environmentId)?.serverConfig?.settings;
  if (!settings) return null;
  const providers = readEnvironmentProviders(project.environmentId) ?? [];
  const projectSettings = resolveProjectSettings(
    settings,
    project.id,
    readProject(projectRef) ?? undefined,
  ).settings;
  const { selection } = resolveNewThreadModelSelection({
    defaultSelection:
      projectSettings.defaultModelSelection ??
      resolveProjectDefaultProviderModelSelection(providers, settings, project.id),
    fallbackSelection: settings.fallbackModelSelection ?? null,
    providers,
    settings,
    projectId: project.id,
    now: Date.now(),
  });
  return selection
    ? { modelSelection: selection, runtimeMode: projectSettings.defaultRuntimeMode }
    : null;
}

/**
 * Starts a real agent thread about `item` and opens it beside the page. Without a ready model it opens a draft
 * with the same prompt, so the user can pick one there.
 */
export function useAskThread() {
  const navigate = useNavigate();
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const { scratchEnvironmentId, openScratchProject } = useScratchProject();

  return async (
    item: BriefItem,
    question: string,
    options: AskThreadOptions = {},
  ): Promise<boolean> => {
    const objects = options.objects ?? [briefObject(item, options.links?.[0] ?? null)];
    const environmentId = scratchEnvironmentId(null);
    const project = environmentId === null ? null : await openScratchProject(environmentId);
    const launch = project === null ? null : resolveLaunch(project);
    if (project === null || launch === null) {
      const prompt = draftPrompt(
        question,
        objects,
        PROMPT_LINK_MAX_PROMPT_LENGTH - 1_000,
        options.rules,
      );
      await navigate({ href: `/new?${new URLSearchParams({ prompt }).toString()}` });
      return true;
    }
    const threadId = newThreadId();
    const ref = scopeThreadRef(project.environmentId, threadId);
    const createdAt = new Date().toISOString();
    const title = (options.title ?? question).trim().slice(0, 80);
    const { text, context } = sessionMessage(question, objects, ref, options.rules);
    const result = await startTurn({
      environmentId: project.environmentId,
      input: {
        threadId,
        message: {
          messageId: newMessageId(),
          role: "user",
          text,
          context,
          attachments: [],
        },
        modelSelection: launch.modelSelection,
        runtimeMode: launch.runtimeMode,
        interactionMode: "default",
        titleSeed: (options.title ?? question).trim(),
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
          title: "Could not start the thread",
          description:
            thrownErrorMessage(squashAtomCommandFailure(result), m) ?? "An error occurred.",
        }),
      );
      return false;
    }
    const links = options.links ?? [];
    linkItemsToSession(ref, links, { title, status: "working" });
    recordHandoff(ref, question, links);
    openSessionInPanel(ref);
    return true;
  };
}
