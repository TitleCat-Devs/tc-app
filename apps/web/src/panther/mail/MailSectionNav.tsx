import { useNavigate, useSearch } from "@tanstack/react-router";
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
import type { ReactNode } from "react";

import {
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebarMobile,
} from "../../components/ui/sidebar";
import { ALL_MAIL, SYSTEM_FOLDERS, unreadBadge, userLabelsForList } from "./mailModel";
import { requestCompose, useMailFolders } from "./mailStore";

const FOLDER_ICONS: Readonly<Record<string, LucideIcon>> = {
  INBOX: InboxIcon,
  STARRED: StarIcon,
  SENT: SendIcon,
  DRAFT: FileIcon,
  [ALL_MAIL]: ArchiveIcon,
  SPAM: OctagonAlertIcon,
  TRASH: Trash2Icon,
};

function GroupLabel({ children }: { readonly children: ReactNode }) {
  return (
    <h3 className="px-(--sidebar-row-content-inset) pt-1 pb-1.5 font-medium text-sidebar-muted-foreground text-xs">
      {children}
    </h3>
  );
}

/** Mail's folders and labels in the app sidebar, in place of the thread list on /mail. */
export function MailSectionNav() {
  const navigate = useNavigate();
  const search = useSearch({ strict: false });
  const folders = useMailFolders();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const selected = search.q ? undefined : (search.label ?? "INBOX");
  const userLabels = folders?.labels ? userLabelsForList([...folders.labels.values()]) : [];

  const close = () => {
    if (isMobile) setOpenMobile(false);
  };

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
            close();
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
                close();
                requestCompose();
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
          <GroupLabel>Labels</GroupLabel>
          <SidebarMenu aria-label="Labels">
            {userLabels.map((label) => row(label.id, label.name, TagIcon))}
          </SidebarMenu>
        </SidebarGroup>
      ) : null}
    </>
  );
}
