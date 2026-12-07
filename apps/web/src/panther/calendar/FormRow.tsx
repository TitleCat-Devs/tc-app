import type { ComponentProps, ReactNode } from "react";

import { cn } from "~/lib/utils";

/** One line of an event form or details: a muted icon column, then the content. */
export function FormRow({
  icon,
  children,
  className,
}: {
  readonly icon: ReactNode;
  readonly children: ReactNode;
  readonly className?: string;
}) {
  return (
    <div className={cn("flex items-start gap-4", className)}>
      <span
        aria-hidden
        className="flex h-8 w-5 shrink-0 items-center justify-center text-muted-foreground [&>svg]:size-4.5"
      >
        {icon}
      </span>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

/** A form line that is still empty, like Google's "Add location": clicking it opens the field. */
export function RowButton({ className, ...props }: ComponentProps<"button">) {
  return (
    <button
      type="button"
      className={cn(
        "-mx-2 flex min-h-8 w-[calc(100%+1rem)] flex-col justify-center rounded-md px-2 py-1 text-start text-muted-foreground text-sm outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:pointer-events-none",
        className,
      )}
      {...props}
    />
  );
}
