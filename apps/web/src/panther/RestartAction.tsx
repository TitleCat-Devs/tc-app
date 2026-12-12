import type { OrchestrationV2Run } from "@t3tools/contracts";
import { RotateCcwIcon } from "lucide-react";
import { useState } from "react";

import { ComposerBanner } from "../components/chat/ComposerBanner";
import { Button } from "../components/ui/button";

export function RestartAction({
  run,
  resume,
  editPrompt,
}: {
  readonly run: OrchestrationV2Run | undefined;
  readonly resume: (() => void) | undefined;
  readonly editPrompt: (edit: (text: string) => string) => void;
}) {
  const [dismissed, setDismissed] = useState<string>();
  if (!run || run.id === dismissed) return null;
  const interrupted = run.status === "interrupted" && resume;
  const recovered = run.status === "completed" && run.restartContinuationOfRunId;
  if (!interrupted && !recovered) return null;

  // A finished restart continuation is an ordinary completed run. Only its
  // author can tell if the result is partial, so let them review a follow-up.
  const followUp = () => {
    editPrompt(
      (draft) =>
        draft ||
        "Continue the unfinished work. Check what already completed or is still running before repeating any action.",
    );
  };
  return (
    <ComposerBanner.Attachment>
      <ComposerBanner.Root>
        <ComposerBanner.Row>
          <ComposerBanner.Icon>
            <RotateCcwIcon />
          </ComposerBanner.Icon>
          <ComposerBanner.Content>
            {interrupted
              ? "This turn was interrupted."
              : "Resumed after restart. Anything left to finish?"}
          </ComposerBanner.Content>
          <ComposerBanner.Actions>
            <Button type="button" size="xs" variant="outline" onClick={interrupted || followUp}>
              {interrupted ? "Continue" : "Draft follow-up"}
            </Button>
            <ComposerBanner.Dismiss
              type="button"
              aria-label="Dismiss recovery notice"
              onClick={() => setDismissed(run.id)}
            />
          </ComposerBanner.Actions>
        </ComposerBanner.Row>
      </ComposerBanner.Root>
    </ComposerBanner.Attachment>
  );
}
