import { CheckIcon, CopyIcon, MailIcon } from "lucide-react";
import { useState } from "react";

import { Button, InlineButton } from "../../components/ui/button";
import { toastManager } from "../../components/ui/toast";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { NewMailDialog, SINGLE_ADDRESS } from "../mail/NewMailDialog";

export function ContactEmail({
  email,
  compact = false,
}: {
  readonly email: string;
  readonly compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onError: () => toastManager.add({ type: "error", title: "Couldn’t copy the email address" }),
  });
  const write = {
    "aria-label": `Email ${email}`,
    "aria-haspopup": "dialog" as const,
    title: `Write to ${email}`,
    onClick: () => setOpen(true),
  };
  return (
    <div className="flex items-center gap-1">
      {!SINGLE_ADDRESS.test(email) ? (
        compact ? null : (
          <span className="wrap-anywhere">{email}</span>
        )
      ) : compact ? (
        <Button size="icon-sm" variant="ghost-muted" {...write}>
          <MailIcon />
        </Button>
      ) : (
        <div className="min-w-0 wrap-anywhere [--inline-button-text-align:start] [--inline-button-white-space:normal]">
          <InlineButton {...write}>
            <MailIcon aria-hidden className="me-1 size-4 shrink-0" />
            {email}
          </InlineButton>
        </div>
      )}
      <Button
        size="icon-sm"
        variant="ghost-muted"
        aria-label={isCopied ? "Address copied" : `Copy ${email}`}
        title={isCopied ? "Address copied" : "Copy email address"}
        onClick={() => copyToClipboard(email)}
      >
        {isCopied ? <CheckIcon /> : <CopyIcon />}
      </Button>
      {open ? <NewMailDialog email={email} onClose={() => setOpen(false)} /> : null}
    </div>
  );
}
