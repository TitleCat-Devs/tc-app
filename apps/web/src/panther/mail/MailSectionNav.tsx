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
import {
  ALL_MAIL,
  type MailLabelNode,
  mailLabelTree,
  SYSTEM_FOLDERS,
  type UnreadCount,
  unreadBadge,
  userLabelsForList,
} from "./mailModel";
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

function LabelRow({
  node,
  depth,
  selected,
  unread,
  onSelect,
}: {
  readonly node: MailLabelNode;
  readonly depth: number;
  readonly selected: string | undefined;
  readonly unread: ReadonlyMap<string, UnreadCount> | undefined;
  readonly onSelect: (id: string) => void;
}) {
  const { label, children, name, path } = node;
  const [toggle, setToggle] = useState<{ open: boolean; at: string | undefined }>();
  const active = selected === path;
  const expanded = toggle?.open || (toggle?.at !== selected && !!selected?.startsWith(path + "/"));
  const change = () => setToggle({ open: !expanded, at: selected });
  const Chevron = expanded ? ChevronDownIcon : ChevronRightIcon;
  const badge = label && unreadBadge(unread?.get(label.id));
  return (
    <SidebarMenuItem>
      <div className="flex items-center" style={{ paddingInlineStart: Math.min(4, depth) * 12 }}>
        {children.size > 0 && label ? (
          <SidebarMenuButton
            size="icon"
            aria-label={`${expanded ? "Collapse" : "Expand"} ${path}`}
            aria-expanded={expanded}
            onClick={change}
          >
            <Chevron />
          </SidebarMenuButton>
        ) : null}
        <SidebarMenuButton
          isActive={active}
          aria-current={active ? "page" : undefined}
          aria-label={badge ? `${path}, ${badge} unread` : path}
          aria-expanded={label ? undefined : expanded}
          onClick={label ? () => onSelect(label.id) : change}
        >
          {!label ? <Chevron /> : !children.size ? <TagIcon /> : null}
          <SharedTooltipTrigger
            label={path}
            render={<span className={cn("flex-1 truncate", active && "text-info-foreground")} />}
          >
            {name}
          </SharedTooltipTrigger>
          <SectionNavCount value={badge} />
        </SidebarMenuButton>
      </div>
      {expanded && children.size > 0 ? (
        <SidebarMenu aria-label={path}>
          {[...children.values()].map((child) => (
            <LabelRow
              key={child.path}
              node={child}
              depth={depth + 1}
              selected={selected}
              unread={unread}
              onSelect={onSelect}
            />
          ))}
        </SidebarMenu>
      ) : null}
    </SidebarMenuItem>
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
  const address = personal ? myEmail : supportEmail;
  const crm = !!mailbox && mailbox !== "support";
  const teammates = crm && accounts.status === "ready" ? accounts.data.accounts : [];
  const hasChildren = crm ? teammates.length > 0 : Boolean(address);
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
    const active = selected === id;
    const badge = personal ? unreadBadge(folders?.unread.get(id)) : null;
    return (
      <SidebarMenuItem key={id}>
        <SidebarMenuButton
          isActive={active}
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
  const account = (route: string | undefined, name: string, Icon: LucideIcon, active: boolean) => (
    <SidebarMenuItem>
      <SidebarMenuButton onClick={() => open(route)} aria-current={active ? "location" : undefined}>
        <span
          className={cn(
            "flex min-w-0 flex-1 items-center gap-2 font-semibold",
            active && "text-sidebar-foreground",
          )}
        >
          <Icon className={cn("size-4 shrink-0", active && "text-info-foreground")} />
          <span className="flex-1 truncate">{name}</span>
          {!active ? (
            <ChevronRightIcon className="size-4" />
          ) : hasChildren ? (
            <ChevronDownIcon className="size-4" />
          ) : null}
        </span>
      </SidebarMenuButton>
      {active && route !== "crm" && address ? (
        <div className="h-5 px-(--sidebar-row-content-inset) text-xs text-muted-foreground">
          <SharedTooltipTrigger label={address} render={<span className="block truncate" />}>
            {address}
          </SharedTooltipTrigger>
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
        {personal && myEmail ? (
          <div className="mt-1 ms-3">
            <SidebarMenu aria-label="Mail folders">{SYSTEM_FOLDERS.map(folder)}</SidebarMenu>
          </div>
        ) : null}
      </SidebarGroup>
      <SidebarGroup>
        <div className="mt-1 mb-2 border-t border-sidebar-border" />
        <SectionNavLabel>Shared mail</SectionNavLabel>
        <SidebarMenu aria-label="Shared mail">
          {supportEmail ? account("support", "Support", HeadsetIcon, support) : null}
          {support && supportEmail ? (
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
          <SidebarMenu key={myEmail} aria-label="Labels">
            {mailLabelTree(userLabels).map((node) => (
              <LabelRow
                key={node.path}
                node={node}
                depth={0}
                selected={selected ? folders?.labels?.get(selected)?.name : undefined}
                unread={folders?.unread}
                onSelect={(id) => open(undefined, id)}
              />
            ))}
          </SidebarMenu>
        </SidebarGroup>
      ) : null}
      {crm && teammates.length > 0 ? (
        <Teammates accounts={teammates} active={mailbox} onSelect={open} />
      ) : null}
    </>
  );
}
