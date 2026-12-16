import { executeConnectedEnvironmentHttpRequest } from "@t3tools/client-runtime/state/environmentHttpAuth";
import { createEnvironmentQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationReadScope,
  parsePantherDeploymentReference,
  type PantherDeploymentResult,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { visibleThreadPullRequests } from "@t3tools/shared/threadPullRequests";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/react/collapsible";
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@ui-sdk/react/dialog";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { ChevronDownIcon, RadioTowerIcon, RefreshCwIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { connectionAtomRuntime } from "../../connection/runtime";
import { useQuietThreadShell } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { IconAction } from "../ui/IconAction";

const production = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "panther:production",
  execute: ({
    threadId,
    reference,
  }: {
    readonly threadId: ThreadId;
    readonly reference?: string;
    readonly gitActivity?: string;
  }) =>
    executeConnectedEnvironmentHttpRequest({
      group: "pullRequests",
      method: "POST",
      timeoutMs: 35_000,
      url: (urls) => urls.production(),
      request: ({ client, headers }) =>
        client.production({ headers, payload: { threadId, ...(reference ? { reference } : {}) } }),
    }),
});

const stateText: Record<PantherDeploymentResult["targets"][number]["state"], string> = {
  unknown: "Unconfirmed",
  queued: "Queued",
  deploying: "Deploying",
  live: "Live",
  verified: "Rollout verified",
  failed: "Failed",
  rolled_back: "Rolled back",
};

const checkText: Record<PantherDeploymentResult["checks"], string> = {
  unknown: "Checks unconfirmed",
  checking: "Checking",
  passed: "Checks passed",
  failed: "Checks failed",
};

