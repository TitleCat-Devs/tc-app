import {
  BriefcaseBusinessIcon,
  CalendarIcon,
  CatIcon,
  HashIcon,
  HouseIcon,
  Globe2Icon,
  MailIcon,
  FileSearchIcon,
  NotebookTextIcon,
  UsersRoundIcon,
  type LucideIcon,
} from "lucide-react";

import type { ReactNode } from "react";
import type { RightPanelSurface } from "../../rightPanelStore";
import { Button } from "../../components/ui/button";
import { MenuGroup, MenuGroupLabel, MenuItem, MenuSeparator } from "../../components/ui/menu";
import {
  PANTHER_SECTIONS,
  pantherSectionLabel,
  supportsWorkBrowser,
  type PantherLauncherSectionId,
  type PantherSectionId,
} from "./pantherSurface";

const LAUNCHER_SECTIONS: ReadonlyArray<PantherLauncherSectionId> = [
  ...PANTHER_SECTIONS,
  "titlecat",
  "persistent-browser",
];

const SECTION_ICONS: Readonly<Record<PantherLauncherSectionId, LucideIcon>> = {
  home: HouseIcon,
  crm: BriefcaseBusinessIcon,
  mail: MailIcon,
  calendar: CalendarIcon,
  slack: HashIcon,
  granola: NotebookTextIcon,
  sessions: UsersRoundIcon,
  records: FileSearchIcon,
  titlecat: CatIcon,
  "persistent-browser": Globe2Icon,
};

export const PERSISTENT_BROWSER_LABEL = pantherSectionLabel("persistent-browser");

function launcherLabel(section: PantherLauncherSectionId): string {
  return section === "titlecat" ? "TitleCat" : pantherSectionLabel(section);
}

export function PantherSurfaceIcon({ section }: { readonly section: PantherSectionId }) {
  const Icon = SECTION_ICONS[section];
  return <Icon className="size-3.5 shrink-0" />;
}

export function PantherThreadMenuGroup({
  children,
  grouped,
}: {
  readonly children: ReactNode;
  readonly grouped: boolean;
}) {
  if (!grouped) return children;
  return (
    <>
      <MenuGroup>
        <MenuGroupLabel>Thread</MenuGroupLabel>
        {children}
      </MenuGroup>
      <MenuSeparator />
    </>
  );
}

/** Workspace tabs appended to T3's right-panel `+` menu; kept inside `panther/` for English-only copy. */
export function PantherAddSurfaceMenuItems({
  onAddPanther,
  onSelect,
  surfaces,
  browserAvailable,
}: {
  readonly surfaces: readonly RightPanelSurface[];
  readonly browserAvailable: boolean;
  readonly onAddPanther: (section: PantherLauncherSectionId) => void;
  readonly onSelect?: () => void;
}) {
  const native = supportsWorkBrowser();
  const open = new Set(
    surfaces.flatMap((surface) => (surface.kind === "panther" ? [surface.section] : [])),
  );
  return (
    <MenuGroup>
      <MenuGroupLabel>Workspace</MenuGroupLabel>
      {LAUNCHER_SECTIONS.map((section) => {
        if (section === "titlecat" && native) return null;
        if (section !== "titlecat" && open.has(section)) return null;
        const Icon = SECTION_ICONS[section];
        return (
          <MenuItem
            key={section}
            disabled={section === "persistent-browser" && !native && !browserAvailable}
            onClick={() => {
              onSelect?.();
              onAddPanther(section);
            }}
          >
            <Icon />
            {launcherLabel(section)}
          </MenuItem>
        );
      })}
    </MenuGroup>
  );
}

/** Compact workspace launchers shown below T3's surface list when an empty right panel opens. */
export function PantherEmptyStateSection({
  onAddPanther,
  browserAvailable,
}: {
  readonly browserAvailable: boolean;
  readonly onAddPanther: (section: PantherLauncherSectionId) => void;
}) {
  const native = supportsWorkBrowser();
  return (
    <div className="@container/launchers mt-3 flex flex-col gap-2 border-t pt-3">
      <div className="px-2 font-medium text-xs text-muted-foreground">Workspace</div>
      <div className="grid gap-1.5 px-1 @min-[260px]/launchers:grid-cols-2 @min-[430px]/launchers:grid-cols-3">
        {LAUNCHER_SECTIONS.map((section) => {
          if (section === "titlecat" && native) return null;
          const Icon = SECTION_ICONS[section];
          return (
            <Button
              key={section}
              disabled={section === "persistent-browser" && !native && !browserAvailable}
              size="sm"
              variant="outline"
              onClick={() => onAddPanther(section)}
            >
              <Icon className="size-3.5" />
              {launcherLabel(section)}
            </Button>
          );
        })}
      </div>
    </div>
  );
}
