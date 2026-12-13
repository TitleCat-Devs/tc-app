import type { WorkExtensionName } from "@t3tools/contracts";
import { extensionOrigin, extensionNames } from "./extensions.ts";

export function webAddress(raw: unknown) {
  if (
    typeof raw !== "string" ||
    !raw.trim() ||
    raw.length > 8192 ||
    /[\u0000-\u0020\\]/.test(raw.trim())
  )
    return null;
  const url = URL.parse(raw.trim());
  return url?.protocol === "https:" && url.hostname && !url.username && !url.password ? url : null;
}

// Until a page supplies a title, Chromium can report the entire URL without its scheme.
export function workTabLabel(address: string, title: string) {
  const page = webAddress(address);
  if (!page)
    return extensionNames.find((name) => address.startsWith(extensionOrigin(name))) ?? "New tab";
  const label = title.trim();
  if (!label || /^https?:\/\//i.test(label) || /^[^\s?#]+[?#]\S/.test(label)) return page.hostname;
  return label.slice(0, 100);
}

export function addressInput(raw: string) {
  const value = raw.trim();
  return webAddress(/^[a-z][\w+.-]*:/i.test(value) ? value : "https://" + value);
}

export function extensionAddress(name: WorkExtensionName, raw: unknown) {
  if (typeof raw !== "string") return null;
  const url = URL.parse(raw);
  if (url?.href.startsWith(extensionOrigin(name))) return url;
  return webAddress(raw);
}

export function canRead(name: WorkExtensionName, raw: string) {
  if (raw.startsWith(extensionOrigin(name))) return true;
  const url = webAddress(raw);
  if (!url) return false;
  switch (name) {
    case "1Password":
      return true;
    case "TitleCat":
      return (
        /(?:^|\.)(?:titlecat\.com|qualia\.io|settlor\.com)$/.test(url.hostname) ||
        ["titlecat.s3.us-east-2.amazonaws.com", "titlecat.s3.amazonaws.com"].includes(url.hostname)
      );
    case "Webshare":
      return !url.port && /^(?:dashboard\.|www\.)?webshare\.io$/.test(url.hostname);
    case "Granola":
      return false;
  }
}

function matchesPattern(url: string, pattern: unknown) {
  if (typeof pattern !== "string" || pattern.length > 8192) return false;
  if (pattern === "<all_urls>") return true;
  if (!pattern.includes("*")) return url === pattern;
  const parts = pattern.split("*");
  let offset = 0;
  for (const [index, part] of parts.entries()) {
    if (!part) continue;
    const match = url.indexOf(part, offset);
    if (match < 0 || (!index && match !== 0)) return false;
    offset = match + part.length;
  }
  return url.endsWith(parts.at(-1) ?? "");
}

export function matchesQuery(
  tab: {
    id: number;
    url?: string;
    windowId: number;
    active: boolean;
    status: string;
    index: number;
  },
  query: Record<string, unknown>,
) {
  if (query.active !== undefined && query.active !== tab.active) return false;
  if (query.index !== undefined && query.index !== tab.index) return false;
  if (query.status !== undefined && query.status !== tab.status) return false;
  if (query.windowId !== undefined && query.windowId !== -2 && query.windowId !== tab.windowId)
    return false;
  if (query.url !== undefined) {
    const patterns = Array.isArray(query.url) ? query.url : [query.url];
    return !!tab.url && patterns.some((p) => matchesPattern(tab.url ?? "", p));
  }
  return true;
}

export function workBounds(bounds: Electron.Rectangle, zoom: number, size: number[]) {
  const [width = 0, height = 0] = size;
  if (![...Object.values(bounds), zoom].every(Number.isFinite) || zoom <= 0) return null;
  const x = Math.max(0, Math.round(bounds.x * zoom));
  const y = Math.max(0, Math.round(bounds.y * zoom));
  const w = Math.min(width - x, Math.floor(bounds.width * zoom));
  const h = Math.min(height - y, Math.floor(bounds.height * zoom));
  return w > 0 && h > 0 ? { x, y, width: w, height: h } : null;
}
