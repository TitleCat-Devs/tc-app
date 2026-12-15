import type { EnvironmentId, GranolaNote } from "@t3tools/contracts";
import { applyThreadToolOverrides } from "@t3tools/shared/agentTools";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";

import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { Spinner } from "../../components/ui/spinner";
import { toastManager } from "../../components/ui/toast";
import { cn } from "../../lib/utils";
import { useQuietThreadProjection } from "../../state/entities";
import { usePrimaryEnvironment } from "../../state/environments";
import { useAutomaticAgentAccess } from "../connections/agentSetupIntent";
import { useVerifiedGateway } from "../connections/TitlecatMcpRow";
import { isLocalAgentHost } from "../connections/titlecatMcp";
import { ADD_TO_THREAD_TOOLTIP } from "@t3tools/shared/panther/addToThread";
import { AddToThreadIcon } from "../AddToThreadIcon";
import { PANTHER_PAGE_CONTENT } from "../PantherPage";
import { usePantherPanelHost } from "../panel/pantherRouter";
import { useAddItemsToThread } from "../panel/useAddItemsToThread";
import { useTitlecatProject } from "../project/titlecatProject";
import { IconAction } from "../ui/IconAction";
import { captureGranolaConnection, granolaMessage, type meetingTranscript } from "./granola";
import { fullTranscript, granolaReference } from "./granolaExcerpt";

