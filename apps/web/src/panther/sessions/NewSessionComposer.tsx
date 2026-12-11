import { ArrowUpIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { Spinner } from "../../components/ui/spinner";
import { Textarea } from "../../components/ui/textarea";
import {
  readNewSessionDraft,
  replaceNewSessionTab,
  writeNewSessionDraft,
} from "./sessionPanelStore";
import { useStartSession } from "./startSession";

/** The new-session tab: a prompt that starts a session in this tab when sent. */
export function NewSessionComposer() {
  const start = useStartSession();
  const [text, setText] = useState(readNewSessionDraft);
  const [starting, setStarting] = useState(false);
  const prompt = text.trim();

  const submit = async () => {
    if (prompt.length === 0 || starting) return;
    setStarting(true);
    const ref = await start(prompt);
    setStarting(false);
    if (ref !== null) replaceNewSessionTab(ref);
  };

  return (
    <form
      className="flex min-h-0 flex-1 flex-col justify-end gap-2 p-3"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <p className="px-1 text-muted-foreground text-xs">
        Starts a session in your scratch project. It stays here while you work on the page beside
        it.
      </p>
      <Textarea
        autoFocus
        rows={3}
        value={text}
        placeholder="Ask your agent anything…"
        aria-label="New session prompt"
        disabled={starting}
        onChange={(event) => {
          setText(event.currentTarget.value);
          writeNewSessionDraft(event.currentTarget.value);
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          void submit();
        }}
      />
      <div className="flex items-center justify-end gap-2">
        <span className="text-muted-foreground text-xs">Shift+Enter for a new line</span>
        <Button type="submit" size="sm" disabled={starting || prompt.length === 0}>
          {starting ? <Spinner size="sm" tone="muted" /> : <ArrowUpIcon />}
          Start session
        </Button>
      </div>
    </form>
  );
}
