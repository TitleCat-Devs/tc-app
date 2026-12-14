import { MAIL_WRITING_BODY_LIMIT, MAIL_WRITING_INSTRUCTION_LIMIT } from "@t3tools/contracts";
import { PenLineIcon, Undo2Icon } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { Button } from "../../components/ui/button";
import { Textarea } from "../../components/ui/textarea";
import { containsLikelySecret, isPrivateMarker } from "../capture/capturePrivacy";
import { titlecatSessionId } from "../titlecat/titlecatAdmin";
import { onTitlecatSessionReset } from "../titlecat/titlecatSession";
import { reviseBody, writingText } from "./mailBody";
import { mailboxConnectionVersion, mailboxSignal, subscribeMailboxConnection } from "./mailSync";
import { useMailWriter } from "./mailWriter";

type Body = Parameters<typeof writingText>[0];
interface Revision {
  readonly before: Body;
  readonly after: Body;
}
interface Props {
  readonly support?: boolean;
  readonly fields: Body;
  readonly request: { readonly helpWrite?: boolean; readonly replyQuote?: string } | null;
  readonly readOnly: boolean;
  readonly onChange: (body: Body) => void;
}

function sameBody(left: Body, right: Body) {
  return left.text === right.text && left.html === right.html;
}

export function MailHelpWrite(props: Props) {
  const login = useSyncExternalStore(onTitlecatSessionReset, titlecatSessionId);
  const mailbox = useSyncExternalStore(subscribeMailboxConnection, mailboxConnectionVersion);
  if (!login) return null;
  return (
    <Editor
      key={JSON.stringify([login, props.support ? null : mailbox])}
      {...props}
      login={login}
    />
  );
}

