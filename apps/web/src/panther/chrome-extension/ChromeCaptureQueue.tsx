import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { Button } from "../../components/ui/button";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useThreadRouteTarget } from "../../hooks/useThreadRouteTarget";
import { useQuietThreadShell } from "../../state/entities";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { attachWorkObjectsToComposer } from "../panel/pantherComposerContextStore";
import { revealPantherThread } from "../panel/usePromotePageToPanel";
import { parseTitlecatRecordUrl, recordLabel } from "../records/recordLinks";
import { CHROME_CAPTURE_OBJECT_KIND, chromeSidePanel } from "./runtime";

interface Capture {
  readonly id: string;
  readonly kind: "page" | "selection" | "titlecat-record";
  readonly url: string;
  readonly title?: string;
  readonly text?: string;
  readonly newThread: boolean;
}

interface Queue {
  readonly windowId: number;
  readonly captures: readonly Capture[];
}

export function ChromeCaptureQueue() {
  const [queue, setQueue] = useState<Queue | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const processing = useRef(false);
  const attached = useRef<string | null>(null);
  const route = useThreadRouteTarget();
  const draft = useComposerDraftStore((state) =>
    route?.kind === "draft" ? state.getDraftSession(route.draftId) : null,
  );
  const threadRef =
    route?.kind === "server"
      ? route.threadRef
      : draft && !draft.promotedTo
        ? scopeThreadRef(draft.environmentId, draft.threadId)
        : null;
  const target = route?.kind === "draft" ? route.draftId : threadRef;
  const shell = useQuietThreadShell(route?.kind === "server" ? route.threadRef : null);
  const projectId = draft?.projectId ?? shell?.projectId;
  const writable = useEnvironmentScope(
    threadRef?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  const startThread = useNewThreadHandler();
  const router = useRouter();
  const capture = queue?.captures[0];
  const windowId = queue?.windowId;
  const canAttach = !!target && writable && (!capture?.newThread || !!projectId);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribe to the Chrome worker inbox for this window
  useEffect(() => {
    const chrome = chromeSidePanel();
    if (!chrome) return;
    let active = true;
    let unsubscribe: (() => void) | undefined;
    void chrome.windows
      .getCurrent()
      .then(async ({ id }) => {
        if (!active || id === undefined) return;
        const key = `pantherCapture:${id}`;
        let updated = false;
        const show = (value: unknown) =>
          setQueue({ windowId: id, captures: Array.isArray(value) ? value : [] });
        const onChanged = (changes: Readonly<Record<string, { readonly newValue?: unknown }>>) => {
          if (!Object.hasOwn(changes, key)) return;
          updated = true;
          show(changes[key]?.newValue);
        };
        chrome.storage.session.onChanged.addListener(onChanged);
        unsubscribe = () => chrome.storage.session.onChanged.removeListener(onChanged);
        const initial = await chrome.storage.session.get(key);
        if (active && !updated) show(initial[key]);
      })
      .catch(() => undefined);
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, []);

  async function acknowledge(item: Capture, id: number) {
    const reply = await chromeSidePanel()?.runtime.sendMessage({
      type: "pantherCaptureAck",
      windowId: id,
      id: item.id,
    });
    if (!reply || typeof reply !== "object" || !("ok" in reply) || reply.ok !== true) {
      throw new Error("Couldn’t remove the capture from Chrome’s inbox.");
    }
  }

  const applyCapture = useEffectEvent(async () => {
    if (
      !capture ||
      windowId === undefined ||
      !threadRef ||
      !target ||
      !writable ||
      processing.current
    )
      return;
    processing.current = true;
    const attachAndAcknowledge = async () => {
      if (attached.current !== capture.id) {
        const record =
          capture.kind === "titlecat-record" ? parseTitlecatRecordUrl(capture.url) : null;
        let destination = { target, threadRef };
        if (capture.newThread) {
          if (!projectId) throw new Error("The current project is unavailable.");
          const opened = await startThread(scopeProjectRef(threadRef.environmentId, projectId), {
            freshDraft: true,
          });
          const session =
            opened && useComposerDraftStore.getState().getDraftSession(opened.draftId);
          if (
            !opened ||
            session?.environmentId !== threadRef.environmentId ||
            session.promotedTo ||
            router.latestLocation.pathname !== `/draft/${opened.draftId}` ||
            !readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope)
          )
            throw new Error("The draft changed before Chrome could add this context.");
          destination = {
            target: opened.draftId,
            threadRef: scopeThreadRef(session.environmentId, session.threadId),
          };
        }
        attachWorkObjectsToComposer({
          ...destination,
          objects: [
            {
              kind: CHROME_CAPTURE_OBJECT_KIND,
              title: record ? recordLabel(record) : capture.title || new URL(capture.url).hostname,
              source: capture.kind === "titlecat-record" ? "TitleCat in Chrome" : "Chrome",
              link: capture.url,
              body: capture.text || "",
            },
          ],
        });
        revealPantherThread(destination.threadRef, { includeThreadPreview: true });
        attached.current = capture.id;
      }
      await acknowledge(capture, windowId);
      return true;
    };
    return attachAndAcknowledge().finally(() => {
      processing.current = false;
    });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- deliver a Chrome capture once a writable composer is visible
  useEffect(() => {
    if (!capture || failed === capture.id || !canAttach) return;
    void applyCapture().then(
      (acknowledged) => {
        if (!acknowledged) return;
        setQueue(
          (current) =>
            current && {
              ...current,
              captures: current.captures.filter(({ id }) => id !== capture.id),
            },
        );
      },
      () => setFailed(capture.id),
    );
  }, [canAttach, capture, failed]);

  if (!capture || windowId === undefined || (canAttach && failed !== capture.id)) return null;

  return (
    <aside
      className="fixed inset-x-3 top-12 z-30 flex items-center gap-2 rounded-lg border bg-popover p-3 text-sm text-popover-foreground shadow-sm"
      aria-label="Chrome capture"
    >
      <p className="min-w-0 flex-1">
        {failed === capture.id
          ? "Couldn’t add Chrome context."
          : "Open a thread to add Chrome context."}
      </p>
      {failed === capture.id && writable ? (
        <Button size="xs" variant="outline" onClick={() => setFailed(null)}>
          Retry
        </Button>
      ) : null}
      <Button
        size="xs"
        variant="ghost"
        onClick={() => void acknowledge(capture, windowId).catch(() => setFailed(capture.id))}
      >
        Discard
      </Button>
    </aside>
  );
}
