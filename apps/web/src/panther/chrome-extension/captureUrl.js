import { TITLECAT_ADMIN_HOSTNAME } from "@t3tools/shared/forkBrand";
import { isRecordUuid, parseTitlecatRecordUrl } from "../records/recordLinks.ts";

const TITLECAT_ORIGIN = `https://${TITLECAT_ADMIN_HOSTNAME}`;

export function capturePageUrl(value) {
  if (
    typeof value !== "string" ||
    value.length > 4096 ||
    !/^https?:\/\/[^/]/i.test(value) ||
    /[\s\\]/.test(value)
  ) {
    return null;
  }
  const url = URL.parse(value);
  return url && !url.username && !url.password ? url : null;
}

export function titlecatRecordCaptureUrl(value) {
  const url = capturePageUrl(value);
  if (url?.origin !== TITLECAT_ORIGIN) return null;
  const record = parseTitlecatRecordUrl(url.href);
  if (!record) return null;
  const { kind, id } = record;
  switch (kind) {
    case "commitment":
      return `${TITLECAT_ORIGIN}/${isRecordUuid(id) ? "title-commitments" : "tc"}/${id}`;
    case "order":
      return `${TITLECAT_ORIGIN}/${isRecordUuid(id) ? "title-search/orders" : "admin/resources/property-search-orders"}/${id}`;
    case "document":
      return `${TITLECAT_ORIGIN}/documents/${id}`;
    case "feedback":
      return `${TITLECAT_ORIGIN}/feedback-reviews/${id}`;
    case "kit-fix":
      return `${TITLECAT_ORIGIN}/admin/resources/kit-fixes/${id}`;
  }
}

export function titlecatCommitmentRowUrl(value) {
  const url = titlecatRecordCaptureUrl(value);
  return url?.startsWith(`${TITLECAT_ORIGIN}/title-commitments/`) ||
    url?.startsWith(`${TITLECAT_ORIGIN}/tc/`)
    ? url
    : null;
}
