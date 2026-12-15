import type { ComponentProps, ReactNode } from "react";

import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";

type IconActionProps = Omit<
  ComponentProps<typeof Button>,
  "aria-label" | "size" | "variant" | "title"
> & {
  readonly label: string;
  readonly tooltip?: ReactNode;
  readonly destructive?: boolean;
  readonly toolbar?: boolean;
};

/** Use the smaller target only alongside the host toolbar's compact buttons. */
export function IconAction({
  label,
  tooltip,
  destructive,
  toolbar,
  children,
  ...props
}: IconActionProps) {
  return (
    <SharedTooltipTrigger
      label={tooltip ?? label}
      render={
        <Button
          {...props}
          aria-label={label}
          size={toolbar ? "icon-sm" : "icon"}
          variant={destructive ? "ghost-destructive" : "ghost-muted"}
        />
      }
    >
      {children}
    </SharedTooltipTrigger>
  );
}
