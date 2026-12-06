import { ArrowDownIcon, ArrowUpIcon, Trash2Icon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Spinner } from "~/components/ui/spinner";
import { Switch } from "~/components/ui/switch";
import { requestConfirmDialog } from "~/confirmDialog";
import { randomUUID } from "~/lib/utils";

import {
  MAX_CHANNEL_NAME,
  MAX_SECTION_NAME,
  canFile,
  channelNameFrom,
  homeSection,
  isDefaultSection,
  sectionLabel,
  sectionOf,
} from "./slackSidebar";
import { updateSlackSidebar } from "./slackSidebarStore";
import { createSlackChannel } from "./slackStore";
import { reportFailure, type SidebarActions, type SidebarDialog } from "./SlackSidebarMenus";
import { ConversationIcon } from "./SlackAvatar";

const newSectionId = () => `s_${randomUUID().slice(0, 8)}`;

/** The dialog a sidebar menu asked for. */
export function SidebarDialogs({
  dialog,
  actions,
  onClose,
}: {
  readonly dialog: SidebarDialog;
  readonly actions: SidebarActions;
  readonly onClose: () => void;
}) {
  switch (dialog.kind) {
    case "createSection":
      return <SectionNameDialog fileConversation={dialog.fileConversation} onClose={onClose} />;
    case "renameSection":
      return <SectionNameDialog rename={dialog} fileConversation={null} onClose={onClose} />;
    case "createChannel":
      return <CreateChannelDialog section={dialog.section} actions={actions} onClose={onClose} />;
    case "manageConversations":
      return (
        <ManageConversationsDialog section={dialog.section} actions={actions} onClose={onClose} />
      );
    case "editSections":
      return <EditSectionsDialog actions={actions} onClose={onClose} />;
    case "summaryRange": {
      const conversation = actions.directory.conversationsById.get(dialog.conversationId);
      return conversation === undefined ? null : (
        <SummaryRangeDialog
          title={`Summarize ${conversation.is_im || conversation.is_mpim ? "" : "#"}${actions.name(conversation)}`}
          onSubmit={(from, to) => actions.summarize(conversation, { kind: "custom", from, to })}
          onClose={onClose}
        />
      );
    }
  }
}