function Editor({
  fields,
  request,
  onChange,
  readOnly,
  login,
  support,
}: Props & { readonly login: string }) {
  const [open, setOpen] = useState(request?.helpWrite === true);
  const [applied, setApplied] = useState<Revision | null>(null);
  const [account] = useState(() => (support ? undefined : mailboxSignal()));
  const current = () => !account?.aborted && titlecatSessionId() === login;
  if (open) {
    return (
      <WritingPanel
        fields={fields}
        quote={request?.replyQuote}
        readOnly={readOnly}
        account={account}
        onClose={() => setOpen(false)}
        onApply={(revision) => {
          if (readOnly || !current() || !sameBody(revision.before, fields)) return;
          onChange(revision.after);
          setApplied(revision);
          setOpen(false);
        }}
      />
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-1 px-2 pt-1.5">
      <Button
        size="compact"
        variant="ghost-muted"
        disabled={readOnly}
        onClick={() => setOpen(true)}
      >
        <PenLineIcon />
        Help me write
      </Button>
      {applied && sameBody(applied.after, fields) && (
        <Button
          size="compact"
          variant="ghost"
          disabled={readOnly}
          onClick={() => {
            if (!current()) return;
            onChange(applied.before);
            setApplied(null);
          }}
        >
          <Undo2Icon />
          Undo
        </Button>
      )}
    </div>
  );
}

function WritingPanel({
  fields: { text, html },
  quote,
  readOnly,
  account,
  onClose,
  onApply,
}: Pick<Props, "fields" | "readOnly"> & {
  readonly account: AbortSignal | undefined;
  readonly quote: string | undefined;
  readonly onClose: () => void;
  readonly onApply: (revision: Revision) => void;
}) {
  const writer = useMailWriter();
  const [instruction, setInstruction] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [suggestion, setSuggestion] = useState<Revision | null>(null);
  const controller = useRef<AbortController | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- interrupt the model request as soon as the writing panel closes
  useEffect(() => () => controller.current?.abort(), []);
  const before = { text, html };
  const draft = writingText(before, quote);
  const stale = suggestion && !sameBody(suggestion.before, before);
  const problem = !writer
    ? "Connect this computer and allow model access to use Help me write."
    : draft.length > MAIL_WRITING_BODY_LIMIT
      ? "This message is too long to revise. Shorten it and try again."
      : "";
  const disabled = readOnly || pending || !!problem || !instruction.trim();
  const generate = async () => {
    if (disabled || controller.current || !writer || account?.aborted) return;
    if (containsLikelySecret(instruction, "records") || containsLikelySecret(draft, "records")) {
      setError(
        "Remove sensitive numbers or credentials from the draft and instructions to continue.",
      );
      return;
    }
    const task = new AbortController();
    controller.current = task;
    const signal = account ? AbortSignal.any([task.signal, account]) : task.signal;
    setPending(true);
    setError("");
    setSuggestion(null);
    const result = await writer
      .generate({ instruction: instruction.trim(), draft }, signal)
      .catch(() => ({ status: "failed" }) as const);
    if (signal.aborted) return;
    controller.current = null;
    setPending(false);
    if (result.status !== "ready") {
      setError(
        result.status === "unavailable"
          ? "In Settings → Threads → Text generation, choose a text generator, a connected ChatGPT account or Grok Build."
          : "Couldn’t generate a suggestion. Check your model connection and try again.",
      );
    } else if (containsLikelySecret(result.body, "records") || isPrivateMarker(result.body)) {
      setError("The suggestion may contain sensitive details. Try different instructions.");
    } else {
      const after = reviseBody(before, result.body, quote);
      setSuggestion({ before, after });
    }
  };

  return (
    <section
      aria-label="Help me write"
      className="max-h-80 space-y-2 overflow-y-auto border-b bg-muted/25 px-3 py-2"
      onKeyDown={(event) => {
        if (event.key === "Escape" || (event.key === "Enter" && (event.metaKey || event.ctrlKey))) {
          event.stopPropagation();
          event.preventDefault();
          if (event.repeat || event.nativeEvent.isComposing) return;
          if (event.key === "Escape") onClose();
          else if (!suggestion) void generate();
        }
      }}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="inline-flex items-center gap-1.5 font-medium text-sm">
          <PenLineIcon aria-hidden className="size-3.5" />
          Help me write
        </span>
        {writer && (
          <span className="text-muted-foreground text-xs wrap-anywhere">
            {writer.model} receives your instructions and draft text.
          </span>
        )}
      </div>
      <Textarea
        aria-label="Writing instructions"
        autoFocus
        size="sm"
        rows={2}
        placeholder={
          draft.trim()
            ? "How would you like to revise this message?"
            : "What would you like to say?"
        }
        maxLength={MAIL_WRITING_INSTRUCTION_LIMIT}
        value={instruction}
        disabled={readOnly || pending}
        onChange={(event) => {
          setInstruction(event.target.value);
          setSuggestion(null);
          setError("");
        }}
      />
      {suggestion && !stale && (
        <div role="status">
          <div className="mb-1 font-medium text-muted-foreground text-xs">Suggestion</div>
          <p className="max-h-36 overflow-y-auto whitespace-pre-wrap text-sm leading-6 wrap-anywhere">
            {writingText(suggestion.after, quote)}
          </p>
        </div>
      )}
      {(problem || error || stale) && (
        <p role="alert" className="text-destructive-foreground text-xs">
          {problem || error || "Your draft changed. Generate a new suggestion to keep your edits."}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-1">
        {suggestion && !stale && (
          <Button size="sm" disabled={readOnly} onClick={() => onApply(suggestion)}>
            Apply
          </Button>
        )}
        <Button size="sm" variant="outline" disabled={disabled} onClick={() => void generate()}>
          {pending ? "Writing…" : suggestion ? "Try again" : "Generate"}
        </Button>
        <Button size="sm" variant="ghost" onClick={onClose}>
          {suggestion ? "Discard suggestion" : "Cancel"}
        </Button>
      </div>
    </section>
  );
}
