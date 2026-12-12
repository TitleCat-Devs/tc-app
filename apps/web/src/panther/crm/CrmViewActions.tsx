import { BookmarkIcon, EllipsisIcon, Trash2Icon } from "lucide-react";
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
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../components/ui/menu";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { toastManager } from "../../components/ui/toast";
import { errorMessage } from "../errorMessage";
import { usePantherNavigate } from "../panel/pantherRouter";
import { titlecatSessionEpoch } from "../titlecat/titlecatSession";
import { createIssueView, deleteIssueView, updateIssueView, type CrmIssueView } from "./crmApi";
import { publishCrmViews } from "./crmData";

type Action = "create" | "update" | "delete";

export function CrmViewActions({
  saved,
  state,
  dirty,
}: {
  readonly saved: CrmIssueView | undefined;
  readonly state: CrmIssueView["state"];
  readonly dirty: boolean;
}) {
  const navigate = usePantherNavigate();
  const [dialog, setDialog] = useState<Action | null>(null);
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const editable = saved?.mine && !saved.shared;
  const open = (next: Action) => {
    setName(saved ? `${saved.name.slice(0, 93)} (copy)` : "");
    setError(null);
    setDialog(next);
  };
  const submit = async () => {
    if (!dialog || saving || (dialog === "create" && !name.trim())) return;
    if (dialog !== "create" && !editable) return;
    const epoch = titlecatSessionEpoch();
    setSaving(true);
    setError(null);
    const request =
      dialog === "update" && saved
        ? updateIssueView(saved.id, state)
        : dialog === "delete" && saved
          ? deleteIssueView(saved.id)
          : createIssueView(name.trim(), state);
    const result = await request.then(
      (data) => ({ data }),
      (failure: unknown) => ({ error: errorMessage(failure) }),
    );
    setSaving(false);
    if (epoch !== titlecatSessionEpoch()) return;
    if ("error" in result) {
      setError(result.error);
      return;
    }
    const id = "id" in result.data ? result.data.id : dialog === "update" ? saved?.id : undefined;
    publishCrmViews(result.data.views);
    setDialog(null);
    toastManager.add({
      type: "success",
      title: dialog === "delete" ? "View deleted" : "Personal view saved",
    });
    void navigate({ to: "/crm", search: id ? { view: id } : {}, replace: true });
  };
  return (
    <>
      {editable ? (
        <Menu>
          <SharedTooltipTrigger
            label="Manage personal view"
            render={
              <MenuTrigger
                render={<Button size="sm" variant="ghost" aria-label="Manage personal view" />}
              >
                <EllipsisIcon />
                <span className="@max-sm/crm:sr-only">View</span>
              </MenuTrigger>
            }
          />
          <MenuPopup align="end">
            <MenuItem disabled={!dirty} onClick={() => open("update")}>
              Update view
            </MenuItem>
            <MenuItem onClick={() => open("create")}>Save a copy</MenuItem>
            <MenuSeparator />
            <MenuItem onClick={() => open("delete")}>
              <Trash2Icon />
              Delete view…
            </MenuItem>
          </MenuPopup>
        </Menu>
      ) : (
        <SharedTooltipTrigger
          label={saved ? "Save a copy" : "Save view"}
          render={
            <Button size="sm" variant="ghost" onClick={() => open("create")}>
              <BookmarkIcon />
              <span className="@max-sm/crm:sr-only">{saved ? "Save a copy" : "Save view"}</span>
            </Button>
          }
        />
      )}
      <Dialog
        open={dialog !== null}
        onOpenChange={(next) => {
          if (!next && !saving) setDialog(null);
        }}
      >
        <DialogPopup showCloseButton={!saving}>
          <DialogHeader>
            <DialogTitle>
              {dialog === "delete"
                ? `Delete “${saved?.name}”?`
                : dialog === "update"
                  ? `Update “${saved?.name}”?`
                  : "Save personal view"}
            </DialogTitle>
            <DialogDescription>
              {dialog === "delete"
                ? "This removes your saved view. The issues will stay in the CRM."
                : dialog === "update"
                  ? "Replace the saved search, filters and sort order with the current ones."
                  : "Only you can see this search, its filters and its sort order in the CRM."}
            </DialogDescription>
          </DialogHeader>
          <form
            className="flex min-h-0 flex-col"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            {dialog === "create" || error ? (
              <DialogPanel>
                {dialog === "create" ? (
                  <Label className="flex flex-col items-stretch">
                    View name
                    <Input
                      value={name}
                      onChange={(event) => setName(event.target.value)}
                      maxLength={100}
                      autoFocus
                      required
                      disabled={saving}
                      placeholder="Overdue renewals"
                    />
                  </Label>
                ) : null}
                {error ? (
                  <p className="mt-2 text-destructive-foreground text-sm" role="alert">
                    {error}
                  </p>
                ) : null}
              </DialogPanel>
            ) : null}
            <DialogFooter>
              <DialogClose disabled={saving} render={<Button variant="ghost" />}>
                Cancel
              </DialogClose>
              <Button
                type="submit"
                variant={dialog === "delete" ? "destructive" : "default"}
                disabled={saving || (dialog === "create" && !name.trim())}
              >
                {dialog === "delete"
                  ? "Delete view"
                  : dialog === "update"
                    ? "Update view"
                    : "Save view"}
              </Button>
            </DialogFooter>
          </form>
        </DialogPopup>
      </Dialog>
    </>
  );
}