function FormDialog({
  title,
  description,
  submitLabel,
  canSubmit,
  busy = false,
  onSubmit,
  onClose,
  children,
}: {
  readonly title: string;
  readonly description?: string | undefined;
  readonly submitLabel: string;
  readonly canSubmit: boolean;
  readonly busy?: boolean;
  readonly onSubmit: () => void;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup className="sm:max-w-sm">
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault();
            if (canSubmit && !busy) onSubmit();
          }}
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            {description ? <DialogDescription>{description}</DialogDescription> : null}
          </DialogHeader>
          <DialogPanel>{children}</DialogPanel>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!canSubmit || busy}>
              {busy ? <Spinner /> : null}
              {submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

function SectionNameDialog({
  rename,
  fileConversation,
  onClose,
}: {
  readonly rename?: { readonly id: string; readonly name: string };
  readonly fileConversation: string | null;
  readonly onClose: () => void;
}) {
  const [value, setValue] = useState(rename?.name ?? "");
  const trimmed = value.trim();
  const submit = () => {
    if (rename !== undefined) {
      updateSlackSidebar({ type: "renameSection", id: rename.id, name: trimmed });
    } else {
      const id = newSectionId();
      updateSlackSidebar({ type: "createSection", id, name: trimmed });
      if (fileConversation !== null) {
        updateSlackSidebar({
          type: "moveConversation",
          conversation: fileConversation,
          section: id,
        });
      }
    }
    onClose();
  };
  return (
    <FormDialog
      title={rename ? "Rename section" : "Create a section"}
      description={
        rename
          ? undefined
          : "Sections are Panther's own: Slack doesn't share your sidebar with other apps."
      }
      submitLabel={rename ? "Save" : "Create"}
      canSubmit={trimmed !== ""}
      onSubmit={submit}
      onClose={onClose}
    >
      <Input
        autoFocus
        aria-label="Section name"
        placeholder="e.g. Customers"
        maxLength={MAX_SECTION_NAME}
        value={value}
        onChange={(event) => setValue(event.currentTarget.value)}
      />
    </FormDialog>
  );
}

function CreateChannelDialog({
  section,
  actions,
  onClose,
}: {
  readonly section: string;
  readonly actions: SidebarActions;
  readonly onClose: () => void;
}) {
  const [name, setName] = useState("");
  const [isPrivate, setIsPrivate] = useState(false);
  const [busy, setBusy] = useState(false);
  const scope = isPrivate ? "groups:write" : "channels:write";
  const fileHere = section === "starred" || !isDefaultSection(section);

  const submit = async () => {
    setBusy(true);
    const created = await createSlackChannel(name, isPrivate).catch((error: unknown) => {
      reportFailure(`Couldn't create #${name}`, error);
      return null;
    });
    setBusy(false);
    if (created === null) return;
    if (fileHere) {
      updateSlackSidebar({ type: "moveConversation", conversation: created.id, section });
    }
    actions.open(created.id);
    onClose();
  };

  return (
    <FormDialog
      title="Create a channel"
      description={
        fileHere
          ? `It's created in Slack and filed in ${sectionLabel(actions.prefs, section)} here.`
          : "It's created in Slack with you as its only member."
      }
      submitLabel="Create"
      canSubmit={name !== ""}
      busy={busy}
      onSubmit={() => void submit()}
      onClose={onClose}
    >
      <Input
        autoFocus
        aria-label="Channel name"
        placeholder="e.g. plan-budget"
        maxLength={MAX_CHANNEL_NAME}
        value={name}
        onChange={(event) => setName(channelNameFrom(event.currentTarget.value))}
      />
      <Label className="justify-between">
        <span>
          Make private
          {actions.missingScopes.has(scope) ? (
            <span className="block text-muted-foreground text-xs">
              Needs the {scope} permission; Slack will ask you to reconnect.
            </span>
          ) : null}
        </span>
        <Switch checked={isPrivate} onCheckedChange={setIsPrivate} />
      </Label>
    </FormDialog>
  );
}

function ManageConversationsDialog({
  section,
  actions,
  onClose,
}: {
  readonly section: string;
  readonly actions: SidebarActions;
  readonly onClose: () => void;
}) {
  const { directory, prefs, apps } = actions;
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const label = sectionLabel(prefs, section);
  const candidates = directory.conversations
    .filter((conversation) => canFile(conversation, section, apps))
    .map((conversation) => ({ conversation, name: actions.name(conversation) }))
    .filter((item) => needle === "" || item.name.toLowerCase().includes(needle))
    .toSorted((a, b) => a.name.localeCompare(b.name));

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Manage conversations in {label}</DialogTitle>
          <DialogDescription>
            Ticked conversations show in {label}. Unticking one returns it to its usual section.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <Input
            autoFocus
            type="search"
            aria-label="Find a conversation"
            placeholder="Find a conversation"
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
          <ul className="-mx-2 max-h-80 overflow-y-auto" aria-label="Conversations">
            {candidates.map(({ conversation, name }) => {
              const filed = sectionOf(prefs, conversation, apps) === section;
              return (
                <li key={conversation.id}>
                  <label className="flex h-8 cursor-pointer items-center gap-2 rounded-md px-2 text-sm hover:bg-accent">
                    <Checkbox
                      checked={filed}
                      onCheckedChange={(checked) =>
                        updateSlackSidebar({
                          type: "moveConversation",
                          conversation: conversation.id,
                          section: checked ? section : homeSection(conversation, apps),
                        })
                      }
                    />
                    <ConversationIcon conversation={conversation} users={directory.users} />
                    <span className="min-w-0 flex-1 truncate">{name}</span>
                  </label>
                </li>
              );
            })}
            {candidates.length === 0 ? (
              <li className="px-2 py-3 text-muted-foreground text-sm">No conversations match.</li>
            ) : null}
          </ul>
        </DialogPanel>
        <DialogFooter>
          <Button onClick={onClose}>Done</Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function EditSectionsDialog({
  actions,
  onClose,
}: {
  readonly actions: SidebarActions;
  readonly onClose: () => void;
}) {
  const { prefs } = actions;
  const ids = prefs.sections.map((section) => section.id);
  const remove = async (id: string, name: string) => {
    const confirmed = await requestConfirmDialog(
      `Delete the "${name}" section? Its conversations go back to Channels and Direct messages.`,
      { variant: "destructive" },
    );
    if (confirmed === true) updateSlackSidebar({ type: "deleteSection", id });
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Edit sections</DialogTitle>
          <DialogDescription>
            Rename and reorder your sidebar sections. They're Panther's own and follow you to your
            other devices.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <ul className="space-y-1" aria-label="Sections">
            {prefs.sections.map((section, index) => {
              const name = sectionLabel(prefs, section.id);
              return (
                <li key={section.id} className="flex items-center gap-1">
                  {isDefaultSection(section.id) ? (
                    <span className="min-w-0 flex-1 truncate px-2.5 text-muted-foreground text-sm">
                      {name}
                    </span>
                  ) : (
                    <Input
                      size="sm"
                      className="min-w-0 flex-1"
                      aria-label={`${name} section name`}
                      maxLength={MAX_SECTION_NAME}
                      defaultValue={name}
                      onBlur={(event) =>
                        updateSlackSidebar({
                          type: "renameSection",
                          id: section.id,
                          name: event.currentTarget.value,
                        })
                      }
                      onKeyDown={(event) => {
                        if (event.key === "Enter") event.currentTarget.blur();
                      }}
                    />
                  )}
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label={`Move ${name} up`}
                    disabled={index === 0}
                    onClick={() =>
                      updateSlackSidebar({
                        type: "moveSection",
                        id: section.id,
                        before: ids[index - 1] ?? null,
                      })
                    }
                  >
                    <ArrowUpIcon />
                  </Button>
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label={`Move ${name} down`}
                    disabled={index === ids.length - 1}
                    onClick={() =>
                      updateSlackSidebar({
                        type: "moveSection",
                        id: section.id,
                        before: ids[index + 2] ?? null,
                      })
                    }
                  >
                    <ArrowDownIcon />
                  </Button>
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label={`Delete ${name}`}
                    disabled={isDefaultSection(section.id)}
                    onClick={() => void remove(section.id, name)}
                  >
                    <Trash2Icon />
                  </Button>
                </li>
              );
            })}
          </ul>
        </DialogPanel>
        <DialogFooter>
          <Button
            variant="ghost"
            onClick={() => actions.openDialog({ kind: "createSection", fileConversation: null })}
          >
            Create a section
          </Button>
          <Button onClick={onClose}>Done</Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

const dateInputValue = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

/** `yyyy-mm-dd` as local midnight; `new Date(value)` would read it as UTC. */
function parseDateInput(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  return match ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : null;
}

function SummaryRangeDialog({
  title,
  onSubmit,
  onClose,
}: {
  readonly title: string;
  readonly onSubmit: (from: Date, to: Date) => void;
  readonly onClose: () => void;
}) {
  const [today] = useState(() => new Date());
  const [from, setFrom] = useState(() =>
    dateInputValue(new Date(today.getFullYear(), today.getMonth(), today.getDate() - 7)),
  );
  const [to, setTo] = useState(() => dateInputValue(today));
  const fromDate = parseDateInput(from);
  const toDate = parseDateInput(to);
  const valid = fromDate !== null && toDate !== null && fromDate <= toDate;
  return (
    <FormDialog
      title={title}
      description="Panther starts an agent thread with the messages from these days."
      submitLabel="Summarize"
      canSubmit={valid}
      onSubmit={() => {
        if (fromDate === null || toDate === null) return;
        onSubmit(fromDate, toDate);
        onClose();
      }}
      onClose={onClose}
    >
      <div className="flex items-center gap-2">
        <Input
          type="date"
          size="sm"
          aria-label="From"
          max={to}
          value={from}
          onChange={(event) => setFrom(event.currentTarget.value)}
        />
        <span className="text-muted-foreground text-sm">to</span>
        <Input
          type="date"
          size="sm"
          aria-label="To"
          min={from}
          max={dateInputValue(today)}
          value={to}
          onChange={(event) => setTo(event.currentTarget.value)}
        />
      </div>
    </FormDialog>
  );
}
