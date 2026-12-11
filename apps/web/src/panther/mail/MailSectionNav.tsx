import {
  ArchiveIcon,
  FileIcon,
  InboxIcon,
  type LucideIcon,
  OctagonAlertIcon,
  SendIcon,
  SquarePenIcon,
  StarIcon,
  TagIcon,
  Trash2Icon,
} from "lucide-react";

import {
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "../../components/ui/sidebar";
import { usePantherLocation, usePantherNavigate } from "../panel/pantherRouter";
import { SectionNavLabel } from "../PantherNavParts";
import { useClosePageSidebar } from "../PantherPage";
import { ALL_MAIL, SYSTEM_FOLDERS, unreadBadge, userLabelsForList } from "./mailModel";
import { useMailFolders } from "./mailStore";

const FOLDER_ICONS: Readonly<Record<string, LucideIcon>> = {
  INBOX: InboxIcon,
  STARRED: StarIcon,
  SENT: SendIcon,
  DRAFT: FileIcon,
  [ALL_MAIL]: ArchiveIcon,
  SPAM: OctagonAlertIcon,
  TRASH: Trash2Icon,
};

/** Mail's folders and labels inside the Mail page, matching Gmail's left categories column. */
export function MailSectionNav({ onCompose }: { readonly onCompose: () => void }) {
  const navigate = usePantherNavigate();
  const { searchParams } = usePantherLocation();
  const folders = useMailFolders();
  const closePageSidebar = useClosePageSidebar();
  const selected = searchParams.get("q") ? undefined : (searchParams.get("label") ?? "INBOX");
  const userLabels = folders?.labels ? userLabelsForList([...folders.labels.values()]) : [];

  const row = (id: string, name: string, Icon: LucideIcon) => {
    const badge = unreadBadge(folders?.unread.get(id));
    const active = id === selected;
    return (
      <SidebarMenuItem key={id}>
        <SidebarMenuButton
          isActive={active}
          aria-current={active ? "page" : undefined}
          aria-label={badge ? `${name}, ${badge} unread` : undefined}
          onClick={() => {
            closePageSidebar();
            void navigate({ to: "/mail", search: { label: id } });
          }}
        >
          <Icon />
          <span className="min-w-0 flex-1 truncate">{name}</span>
          {badge ? (
            <span className="shrink-0 text-sidebar-muted-foreground text-xs tabular-nums">
              {badge}
            </span>
          ) : null}
        </SidebarMenuButton>
      </SidebarMenuItem>
    );
  };

  return (
    <>
      <SidebarGroup>
        <SidebarMenu aria-label="Mail folders">
          <SidebarMenuItem className="mb-1">
            <SidebarMenuButton
              variant="outline"
              onClick={() => {
                closePageSidebar();
                onCompose();
              }}
            >
              <SquarePenIcon />
              <span>Compose</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
          {SYSTEM_FOLDERS.map((folder) =>
            row(folder.id, folder.name, FOLDER_ICONS[folder.id] ?? TagIcon),
          )}
        </SidebarMenu>
      </SidebarGroup>
      {userLabels.length > 0 ? (
        <SidebarGroup>
          <SectionNavLabel>Labels</SectionNavLabel>
          <SidebarMenu aria-label="Labels">
            {userLabels.map((label) => row(label.id, label.name, TagIcon))}
          </SidebarMenu>
        </SidebarGroup>
      ) : null}
    </>
  );
}
