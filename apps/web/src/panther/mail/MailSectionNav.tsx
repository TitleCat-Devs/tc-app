import {
  ArchiveIcon,
  FileIcon,
  HeadsetIcon,
  InboxIcon,
  type LucideIcon,
  MailIcon,
  OctagonAlertIcon,
  RotateCwIcon,
  SendIcon,
  SquarePenIcon,
  StarIcon,
  TagIcon,
  Trash2Icon,
  UserRoundIcon,
  UsersRoundIcon,
} from "lucide-react";
import { useState } from "react";

import { Input } from "../../components/ui/input";
import {
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "../../components/ui/sidebar";
import { usePantherLocation, usePantherNavigate } from "../panel/pantherRouter";
import { SectionNavLabel, SectionNavCount } from "../PantherNavParts";
import { useClosePageSidebar } from "../PantherPage";
import { usePeople } from "../people/peopleDirectory";
import type { TitlecatQueryState } from "../useTitlecatQuery";
import { ALL_MAIL, SYSTEM_FOLDERS, unreadBadge, userLabelsForList } from "./mailModel";
import { useMailFolders } from "./mailStore";
import { SUPPORT_FOLDERS } from "./sharedMail";
import type { SharedAccounts } from "./sharedMailApi";

export type MailAccountsQuery = TitlecatQueryState<SharedAccounts> & {
  readonly reload: () => void;
};

const FOLDER_ICONS: Readonly<Record<string, LucideIcon>> = {
  INBOX: InboxIcon,
  STARRED: StarIcon,
  SENT: SendIcon,
  DRAFT: FileIcon,
  [ALL_MAIL]: ArchiveIcon,
  SPAM: OctagonAlertIcon,
  TRASH: Trash2Icon,
};

function Teammates({
  accounts,
  active,
  onSelect,
}: {
  readonly accounts: readonly string[];
  readonly active: string;
  readonly onSelect: (email: string) => void;
}) {
  const people = usePeople();
  const [filter, setFilter] = useState("");
  const query = filter.trim().toLowerCase();
  const matches = accounts
    .map((email) => ({ email, name: people?.get(email.toLowerCase())?.name ?? email }))
    .filter(({ email, name }) => `${name} ${email}`.toLowerCase().includes(query));
  return (
    <SidebarGroup>
      <SectionNavLabel>CRM mail by teammate</SectionNavLabel>
      {accounts.length > 6 ? (
        <div className="mb-1.5">
          <Input
            type="search"
            aria-label="Find a teammate"
            placeholder="Find a teammate"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && matches[0]) onSelect(matches[0].email);
            }}
          />
        </div>
      ) : null}
      <SidebarMenu aria-label="Teammate CRM mail">
        {matches.map(({ email, name }) => {
          const selected = email.toLowerCase() === active;
          return (
            <SidebarMenuItem key={email}>
              <SidebarMenuButton
                tooltip={email}
                aria-label={`CRM mail for ${email}`}
                isActive={selected}
                aria-current={selected ? "page" : undefined}
                onClick={() => onSelect(email)}
              >
                <UserRoundIcon />
                <span className="truncate">{name}</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          );
        })}
      </SidebarMenu>
      {matches.length === 0 ? (
        <p className="px-(--sidebar-row-content-inset) py-1 text-muted-foreground text-xs">
          No teammates found
        </p>
      ) : null}
    </SidebarGroup>
  );
}

export function MailSectionNav({
  accounts,
  onCompose,
}: {
  readonly accounts: MailAccountsQuery;
  readonly onCompose?: (() => void) | undefined;
}) {
  const navigate = usePantherNavigate();
  const { searchParams } = usePantherLocation();
  const folders = useMailFolders();
  const closePageSidebar = useClosePageSidebar();
  const mailbox = searchParams.get("mailbox")?.toLowerCase() || undefined;
  const personal = !mailbox;
  const support = mailbox === "support" && accounts.status === "ready" && accounts.data.support;
  const crm = !!mailbox && mailbox !== "support";
  const selected =
    support && searchParams.get("supportDraft")
      ? "DRAFT"
      : personal && searchParams.get("q")
        ? undefined
        : (searchParams.get("label") ?? "INBOX");
  const userLabels =
    personal && folders?.labels ? userLabelsForList([...folders.labels.values()]) : [];

  const open = (next: string | undefined, label?: string) => {
    closePageSidebar();
    const q = crm && next && next !== "support" ? searchParams.get("q") : undefined;
    void navigate({ to: "/mail", search: { mailbox: next, label, q } });
  };

  const row = (
    id: string,
    name: string,
    Icon: LucideIcon,
    active: boolean,
    onClick: () => void,
    badge?: string | null,
  ) => (
    <SidebarMenuItem key={id}>
      <SidebarMenuButton
        isActive={active}
        aria-current={active ? "page" : undefined}
        aria-label={badge ? `${name}, ${badge} unread` : undefined}
        onClick={onClick}
      >
        <Icon />
        <span className="min-w-0 flex-1 truncate">{name}</span>
        <SectionNavCount value={badge} />
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
  const folder = ({ id, name }: { id: string; name: string }) =>
    row(
      id,
      name,
      FOLDER_ICONS[id] ?? TagIcon,
      selected === id,
      () => open(mailbox, id),
      personal ? unreadBadge(folders?.unread.get(id)) : undefined,
    );

  return (
    <>
      <SidebarGroup>
        <SectionNavLabel>Mailboxes</SectionNavLabel>
        <SidebarMenu aria-label="Mailboxes">
          {row("personal", "My mail", MailIcon, personal, () => open(undefined))}
          {accounts.status === "ready" && accounts.data.support
            ? row("support", "Support", HeadsetIcon, mailbox === "support", () => open("support"))
            : null}
          {row("crm", "All CRM mail", UsersRoundIcon, mailbox === "crm", () => open("crm"))}
          {accounts.status === "error"
            ? row("retry", "Retry shared mail", RotateCwIcon, false, accounts.reload)
            : null}
        </SidebarMenu>
      </SidebarGroup>
      {personal || support ? (
        <SidebarGroup>
          <SectionNavLabel>{personal ? "Gmail" : "Support"}</SectionNavLabel>
          <SidebarMenu aria-label="Mail folders">
            {onCompose ? (
              <SidebarMenuItem className="mb-1">
                <SidebarMenuButton
                  variant="outline"
                  onClick={() => {
                    closePageSidebar();
                    onCompose();
                  }}
                >
                  <SquarePenIcon />
                  <span>{personal ? "Compose" : "Write as Support"}</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            ) : null}
            {(personal ? SYSTEM_FOLDERS : SUPPORT_FOLDERS).map(folder)}
          </SidebarMenu>
        </SidebarGroup>
      ) : null}
      {userLabels.length > 0 ? (
        <SidebarGroup>
          <SectionNavLabel>Labels</SectionNavLabel>
          <SidebarMenu aria-label="Labels">{userLabels.map(folder)}</SidebarMenu>
        </SidebarGroup>
      ) : null}
      {crm && accounts.status === "ready" && accounts.data.accounts.length > 0 ? (
        <Teammates accounts={accounts.data.accounts} active={mailbox} onSelect={open} />
      ) : null}
    </>
  );
}
