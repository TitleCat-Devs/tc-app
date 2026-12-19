export function isChromeVersion(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){0,3}$/.test(value) &&
    value.split(".").some((part) => Number(part) > 0) &&
    value.split(".").every((part) => Number(part) <= 65_535)
  );
}
