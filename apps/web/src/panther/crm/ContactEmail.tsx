import { CheckIcon, CopyIcon, MailIcon } from "lucide-react";
import { useState } from "react";

import { InlineButton } from "../../components/ui/button";
import { toastManager } from "../../components/ui/toast";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { NewMailDialog, SINGLE_ADDRESS } from "../mail/NewMailDialog";
import { IconAction } from "../ui/IconAction";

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
    "aria-haspopup": "dialog" as const,
    onClick: () => setOpen(true),
  };
  return (
    <div className="flex items-center gap-1 pointer-coarse:gap-3">
      {!SINGLE_ADDRESS.test(email) ? (
        compact ? null : (
          <span className="wrap-anywhere">{email}</span>
        )
      ) : compact ? (
        <IconAction label={`Email ${email}`} tooltip={`Write to ${email}`} {...write}>
          <MailIcon />
        </IconAction>
      ) : (
        <div className="min-w-0 wrap-anywhere [--inline-button-text-align:start] [--inline-button-white-space:normal]">
          <InlineButton {...write} aria-label={`Email ${email}`} title={`Write to ${email}`}>
            <MailIcon aria-hidden className="me-1 size-4 shrink-0" />
            {email}
          </InlineButton>
        </div>
      )}
      <IconAction
        label={isCopied ? "Address copied" : `Copy ${email}`}
        tooltip={isCopied ? "Address copied" : "Copy email address"}
        onClick={() => copyToClipboard(email)}
      >
        {isCopied ? <CheckIcon /> : <CopyIcon />}
      </IconAction>
      {open ? <NewMailDialog email={email} onClose={() => setOpen(false)} /> : null}
    </div>
  );
}
