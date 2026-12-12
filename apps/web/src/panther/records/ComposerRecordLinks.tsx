import type { ScopedThreadRef } from "@t3tools/contracts";
import { FileSearchIcon } from "lucide-react";
import { useState } from "react";

import { ComposerBanner } from "../../components/chat/ComposerBanner";
import { Button } from "../../components/ui/button";
import { useRightPanelStore } from "../../rightPanelStore";
import {
  composerRecordLinks,
  recordHref,
  recordId,
  recordLabel,
  replaceRecordLinks,
} from "./recordLinks";

interface ComposerRecordProps {
  readonly threadRef: ScopedThreadRef;
  readonly editPrompt: (edit: (text: string) => string) => void;
}

export function ComposerRecordLinks({
  prompt,
  ...props
}: ComposerRecordProps & { readonly prompt: string }) {
  const links = composerRecordLinks(prompt);
  return links.length ? <RecordActions links={links} {...props} /> : null;
}

function RecordActions({
  links,
  threadRef,
  editPrompt,
}: ComposerRecordProps & { readonly links: ReturnType<typeof composerRecordLinks> }) {
  const [dismissed, setDismissed] = useState<ReadonlyArray<string>>([]);
  const visible = links.filter(({ locator }) => !dismissed.includes(recordId(locator)));
  if (!visible.length) return null;
  return (
    <ComposerBanner.Attachment>
      <ComposerBanner.Root>
        {visible.map(({ locator, hasUrl }) => {
          const label = recordLabel(locator);
          const id = recordId(locator);
          return (
            <ComposerBanner.Row key={id}>
              <ComposerBanner.Icon>
                <FileSearchIcon />
              </ComposerBanner.Icon>
              <ComposerBanner.Content>
                <span className="truncate">{label}</span>
              </ComposerBanner.Content>
              <ComposerBanner.Actions>
                {hasUrl ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost-muted"
                    aria-label={`Replace ${label} link with the record ID`}
                    onClick={() => editPrompt((current) => replaceRecordLinks(current, locator))}
                  >
                    Use ID
                  </Button>
                ) : null}
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  aria-label={`Inspect ${label} in Panther`}
                  onClick={() =>
                    useRightPanelStore.getState().openPanther(threadRef, {
                      section: "records",
                      href: recordHref(locator),
                    })
                  }
                >
                  Inspect
                </Button>
                <ComposerBanner.Dismiss
                  type="button"
                  aria-label={`Dismiss ${label}`}
                  onClick={() => setDismissed([...dismissed, id])}
                />
              </ComposerBanner.Actions>
            </ComposerBanner.Row>
          );
        })}
      </ComposerBanner.Root>
    </ComposerBanner.Attachment>
  );
}
