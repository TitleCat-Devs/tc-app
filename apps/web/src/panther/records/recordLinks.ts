import { TITLECAT_ADMIN_HOSTNAME } from "@t3tools/shared/forkBrand";

export const RECORD_KINDS = ["commitment", "order", "document", "feedback", "kit-fix"] as const;
export type RecordKind = (typeof RECORD_KINDS)[number];
export interface RecordLocator {
  readonly kind: RecordKind;
  readonly id: string;
}

export const RECORD_LABELS: Record<RecordKind, string> = {
  commitment: "Title commitment",
  order: "Title search order",
  document: "Recorded document",
  feedback: "Feedback review",
  "kit-fix": "Kit fix",
};

const POSITIVE_ID = /^[1-9]\d{0,17}$/;
const UUID = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
const ORIGIN = `https://${TITLECAT_ADMIN_HOSTNAME}`;

export function recordLocator(kind: string | null, id: string | null): RecordLocator | null {
  const known = RECORD_KINDS.find((key) => key === kind);
  if (!known || !id) return null;
  if (POSITIVE_ID.test(id)) return { kind: known, id };
  if ((known === "commitment" || known === "order") && UUID.test(id)) {
    return { kind: known, id: id.toLowerCase() };
  }
  return null;
}

export function isRecordUuid(id: string) {
  return UUID.test(id);
}

export function recordHref({ kind, id }: RecordLocator) {
  // TanStack Router decodes numbers before route validation, which can round long recording IDs.
  const value = POSITIVE_ID.test(id) && !Number.isSafeInteger(Number(id)) ? JSON.stringify(id) : id;
  return `/records?${new URLSearchParams({ kind, id: value })}`;
}

export function recordFromHref(href: string) {
  if (!href.startsWith("/records?")) return null;
  const query = new URLSearchParams(href.slice("/records?".length));
  const id = query.get("id")?.replace(/^"(\d+)"$/, "$1");
  return recordLocator(query.get("kind"), id ?? null);
}

export function recordId({ kind, id }: RecordLocator) {
  return `titlecat-record:${kind}:${id}`;
}

export function recordLabel({ kind, id }: RecordLocator) {
  const identifier = UUID.test(id) ? (kind === "commitment" ? id : id.slice(0, 8)) : `#${id}`;
  return `${RECORD_LABELS[kind]} ${identifier}`;
}

export function recordReferenceUrl({ kind, id }: RecordLocator) {
  switch (kind) {
    case "commitment":
      return `${ORIGIN}/${isRecordUuid(id) ? "title-commitments" : "tc"}/${id}`;
    case "order":
      return `${ORIGIN}/${isRecordUuid(id) ? "title-search/orders" : "admin/resources/property-search-orders"}/${id}`;
    case "document":
      return `${ORIGIN}/documents/${id}`;
    case "feedback":
      return `${ORIGIN}/feedback-reviews/${id}`;
    case "kit-fix":
      return `${ORIGIN}/admin/resources/kit-fixes/${id}`;
  }
}

const ADMIN_KINDS = new Map<string, RecordKind>([
  ["kit-fixes", "kit-fix"],
  ["title-commitments", "commitment"],
  ["property-search-orders", "order"],
  ["documents", "document"],
]);

export function titlecatSiteUrl(value: string) {
  if (!/^https:\/\/[^/]/i.test(value) || /[\s\\]/.test(value)) return null;
  const url = URL.parse(value);
  if (!url || url.origin !== ORIGIN || url.username || url.password) return null;
  return url;
}

