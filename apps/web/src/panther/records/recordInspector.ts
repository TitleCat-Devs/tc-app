import { create } from "zustand";

import { onTitlecatSessionReset } from "../titlecat/titlecatSession";
import { recordFromHref, recordLocator, type RecordLocator } from "./recordLinks";

interface Inspection {
  readonly target: RecordLocator;
  readonly returnQuery?: string | undefined;
}

export const useRecordInspection = create<Inspection | null>(() => null);

export function inspectRecord(record: RecordLocator, returnQuery?: string) {
  const target = recordLocator(record.kind, record.id);
  if (target) useRecordInspection.setState({ target, returnQuery }, true);
}

export function inspectRecordHref(href: string, returnQuery?: string) {
  const record = recordFromHref(href);
  if (!record) return false;
  inspectRecord(record, returnQuery);
  return true;
}

export function closeRecord() {
  useRecordInspection.setState(null, true);
}

onTitlecatSessionReset(closeRecord);