function ProductionEvidence({ data }: { readonly data: PantherDeploymentResult }) {
  if (!data.revision || !data.commitUrl) {
    return <p className="text-muted-foreground">Couldn’t resolve the exact revision on GitHub.</p>;
  }
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-1 text-muted-foreground">
        <a
          href={data.commitUrl}
          target="_blank"
          rel="noreferrer"
          className="font-mono underline underline-offset-2"
        >
          {data.revision.slice(0, 8)}
        </a>
        <a
          href={`${data.commitUrl}/checks`}
          target="_blank"
          rel="noreferrer"
          className="hover:underline"
        >
          {checkText[data.checks]}
        </a>
      </div>
      {data.targets.length ? (
        <ul className="divide-y divide-border">
          {data.targets.map(({ name, state, revision, url }) => (
            <li
              key={`${name}:${url}`}
              className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 py-1.5"
            >
              {url ? (
                <a
                  href={url}
                  target="_blank"
                  rel="noreferrer"
                  className="min-w-0 break-words hover:underline"
                >
                  {name}
                </a>
              ) : (
                <span>{name}</span>
              )}
              <span
                className={
                  state === "live" || state === "verified"
                    ? "text-success-foreground"
                    : state === "failed"
                      ? "text-destructive"
                      : "text-muted-foreground"
                }
              >
                {stateText[state]}
                {revision && (
                  <span className="ms-1 font-mono text-muted-foreground">
                    {revision.slice(0, 8)}
                  </span>
                )}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-muted-foreground">No production evidence is available.</p>
      )}
    </div>
  );
}

function TrackRevisionDialog({
  reference,
  pinned,
  onTrack,
}: {
  readonly reference: string | undefined;
  readonly pinned: string;
  readonly onTrack: (url: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(pinned);
  const valid = parsePantherDeploymentReference(draft);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) setDraft(pinned);
        setOpen(next);
      }}
    >
      <DialogTrigger render={<Button size="xs" variant="ghost-muted" />}>
        {reference ? "Track a different revision" : "Track a revision"}
      </DialogTrigger>
      <DialogBackdrop className="fixed inset-0 z-50 bg-black/50" />
      <DialogContent className="fixed top-1/2 left-1/2 z-50 w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 space-y-4 rounded-xl border bg-popover p-5 text-popover-foreground shadow-xl">
        <div className="space-y-1">
          <DialogTitle className="font-semibold">Track a revision</DialogTitle>
          <DialogDescription className="text-sm text-muted-foreground">
            Choose the revision to check for this thread. Panther saves this choice on this device.
          </DialogDescription>
        </div>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!valid) return;
            onTrack(valid.url);
            setOpen(false);
          }}
        >
          <Field className="flex flex-col gap-1.5">
            <FieldLabel className="text-sm">GitHub commit or pull request link</FieldLabel>
            <Input
              type="url"
              required
              maxLength={350}
              value={draft}
              onValueChange={setDraft}
              className="h-9 min-w-0 rounded-md border bg-background px-2.5 text-sm outline-ring focus-visible:outline-2"
            />
          </Field>
          <div className="flex justify-end gap-2">
            <DialogClose render={<Button size="sm" variant="ghost-muted" />}>Cancel</DialogClose>
            <Button type="submit" size="sm" disabled={!valid || valid.url === reference}>
              Track
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ThreadProductionPanel({
  threadRef,
  linked,
  gitActivity,
  preferenceKey,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly linked: string | undefined;
  readonly gitActivity: string | undefined;
  readonly preferenceKey: string;
}) {
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(
    () => parsePantherDeploymentReference(localStorage.getItem(preferenceKey) ?? "")?.url ?? "",
  );
  const override = pinned || linked;
  const query = useEnvironmentQuery(
    open
      ? production({
          environmentId: threadRef.environmentId,
          input: {
            threadId: threadRef.threadId,
            ...(override ? { reference: override } : {}),
            ...(gitActivity ? { gitActivity } : {}),
          },
        })
      : null,
  );
  const recorded = query.data?.recordedCommits ?? [];
  const reference = override ?? query.data?.commitUrl ?? recorded[0];
  const track = (url: string) => {
    localStorage.setItem(preferenceKey, url);
    setPinned(url);
  };
  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className="border-t border-border/60"
      data-thread-details-block
    >
      <CollapsibleTrigger className="group flex w-full items-center gap-2 rounded-sm px-2.5 py-2 text-start text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
        <RadioTowerIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="flex-1">Production status</span>
        <ChevronDownIcon aria-hidden className="size-3.5 shrink-0 group-aria-expanded:rotate-180" />
      </CollapsibleTrigger>
      <CollapsiblePanel
        data-thread-production-panel
        className="max-h-80 space-y-2.5 overflow-y-auto overscroll-contain px-2.5 pb-2.5 text-xs"
      >
        {reference ? (
          <div className="flex items-center justify-between gap-1">
            <a
              href={reference}
              target="_blank"
              rel="noreferrer"
              className="min-w-0 truncate text-muted-foreground hover:underline"
            >
              {pinned
                ? "Tracked revision"
                : linked
                  ? "Linked pull request"
                  : "Latest recorded commit"}
            </a>
            <IconAction
              label="Refresh production status"
              toolbar
              onClick={query.refresh}
              disabled={query.isPending}
            >
              <RefreshCwIcon aria-hidden />
            </IconAction>
          </div>
        ) : !query.isPending && !query.error ? (
          <p className="text-muted-foreground">
            No GitHub commit or pull request has been recorded for this thread.
          </p>
        ) : null}
        {recorded.length > 1 || (recorded.length > 0 && linked && !pinned) ? (
          <div className="flex flex-wrap gap-1">
            {recorded.map((url) => (
              <Button
                key={url}
                size="xs"
                variant="ghost-muted"
                aria-pressed={url === (override ?? recorded[0])}
                onClick={() => track(url)}
              >
                {url.slice(url.lastIndexOf("/") + 1, url.lastIndexOf("/") + 9)}
              </Button>
            ))}
          </div>
        ) : null}
        {query.isPending && !query.data && (
          <p role="status" className="text-muted-foreground">
            Checking production…
          </p>
        )}
        {query.error ? (
          <p role="status" className="text-muted-foreground">
            Production status is unavailable.
          </p>
        ) : (
          reference && query.data && <ProductionEvidence data={query.data} />
        )}
        <div className="flex flex-wrap gap-1">
          <TrackRevisionDialog reference={reference} pinned={pinned} onTrack={track} />
          {!reference && (
            <Button
              size="xs"
              variant="ghost-muted"
              onClick={query.refresh}
              disabled={query.isPending}
            >
              {query.error ? "Retry" : "Refresh"}
            </Button>
          )}
          {pinned && (
            <Button
              size="xs"
              variant="ghost-muted"
              onClick={() => {
                localStorage.removeItem(preferenceKey);
                setPinned("");
              }}
            >
              {linked ? "Use linked pull request" : "Use latest commit"}
            </Button>
          )}
        </div>
      </CollapsiblePanel>
    </Collapsible>
  );
}

export function ThreadProductionStatus({
  threadRef,
  gitRepository,
  gitActivity,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly gitRepository: boolean;
  readonly gitActivity?: string | null;
}) {
  const thread = useQuietThreadShell(threadRef);
  const allowed = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationReadScope);
  if (!allowed || !thread) return null;
  const linked =
    visibleThreadPullRequests(thread.pullRequests ?? [])
      .map(({ url }) => parsePantherDeploymentReference(url)?.url)
      .findLast((url) => url !== undefined) ??
    parsePantherDeploymentReference(thread.linkedPullRequest?.url ?? "")?.url;
  const key = `panther:production:${threadRef.environmentId}:${threadRef.threadId}`;
  if (!gitRepository && !linked && !localStorage.getItem(key)) return null;
  return (
    <ThreadProductionPanel
      key={key}
      preferenceKey={key}
      threadRef={threadRef}
      linked={linked}
      gitActivity={gitActivity ?? undefined}
    />
  );
}
