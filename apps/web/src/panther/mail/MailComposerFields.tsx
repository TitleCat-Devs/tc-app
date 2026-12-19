import { formatBytes } from "@t3tools/shared/formatBytes";
import { ToolbarButton } from "@ui-sdk/react/toolbar";
import { PaperclipIcon, XIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "../../components/ui/button";
import { Input, type InputProps } from "../../components/ui/input";
import { IconAction } from "../ui/IconAction";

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

export function WritingTool({
  label,
  tooltip,
  pressed,
  disabled,
  onClick,
  children,
}: {
  readonly label: string;
  readonly tooltip?: string;
  readonly pressed?: boolean;
  readonly disabled: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <ToolbarButton
      aria-pressed={pressed}
      disabled={disabled}
      focusableWhenDisabled={false}
      onClick={onClick}
      render={<IconAction label={label} tooltip={tooltip} />}
    >
      {children}
    </ToolbarButton>
  );
}

export function ComposerAttachment({
  name,
  size,
  disabled,
  onRemove,
  onOpen,
}: {
  readonly name: string;
  readonly size?: number | null | undefined;
  readonly disabled: boolean;
  readonly onRemove?: (() => void) | undefined;
  readonly onOpen?: (() => void) | undefined;
}) {
  return (
    <li className="flex min-h-9 min-w-0 items-center gap-2 text-sm">
      <PaperclipIcon className="size-4 shrink-0 text-muted-foreground" />
      {onOpen ? (
        <Button
          size="sm"
          variant="link"
          aria-label={`Download ${name}`}
          onClick={onOpen}
          disabled={disabled}
        >
          <span className="wrap-anywhere">{name}</span>
        </Button>
      ) : (
        <span className="wrap-anywhere">{name}</span>
      )}
      {size != null ? (
        <span className="shrink-0 text-muted-foreground text-xs">{formatBytes(size)}</span>
      ) : null}
      {onRemove ? (
        <IconAction
          label={`Remove ${name}`}
          tooltip="Remove attachment"
          disabled={disabled}
          onClick={onRemove}
        >
          <XIcon />
        </IconAction>
      ) : null}
    </li>
  );
}
