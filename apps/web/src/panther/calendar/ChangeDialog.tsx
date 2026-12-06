import { useState } from "react";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Label } from "~/components/ui/label";
import { Radio, RadioGroup } from "~/components/ui/radio-group";

import type { ChangeScope } from "./calendarActions";
import type { SendUpdates } from "./calendarApi";

export interface ChangeChoice {
  readonly scope: ChangeScope;
  readonly sendUpdates: SendUpdates;
}

export interface ChangePrompt {
  readonly title: string;
  readonly description?: string;
  /** Occurrence choices for a recurring event; empty when the event does not repeat. */
  readonly scopes: readonly ChangeScope[];
  readonly askNotify: boolean;
  readonly confirmLabel: string;
  readonly destructive?: boolean;
  readonly resolve: (choice: ChangeChoice | null) => void;
}

const SCOPE_LABELS = {
  this: "This event",
  following: "This and following events",
  all: "All events",
} as const;

/** Asks which occurrences a change applies to and whether to email guests. */
export function ChangeDialog({ prompt }: { readonly prompt: ChangePrompt }) {
  const [scope, setScope] = useState<ChangeScope>(prompt.scopes[0] ?? "this");
  const [notify, setNotify] = useState(true);
  const choose = () => prompt.resolve({ scope, sendUpdates: notify ? "all" : "none" });

  return (
    <AlertDialog open onOpenChange={(open) => !open && prompt.resolve(null)}>
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>{prompt.title}</AlertDialogTitle>
          {prompt.description ? (
            <AlertDialogDescription>{prompt.description}</AlertDialogDescription>
          ) : null}
          {prompt.scopes.length > 1 ? (
            <RadioGroup
              className="mt-2"
              value={scope}
              onValueChange={(value) => setScope(value as ChangeScope)}
              aria-label="Apply to"
            >
              {prompt.scopes.map((option) => (
                <Label key={option}>
                  <Radio value={option} />
                  {SCOPE_LABELS[option]}
                </Label>
              ))}
            </RadioGroup>
          ) : null}
          {prompt.askNotify ? (
            <Label className="mt-2">
              <Checkbox checked={notify} onCheckedChange={setNotify} />
              Email guests about this change
            </Label>
          ) : null}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" />}>Cancel</AlertDialogClose>
          <Button variant={prompt.destructive ? "destructive" : "default"} onClick={choose}>
            {prompt.confirmLabel}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
