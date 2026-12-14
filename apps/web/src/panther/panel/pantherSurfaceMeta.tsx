import {
  BriefcaseBusinessIcon,
  CalendarIcon,
  CatIcon,
  HashIcon,
  HouseIcon,
  Globe2Icon,
  MailIcon,
  NotebookTextIcon,
  UsersRoundIcon,
  type LucideIcon,
} from "lucide-react";

import type { ComponentProps, ReactNode } from "react";
import type { RightPanelSurface } from "../../rightPanelStore";
import type { RightPanelTabsProps } from "~/components/RightPanelTabs";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { observeResize } from "~/lib/observeResize";
import { isWorkspaceBrowser } from "./workspaceBrowser";
import { Button } from "../../components/ui/button";
import {
  MenuPopup,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuSeparator,
} from "../../components/ui/menu";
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
  titlecat: CatIcon,
  "persistent-browser": Globe2Icon,
};

export const PERSISTENT_BROWSER_LABEL = pantherSectionLabel("persistent-browser");

// The strip can already be overflowing when opening or widening the thread pane.
export function followWorkspaceTabOnResize(tab: HTMLElement | null | undefined) {
  const viewport = tab?.closest('[data-slot="scroll-area-viewport"]');
  if (!viewport || !tab?.hasAttribute("data-panther-tab")) return;
  return observeResize(viewport, () => {
    tab.scrollIntoView({ block: "nearest", inline: "nearest" });
  });
}

function workspaceLaunchers(
  browserAvailable: boolean,
  surfaces: readonly RightPanelSurface[] = [],
) {
  const native = supportsWorkBrowser();
  const open = new Set(
    surfaces.flatMap((surface) => (surface.kind === "panther" ? [surface.section] : [])),
  );
  return LAUNCHER_SECTIONS.flatMap((section) => {
    if (section === "titlecat" ? native : open.has(section)) return [];
    return [
      {
        section,
        label: section === "titlecat" ? "TitleCat" : pantherSectionLabel(section),
        Icon: SECTION_ICONS[section],
        disabled: section === "persistent-browser" && !native && !browserAvailable,
      },
    ];
  });
}

export function PantherSurfaceIcon({ section }: { readonly section: PantherSectionId }) {
  const Icon = SECTION_ICONS[section];
  return <Icon className="size-3.5 shrink-0" />;
}

export function PanelTabTooltip({
  label,
  title,
  surface,
  hints,
  ...props
}: ComponentProps<typeof SharedTooltipTrigger> & {
  title: string;
  surface: RightPanelSurface;
  hints: ReactNode;
}) {
  return (
    <SharedTooltipTrigger
      {...props}
      label={
        <>
          {label}
          {isWorkspaceBrowser(surface) && title !== PERSISTENT_BROWSER_LABEL ? (
            <span className="block text-muted-foreground">{PERSISTENT_BROWSER_LABEL}</span>
          ) : null}
          {hints}
        </>
      }
    />
  );
}

export function PanelSurfaceMenu({
  panel,
  onChoose,
  children,
  ...options
}: ComponentProps<typeof MenuPopup> & {
  panel: Pick<
    RightPanelTabsProps,
    "workspaceOnly" | "onAddPanther" | "surfaces" | "browserAvailable"
  >;
  onChoose: () => void;
}) {
  const { workspaceOnly, onAddPanther, surfaces, browserAvailable } = panel;
  return (
    <MenuPopup {...options}>
      {workspaceOnly ? null : onAddPanther ? (
        <>
          <MenuGroup>
            <MenuGroupLabel>Thread</MenuGroupLabel>
            {children}
          </MenuGroup>
          <MenuSeparator />
        </>
      ) : (
        children
      )}
      {onAddPanther ? (
        <PantherAddSurfaceMenuItems
          surfaces={surfaces}
          browserAvailable={browserAvailable}
          onAddPanther={onAddPanther}
          onChoose={onChoose}
        />
      ) : null}
    </MenuPopup>
  );
}

/** Workspace tabs appended to T3's right-panel `+` menu; kept inside `panther/` for English-only copy. */
function PantherAddSurfaceMenuItems({
  onAddPanther,
  onChoose,
  surfaces,
  browserAvailable,
}: {
  readonly surfaces: readonly RightPanelSurface[];
  readonly browserAvailable: boolean;
  readonly onAddPanther: (section: PantherLauncherSectionId) => void;
  readonly onChoose?: () => void;
}) {
  return (
    <MenuGroup>
      <MenuGroupLabel>Workspace</MenuGroupLabel>
      {workspaceLaunchers(browserAvailable, surfaces).map(({ section, Icon, disabled, label }) => {
        return (
          <MenuItem
            key={section}
            disabled={disabled}
            onClick={() => {
              onChoose?.();
              onAddPanther(section);
            }}
          >
            <Icon />
            {label}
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
  return (
    <div className="@container/launchers mt-3 flex flex-col gap-2 border-t pt-3">
      <div className="px-2 font-medium text-xs text-muted-foreground">Workspace</div>
      <div className="grid gap-1.5 px-1 @min-[260px]/launchers:grid-cols-2 @min-[430px]/launchers:grid-cols-3">
        {workspaceLaunchers(browserAvailable).map(({ section, Icon, disabled, label }) => {
          return (
            <Button
              key={section}
              disabled={disabled}
              size="sm"
              variant="outline"
              onClick={() => onAddPanther(section)}
            >
              <Icon className="size-3.5" />
              {label}
            </Button>
          );
        })}
      </div>
    </div>
  );
}
