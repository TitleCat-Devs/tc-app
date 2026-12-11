/**
 * Panther workspace sections that can open as native T3 right-panel tabs alongside any thread.
 * Each section keeps one reusable tab per thread (`panther:<section>`) whose `href` tracks
 * in-panel navigation (e.g. a specific Mail thread, CRM issue, or Slack channel).
 */
export const PANTHER_SECTIONS = ["home", "crm", "mail", "calendar", "slack"] as const;

export type PantherSectionId = (typeof PANTHER_SECTIONS)[number];

/** Workspace launchers in the right-panel `+` menu; `"titlecat"` opens a native T3 Browser tab. */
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
};

const SECTION_DEFAULT_HREFS: Readonly<Record<PantherSectionId, string>> = {
  home: "/home",
  crm: "/crm",
  mail: "/mail",
  calendar: "/calendar",
  slack: "/slack",
};

function isPantherSectionId(value: unknown): value is PantherSectionId {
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
  if (!href.startsWith("/")) return null;
  const parsed = new URL(href, "http://panther.local");
  const pathname = parsed.pathname.replace(/\/+$/, "") || "/";
  const normalizedHref = `${pathname}${parsed.search}`;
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
  if (record.kind !== "panther" || !isPantherSectionId(record.section)) return null;
  const href =
    typeof record.href === "string" && record.href.startsWith("/")
      ? record.href
      : defaultPantherHref(record.section);
  const title = typeof record.title === "string" ? record.title.trim() : undefined;
  return pantherSurface({ section: record.section, href, title });
}
