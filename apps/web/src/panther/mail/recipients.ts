import { parseAddress, splitAddressList } from "./mime";

export const RECIPIENT_LABELS = { to: "To", cc: "Cc", bcc: "Bcc" } as const;

export type RecipientField = keyof typeof RECIPIENT_LABELS;
export type RecipientFields = Readonly<Record<RecipientField, string>>;

export function recipientTokens(value: string) {
  return splitAddressList(value)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

export function recipientKey(value: string) {
  const key = parseAddress(value)?.email.toLowerCase();
  return key && /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(key) && !/[\r\n]/.test(value)
    ? key
    : undefined;
}

export function recipientError(
  fields: RecipientFields,
  options?: { readonly allowEmpty: boolean },
) {
  const seen = new Set<string>();
  for (const value of [fields.to, fields.cc, fields.bcc]) {
    for (const entry of recipientTokens(value)) {
      const key = recipientKey(entry);
      if (!key) return `Check ${entry}.`;
      if (seen.has(key)) return `${key} is already a recipient.`;
      seen.add(key);
    }
  }
  return !seen.size && !options?.allowEmpty ? "Add at least one recipient." : null;
}
