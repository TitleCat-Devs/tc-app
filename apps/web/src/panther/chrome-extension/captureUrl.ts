import { TITLECAT_ADMIN_HOSTNAME } from "@t3tools/shared/forkBrand";
import { parseTitlecatRecordUrl, recordReferenceUrl } from "../records/recordLinks.ts";

const TITLECAT_ORIGIN = `https://${TITLECAT_ADMIN_HOSTNAME}`;

export function capturePageUrl(value: unknown) {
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

export function titlecatRecordCaptureUrl(value: unknown) {
  const url = capturePageUrl(value);
  if (url?.origin !== TITLECAT_ORIGIN) return null;
  const record = parseTitlecatRecordUrl(url.href);
  return record ? recordReferenceUrl(record) : null;
}

export function titlecatCommitmentRowUrl(value: unknown) {
  const url = titlecatRecordCaptureUrl(value);
  return url?.startsWith(`${TITLECAT_ORIGIN}/title-commitments/`) ||
    url?.startsWith(`${TITLECAT_ORIGIN}/tc/`)
    ? url
    : null;
}