// Only a locator crosses the trust boundary. TitleCat signs some links in the query string
// and commitment slugs can contain a customer's address.
export function parseTitlecatRecordUrl(value: string): RecordLocator | null {
  const url = value.length <= 4096 && titlecatSiteUrl(value);
  if (!url) return null;
  const path = url.pathname.replace(/\/$/, "");
  const [, section, first = "", second, third, extra] = path.split("/");
  if (extra !== undefined) return null;
  if (section === "admin" && first === "resources" && second && third && POSITIVE_ID.test(third)) {
    const kind = ADMIN_KINDS.get(second);
    return kind ? { kind, id: third } : null;
  }
  if (third !== undefined) return null;
  switch (section) {
    case "title-commitments":
      if (second !== undefined && (!UUID.test(first) || !/^[\w-]+$/.test(second))) return null;
      return recordLocator("commitment", first);
    case "tc":
      return second === undefined && POSITIVE_ID.test(first)
        ? { kind: "commitment", id: first }
        : null;
    case "title-search":
    case "property-search":
      return first === "orders" && second && UUID.test(second)
        ? recordLocator("order", second)
        : null;
    case "documents":
      return second === undefined || second === "viewer" ? recordLocator("document", first) : null;
    case "feedback-reviews":
      return second === undefined ? recordLocator("feedback", first) : null;
    default:
      return null;
  }
}

/** Source links come from a permitted record, never the address bar or a pasted URL. */
export function recordSourceUrl(record: RecordLocator & { readonly url?: string | undefined }) {
  if (!record.url) return undefined;
  const source = parseTitlecatRecordUrl(record.url);
  if (!source || source.kind !== record.kind) return undefined;
  const path = new URL(record.url).pathname;
  if (source.kind === "order" && !path.startsWith("/admin/resources/")) return undefined;
  // The staff order page takes the local numeric key, while the API identifies orders by UUID.
  if (source.id !== record.id && !(source.kind === "order" && UUID.test(record.id))) {
    return undefined;
  }
  if (source.kind === "commitment" && UUID.test(source.id)) {
    return `${ORIGIN}/title-commitments/${source.id}`;
  }
  return ORIGIN + path;
}

export function recordFromQuery(input: string): RecordLocator | null {
  const text = input.trim();
  const qualified = /^(?:titlecat-record:)?([a-z-]+):([\da-f-]+)$/i.exec(text);
  if (qualified) return recordLocator(qualified[1]!.toLowerCase(), qualified[2]!);
  return recordFromHref(text) ?? parseTitlecatRecordUrl(text);
}

export function isRecordSearch(text: string) {
  if (/^rec:/i.test(text)) {
    return text.length <= 100 && /^rec: *[a-z\d][a-z\d ./-]{2,63}$/i.test(text);
  }
  return text.length >= 2 && text.length <= 100 && !/^[\w+.-]+:|\/\/|[?=]/.test(text);
}

const LINK = /(?:^|[\s(<[{"'`])((?:https:\/\/|titlecat-record:)[^\s<>"'`]+)/gi;

function stripPunctuation(candidate: string) {
  if (candidate.length > 4096) return "";
  let end = candidate.length;
  while (end && ".,;:!?)]}".includes(candidate[end - 1]!)) end -= 1;
  return candidate.slice(0, end);
}

export function composerRecordLinks(prompt: string) {
  if (!/titlecat/i.test(prompt)) return [];
  const links = new Map<string, { locator: RecordLocator; hasUrl: boolean }>();
  for (const match of prompt.matchAll(LINK)) {
    const url = stripPunctuation(match[1]!);
    const locator = recordFromQuery(url);
    if (!locator) continue;
    const key = recordId(locator);
    if (!links.get(key)?.hasUrl) links.set(key, { locator, hasUrl: /^https:/i.test(url) });
    if (links.size === 5) break;
  }
  return [...links.values()];
}

export function replaceRecordLinks(prompt: string, target: RecordLocator) {
  const id = recordId(target);
  return prompt.replace(LINK, (match: string, candidate: string) => {
    const url = stripPunctuation(candidate);
    const locator = parseTitlecatRecordUrl(url);
    if (!locator || recordId(locator) !== id) return match;
    return match.replace(url, id);
  });
}
