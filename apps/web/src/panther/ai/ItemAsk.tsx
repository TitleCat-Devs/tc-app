import { ArrowUpIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../../components/ui/input-group";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { Spinner } from "../../components/ui/spinner";
import { cn } from "../../lib/utils";
import { ItemPresence } from "../links/ItemPresence";
import type { ItemRef } from "../links/itemRef";
import { useHandoffSuggestions } from "../links/sessionStart";
import type { WorkObject } from "../objects/workObject";
import { useStartPantherSession } from "../sessions/startSession";

const SHOWN_SUGGESTIONS = 3;

/**
 * A one-line question about the open item. Sending starts an agent thread seeded with its
 * `WorkObject` chips, links the items for teammate presence, and offers past prompts while empty.
 */
export function ItemAsk({
  noun,
  links = [],
  loadObjects,
  disabled = false,
  className,
}: {
  readonly noun: string;
  readonly links?: ReadonlyArray<ItemRef>;
  readonly loadObjects: () => Promise<ReadonlyArray<WorkObject>>;
  readonly disabled?: boolean;
  readonly className?: string;
}) {
  const startSession = useStartPantherSession();
  const [question, setQuestion] = useState("");
  const [starting, setStarting] = useState(false);
  const suggestions = useHandoffSuggestions(links).slice(0, SHOWN_SUGGESTIONS);

  const submit = async () => {
    const text = question.trim();
    if (disabled || text.length === 0 || starting) return;
    setStarting(true);
    const objects = await loadObjects();
    const ref = await startSession({ prompt: text, objects, links });
    setStarting(false);
    if (ref !== null) setQuestion("");
  };

  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <InputGroup>
          <InputGroupInput
            value={question}
            onChange={(event) => setQuestion(event.currentTarget.value)}
            placeholder={`Ask about this ${noun}…`}
            aria-label={`Ask your agent about this ${noun}`}
            disabled={disabled || starting}
            onKeyDown={(event) => {
              if (event.key === "Escape") event.currentTarget.blur();
            }}
          />
          <InputGroupAddon align="inline-end">
            <Button
              type="submit"
              size="icon-xs"
              variant="ghost"
              aria-label="Ask"
              disabled={disabled || starting || question.trim().length === 0}
            >
              {starting ? <Spinner size="sm" tone="muted" /> : <ArrowUpIcon />}
            </Button>
          </InputGroupAddon>
        </InputGroup>
      </form>
      {question === "" && !disabled && suggestions.length > 0 ? (
        <ul aria-label="Prompts you used before" className="flex flex-wrap gap-1">
          {suggestions.map((prompt) => (
            <li key={prompt} className="flex min-w-0 max-w-full">
              <SharedTooltipTrigger
                label={prompt}
                side="bottom"
                render={
                  <Button
                    size="xs"
                    variant="ghost-muted"
                    className="max-w-full"
                    onClick={() => setQuestion(prompt)}
                  />
                }
              >
                <span className="truncate">{prompt}</span>
              </SharedTooltipTrigger>
            </li>
          ))}
        </ul>
      ) : null}
      {links.map((link) => (
        <ItemPresence key={link.id} itemId={link.id} className="pl-1" />
      ))}
    </div>
  );
}
