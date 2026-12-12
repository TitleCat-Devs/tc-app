import * as Schema from "effect/Schema";

import { crmRequest } from "../crm/crmApi";
import { isTitlecatSignInRequired, titlecatErrorStatus } from "../titlecat/titlecatAdmin";
import {
  isRecordSearch,
  isRecordUuid,
  RECORD_KINDS,
  recordFromQuery,
  recordLocator,
  recordSourceUrl,
  type RecordLocator,
} from "./recordLinks";

const summary = {
  kind: Schema.Literals(RECORD_KINDS),
  id: Schema.String,
  title: Schema.String,
  subtitle: Schema.optionalKey(Schema.String),
  status: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(Schema.String),
};
const RecordSummary = Schema.Struct(summary);
export type RecordSummary = typeof RecordSummary.Type;

const RecordList = Schema.Struct({
  records: Schema.Array(RecordSummary),
  hasMore: Schema.Boolean,
});
const RecordResponse = Schema.Struct({
  record: Schema.Struct({
    ...summary,
    details: Schema.optionalKey(
      Schema.Array(Schema.Struct({ label: Schema.String, value: Schema.String })),
    ),
    related: Schema.optionalKey(Schema.Array(RecordSummary)),
  }),
});
export type TitlecatRecord = typeof RecordResponse.Type.record;

const unavailable = "This record is unavailable or you don’t have access to it.";

function recordError(error: unknown): never {
  if (isTitlecatSignInRequired(error) || (error instanceof Error && error.name === "AbortError"))
    throw error;
  const status = titlecatErrorStatus(error);
  if (status === 403 || status === 404) throw new Error(unavailable, { cause: error });
  throw new Error("Couldn’t load TitleCat records. Try again in a moment.", { cause: error });
}

function validSummary(record: RecordSummary) {
  return recordLocator(record.kind, record.id) !== null;
}

// crmRequest preserves extra response fields. Keep record details and signed URLs out of search results.
function summaryOnly(record: RecordSummary): RecordSummary {
  const { kind, id, title, status, subtitle } = record;
  const url = recordSourceUrl(record);
  return {
    kind,
    id,
    title,
    ...(status ? { status } : {}),
    ...(subtitle ? { subtitle } : {}),
    ...(url ? { url } : {}),
  };
}

export async function getTitlecatRecord(locator: RecordLocator, signal?: AbortSignal) {
  const target = recordLocator(locator.kind, locator.id);
  if (!target) throw new Error(unavailable);
  const { record } = await crmRequest(
    "GET",
    `/panther-records/${target.kind}/${target.id}`,
    RecordResponse,
    { signal },
  ).catch(recordError);
  // Older TitleCat admin links use numeric IDs where the API returns a canonical UUID.
  if (
    !validSummary(record) ||
    record.kind !== target.kind ||
    (record.id !== target.id && !(isRecordUuid(record.id) && !isRecordUuid(target.id)))
  ) {
    throw new Error(unavailable);
  }
  return {
    ...summaryOnly(record),
    details: record.details?.map(({ label, value }) => ({ label, value })) ?? [],
    related: record.related?.filter(validSummary).map(summaryOnly) ?? [],
  };
}

export async function listTitlecatRecords(query: string, company?: string, signal?: AbortSignal) {
  const text = query.trim();
  if (company !== undefined && !isRecordUuid(company)) throw new Error(unavailable);
  if (!company && !text) return { records: [], hasMore: false };
  if (text && !isRecordSearch(text)) return { records: [], hasMore: false };
  const page = await crmRequest("GET", "/panther-records", RecordList, {
    query: { company, query: text || undefined },
    signal,
  }).catch(recordError);
  return { hasMore: page.hasMore, records: page.records.filter(validSummary).map(summaryOnly) };
}

export async function searchTitlecatRecords(
  query: string,
  signal?: AbortSignal,
): Promise<ReadonlyArray<RecordSummary>> {
  const target = recordFromQuery(query);
  if (target) return [summaryOnly(await getTitlecatRecord(target, signal))];
  return (await listTitlecatRecords(query, undefined, signal)).records;
}
