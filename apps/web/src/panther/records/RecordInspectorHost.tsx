import { useRouter } from "@tanstack/react-router";
import { lazy, Suspense, useEffect, useState } from "react";

import { openCommandPalette } from "../../commandPaletteBus";
import { Dialog, DialogPopup, DialogTitle } from "../../components/ui/dialog";
import { useThreadRouteTarget } from "../../hooks/useThreadRouteTarget";
import { useActiveThreadRef } from "../panel/useActiveThreadRef";
import { closeRecord, useRecordInspection } from "./recordInspector";
import { recordId, recordLabel, type RecordLocator } from "./recordLinks";

const RecordDetail = lazy(async () => ({ default: (await import("./RecordDetail")).RecordDetail }));

export function RecordInspectorHost() {
  const inspection = useRecordInspection();
  if (!inspection) return null;
  return <RecordInspector key={recordId(inspection.target)} {...inspection} />;
}

function RecordInspector({
  target,
  returnQuery,
}: {
  readonly target: RecordLocator;
  readonly returnQuery?: string | undefined;
}) {
  const router = useRouter();
  const threadRef = useActiveThreadRef();
  const route = useThreadRouteTarget();
  const composer = threadRef
    ? { threadRef, target: route?.kind === "draft" ? route.draftId : threadRef }
    : undefined;
  const [related, setRelated] = useState<readonly RecordLocator[]>([]);
  const current = related.at(-1) ?? target;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A record opened beside one composer must not follow navigation to a different thread.
  useEffect(() => router.subscribe("onBeforeNavigate", closeRecord), [router]);

  function back() {
    if (related.length) {
      setRelated(related.slice(0, -1));
      return;
    }
    closeRecord();
    if (returnQuery) openCommandPalette({ query: returnQuery });
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) closeRecord();
      }}
    >
      <DialogPopup className="max-w-3xl">
        <DialogTitle className="sr-only">{recordLabel(current)}</DialogTitle>
        <div
          key={recordId(current)}
          className="flex min-h-0 flex-col gap-4 overflow-y-auto overscroll-contain p-4 sm:p-6"
        >
          <Suspense
            fallback={
              <p role="status" className="text-muted-foreground text-sm">
                Loading record…
              </p>
            }
          >
            <RecordDetail
              target={current}
              backLabel={related.length ? "Back to record" : returnQuery ? "Back to results" : null}
              onBack={back}
              onRelated={(record) => setRelated([...related, record])}
              inspector={{ composer, close: closeRecord }}
            />
          </Suspense>
        </div>
      </DialogPopup>
    </Dialog>
  );
}
