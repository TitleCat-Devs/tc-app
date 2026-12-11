import {
  BriefcaseBusinessIcon,
  CalendarIcon,
  CatIcon,
  HashIcon,
  HouseIcon,
  MailIcon,
  type LucideIcon,
} from "lucide-react";

import { Button } from "../../components/ui/button";
import { MenuGroup, MenuGroupLabel, MenuItem, MenuSeparator } from "../../components/ui/menu";
import { PANTHER_SECTIONS, pantherSectionLabel, type PantherSectionId } from "./pantherSurface";

const SECTION_ICONS: Readonly<Record<PantherSectionId, LucideIcon>> = {
  home: HouseIcon,
  crm: BriefcaseBusinessIcon,
  mail: MailIcon,
  calendar: CalendarIcon,
  slack: HashIcon,
  titlecat: CatIcon,
};

export function PantherSurfaceIcon({ section }: { readonly section: PantherSectionId }) {
  const Icon = SECTION_ICONS[section];
  return <Icon className="size-3 shrink-0" />;
}

/** Workspace tabs appended to T3's right-panel `+` menu; kept inside `panther/` for English-only copy. */
export function PantherAddSurfaceMenuItems({
  onAddPanther,
  onSelect,
}: {
  readonly onAddPanther: (section: PantherSectionId) => void;
  readonly onSelect?: () => void;
}) {
  return (
    <>
      <MenuSeparator />
      <MenuGroup>
        <MenuGroupLabel>Workspace</MenuGroupLabel>
        {PANTHER_SECTIONS.map((section) => {
          const Icon = SECTION_ICONS[section];
          return (
            <MenuItem
              key={section}
              onClick={() => {
                onSelect?.();
                onAddPanther(section);
              }}
            >
              <Icon />
              {pantherSectionLabel(section)}
            </MenuItem>
          );
        })}
      </MenuGroup>
    </>
  );
}

/** Compact workspace launchers shown below T3's surface list when an empty right panel opens. */
export function PantherEmptyStateSection({
  onAddPanther,
}: {
  readonly onAddPanther: (section: PantherSectionId) => void;
}) {
  return (
    <div className="mt-3 flex flex-col gap-1.5 border-t border-border/60 pt-3">
      <div className="px-2 font-medium text-2xs text-muted-foreground">Workspace</div>
      <div className="flex flex-wrap gap-1.5 px-1">
        {PANTHER_SECTIONS.map((section) => {
          const Icon = SECTION_ICONS[section];
          return (
            <Button key={section} size="xs" variant="outline" onClick={() => onAddPanther(section)}>
              <Icon className="size-3.5" />
              {pantherSectionLabel(section)}
            </Button>
          );
        })}
      </div>
    </div>
  );
}
