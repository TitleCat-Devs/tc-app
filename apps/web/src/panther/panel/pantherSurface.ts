import type { MouseEvent } from "react";
import { slackWorkspaceUrl } from "@t3tools/shared/panther/workspaceLink";

export function openSlackWorkspaceLink(href: string) {
  if (!supportsWorkBrowser()) return false;
  const url = slackWorkspaceUrl(href);
  if (!url) return false;
  window.open(url.href, "_blank", "noopener,noreferrer");
  return true;
}

/** Panther's explicit external links bypass the default workspace destination. */
export function openExternalSite(event: MouseEvent<HTMLAnchorElement>) {
  if (!window.desktopBridge?.openExternal || !supportsWorkBrowser()) return;
  event.preventDefault();
  void window.desktopBridge.openExternal(event.currentTarget.href);
}

/**
 * Panther workspace sections that can open as native T3 right-panel tabs alongside any thread.
 * Each section keeps one reusable tab per environment (`panther:<section>`) whose `href` tracks
 * in-panel navigation (e.g. a specific Mail thread, CRM issue, or Slack channel).
 */
export const PANTHER_SECTIONS = [
  "home",
  "crm",
  "mail",
  "calendar",
  "slack",
  "granola",
  "sessions",
] as const;

export type PantherSectionId = (typeof PANTHER_SECTIONS)[number] | "persistent-browser";

export function supportsWorkBrowser() {
  return typeof window !== "undefined" && !!window.desktopBridge?.workBrowser;
}

/** TitleCat goes to the persistent browser through the sidebar or the command palette. */
export type PantherLauncherSectionId = PantherSectionId | "titlecat";

export interface PantherSurfaceTarget {
  readonly section: PantherSectionId;
  readonly href: string;
  readonly title?: string | undefined;
}

export type PantherSurface = {
  id: `panther:${PantherSectionId}`;
  kind: "panther";
  section: PantherSectionId;
  href: string;
  title?: string;
};

const SECTION_LABELS: Readonly<Record<PantherSectionId, string>> = {
  home: "Home",
  crm: "CRM",
  mail: "Mail",
  calendar: "Calendar",
  slack: "Slack",
  granola: "Granola",
  sessions: "Team sessions",
  "persistent-browser": "Persistent browser",
};

const SECTION_DEFAULT_HREFS: Readonly<Record<PantherSectionId, string>> = {
  home: "/home",
  crm: "/crm",
  mail: "/mail",
  calendar: "/calendar",
  slack: "/slack",
  granola: "/granola",
  sessions: "/sessions",
  "persistent-browser": "/browser?persistent=1",
};

function isPantherSectionId(value: unknown): value is PantherSectionId {
  if (value === "persistent-browser") return supportsWorkBrowser();
  return typeof value === "string" && (PANTHER_SECTIONS as ReadonlyArray<string>).includes(value);
}

function pantherSurfaceId(section: PantherSectionId): `panther:${PantherSectionId}` {
  return `panther:${section}`;
}

export function pantherSectionLabel(section: PantherSectionId): string {
  return SECTION_LABELS[section];
}

function defaultPantherHref(section: PantherSectionId): string {
  return SECTION_DEFAULT_HREFS[section];
}

export function pantherSurface(target: PantherSurfaceTarget): PantherSurface {
  // Only persist the launcher. Page titles and addresses belong to the local desktop.
  if (target.section === "persistent-browser")
    return {
      id: pantherSurfaceId(target.section),
      kind: "panther",
      section: target.section,
      href: defaultPantherHref(target.section),
    };
  const title = target.title?.trim();
  return {
    id: pantherSurfaceId(target.section),
    kind: "panther",
    section: target.section,
    href: target.href || defaultPantherHref(target.section),
    ...(title ? { title } : {}),
  };
}

export function defaultPantherSurfaceTarget(section: PantherSectionId): PantherSurfaceTarget {
  return { section, href: defaultPantherHref(section) };
}

export function pantherSurfaceTitle(surface: PantherSurface): string {
  return surface.title?.trim() || SECTION_LABELS[surface.section];
}

/** Parses an app href (pathname + optional search) into a Panther workspace section, or null. */
export function parsePantherHref(href: string): PantherSurfaceTarget | null {
  if (!href.startsWith("/") || href.startsWith("//")) return null;
  const parsed = URL.parse(href, "http://panther.local");
  if (parsed?.origin !== "http://panther.local") return null;
  const pathname = parsed.pathname.replace(/\/+$/, "") || "/";
  const normalizedHref = `${pathname}${parsed.search}`;
  if (
    pathname === "/browser" &&
    (parsed.searchParams.get("persistent") === "1" || parsed.searchParams.get("work") === "1") &&
    supportsWorkBrowser()
  ) {
    return defaultPantherSurfaceTarget("persistent-browser");
  }
  for (const section of PANTHER_SECTIONS) {
    const root = `/${section}`;
    if (pathname === root || pathname.startsWith(`${root}/`)) {
      return { section, href: normalizedHref };
    }
  }
  return null;
}

export const PANTHER_RIGHT_PANEL_WIDTH_STORAGE_KEY = "panther:workspace-panel-width";

/** Default width for a right panel hosting Panther workspace tabs (~55% of the workspace row). */
export function pantherRightPanelDefaultWidth(container: HTMLElement | null): number {
  const containerWidth = container?.clientWidth ?? 0;
  const rowWidth =
    containerWidth > 0
      ? containerWidth
      : typeof window === "undefined"
        ? 1440
        : Math.max(0, window.innerWidth - 52);
  return Math.max(540, Math.round(rowWidth * 0.55));
}

export function decodePantherSurface(surface: object): PantherSurface | null {
  const record = surface as Record<string, unknown>;
  if (record.kind !== "panther") return null;
  if (record.section === "work-browser" && supportsWorkBrowser())
    return pantherSurface(defaultPantherSurfaceTarget("persistent-browser"));
  if (!isPantherSectionId(record.section)) return null;
  const target = typeof record.href === "string" ? parsePantherHref(record.href) : null;
  if (target?.section !== record.section) {
    return pantherSurface(defaultPantherSurfaceTarget(record.section));
  }
  const title = typeof record.title === "string" ? record.title.trim() : undefined;
  return pantherSurface({ ...target, title });
}
