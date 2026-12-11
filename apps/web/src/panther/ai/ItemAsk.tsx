import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { ArrowUpIcon, Link2Icon, MessageSquarePlusIcon, Unlink2Icon } from "lucide-react";
import { useState } from "react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../../components/ui/input-group";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { Spinner } from "../../components/ui/spinner";
import { cn } from "../../lib/utils";
import { readThreadShell } from "../../state/entities";
import { ItemPresence } from "../links/ItemPresence";
import type { ItemRef } from "../links/itemRef";
import {
  linkItemsToSession,
  unlinkItemsFromSession,
  useMySessions,
} from "../links/itemSessionsStore";
import { useHandoffSuggestions } from "../links/sessionStart";
import type { WorkObject } from "../objects/workObject";
import { usePantherPanelHost } from "../panel/pantherRouter";
import { useStartPantherSession } from "../sessions/startSession";

const SHOWN_SUGGESTIONS = 3;

/**
 * Full-page: a one-line question about the open item that starts an agent thread seeded with its
 * `WorkObject` chips.
 * Embedded in a thread's right panel: a compact "Add to thread" + "Linked / Unlink" bar that
 * drops `WorkObject` chips directly into the left thread's composer and manages session links.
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
  const panelHost = usePantherPanelHost();
  const startSession = useStartPantherSession();
  const mySessions = useMySessions();
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const suggestions = useHandoffSuggestions(links).slice(0, SHOWN_SUGGESTIONS);

  if (panelHost !== null) {
    const activeSession = mySessions.get(scopedThreadKey(panelHost.threadRef));
    const linkedIds = new Set(activeSession?.items.map((item) => item.id) ?? []);
    const isLinkedToThread = links.some((link) => linkedIds.has(link.id));

    const attach = () => {
      if (disabled || busy) return;
      setBusy(true);
      void loadObjects()
        .then((objects) => {
          panelHost.attachToThread({ objects, links });
        })
        .finally(() => setBusy(false));
    };

    const toggleLink = () => {
      if (links.length === 0) return;
      if (isLinkedToThread) {
        unlinkItemsFromSession(
          panelHost.threadRef,
          links.map((link) => link.id),
        );
      } else {
        const title = readThreadShell(panelHost.threadRef)?.title || links[0]?.title || "Thread";
        linkItemsToSession(panelHost.threadRef, links, { title, status: "idle" });
      }
    };

    return (
      <div className={cn("flex flex-wrap items-center gap-2", className)}>
        <Button size="xs" variant="outline" disabled={disabled || busy} onClick={attach}>
          {busy ? <Spinner size="sm" tone="muted" /> : <MessageSquarePlusIcon />}
          Add {noun} to thread
        </Button>
        {links.length > 0 ? (
          isLinkedToThread ? (
            <div className="flex items-center gap-1">
              <Badge variant="secondary" size="sm">
                Linked to thread
              </Badge>
              <Button size="xs" variant="ghost-muted" onClick={toggleLink}>
                <Unlink2Icon />
                Unlink
              </Button>
            </div>
          ) : (
            <Button size="xs" variant="ghost-muted" onClick={toggleLink}>
              <Link2Icon />
              Link to thread
            </Button>
          )
        ) : null}
        {links.map((link) => (
          <ItemPresence key={link.id} itemId={link.id} compact className="ms-auto" />
        ))}
      </div>
    );
  }

  const submit = async () => {
    const text = question.trim();
    if (disabled || text.length === 0 || busy) return;
    setBusy(true);
    const objects = await loadObjects();
    const ref = await startSession({ prompt: text, objects, links });
    setBusy(false);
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
            disabled={disabled || busy}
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
              disabled={disabled || busy || question.trim().length === 0}
            >
              {busy ? <Spinner size="sm" tone="muted" /> : <ArrowUpIcon />}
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
