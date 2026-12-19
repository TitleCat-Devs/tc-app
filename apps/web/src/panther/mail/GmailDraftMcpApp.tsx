import type { EnvironmentId, ThreadId, TurnItemId } from "@t3tools/contracts";
import type { McpAppReference } from "@t3tools/shared/mcpApp";
import {
  GmailDraftAppResult,
  PANTHER_GMAIL_DRAFT_RESOURCE,
  PANTHER_GMAIL_DRAFT_TOOL,
} from "@t3tools/shared/panther/gmailDraftApp";
import * as Schema from "effect/Schema";
import { ChevronDownIcon, MailIcon } from "lucide-react";
import { use, useState } from "react";

import { HiddenThreadContext } from "../../components/chat/backgroundThread";
import { Button } from "../../components/ui/button";
import { useTurnItemDetail } from "../../state/queries";
import { useTitlecatQuery } from "../useTitlecatQuery";
import { GmailDraftComposer } from "./GmailDraftComposer";
import { useMailAccount } from "./mailStore";
import { loadGmailDraft } from "./loadGmailDraft";
import { invalidateMailSync } from "./mailSync";

export function isGmailDraftMcpApp(app: McpAppReference) {
  return (
    (app.server === "t3-code" || app.server === "t3-code-direct") &&
    app.tool === PANTHER_GMAIL_DRAFT_TOOL &&
    app.resourceUri === PANTHER_GMAIL_DRAFT_RESOURCE
  );
}

const AppOutput = Schema.Struct({
  result: Schema.Struct({
    isError: Schema.optionalKey(Schema.Boolean),
    structuredContent: Schema.optionalKey(Schema.Unknown),
    content: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  }),
});
const TextBlock = Schema.Struct({ type: Schema.Literal("text"), text: Schema.String });
const decodeOutput = Schema.decodeUnknownOption(AppOutput);
const decodeText = Schema.decodeUnknownOption(TextBlock);
const decodeResult = Schema.decodeUnknownOption(GmailDraftAppResult);
const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(GmailDraftAppResult));

function readGmailDraftAppResult(output: unknown) {
  const envelope = decodeOutput(output);
  if (envelope._tag === "None" || envelope.value.result.isError) return undefined;
  const { structuredContent, content } = envelope.value.result;
  const data = decodeResult(structuredContent);
  if (data._tag === "Some") return data.value;
  const block = decodeText(content?.[0]);
  if (block._tag === "None") return undefined;
  const fallback = decodeJson(block.value.text);
  return fallback._tag === "Some" ? fallback.value : undefined;
}

export function GmailDraftMcpApp({
  environmentId,
  threadId,
  itemId,
  revision,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly itemId: TurnItemId;
  readonly revision: string;
}) {
  const [view, setView] = useState<"auto" | "expanded" | "collapsed" | "sent">("auto");
  const open = view === "auto" || view === "expanded";
  const hidden = use(HiddenThreadContext);
  const showEditor = open && !hidden;
  const account = useMailAccount();
  const detail = useTurnItemDetail(
    showEditor ? { environmentId, threadId, itemId, revision } : null,
  );
  const item = detail.data?.item;
  const ref = item?.type === "dynamic_tool" ? readGmailDraftAppResult(item.output) : undefined;
  const draft = useTitlecatQuery(
    `gmail-draft-app:${itemId}:${ref?.draftId ?? ""}`,
    async (signal) => {
      if (!ref) return null;
      return loadGmailDraft(ref.draftId, ref.mailbox, signal);
    },
    showEditor && ref !== undefined,
  );
  const loaded = draft.status === "ready" ? draft.data : undefined;
  if (showEditor && loaded && loaded.profile.email === account && !loaded.profile.signal.aborted) {
    return (
      <GmailDraftComposer
        key={loaded.request.key}
        request={{ ...loaded.request, autoOpenedInline: view === "auto" }}
        collapsible
        onClose={() => setView("collapsed")}
        onSaved={(saved) => invalidateMailSync(saved.message.threadId)}
        onSent={() => {
          invalidateMailSync(loaded.threadId);
          setView("sent");
        }}
      />
    );
  }
  const problem = !showEditor
    ? undefined
    : detail.error || (detail.isSuccess && !ref)
      ? "This draft reference is unavailable."
      : draft.status === "signed-out"
        ? "Sign in to Panther to edit the Gmail draft."
        : draft.status === "error"
          ? draft.message
          : loaded === null
            ? "This draft is no longer in Gmail Drafts."
            : loaded
              ? "Your Google account changed. Reopen the draft in its original account."
              : undefined;
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-sm">
      <MailIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0 flex-1" role="status">
        {view === "sent"
          ? "Email sent"
          : (problem ?? (open ? "Opening Gmail draft…" : "Gmail draft"))}
      </span>
      {open && (
        <Button size="sm" variant="ghost" aria-expanded onClick={() => setView("collapsed")}>
          Collapse draft
        </Button>
      )}
      {problem && (
        <Button size="sm" variant="outline" onClick={ref ? draft.reload : detail.refresh}>
          Try again
        </Button>
      )}
      {view === "collapsed" && (
        <Button
          size="sm"
          variant="outline"
          aria-expanded={false}
          onClick={() => setView("expanded")}
        >
          <ChevronDownIcon />
          Expand draft
        </Button>
      )}
    </div>
  );
}
