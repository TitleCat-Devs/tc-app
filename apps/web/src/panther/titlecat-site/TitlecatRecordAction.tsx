import type { ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { FileSearchIcon } from "lucide-react";

import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { useRightPanelStore } from "../../rightPanelStore";
import {
  parseTitlecatRecordUrl,
  recordHref,
  recordLabel,
  type RecordLocator,
} from "../records/recordLinks";
import { titlecatPageThreadRef } from "./openTitlecatBrowser";

export function TitlecatRecordAction({
  url,
  threadRef,
}: {
  readonly url: string;
  readonly threadRef: ScopedThreadRef;
}) {
  const record = parseTitlecatRecordUrl(url);
  return record ? <InspectRecord record={record} threadRef={threadRef} /> : null;
}

function InspectRecord({
  record,
  threadRef,
}: {
  readonly record: RecordLocator;
  readonly threadRef: ScopedThreadRef;
}) {
  const navigate = useNavigate();
  const label = `Inspect ${recordLabel(record)} in Panther`;
  const inspect = () => {
    const href = recordHref(record);
    if (threadRef.threadId === titlecatPageThreadRef(threadRef.environmentId).threadId) {
      void navigate({ href });
    } else {
      useRightPanelStore.getState().openPanther(threadRef, { section: "records", href });
    }
  };
  return (
    <SharedTooltipTrigger
      label={label}
      render={
        <Button type="button" size="xs" variant="secondary" aria-label={label} onClick={inspect} />
      }
    >
      <FileSearchIcon />
      Inspect
    </SharedTooltipTrigger>
  );
}
