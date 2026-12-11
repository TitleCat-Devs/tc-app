import { ArrowUpIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../../components/ui/input-group";
import { Spinner } from "../../components/ui/spinner";
import { cn } from "../../lib/utils";
import { ItemSessionsRow } from "../links/AddToSessionButton";
import { itemKindNoun, type ItemRef } from "../links/itemRef";
import { useHandoffSuggestions } from "../links/sessionStart";
import type { WorkObject } from "../objects/workObject";
import { ITEM_NOUN, useAskThread } from "./askThread";
import type { BriefItem } from "./briefStore";

const SHOWN_SUGGESTIONS = 3;

/**
 * A one-line question about the open item. Sending starts an agent thread seeded with the item,
 * which reaches company context through the TitleCat tools and asks before acting. With `links`,
 * the session is linked to the items, teammates' sessions on each show below the box, and the
 * employee's past prompts for similar items are offered while the box is empty.
 */
export function ItemAsk({
  item,
  links = [],
  loadObjects,
  noun: nounOverride,
  initialQuestion = "",
  onStarted,
  className,
}: {
  readonly item: BriefItem | null;
  readonly links?: ReadonlyArray<ItemRef>;
  /** Reads what the session carries when it starts; without it the item goes as one object. */
  readonly loadObjects?: () => Promise<ReadonlyArray<WorkObject>>;
  /** What the placeholder calls the item; defaults to its brief kind's noun. */
  readonly noun?: string;
  /** Starts the box filled and focused with this text selected, for the user to keep or replace. */
  readonly initialQuestion?: string;
  readonly onStarted?: () => void;
  readonly className?: string;
}) {
  const ask = useAskThread();
  const [question, setQuestion] = useState(initialQuestion);
  const [starting, setStarting] = useState(false);
  const suggestions = useHandoffSuggestions(links).slice(0, SHOWN_SUGGESTIONS);
  const noun = nounOverride ?? (item ? ITEM_NOUN[item.kind] : "item");

  const submit = async () => {
    const text = question.trim();
    if (item === null || text.length === 0 || starting) return;
    setStarting(true);
    const objects = loadObjects === undefined ? undefined : await loadObjects();
    const started = await ask(item, text, { links, ...(objects ? { objects } : {}) });
    setStarting(false);
    if (!started) return;
    setQuestion("");
    onStarted?.();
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
            disabled={item === null || starting}
            autoFocus={initialQuestion !== ""}
            onFocus={(event) => {
              if (initialQuestion !== "" && event.currentTarget.value === initialQuestion) {
                event.currentTarget.select();
              }
            }}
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
              disabled={item === null || starting || question.trim().length === 0}
            >
              {starting ? <Spinner size="sm" tone="muted" /> : <ArrowUpIcon />}
            </Button>
          </InputGroupAddon>
        </InputGroup>
      </form>
      {(question === "" || question === initialQuestion) &&
      item !== null &&
      suggestions.length > 0 ? (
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
      {links.map((link, index) => (
        <ItemSessionsRow
          key={link.id}
          items={[link]}
          noun={index === 0 ? noun : itemKindNoun(link.kind)}
          named={index > 0}
          className="pl-1"
        />
      ))}
    </div>
  );
}
