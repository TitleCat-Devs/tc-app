import { CheckIcon, CopyIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { Button } from "~/components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";

import { errorMessage } from "../errorMessage";
import { showError } from "./calendarStore";

/** An icon button with its label as tooltip; with `href` it opens the link in a new tab. */
export function IconAction({
  label,
  onClick,
  href,
  disabled,
  children,
}: {
  readonly label: string;
  readonly onClick?: () => void;
  readonly href?: string;
  readonly disabled?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          href === undefined ? (
            <Button
              size="icon-sm"
              variant="ghost-muted"
              aria-label={label}
              disabled={disabled}
              onClick={onClick}
            />
          ) : (
            <Button
              size="icon-sm"
              variant="ghost-muted"
              aria-label={label}
              render={<a href={href} target="_blank" rel="noopener noreferrer" />}
            />
          )
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipPopup>{label}</TooltipPopup>
    </Tooltip>
  );
}

export function CopyAction({ label, text }: { readonly label: string; readonly text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () =>
    void navigator.clipboard.writeText(text).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      },
      (error: unknown) => showError("Couldn't copy to the clipboard", errorMessage(error)),
    );
  return (
    <IconAction label={copied ? "Copied" : label} onClick={copy}>
      {copied ? <CheckIcon /> : <CopyIcon />}
    </IconAction>
  );
}
