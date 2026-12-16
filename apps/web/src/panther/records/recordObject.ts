import type { ItemRef } from "../links/itemRef";
import { workObject, type WorkObjectField } from "../objects/workObject";
import {
  recordHref,
  recordId,
  recordLabel,
  recordReferenceUrl,
  recordSourceUrl,
  type RecordLocator,
} from "./recordLinks";
import type { TitlecatRecord } from "./recordsApi";

// Session links are visible to teammates who may not have access to the underlying file.
export function recordItemRef(record: RecordLocator): ItemRef {
  return {
    kind: "titlecat-record",
    id: recordId(record),
    title: recordLabel(record),
    url: recordHref(record),
  };
}

export function recordReferenceObject(record: RecordLocator) {
  const ref = recordItemRef(record);
  return workObject({
    kind: ref.kind,
    title: ref.title,
    ref,
    body: "",
    details: { source: "TitleCat", link: recordReferenceUrl(record) },
  });
}

export function recordObject(record: TitlecatRecord, excerpt?: ReadonlyArray<WorkObjectField>) {
  const ref = recordItemRef(record);
  const status = record.status ? [{ label: "Status", value: record.status }] : [];
  return workObject({
    kind: ref.kind,
    title: ref.title,
    ref,
    body: excerpt ? "" : [record.title, record.subtitle].filter(Boolean).join("\n"),
    details: {
      source: "TitleCat",
      link: recordSourceUrl(record),
      fields: excerpt ?? [...status, ...(record.details ?? [])],
    },
  });
}
