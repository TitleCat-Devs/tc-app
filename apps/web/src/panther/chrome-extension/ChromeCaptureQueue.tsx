import { useAtomValue } from "@effect/atom-react";
import {
  scopedProjectKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import {
  AuthOrchestrationOperateScope,
  EnvironmentId,
  ThreadId,
  type ScopedProjectRef,
} from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { Button } from "../../components/ui/button";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useThreadRouteTarget } from "../../hooks/useThreadRouteTarget";
import { readProject, useProjects, useQuietThreadShell } from "../../state/entities";
import { readEnvironment, useEnvironments } from "../../state/environments";
import {
  readEnvironmentScope,
  useEnvironmentsWithScope,
  useEnvironmentScope,
} from "../../state/session";
import { allReachableShellsLiveAtom } from "../../state/shell";
import { isThreadRoutePathname } from "../../threadRoutes";
import { useOpenOwnedThread } from "../links/useOpenOwnedThread";
import { attachWorkObjectsToComposer } from "../panel/pantherComposerContextStore";
import { revealPantherThread } from "../panel/usePromotePageToPanel";
import { parseTitlecatRecordUrl } from "../records/recordLinks";
import { recordItemRef, recordReferenceObject } from "../records/recordObject";
import { readChromeTabThread } from "./panelLocation";
import { ChromeLinkedSession } from "./ChromeLinkedSession";
import { getChromeTitlecatSession } from "./chromeTitlecatAccount";
import { CHROME_CAPTURE_OBJECT_KIND, type ChromeTabThread, chromeSidePanel } from "./runtime";
import type { ChromeWebItem } from "./webItems";

interface Capture {
  readonly id: string;
  readonly tabId?: number;
  readonly kind: "page" | "selection" | "titlecat-record" | "workspace-item";
  readonly url: string;
  readonly title?: string;
  readonly text?: string;
  readonly item?: ChromeWebItem;
  readonly newThread: boolean;
}

interface OpenLinkedSession {
  readonly id: string;
  readonly tabId: number;
  readonly kind: "open-linked-session";
  readonly destination?: ChromeTabThread;
  readonly publication?: string;
  readonly profile: string;
  readonly newThread: false;
}

interface Queue {
  readonly windowId: number;
  readonly captures: readonly (Capture | OpenLinkedSession)[];
}

const ChromeLandingBlocked = createContext(false);

export function useChromeDraftLandingBlocked() {
  return useContext(ChromeLandingBlocked);
}

function useCaptureProject(current: ScopedProjectRef | null, picked: string | null) {
  const { environments } = useEnvironments();
  const writable = useEnvironmentsWithScope(environments, AuthOrchestrationOperateScope);
  const ready = useAtomValue(allReachableShellsLiveAtom);
  const projects = useProjects();
  const activeKey = current && scopedProjectKey(current);
  const choices = projects.flatMap((project) => {
    const ref = scopeProjectRef(project.environmentId, project.id);
    const key = scopedProjectKey(ref);
    const device = environments.find(
      (environment) => environment.environmentId === project.environmentId,
    );
    if (
      project.archivedAt != null ||
      (project.isScratch && key !== activeKey) ||
      device?.connection.phase !== "connected" ||
      !writable.has(project.environmentId)
    )
      return [];
    return [{ key, ref, project, device: device.label }];
  });
  const active = choices.find(({ key }) => key === activeKey);
  const chosen = choices.find(({ key }) => key === picked);
  return {
    choices,
    ready,
    ref:
      chosen?.ref ??
      active?.ref ??
      (ready && !current && choices.length === 1 ? choices[0]!.ref : null),
  };
}

function projectCanStart(ref: ScopedProjectRef) {
  const project = readProject(ref);
  return (
    project !== null &&
    project.archivedAt == null &&
    readEnvironment(ref.environmentId)?.connection.phase === "connected" &&
    readEnvironmentScope(ref.environmentId, AuthOrchestrationOperateScope)
  );
}

