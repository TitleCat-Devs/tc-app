import { ArrowUpIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../../components/ui/input-group";
import { Spinner } from "../../components/ui/spinner";
import { ITEM_NOUN, useAskThread } from "./askThread";
import type { BriefItem } from "./briefStore";

/**
 * A one-line question about the open item. Sending starts an agent thread seeded with the item,
 * which reaches company context through the TitleCat tools and asks before acting.
 */
export function ItemAsk({
  item,
  className,
}: {
  readonly item: BriefItem | null;
  readonly className?: string;
}) {
  const ask = useAskThread();
  const [question, setQuestion] = useState("");
  const [starting, setStarting] = useState(false);
  const noun = item ? ITEM_NOUN[item.kind] : "item";

  const submit = async () => {
    const text = question.trim();
    if (item === null || text.length === 0 || starting) return;
    setStarting(true);
    const started = await ask(item, text);
    setStarting(false);
    if (started) setQuestion("");
  };

  return (
    <form
      className={className}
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
  );
}
