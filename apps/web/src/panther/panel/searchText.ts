// The router JSON-parses search values, so an all-digit thread ID or query arrives as a number.
export function searchText(value: unknown, max: number) {
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  if (typeof value === "number" && !Number.isSafeInteger(value)) return undefined;
  const text = String(value).trim();
  return text.length > 0 && text.length <= max ? text : undefined;
}

export function searchOption<const T extends readonly string[]>(
  value: unknown,
  options: T,
): T[number] | undefined {
  return typeof value === "string" && options.includes(value) ? value : undefined;
}