export function AddMeetingButton({
  note,
  add,
  compact = false,
}: {
  readonly note: Pick<GranolaNote, "id" | "title" | "meetingAt">;
  readonly add: ReturnType<typeof useAddItemsToThread>;
  readonly compact?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const attach = (event: MouseEvent<HTMLButtonElement>) => {
    setBusy(true);
    void add({
      objects: [granolaReference(note)],
      isCurrent: captureGranolaConnection(),
      newThread: event.shiftKey,
    })
      .catch(() => {
        toastManager.add({ type: "error", title: "Couldn’t add this to your thread" });
      })
      .finally(() => setBusy(false));
  };
  const icon = busy ? <Spinner /> : <AddToThreadIcon />;
  return compact ? (
    <IconAction
      label="Add meeting to thread"
      tooltip={ADD_TO_THREAD_TOOLTIP}
      disabled={busy}
      aria-busy={busy}
      onClick={attach}
    >
      {icon}
    </IconAction>
  ) : (
    <SharedTooltipTrigger
      label={ADD_TO_THREAD_TOOLTIP}
      render={<Button disabled={busy} aria-busy={busy} onClick={attach} />}
    >
      {icon} Add to thread
    </SharedTooltipTrigger>
  );
}

function useMeetingLookup() {
  const primary = usePrimaryEnvironment();
  const host = usePantherPanelHost();
  const { ref } = useTitlecatProject();
  const enabled = useAutomaticAgentAccess();
  const thread = useQuietThreadProjection(host?.threadRef ?? null)?.projection.thread;
  const destination =
    host?.threadRef?.environmentId ?? ref?.environmentId ?? primary?.environmentId;
  if (
    !window.desktopBridge?.onGranolaAgentRead ||
    !enabled ||
    !primary?.serverConfig ||
    primary.environmentId !== destination ||
    !isLocalAgentHost(primary) ||
    thread?.forkedFrom ||
    thread?.lineage.parentThreadId ||
    thread?.linkOrigin ||
    thread?.delegatedFrom ||
    thread?.workflowRun ||
    thread?.handoff
  )
    return null;
  const settings = resolveProjectSettings(
    primary.serverConfig.settings,
    thread?.projectId ?? ref?.projectId ?? null,
  ).settings;
  const effective = applyThreadToolOverrides(settings, thread?.toolOverrides);
  return effective.mcpServers.titlecat?.enabled ? primary.environmentId : null;
}

function MeetingAccess({
  environmentId,
  children,
}: {
  readonly environmentId: EnvironmentId;
  readonly children: ReactNode;
}) {
  const gateway = useVerifiedGateway(environmentId);
  if (gateway.workspace && gateway.connected)
    return (
      <p className="min-w-36 flex-1 text-pretty text-muted-foreground text-xs">
        Your agent can read the summary and transcript when you send this link.
      </p>
    );
  if (
    gateway.ready &&
    (gateway.isPending || (gateway.checkGrant && gateway.grant.status === "loading"))
  ) {
    return (
      <span role="status" className="text-muted-foreground text-xs">
        Checking agent access…
      </span>
    );
  }
  return children;
}

export type TranscriptSource = ReturnType<typeof meetingTranscript>;

export function MeetingActions({
  note,
  source,
}: {
  readonly note: GranolaNote;
  readonly source: TranscriptSource;
}) {
  const add = useAddItemsToThread();
  const environmentId = useMeetingLookup();
  const fallback = <TranscriptFallback note={note} source={source} add={add} />;
  return (
    <footer
      className={cn(
        PANTHER_PAGE_CONTENT,
        "flex shrink-0 flex-wrap items-center gap-2 border-t py-3 text-sm",
      )}
    >
      <AddMeetingButton note={note} add={add} />
      {environmentId ? (
        <MeetingAccess key={environmentId} environmentId={environmentId}>
          {fallback}
        </MeetingAccess>
      ) : (
        fallback
      )}
    </footer>
  );
}

function TranscriptFallback({
  note,
  source,
  add,
}: {
  readonly note: GranolaNote;
  readonly source: TranscriptSource;
  readonly add: ReturnType<typeof useAddItemsToThread>;
}) {
  const request = useRef<AbortController | null>(null);
  const [count, setCount] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const cancel = () => {
    request.current?.abort();
    request.current = null;
    setCount(null);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- This control unmounts on a change of meeting, destination or account.
  useEffect(() => () => request.current?.abort(), []);
  const attachFullTranscript = (newThread: boolean) => {
    if (request.current) return;
    const controller = new AbortController();
    const isCurrent = captureGranolaConnection();
    request.current = controller;
    setCount(0);
    setError(null);
    void source
      .full(controller.signal, setCount)
      .then(async (items) => {
        if (controller.signal.aborted || !isCurrent()) return;
        if (!items.some((item) => item.text.trim())) {
          setError("There’s no transcript for this meeting.");
          return;
        }
        const item = fullTranscript(note, items);
        await add({ objects: [item], isCurrent, newThread });
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted || !isCurrent()) return;
        const message =
          reason instanceof Error && reason.cause === "oversize"
            ? reason.message
            : granolaMessage(reason);
        setError(message + " Nothing was attached.");
      })
      .finally(() => {
        if (request.current === controller && !controller.signal.aborted) {
          request.current = null;
          setCount(null);
        }
      });
  };
  return (
    <>
      {count === null ? (
        <>
          <SharedTooltipTrigger
            label={ADD_TO_THREAD_TOOLTIP}
            render={
              <Button
                variant="outline"
                aria-label="Add full transcript to thread"
                onClick={(event) => attachFullTranscript(event.shiftKey)}
              />
            }
          >
            <AddToThreadIcon />
            Add full transcript
          </SharedTooltipTrigger>
          <p className="basis-full text-muted-foreground text-xs">
            This agent can’t open meeting links. Attach the transcript to share the conversation.
          </p>
        </>
      ) : (
        <>
          <span
            role="status"
            className="inline-flex flex-1 items-center gap-2 text-muted-foreground text-sm tabular-nums"
          >
            <Spinner size="sm" />
            {count ? count.toLocaleString() + " passages loaded" : "Loading transcript…"}
          </span>
          <Button variant="ghost" onClick={cancel}>
            Cancel
          </Button>
        </>
      )}
      {error && (
        <p role="alert" className="basis-full text-destructive-foreground text-xs">
          {error}
        </p>
      )}
    </>
  );
}
