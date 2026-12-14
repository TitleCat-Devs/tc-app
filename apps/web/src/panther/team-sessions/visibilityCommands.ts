import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import { replaceComposerContextReferences } from "@t3tools/shared/composerContextReferences";

import type { ComposerTrigger } from "../../composer-logic";
import { useComposerDraftStore } from "../../composerDraftStore";
import type { useComposerSend } from "../../components/chat/useComposerSend";
import { stackedThreadToast, toastManager } from "../../components/ui/toast";
import { readEnvironmentScope } from "../../state/session";
import { shareTeamThread } from "../capture/usePublicThreads";
import { makeItemSessionPrivate, requestTeamShare } from "../capture/threadVisibility";
import { isTitlecatSignedIn } from "../titlecat/titlecatAdmin";

const commands = [
  {
    id: "slash:private",
    type: "slash-command",
    command: "private",
    label: "/private",
    description: "Hide this thread from your TitleCat team",
  },
  {
    id: "slash:public",
    type: "slash-command",
    command: "public",
    label: "/public",
    description: "Share this thread and its history with your TitleCat team",
  },
] as const;

export type ThreadVisibilityCommand = (typeof commands)[number]["command"];

export function isVisibilityCommand(name: string): name is ThreadVisibilityCommand {
  return name === "private" || name === "public";
}

// Inline chips occupy part of the editor text. Mask them without shifting the command's range.
function commandText(prompt: string) {
  return replaceComposerContextReferences(prompt, ({ source }) => " ".repeat(source.length));
}

export function visibilityCommandItems(prompt: string | null, trigger: ComposerTrigger) {
  if (
    prompt === null ||
    trigger.kind !== "slash-command" ||
    commandText(prompt).trim() !== "/" + trigger.query ||
    !isTitlecatSignedIn()
  )
    return [];
  return commands.filter(({ command }) => command.startsWith(trigger.query));
}

export function selectVisibilityCommand(
  name: string,
  prompt: string,
  trigger: ComposerTrigger,
  replace: (start: number, end: number, text: string, options: { expectedText: string }) => boolean,
  submit: () => void,
) {
  if (!isVisibilityCommand(name)) return false;
  const item = visibilityCommandItems(prompt, trigger).find(({ command }) => command === name);
  if (!item) return true;
  // Tab or Enter on a partial match only completes it. Sharing requires the exact command.
  if (trigger.query === name) submit();
  else
    replace(trigger.rangeStart, trigger.rangeEnd, item.label + " ", {
      expectedText: "/" + trigger.query,
    });
  return true;
}

export function parseVisibilityCommand(prompt: string) {
  if (!prompt.includes("/private") && !prompt.includes("/public")) return null;
  const text = commandText(prompt);
  const token = text.trim();
  const selected = commands.find(({ label }) => label === token);
  if (!selected) return null;
  const start = text.indexOf(token);
  const remaining = prompt.slice(0, start) + prompt.slice(start + token.length);
  return { visibility: selected.command, prompt: remaining.trim() ? remaining : "" };
}

export function consumeVisibilityCommand(
  input: Pick<
    Parameters<typeof useComposerSend>[0],
    "activeThread" | "isLocalDraftThread" | "composerDraftTarget" | "promptRef" | "composerRef"
  >,
) {
  const { activeThread, isLocalDraftThread, composerDraftTarget, promptRef, composerRef } = input;
  const command = parseVisibilityCommand(promptRef.current);
  if (!command) return false;
  const store = useComposerDraftStore.getState();
  if (!activeThread || store.getComposerDraft(composerDraftTarget)?.prompt !== promptRef.current)
    return true;
  void setThreadVisibility(
    scopeThreadRef(activeThread.environmentId, activeThread.id),
    isLocalDraftThread,
    command.visibility,
  );
  store.setPrompt(composerDraftTarget, command.prompt);
  promptRef.current = command.prompt;
  composerRef.current?.resetCursorState();
  return true;
}

function warn(title: string) {
  toastManager.add(stackedThreadToast({ type: "warning", title }));
}

export async function setThreadVisibility(
  ref: ScopedThreadRef,
  draft: boolean,
  visibility: ThreadVisibilityCommand,
) {
  if (!isTitlecatSignedIn()) return warn("Sign in to TitleCat to change thread visibility.");
  if (!readEnvironmentScope(ref.environmentId, AuthOrchestrationOperateScope))
    return warn("You don’t have permission to change this thread’s visibility.");
  if (draft) {
    const store = useComposerDraftStore.getState();
    const id = store.getDraftIdByRef(ref);
    if (!id) return warn("This draft has moved. Try again in its current thread.");
    store.setDraftThreadContext(id, { pantherPrivate: visibility === "private" });
    return;
  }
  if (visibility === "private") return makeItemSessionPrivate(ref);
  return requestTeamShare(ref, shareTeamThread);
}
