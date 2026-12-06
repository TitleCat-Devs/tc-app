import pantherMark from "../panther/panther-mark-64.png";
import { cn } from "../lib/utils";

// Panther renders its own mark wherever upstream shows the T3 wordmark.
export function T3Wordmark({
  className,
  "aria-label": ariaLabel,
}: {
  readonly className?: string;
  readonly "aria-label"?: string;
  readonly "aria-hidden"?: boolean;
}) {
  return (
    <img
      alt={ariaLabel ?? ""}
      className={cn("aspect-square rounded-sm object-contain", className)}
      src={pantherMark}
    />
  );
}