export function ChromeCaptureQueue({ children }: { readonly children: ReactNode }) {
  const [queue, setQueue] = useState<Queue | null>();
  const [activeTabId, setActiveTabId] = useState<number | null>();
  const [failed, setFailed] = useState<string | null>(null);
  const [picked, setPicked] = useState<{ captureId: string; key: string } | null>(null);
  const [publication, setPublication] = useState<{ id: string; tabId: number } | null>(null);
  const processing = useRef(false);
  const attached = useRef(new Map<string, ChromeTabThread>());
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
  const openOwnedThread = useOpenOwnedThread();
  const router = useRouter();
  const capture = queue?.captures.find(({ tabId }) => tabId === undefined || tabId === activeTabId);
  const windowId = queue?.windowId;
  const currentProject =
    threadRef && projectId ? scopeProjectRef(threadRef.environmentId, projectId) : null;
  const destinationProject = useCaptureProject(
    currentProject,
    picked?.captureId === capture?.id ? (picked?.key ?? null) : null,
  );
  const canAttach =
    capture?.kind === "open-linked-session"
      ? !capture.destination || destinationProject.ready
      : capture?.newThread
        ? destinationProject.ref !== null
        : !!(target && threadRef && writable);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follow this Chrome window's active tab and capture inbox
  useEffect(() => {
    const chrome = chromeSidePanel();
    if (!chrome) return;
    let active = true;
    let unsubscribe: (() => void) | undefined;
    void chrome.windows
      .getCurrent()
      .then(async ({ id }) => {
        if (!active) return;
        if (id === undefined) {
          setActiveTabId(null);
          setQueue(null);
          return;
        }
        const key = `pantherCapture:${id}`;
        const tabs = chrome.tabs;
        let activation = 0;
        const showTab = async (tabId: number) => {
          const current = activation + 1;
          activation = current;
          setActiveTabId(undefined);
          setPublication(null);
          const thread = await readChromeTabThread(chrome, tabId).catch(() => null);
          if (!active || activation !== current) return;
          if (thread && router.latestLocation.pathname !== thread) {
            await router.navigate({ href: thread, replace: true }).catch(() => undefined);
          }
          if (active && activation === current) setActiveTabId(tabId);
        };
        const onActivated = ({ windowId, tabId }: { windowId: number; tabId: number }) => {
          if (windowId === id) void showTab(tabId);
        };
        const showInitialTab = (tabId?: number) => {
          if (!active || activation !== 0) return;
          if (tabId === undefined) setActiveTabId(null);
          else void showTab(tabId);
        };
        if (tabs) {
          tabs.onActivated.addListener(onActivated);
          void tabs.query({ active: true, windowId: id }).then(
            ([tab]) => showInitialTab(tab?.id),
            () => showInitialTab(),
          );
        } else {
          showInitialTab();
        }
        let updated = false;
        const show = (value: unknown) =>
          setQueue({ windowId: id, captures: Array.isArray(value) ? value : [] });
        const onChanged = (changes: Readonly<Record<string, { readonly newValue?: unknown }>>) => {
          if (!Object.hasOwn(changes, key)) return;
          updated = true;
          show(changes[key]?.newValue);
        };
        chrome.storage.session.onChanged.addListener(onChanged);
        unsubscribe = () => {
          chrome.storage.session.onChanged.removeListener(onChanged);
          tabs?.onActivated.removeListener(onActivated);
        };
        const initial = await chrome.storage.session.get(key);
        if (active && !updated) show(initial[key]);
      })
      .catch(() => {
        if (active) {
          setActiveTabId(null);
          setQueue(null);
        }
      });
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [router]);

  async function acknowledge(
    item: Capture | OpenLinkedSession,
    id: number,
    destination?: ChromeTabThread,
  ) {
    const reply = await chromeSidePanel()?.runtime.sendMessage({
      type: "pantherCaptureAck",
      windowId: id,
      id: item.id,
      ...(item.tabId !== undefined && destination ? { destination } : {}),
    });
    if (!reply || typeof reply !== "object" || !("ok" in reply) || reply.ok !== true) {
      throw new Error("Couldn’t remove the capture from Chrome’s inbox.");
    }
    attached.current.delete(item.id);
  }

  const applyCapture = useEffectEvent(async () => {
    if (!capture || windowId === undefined) return false;
    if (capture.kind === "open-linked-session") {
      if ((await getChromeTitlecatSession())?.id !== capture.profile) {
        await acknowledge(capture, windowId);
        return true;
      }
      const openPublication = (id: string) => setPublication({ id, tabId: capture.tabId });
      const { destination, publication } = capture;
      if (!destination) {
        if (publication) openPublication(publication);
        await acknowledge(capture, windowId);
        return true;
      }
      const ref = scopeThreadRef(
        EnvironmentId.make(destination.environmentId),
        ThreadId.make(destination.threadId),
      );
      setPublication(null);
      await openOwnedThread(ref, {
        fallback: publication ? () => openPublication(publication) : null,
      });
      await acknowledge(
        capture,
        windowId,
        isThreadRoutePathname(router.latestLocation.pathname, ref) ? destination : undefined,
      );
      return true;
    }
    let linked = attached.current.get(capture.id);
    if (!linked) {
      const record =
        capture.kind === "titlecat-record" ? parseTitlecatRecordUrl(capture.url) : null;
      if (capture.kind === "titlecat-record" && !record)
        throw new Error("Invalid TitleCat record.");
      let destination = target && threadRef ? { target, threadRef } : null;
      if (capture.newThread) {
        const project = destinationProject.ref;
        if (!project || !projectCanStart(project)) throw new Error("The project is unavailable.");
        const opened = await startThread(project, { freshDraft: true });
        const session = opened && useComposerDraftStore.getState().getDraftSession(opened.draftId);
        if (
          !opened ||
          session?.environmentId !== project.environmentId ||
          session.projectId !== project.projectId ||
          session.threadId !== opened.threadId ||
          session.promotedTo ||
          router.latestLocation.pathname !== `/draft/${opened.draftId}` ||
          !projectCanStart(project)
        )
          throw new Error("The draft changed before Chrome could add this context.");
        destination = {
          target: opened.draftId,
          threadRef: scopeThreadRef(session.environmentId, session.threadId),
        };
      }
      if (
        !destination ||
        !readEnvironmentScope(destination.threadRef.environmentId, AuthOrchestrationOperateScope)
      )
        throw new Error("The destination changed before Chrome could add this context.");
      attachWorkObjectsToComposer({
        ...destination,
        ...(record
          ? { links: [recordItemRef(record)] }
          : capture.item
            ? {
                links: [
                  {
                    id: capture.item.key,
                    kind: CHROME_CAPTURE_OBJECT_KIND,
                    title: capture.item.title,
                    url: capture.item.url,
                    ...(capture.item.account ? { group: capture.item.account } : {}),
                  },
                ],
              }
            : {}),
        objects: record
          ? [recordReferenceObject(record)]
          : [
              {
                kind: CHROME_CAPTURE_OBJECT_KIND,
                ...(capture.item ? { id: capture.item.key } : {}),
                title: capture.item?.title || capture.title || new URL(capture.url).hostname,
                source: "Chrome",
                link: capture.url,
                body: capture.item ? "" : capture.text || "",
              },
            ],
      });
      revealPantherThread(destination.threadRef, { includeThreadPreview: true });
      linked = {
        ...destination.threadRef,
        ...(typeof destination.target === "string" ? { draftId: destination.target } : {}),
      };
      attached.current.set(capture.id, linked);
    }
    await acknowledge(capture, windowId, linked);
    return true;
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- deliver a Chrome capture once a writable composer is visible
  useEffect(() => {
    if (!capture || failed === capture.id || !canAttach || processing.current) return;
    processing.current = true;
    void applyCapture().then(
      (acknowledged) => {
        processing.current = false;
        if (!acknowledged) return;
        setQueue(
          (current) =>
            current && {
              ...current,
              captures: current.captures.filter(({ id }) => id !== capture.id),
            },
        );
      },
      () => {
        processing.current = false;
        setFailed(capture.id);
      },
    );
  }, [canAttach, capture, failed]);

  const showPicker =
    capture?.newThread &&
    !canAttach &&
    destinationProject.ready &&
    destinationProject.choices.length > 0;
  return (
    <ChromeLandingBlocked.Provider
      value={queue === undefined || activeTabId === undefined || capture?.newThread === true}
    >
      {children}
      {publication && publication.tabId === activeTabId ? (
        <ChromeLinkedSession
          key={publication.id}
          id={publication.id}
          onClose={() => setPublication(null)}
        />
      ) : null}
      {capture && windowId !== undefined && (!canAttach || failed === capture.id) ? (
        <aside
          className="fixed inset-x-3 top-12 z-30 grid gap-2 rounded-lg border bg-popover p-3 text-sm text-popover-foreground shadow-sm"
          aria-label="Chrome capture"
        >
          <div className="flex items-center gap-2">
            <p role="status" className="min-w-0 flex-1">
              {failed === capture.id
                ? "Couldn’t add Chrome context."
                : showPicker
                  ? "Choose a project for the new draft."
                  : !destinationProject.ready
                    ? "Connecting to Panther…"
                    : capture.newThread
                      ? "Open a project on a connected Panther environment."
                      : "Open a thread to add Chrome context."}
            </p>
            {failed === capture.id && canAttach ? (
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
          </div>
          {showPicker ? (
            <Select
              value={null}
              onValueChange={(key: string | null) => {
                if (key) {
                  setFailed(null);
                  setPicked({ captureId: capture.id, key });
                }
              }}
            >
              <SelectTrigger size="sm" aria-label="Choose a project">
                <SelectValue>Choose a project</SelectValue>
              </SelectTrigger>
              <SelectPopup alignItemWithTrigger={false}>
                {destinationProject.choices.map(({ key, project, device }) => (
                  <SelectItem key={key} value={key} title={project.workspaceRoot}>
                    {project.title} · {device}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}
        </aside>
      ) : null}
    </ChromeLandingBlocked.Provider>
  );
}
