import { CircleUserIcon, PlusIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { Textarea } from "../../components/ui/textarea";
import { randomUUID } from "../../lib/utils";
import { errorMessage } from "../errorMessage";
import { reloadHomeAttention } from "../home/homeData";
import { titlecatSessionEpoch } from "../titlecat/titlecatSession";
import { usePantherNavigate } from "../panel/pantherRouter";
import { IconAction } from "../ui/IconAction";
import { createIssue, type CrmIssueSource } from "./crmApi";
import { reloadCrmLists, useCrmStaff } from "./crmData";
import { PropertyMenu } from "./CrmIssueFields";
import { PRIORITY_NAMES, PRIORITY_ORDER } from "./crmModel";
import { PriorityIcon } from "./CrmParts";

interface IssueContext {
  readonly source?: CrmIssueSource;
  readonly linkedTo?: string;
}

export function NewIssueButton(props: IssueContext) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!saving) setOpen(next);
      }}
    >
      {props.source?.sourceActivityId || props.source?.threadId ? (
        <DialogTrigger render={<IconAction label="New issue" />}>
          <PlusIcon />
        </DialogTrigger>
      ) : (
        <SharedTooltipTrigger
          label="New issue"
          render={
            <DialogTrigger render={<Button aria-label="New issue" />}>
              <PlusIcon />
              <span className="hidden sm:inline @max-sm/crm:hidden">New issue</span>
            </DialogTrigger>
          }
        />
      )}
      <DialogPopup showCloseButton={!saving}>
        <DialogHeader>
          <DialogTitle>New issue</DialogTitle>
          <DialogDescription>
            {props.linkedTo ? `Linked to ${props.linkedTo}. ` : null}
            Your team can see this issue in the CRM.
          </DialogDescription>
        </DialogHeader>
        {open ? (
          <IssueForm
            {...props}
            saving={saving}
            setSaving={setSaving}
            close={() => setOpen(false)}
          />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}

function IssueForm({
  source,
  saving,
  setSaving,
  close,
}: IssueContext & {
  readonly saving: boolean;
  readonly setSaving: (saving: boolean) => void;
  readonly close: () => void;
}) {
  const navigate = usePantherNavigate();
  const staff = useCrmStaff();
  const [id] = useState(() => randomUUID());
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [priority, setPriority] = useState(3);
  const [assignee, setAssignee] = useState("me");
  const [error, setError] = useState<string | null>(null);
  const assignees = [
    { value: "me", label: "Me" },
    { value: "", label: "Unassigned" },
    ...(staff.status === "ready"
      ? (staff.data.people ?? [])
          .filter((person) => person.email !== staff.data.viewer)
          .map((person) => ({ value: person.email, label: person.name || person.email }))
      : []),
  ];

  const submit = async () => {
    if (saving || !title.trim()) return;
    const epoch = titlecatSessionEpoch();
    setSaving(true);
    setError(null);
    const result = await createIssue({
      ...source,
      id,
      title: title.trim(),
      ...(description.trim() ? { description: description.trim() } : {}),
      priority,
      ...(assignee === "me" ? {} : { assigneeEmail: assignee || null }),
    }).then(
      ({ issue }) => ({ issue }),
      (reason: unknown) => ({ error: errorMessage(reason) }),
    );
    if (epoch !== titlecatSessionEpoch()) return;
    setSaving(false);
    if ("error" in result) {
      setError(result.error);
      return;
    }
    reloadCrmLists();
    reloadHomeAttention();
    close();
    void navigate({ to: "/crm/issues/$issueId", params: { issueId: result.issue.id } });
  };

  return (
    <form
      className="flex min-h-0 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <DialogPanel>
        <div className="flex flex-col gap-4">
          <Label className="flex flex-col items-stretch">
            Title
            <Input
              required
              autoFocus
              maxLength={500}
              disabled={saving}
              value={title}
              placeholder="What needs to happen?"
              onChange={(event) => setTitle(event.target.value)}
            />
          </Label>
          <Label className="flex flex-col items-stretch">
            Description
            <Textarea
              value={description}
              disabled={saving}
              maxLength={65536}
              rows={4}
              placeholder="Add context or next steps"
              onChange={(event) => setDescription(event.target.value)}
            />
          </Label>
          <div className="flex flex-wrap gap-2">
            <PropertyMenu
              label="Assignee"
              disabled={saving}
              value={assignee}
              options={assignees}
              trigger={
                <>
                  <CircleUserIcon />
                  <span className="max-w-40 truncate">
                    {assignees.find((option) => option.value === assignee)?.label ?? assignee}
                  </span>
                </>
              }
              onSelect={setAssignee}
            />
            <PropertyMenu
              label="Priority"
              disabled={saving}
              value={String(priority)}
              options={PRIORITY_ORDER.map((value) => ({
                value: String(value),
                label: PRIORITY_NAMES[value],
              }))}
              trigger={
                <>
                  <PriorityIcon priority={priority} />
                  {PRIORITY_NAMES[priority]}
                </>
              }
              onSelect={(next) => setPriority(Number(next))}
            />
          </div>
          {error ? (
            <p role="alert" className="text-sm text-destructive-foreground">
              {error}
            </p>
          ) : null}
        </div>
      </DialogPanel>
      <DialogFooter>
        <DialogClose disabled={saving} render={<Button variant="ghost" />}>
          Cancel
        </DialogClose>
        <Button type="submit" disabled={saving || !title.trim()}>
          {saving ? "Creating…" : "Create issue"}
        </Button>
      </DialogFooter>
    </form>
  );
}
