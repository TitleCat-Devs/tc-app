import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/react/collapsible";
import { ChevronDownIcon } from "lucide-react";
import {
  type PantherDeploymentResult,
  type PantherThreadProduction,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useEffect, useEffectEvent, useState } from "react";

import { cn } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { formatDayAwareTimestamp } from "../../timestampFormat";
import { productionQuery } from "./productionQuery";
import { ProductionStages } from "./ProductionStages";
import { commitStatus, productionDot, productionText, targetStatus } from "./productionStatus";

type Commit = PantherThreadProduction["commits"][number];
const shortSha = (revision: string) => revision.slice(0, 8);

function CommitLink({ url }: { readonly url: string }) {
  const sha = url.split("/").at(-1) ?? "";
  return (
    <a
      href={url}
      aria-description={sha}
      target="_blank"
      rel="noreferrer"
      className="relative z-10 rounded outline-none hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      {shortSha(sha)}
    </a>
  );
}

function TargetFacts({
  targets,
  showEvidence,
}: {
  readonly targets: PantherDeploymentResult["targets"];
  readonly showEvidence: boolean;
}) {
  const reported = targets.filter(({ state }) => state !== "unknown");
  const visible = reported.length ? reported : targets;
  if (visible.length === 0) return null;
  return (
    <>
      {visible.slice(0, 3).map(({ name, state, revision, url }, index) => {
        const status = targetStatus[state];
        const text =
          showEvidence && revision && state !== "unknown"
            ? `${status.word.toLowerCase()} ${shortSha(revision)}`
            : status.word.toLowerCase();
        const fact = (
          <>
            {name}
            {(showEvidence || targets.length > 1) && (
              <>
                {" "}
                <span className={productionText[status.tone]}>{text}</span>
              </>
            )}
          </>
        );
        return (
          <span
            key={`${name}:${url}:${revision}`}
            className="inline-flex min-w-0 items-baseline gap-x-1.5"
          >
            {index > 0 && <span aria-hidden>·</span>}
            {showEvidence && url && state !== "unknown" ? (
              <a
                href={url}
                target="_blank"
                rel="noreferrer"
                className="relative z-10 rounded text-foreground underline decoration-muted-foreground/50 underline-offset-2 hover:decoration-current focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                {fact}
              </a>
            ) : (
              <span>{fact}</span>
            )}
          </span>
        );
      })}
      {targets.length > Math.min(3, visible.length) && (
        <span>+{targets.length - Math.min(3, visible.length)}</span>
      )}
    </>
  );
}

