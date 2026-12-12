import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import { FileSearchIcon, MessageSquarePlusIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";

import "./TitlecatRecordAction.css";
import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { Spinner } from "../../components/ui/spinner";
import { toastManager } from "../../components/ui/toast";
import { useComposerDraftStore } from "../../composerDraftStore";
import { previewNavStatus, readThreadPreviewState } from "../../previewStateStore";
import { RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY } from "../../rightPanelLayout";
import { selectActiveRightPanelSurface, useRightPanelStore } from "../../rightPanelStore";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { isThreadRoutePathname } from "../../threadRoutes";
import { NEW_THREAD_HINT } from "../keybindingLabels";
import { attachWorkObjectsToComposer } from "../panel/pantherComposerContextStore";
import { useAddItemsToThread } from "../panel/useAddItemsToThread";
import {
  parseTitlecatRecordUrl,
  recordHref,
  recordId,
  recordLabel,
  type RecordLocator,
} from "../records/recordLinks";
import { recordItemRef, recordObject } from "../records/recordObject";
import { getTitlecatRecord } from "../records/recordsApi";
import { TitlecatChromeButton } from "../records/TitlecatChromeButton";
import { isTitlecatSignInRequired } from "../titlecat/titlecatAdmin";
import { onTitlecatSessionReset } from "../titlecat/titlecatSession";
import { keepTitlecatTabOnRecordAttach, titlecatPageThreadRef } from "./openTitlecatBrowser";

interface RecordPage {
  readonly url: string;
  readonly threadRef: ScopedThreadRef;
}

export function TitlecatRecordAction(page: RecordPage) {
  const record = parseTitlecatRecordUrl(page.url);
  if (!record) return null;
  return (
    <RecordActions
      key={`${scopedThreadKey(page.threadRef)}:${recordId(record)}`}
      {...page}
      record={record}
    />
  );
}

// A browser surface sits beside the Panther panel host. Its selected tab can differ from
// the last tab the preview server opened, and Electron can navigate ahead of the server.
function visibleTab({ threadRef, url }: RecordPage, standalone: boolean) {
  const preview = readThreadPreviewState(threadRef);
  let tabId = preview.activeTabId;
  if (standalone) {
    if (!tabId || !preview.sessions[tabId]) tabId = Object.keys(preview.sessions)[0] ?? null;
  } else {
    const surface = selectActiveRightPanelSurface(
      useRightPanelStore.getState().byThreadKey,
      threadRef,
    );
    if (surface?.kind !== "preview") return null;
    tabId = surface.resourceId ?? tabId;
  }
  const snapshot = tabId && preview.sessions[tabId];
  if (!snapshot || preview.suppressedTabIds.has(snapshot.tabId)) return null;
  const desktop =
    snapshot.runtime === "server" ? null : (preview.desktopByTabId[snapshot.tabId] ?? null);
  const status = previewNavStatus(snapshot, desktop);
  return !desktop?.loading && status._tag === "Success" && status.url === url
    ? `${preview.serverEpoch}:${snapshot.tabId}`
    : null;
}

function currentComposer(pathname: string, threadRef: ScopedThreadRef) {
  if (!readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope)) return null;
  if (isThreadRoutePathname(pathname, threadRef)) return threadRef;
  const drafts = useComposerDraftStore.getState();
  const id = drafts.getDraftIdByRef(threadRef);
  if (!id || pathname !== `/draft/${id}` || drafts.getDraftSession(id)?.promotedTo) return null;
  return id;
}

function RecordActions(props: RecordPage & { readonly record: RecordLocator }) {
  const { threadRef, record } = props;
  const standalone = threadRef.threadId === titlecatPageThreadRef(threadRef.environmentId).threadId;
  const router = useRouter();
  const addToThread = useAddItemsToThread();
  const canOperate = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const pending = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const label = recordLabel(record);
  const inspectLabel = `Inspect ${label} in Panther`;
  const addLabel = `Add ${label} to ${standalone ? "a new thread" : "this thread"}`;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancel the workspace request when the visible page or signed-in employee changes
  useLayoutEffect(() => {
    const cancel = () => pending.current?.abort();
    const unsubscribe = onTitlecatSessionReset(cancel);
    return () => {
      unsubscribe();
      cancel();
    };
  }, []);

  const inspect = () => {
    const href = recordHref(record);
    if (standalone) {
      void router.navigate({ href });
    } else {
      useRightPanelStore.getState().openPanther(threadRef, { section: "records", href });
    }
  };

  const attach = async (newThread: boolean) => {
    if (pending.current) return;
    const location = router.latestLocation;
    const tab = visibleTab(props, standalone);
    const target = standalone ? null : currentComposer(location.pathname, threadRef);
    if (!tab || (standalone ? !/^\/titlecat\/?$/.test(location.pathname) : !target)) return;
    const controller = new AbortController();
    const isCurrent = () =>
      !controller.signal.aborted &&
      router.latestLocation === location &&
      visibleTab(props, standalone) === tab &&
      (standalone || currentComposer(location.pathname, threadRef) === target);
    pending.current = controller;
    setBusy(true);
    try {
      const file = await getTitlecatRecord(record, controller.signal);
      if (isCurrent()) {
        const items = { objects: [recordObject(file)], links: [recordItemRef(file)] };
        if (!target || newThread) {
          const stop = standalone ? keepTitlecatTabOnRecordAttach(router) : undefined;
          await addToThread({ ...items, newThread: true }).finally(stop);
        } else {
          attachWorkObjectsToComposer({ ...items, target, threadRef });
          const panel = useRightPanelStore.getState();
          if (window.matchMedia(RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY).matches)
            panel.close(threadRef);
          else panel.setMaximized(threadRef, false);
        }
      }
    } catch (error) {
      if (isCurrent()) {
        toastManager.add({
          type: "error",
          title: "Couldn’t add this record",
          description: isTitlecatSignInRequired(error)
            ? "Sign in to TitleCat in Panther and try again."
            : "Use Inspect to check your access and try again.",
        });
      }
    }
    pending.current = null;
    setBusy(false);
  };

  return (
    <div
      data-titlecat-record-actions
      className="@container flex min-w-40 max-w-56 flex-1 items-center gap-1 has-[[aria-haspopup=menu]]:min-w-48"
    >
      <SharedTooltipTrigger
        label={inspectLabel}
        render={
          <Button
            type="button"
            size="xs"
            variant="secondary"
            aria-label={inspectLabel}
            onClick={inspect}
          />
        }
      >
        <FileSearchIcon />
        <span className="hidden @min-[16rem]:inline sm:@min-[14rem]:inline">Inspect</span>
      </SharedTooltipTrigger>
      {standalone || canOperate ? (
        <SharedTooltipTrigger
          label={`${addLabel}. The agent only gets the attached record details when you send.${standalone ? "" : ` ${NEW_THREAD_HINT}`}`}
          render={
            <Button
              type="button"
              size="xs"
              disabled={busy}
              aria-label={addLabel}
              onClick={(event) => void attach(event.shiftKey)}
            />
          }
        >
          {busy ? <Spinner size="sm" /> : <MessageSquarePlusIcon />}
          Add to thread
        </SharedTooltipTrigger>
      ) : null}
      <TitlecatChromeButton
        compact
        record={record}
        isCurrent={() => visibleTab(props, standalone) !== null}
      />
    </div>
  );
}
