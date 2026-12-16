import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  AuthOrchestrationOperateScope,
  type ScopedThreadRef,
  type WorkBrowserCommitment,
} from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import { FileSearchIcon } from "lucide-react";
import { type Ref, useImperativeHandle, useRef, useState } from "react";

import "./TitlecatRecordAction.css";
import { IconAction } from "../ui/IconAction";
import { Spinner } from "../../components/ui/spinner";
import { toastManager } from "../../components/ui/toast";
import { useComposerDraftStore } from "../../composerDraftStore";
import { previewNavStatus, readThreadPreviewState } from "../../previewStateStore";
import { selectActiveRightPanelSurface, useRightPanelStore } from "../../rightPanelStore";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { isThreadRoutePathname } from "../../threadRoutes";
import { ADD_TO_THREAD_TOOLTIP, isTitlecatFilesPage } from "@t3tools/shared/panther/addToThread";
import { AddToThreadIcon } from "../AddToThreadIcon";
import { useAddItemsToThread } from "../panel/useAddItemsToThread";
import {
  parseTitlecatRecordUrl,
  recordId,
  recordLabel,
  recordLocator,
  type RecordLocator,
} from "../records/recordLinks";
import { recordItemRef, recordReferenceObject } from "../records/recordObject";
import { TitlecatChromeButton } from "../records/TitlecatChromeButton";
import { inspectRecord } from "../records/recordInspector";
import { useActiveThreadRef } from "../panel/useActiveThreadRef";
import { isBrowserForOwner, isWorkspaceOwner } from "../panel/workspaceBrowser";

interface RecordPage {
  readonly url: string;
  readonly threadRef: ScopedThreadRef;
  readonly persistentTab?: number;
  readonly rowAction?: Ref<(request: WorkBrowserCommitment) => void>;
}

export function TitlecatRecordAction(page: RecordPage) {
  const record = parseTitlecatRecordUrl(page.url);
  if (!record && !(page.rowAction && isTitlecatFilesPage(page.url))) return null;
  return (
    <RecordActions
      key={`${scopedThreadKey(page.threadRef)}:${record ? recordId(record) : "files"}:${page.persistentTab ?? "preview"}`}
      {...page}
      record={record}
    />
  );
}

// A browser surface sits beside the Panther panel host. Its selected tab can differ from
// the last tab the preview server opened, and Electron can navigate ahead of the server.
function visibleTab(
  { threadRef, url, persistentTab }: RecordPage,
  composer: ScopedThreadRef | null,
) {
  const surface = selectActiveRightPanelSurface(
    useRightPanelStore.getState().byThreadKey,
    composer ?? threadRef,
  );
  // The native browser renders this action only for its active, committed record.
  // A tab or page change unmounts it and aborts any in-flight record read.
  if (persistentTab !== undefined)
    return surface?.kind === "panther" && surface.section === "persistent-browser"
      ? "persistent:" + persistentTab
      : null;
  if (!isBrowserForOwner(threadRef, surface)) return null;
  const preview = readThreadPreviewState(threadRef);
  const tabId = surface.resourceId;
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

function RecordActions(props: RecordPage & { readonly record: RecordLocator | null }) {
  const { threadRef, record } = props;
  const chat = useActiveThreadRef();
  const composer = isWorkspaceOwner(threadRef) ? chat : threadRef;
  const standalone = composer === null;
  const router = useRouter();
  const addToThread = useAddItemsToThread();
  const canOperate = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const pending = useRef(new Set<string>());
  const [busy, setBusy] = useState(false);
  const compact = props.persistentTab !== undefined;
  const attach = async (source: RecordLocator, newThread: boolean) => {
    const key = recordId(source);
    if (pending.current.has(key)) return;
    const location = router.latestLocation;
    const tab = visibleTab(props, composer);
    const target = standalone ? null : currentComposer(location.pathname, composer);
    if (!tab || (standalone ? !/^\/(?:titlecat|browser)\/?$/.test(location.pathname) : !target))
      return;
    pending.current.add(key);
    setBusy(true);
    await addToThread({
      objects: [recordReferenceObject(source)],
      links: [recordItemRef(source)],
      newThread: newThread || standalone,
      composer: composer && target ? { threadRef: composer, target } : undefined,
    })
      .catch(() => {
        toastManager.add({ type: "error", title: "Couldn’t add this record" });
      })
      .finally(() => {
        pending.current.delete(key);
        setBusy(pending.current.size > 0);
      });
  };

  useImperativeHandle(props.rowAction, () => (request: WorkBrowserCommitment) => {
    if (record || props.persistentTab !== request.tab || !isTitlecatFilesPage(props.url)) return;
    const commitment = recordLocator("commitment", request.id);
    if (commitment) void attach(commitment, request.newThread);
  });

  if (!record) return null;
  const label = recordLabel(record);
  const inspectLabel = `Inspect ${label} in Panther`;
  const addLabel = `Add ${label} to ${standalone ? "a new thread" : "this thread"}`;
  return (
    <div
      data-titlecat-record-actions
      className="flex shrink-0 items-center gap-0.5 pointer-coarse:gap-3"
    >
      <IconAction toolbar label={inspectLabel} onClick={() => inspectRecord(record)}>
        <FileSearchIcon />
      </IconAction>
      {standalone || canOperate ? (
        <IconAction
          toolbar
          label={addLabel}
          tooltip={ADD_TO_THREAD_TOOLTIP}
          disabled={busy}
          aria-busy={busy}
          onClick={(event) => void attach(record, event.shiftKey)}
        >
          {busy ? <Spinner /> : <AddToThreadIcon />}
        </IconAction>
      ) : null}
      {compact && <span aria-hidden="true" className="mx-1 h-5 w-px bg-border" />}
      {!compact && (
        <TitlecatChromeButton
          toolbar
          record={record}
          isCurrent={() => visibleTab(props, composer) !== null}
        />
      )}
    </div>
  );
}
