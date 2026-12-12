import { MessageSquarePlusIcon } from "lucide-react";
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
import { Label } from "../../components/ui/label";
import { Textarea } from "../../components/ui/textarea";
import { toastManager } from "../../components/ui/toast";
import { randomUUID } from "../../lib/utils";
import { errorMessage } from "../errorMessage";
import { titlecatSessionEpoch } from "../titlecat/titlecatSession";
import { saveCompanyFeedback, type CrmCompany } from "./crmApi";

export function CompanyFeedback({
  company,
  onPosted,
}: {
  readonly company: CrmCompany;
  readonly onPosted: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [id, setId] = useState(() => randomUUID());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    if (saving || !text.trim()) return;
    const epoch = titlecatSessionEpoch();
    setSaving(true);
    setError(null);
    const result = await saveCompanyFeedback(company.id, id, text.trim()).then(
      () => null,
      (reason: unknown) => errorMessage(reason),
    );
    if (epoch !== titlecatSessionEpoch()) return;
    setSaving(false);
    if (result !== null) {
      setError(result);
      return;
    }
    setOpen(false);
    setId(randomUUID());
    setText("");
    toastManager.add({ type: "success", title: "Feedback added to company history" });
    onPosted();
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (saving) return;
        setOpen(next);
        if (!next) {
          setText("");
          setError(null);
          setId(randomUUID());
        }
      }}
    >
      <DialogTrigger render={<Button size="xs" variant="ghost-muted" />}>
        <MessageSquarePlusIcon />
        Feedback for Kit
      </DialogTrigger>
      <DialogPopup showCloseButton={!saving}>
        <DialogHeader>
          <DialogTitle>Feedback for Kit</DialogTitle>
          <DialogDescription>
            This note goes into {company.name}’s CRM history. Your team and Kit can read it.
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <DialogPanel>
            <Label className="flex flex-col items-stretch">
              What should Kit know about this company?
              <Textarea
                required
                autoFocus
                rows={5}
                maxLength={10000}
                disabled={saving}
                value={text}
                onChange={(event) => setText(event.target.value)}
                placeholder="Add a preference, correction or change in circumstances"
              />
            </Label>
            {error ? (
              <p role="alert" className="mt-2 text-sm text-destructive-foreground">
                {error}
              </p>
            ) : null}
          </DialogPanel>
          <DialogFooter>
            <DialogClose disabled={saving} render={<Button variant="ghost" />}>
              Cancel
            </DialogClose>
            <Button type="submit" disabled={saving || !text.trim()}>
              {saving ? "Posting…" : "Post feedback"}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
