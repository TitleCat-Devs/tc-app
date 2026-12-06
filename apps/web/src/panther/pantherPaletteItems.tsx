import { ITEM_ICON_CLASS, type CommandPaletteActionItem } from "../components/CommandPalette.logic";
import { WORKSPACE_PAGES } from "./PantherWorkspaceNav";

type WorkspacePagePath = (typeof WORKSPACE_PAGES)[number]["to"];

/** Command palette rows for Panther's Workspace pages, beside T3's "Open usage" and "Open settings". */
export function workspacePaletteItems(
  navigate: (to: WorkspacePagePath) => Promise<void>,
): CommandPaletteActionItem[] {
  return WORKSPACE_PAGES.map(({ to, label, Icon, terms }) => ({
    kind: "action",
    value: `action:workspace${to}`,
    searchTerms: ["workspace", label, ...terms],
    title: `Open ${label}`,
    icon: <Icon className={ITEM_ICON_CLASS} />,
    run: () => navigate(to),
  }));
}
