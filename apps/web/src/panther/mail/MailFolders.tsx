import {
  ArchiveIcon,
  FileIcon,
  InboxIcon,
  OctagonAlertIcon,
  SendIcon,
  StarIcon,
  TagIcon,
  Trash2Icon,
} from "lucide-react";

import { cn } from "../../lib/utils";
import type { GmailLabel } from "./gmailApi";
import { ALL_MAIL, folderCount, SYSTEM_FOLDERS, userLabelsForList } from "./mailModel";

const FOLDER_ICONS = {
  INBOX: InboxIcon,
  STARRED: StarIcon,
  SENT: SendIcon,
  DRAFT: FileIcon,
  [ALL_MAIL]: ArchiveIcon,
  SPAM: OctagonAlertIcon,
  TRASH: Trash2Icon,
} as const;

export interface MailFolder {
  readonly id: string;
  readonly name: string;
  readonly count: number;
  readonly user: boolean;
}

export function mailFolders(labels: ReadonlyMap<string, GmailLabel> | null): MailFolder[] {
  const system = SYSTEM_FOLDERS.map((folder) => ({
    id: folder.id,
    name: folder.name,
    count: folderCount(labels?.get(folder.id)),
    user: false,
  }));
  const user = userLabelsForList([...(labels?.values() ?? [])]).map((label) => ({
    id: label.id,
    name: label.name,
    count: label.threadsUnread ?? 0,
    user: true,
  }));
  return [...system, ...user];
}

export function MailFolders({
  folders,
  selectedId,
  onSelect,
}: {
  readonly folders: readonly MailFolder[];
  readonly selectedId: string | undefined;
  readonly onSelect: (labelId: string) => void;
}) {
  const system = folders.filter((folder) => !folder.user);
  const user = folders.filter((folder) => folder.user);
  const row = (folder: MailFolder) => {
    const Icon = folder.user
      ? TagIcon
      : (FOLDER_ICONS[folder.id as keyof typeof FOLDER_ICONS] ?? TagIcon);
    const selected = folder.id === selectedId;
    return (
      <li key={folder.id}>
        <button
          type="button"
          aria-current={selected ? "page" : undefined}
          onClick={() => onSelect(folder.id)}
          className={cn(
            "flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
            selected
              ? "bg-primary/10 font-medium text-foreground"
              : "text-muted-foreground hover:bg-accent hover:text-foreground",
          )}
        >
          <Icon className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 truncate">{folder.name}</span>
          {folder.count > 0 ? (
            <span className={cn("text-xs tabular-nums", selected ? "text-foreground" : undefined)}>
              {folder.count.toLocaleString()}
            </span>
          ) : null}
        </button>
      </li>
    );
  };
  return (
    <nav aria-label="Mail folders" className="flex flex-col gap-4 p-2">
      <ul className="flex flex-col gap-0.5">{system.map(row)}</ul>
      {user.length > 0 ? (
        <div className="flex flex-col gap-1">
          <h3 className="px-2.5 font-medium text-muted-foreground text-xs">Labels</h3>
          <ul className="flex flex-col gap-0.5">{user.map(row)}</ul>
        </div>
      ) : null}
    </nav>
  );
}
