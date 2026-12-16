import { PANTHER_MAC_RELEASE_URL } from "../forkBrand.ts";

export const chromeUpdateMarker = "panther-managed-update.json";
export const chromeExtensionFeed = `${PANTHER_MAC_RELEASE_URL}/chrome`;
export const maxChromeArchiveBytes = 256 * 1024 * 1024;

export function isChromeVersion(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){0,3}$/.test(value) &&
    value.split(".").some((part) => Number(part) > 0) &&
    value.split(".").every((part) => Number(part) <= 65_535)
  );
}

export function compareChromeVersions(left: string, right: string) {
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);
  for (let index = 0; index < 4; index++) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference) return difference;
  }
  return 0;
}

export function chromeExtensionArchive(version: string) {
  return `Panther-Chrome-${version}.zip`;
}
