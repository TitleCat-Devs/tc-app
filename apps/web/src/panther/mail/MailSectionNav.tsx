import {
  ArchiveIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FileIcon,
  HeadsetIcon,
  InboxIcon,
  type LucideIcon,
  MailIcon,
  OctagonAlertIcon,
  RotateCwIcon,
  SendIcon,
  StarIcon,
  TagIcon,
  Trash2Icon,
  UserRoundIcon,
  UsersRoundIcon,
} from "lucide-react";
import { useState } from "react";

import { Input } from "../../components/ui/input";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import {
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "../../components/ui/sidebar";
import { cn } from "../../lib/utils";
import { usePantherLocation, usePantherNavigate } from "../panel/pantherRouter";
import { SectionNavLabel, SectionNavCount } from "../PantherNavParts";
import { useClosePageSidebar } from "../PantherPage";
import { usePeople } from "../people/peopleDirectory";
import type { TitlecatQueryState } from "../useTitlecatQuery";
import { ALL_MAIL, SYSTEM_FOLDERS, unreadBadge, userLabelsForList } from "./mailModel";
import { useMailAccount, useMailFolders } from "./mailStore";
import { SUPPORT_FOLDERS } from "./sharedMail";
import type { SharedAccounts } from "./sharedMailApi";
import { preloadTeammate, usePreloadTeammates } from "./useMailAccounts";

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
  const { searchParams } = usePantherLocation();
  const [filter, setFilter] = useState("");
  const query = filter.trim().toLowerCase();
  const matches = accounts
    .map((email) => ({ email, name: people?.get(email.toLowerCase())?.name ?? email }))
    .filter(({ email, name }) => `${name} ${email}`.toLowerCase().includes(query));
  usePreloadTeammates(matches.map(({ email }) => email));
  return (
    <SidebarGroup>
      <SectionNavLabel>CRM by teammate</SectionNavLabel>
      {accounts.length > 6 ? (
        <div className="mb-1.5">
          <Input
            type="search"
            aria-label="Find a teammate"
            placeholder="Find a teammate"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Enter" && matches[0]) onSelect(matches[0].email);
              if (event.key === "Escape" && filter) {
                event.preventDefault();
                event.stopPropagation();
                setFilter("");
              }
            }}
          />
        </div>
      ) : null}
      <SidebarMenu aria-label="Teammate CRM mail">
        {matches.map(({ email, name }) => {
          const selected = email.toLowerCase() === active;
          const preload = searchParams.get("q") ? undefined : () => preloadTeammate(email);
          return (
            <SidebarMenuItem key={email}>
              <SidebarMenuButton
                tooltip={email}
                aria-label={`CRM mail for ${email}`}
                isActive={selected}
                aria-current={selected ? "page" : undefined}
                onPointerEnter={preload}
                onFocus={preload}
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
  beforeOpen,
}: {
  readonly accounts: MailAccountsQuery;
  readonly beforeOpen?: (go: () => void) => void;
}) {
  const navigate = usePantherNavigate();
  const { searchParams } = usePantherLocation();
  const folders = useMailFolders();
  const myEmail = useMailAccount();
  const closePageSidebar = useClosePageSidebar();
  const mailbox = searchParams.get("mailbox")?.toLowerCase() || undefined;
  const personal = !mailbox;
  const supportEmail = accounts.status === "ready" ? accounts.data.support : null;
  const support = mailbox === "support";
  const checkingSupport = support && !supportEmail;
  const address = personal ? myEmail : supportEmail;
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
    const go = () => {
      closePageSidebar();
      const q = crm && next && next !== "support" ? searchParams.get("q") : undefined;
      void navigate({ to: "/mail", search: { mailbox: next, label, q } });
    };
    if (beforeOpen) beforeOpen(go);
    else go();
  };

  const folder = ({ id, name }: { id: string; name: string }) => {
    const Icon = FOLDER_ICONS[id] ?? TagIcon;
    const active = !checkingSupport && selected === id;
    const badge = personal ? unreadBadge(folders?.unread.get(id)) : null;
    return (
      <SidebarMenuItem key={id}>
        <SidebarMenuButton
          isActive={active}
          disabled={checkingSupport}
          aria-current={active ? "page" : undefined}
          aria-label={badge ? `${name}, ${badge} unread` : undefined}
          onClick={() => open(mailbox, id)}
        >
          <span
            className={cn(
              "flex min-w-0 flex-1 items-center gap-2",
              active && "text-info-foreground",
            )}
          >
            <Icon className="size-4 shrink-0" />
            <span className="truncate">{name}</span>
          </span>
          <SectionNavCount value={badge} />
        </SidebarMenuButton>
      </SidebarMenuItem>
    );
  };
  const account = (
    route: string | undefined,
    name: string,
    Icon: LucideIcon,
    active: boolean,
    unavailable?: string,
  ) => (
    <SidebarMenuItem>
      <SidebarMenuButton
        disabled={!!unavailable}
        onClick={() => open(route)}
        aria-current={active ? "location" : undefined}
      >
        <span
          className={cn(
            "flex min-w-0 flex-1 items-center gap-2 font-semibold",
            active && "text-sidebar-foreground",
          )}
        >
          <Icon className={cn("size-4 shrink-0", active && "text-info-foreground")} />
          <span className="flex-1 truncate">{name}</span>
          {unavailable ? (
            <span className="text-muted-foreground text-xs font-normal">{unavailable}</span>
          ) : active ? (
            <ChevronDownIcon className="size-4" />
          ) : (
            <ChevronRightIcon className="size-4" />
          )}
        </span>
      </SidebarMenuButton>
      {active && route !== "crm" ? (
        <div className="h-5 px-(--sidebar-row-content-inset) text-xs text-muted-foreground">
          {address && (
            <SharedTooltipTrigger label={address} render={<span className="block truncate" />}>
              {address}
            </SharedTooltipTrigger>
          )}
        </div>
      ) : null}
    </SidebarMenuItem>
  );
  return (
    <>
      <SidebarGroup>
        <SidebarMenu aria-label="Personal mail">
          {account(undefined, "My mail", MailIcon, personal)}
        </SidebarMenu>
        {personal ? (
          <div className="mt-1 ms-3">
            <SidebarMenu aria-label="Mail folders">{SYSTEM_FOLDERS.map(folder)}</SidebarMenu>
          </div>
        ) : null}
      </SidebarGroup>
      <SidebarGroup>
        <div className="mt-1 mb-2 border-t border-sidebar-border" />
        <SectionNavLabel>Shared mail</SectionNavLabel>
        <SidebarMenu aria-label="Shared mail">
          {account(
            "support",
            "Support",
            HeadsetIcon,
            support,
            supportEmail ? undefined : accounts.status === "loading" ? "Checking…" : "Unavailable",
          )}
          {support ? (
            <SidebarMenuItem>
              <div className="ms-3">
                <SidebarMenu aria-label="Mail folders">{SUPPORT_FOLDERS.map(folder)}</SidebarMenu>
              </div>
            </SidebarMenuItem>
          ) : null}
          {account("crm", "All CRM mail", UsersRoundIcon, mailbox === "crm")}
          {accounts.status === "error" ? (
            <SidebarMenuItem>
              <SidebarMenuButton onClick={accounts.reload}>
                <RotateCwIcon />
                Retry shared mail
              </SidebarMenuButton>
            </SidebarMenuItem>
          ) : null}
        </SidebarMenu>
      </SidebarGroup>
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