export function ProductionCommitCard({
  threadRef,
  commit,
  history,
  intended,
  intend,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly commit: Commit;
  readonly history: ReadonlyArray<Commit>;
  readonly intended: boolean;
  readonly intend: (url: string | null) => void;
}) {
  const { evidence, url, replacedBy } = commit;
  const [open, setOpen] = useState(false);
  const detail = useEnvironmentQuery(
    open || intended
      ? productionQuery({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId, workflowFor: url },
        })
      : null,
  );
  const workflows = detail.data?.commits.find((item) => item.url === url)?.evidence.workflows;
  const stagesActive = workflows?.some(({ stages }) =>
    stages.some(({ state }) => state === "queued" || state === "running"),
  );
  const refreshStages = useEffectEvent(() => {
    if (document.visibilityState === "visible" && !detail.isPending) detail.refresh();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- running stages can finish while the card stays open
  useEffect(() => {
    if (!open || !stagesActive) return;
    const interval = window.setInterval(refreshStages, 30_000);
    return () => window.clearInterval(interval);
  }, [open, stagesActive]);
  const status = commitStatus(evidence);
  const repository = url.split("/").slice(3, 5).join("/");
  const name = evidence.title ?? repository;
  const previous = history.length === 1 ? history[0] : undefined;
  const pull = previous?.replacementPull;
  const liveAt =
    !replacedBy && status.tone === "live"
      ? evidence.targets
          .flatMap(({ observedAt }) => (observedAt ? [observedAt] : []))
          .sort()
          .at(-1)
      : undefined;
  return (
    <li>
      <Collapsible className="group/card" open={open} onOpenChange={setOpen}>
        <div
          className="group/header relative grid grid-cols-[0.5rem_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 px-2.5 py-2.5 focus-within:bg-accent/35 hover:bg-accent/35 @min-[29rem]/production:grid-cols-[0.5rem_minmax(0,1fr)_minmax(0,1fr)_6.375rem]"
          onPointerEnter={(event) => {
            if (!open && event.pointerType !== "touch") intend(url);
          }}
          onPointerLeave={() => intend(null)}
        >
          <CollapsibleTrigger
            aria-label={`Stages for ${name}. ${status.word}`}
            className="absolute inset-0 z-[1] rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            onFocus={() => {
              if (!open) intend(url);
            }}
            onBlur={() => intend(null)}
          />
          <span
            aria-hidden
            className={cn("mt-1 size-2 self-start rounded-full", productionDot[status.tone])}
          />
          <div className="min-w-0">
            <div className="line-clamp-2 font-semibold leading-tight">{name}</div>
            <div className="mt-1 flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 break-all text-muted-foreground">
              {evidence.title && <span className="truncate">{repository}</span>}
              <span className="flex items-center gap-1 font-mono">
                {previous && (
                  <>
                    <CommitLink url={previous.url} />
                    <span aria-hidden>→</span>
                  </>
                )}
                <CommitLink url={url} />
                {replacedBy && (
                  <>
                    <span aria-hidden>→</span>
                    <CommitLink url={replacedBy} />
                  </>
                )}
              </span>
              {history.length > 1 && <span>{history.length} superseded</span>}
            </div>
          </div>
          <div className="col-start-3 row-start-1 flex min-w-0 items-center justify-end gap-1.5 @min-[29rem]/production:col-start-4">
            <span
              className={cn(
                "grid max-w-24 text-right font-medium leading-tight",
                productionText[status.tone],
              )}
            >
              {replacedBy ? "Superseded" : status.word}
              {liveAt && (
                <time dateTime={liveAt} className="text-3xs font-normal text-muted-foreground">
                  {formatDayAwareTimestamp(liveAt, "locale")}
                </time>
              )}
            </span>
            <ChevronDownIcon
              aria-hidden
              className="size-3.5 shrink-0 text-muted-foreground group-data-open/card:rotate-180"
            />
          </div>
          {(evidence.targets.length > 0 || pull) && (
            <div className="col-span-2 col-start-2 row-start-2 grid min-w-0 text-muted-foreground @min-[29rem]/production:col-span-1 @min-[29rem]/production:col-start-3 @min-[29rem]/production:row-start-1">
              <div className="col-start-1 row-start-1 flex flex-wrap content-center gap-x-1.5 group-focus-within/header:invisible group-hover/header:invisible group-data-open/card:pointer-coarse:invisible">
                <TargetFacts targets={evidence.targets} showEvidence={false} />
              </div>
              <div className="pointer-events-none absolute col-start-1 row-start-1 flex min-w-0 flex-wrap content-center gap-x-1.5 gap-y-0.5 opacity-0 group-focus-within/header:pointer-events-auto group-focus-within/header:static group-focus-within/header:opacity-100 group-hover/header:pointer-events-auto group-hover/header:static group-hover/header:opacity-100 group-data-open/card:pointer-coarse:pointer-events-auto group-data-open/card:pointer-coarse:static group-data-open/card:pointer-coarse:opacity-100 @min-[29rem]/production:static">
                <TargetFacts targets={evidence.targets} showEvidence />
                {pull && (
                  <a
                    href={pull}
                    target="_blank"
                    rel="noreferrer"
                    className="relative z-10 rounded text-foreground underline decoration-muted-foreground/50 underline-offset-2 hover:decoration-current focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  >
                    PR #{pull.split("/").at(-1)}
                  </a>
                )}
              </div>
            </div>
          )}
        </div>
        <CollapsiblePanel className="border-t bg-muted/25 px-3 py-2.5">
          {history.length > 1 && (
            <ul
              aria-label="Superseded commits"
              className="mb-2 flex flex-wrap gap-x-3 gap-y-1 text-muted-foreground"
            >
              {history.map((old) => (
                <li key={old.url} className="flex items-baseline gap-1 font-mono">
                  <CommitLink url={old.url} />
                  <span aria-hidden>→</span>
                  <CommitLink url={old.replacedBy ?? url} />
                </li>
              ))}
            </ul>
          )}
          <ProductionStages
            evidence={workflows ? { ...evidence, workflows } : evidence}
            loadingWorkflows={detail.isPending && !workflows}
          />
        </CollapsiblePanel>
      </Collapsible>
    </li>
  );
}
