import { formatBytes } from "@t3tools/shared/formatBytes";
import { PaperclipIcon, XIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Button, type ButtonVariant } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { Input, type InputProps } from "../../components/ui/input";

export function ComposerField({
  label,
  children,
  onChange,
  ...input
}: Pick<
  InputProps,
  "autoFocus" | "readOnly" | "disabled" | "inputMode" | "autoComplete" | "maxLength"
> & {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly children?: ReactNode;
}) {
  return (
    <div className="flex min-h-11 items-center border-b text-sm focus-within:border-ring">
      <label className="flex min-w-0 flex-1 items-center">
        <span className="w-12 shrink-0 text-muted-foreground">{label}</span>
        <span className="min-w-0 flex-1">
          <Input
            unstyled
            aria-label={label}
            {...input}
            onChange={(event) => onChange(event.target.value)}
          />
        </span>
      </label>
      {children}
    </div>
  );
}

export function ComposerIconButton({
  label,
  hint = label,
  variant = "ghost-muted",
  disabled,
  onClick,
  children,
}: {
  readonly label: string;
  readonly hint?: string;
  readonly variant?: ButtonVariant;
  readonly disabled: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <SharedTooltipTrigger
      label={hint}
      render={
        <Button
          size="icon-sm"
          variant={variant}
          aria-label={label}
          disabled={disabled}
          onClick={onClick}
        />
      }
    >
      {children}
    </SharedTooltipTrigger>
  );
}

export function ComposerAttachment({
  name,
  size,
  disabled,
  onRemove,
}: {
  readonly name: string;
  readonly size: number | null;
  readonly disabled: boolean;
  readonly onRemove: () => void;
}) {
  return (
    <li className="flex min-h-9 min-w-0 items-center gap-2 text-sm">
      <PaperclipIcon className="size-4 shrink-0 text-muted-foreground" />
      <span className="wrap-anywhere">{name}</span>
      {size !== null ? (
        <span className="shrink-0 text-muted-foreground text-xs">{formatBytes(size)}</span>
      ) : null}
      <ComposerIconButton label={`Remove ${name}`} disabled={disabled} onClick={onRemove}>
        <XIcon />
      </ComposerIconButton>
    </li>
  );
}
