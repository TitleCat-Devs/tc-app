import { parseUrl } from "@t3tools/shared/url";

// The path of a workspace page or one of its assets contains a bearer grant.
export function containsPreviewGrant(value: string) {
  return /\/api\/assets\/[^/\s]+\//i.test(value);
}

const FILE_LABEL = "Workspace file · ";

export function previewFileLabel(url: string) {
  if (!containsPreviewGrant(url)) return null;
  const name = parseUrl(url)?.pathname.split("/").pop();
  try {
    return (
      FILE_LABEL +
      decodeURIComponent(name || "Preview").replace(/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/g, "")
    );
  } catch {
    return FILE_LABEL + "Preview";
  }
}

export function isPreviewFileLabel(value: string) {
  return value.startsWith(FILE_LABEL);
}
