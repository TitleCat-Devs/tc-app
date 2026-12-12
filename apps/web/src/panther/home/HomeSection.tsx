import type { ReactNode } from "react";

export function HomeSection({
  title,
  headline = false,
  description,
  action,
  children,
}: {
  readonly title: string;
  readonly headline?: boolean;
  readonly description?: ReactNode;
  readonly action?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <section className="flex min-w-0 flex-col gap-3 @xs/home:gap-1" aria-label={title}>
      <div className="flex min-h-7 items-center gap-2 @xs/home:min-h-9">
        <h3 className={headline ? "font-semibold text-lg tracking-tight" : "font-semibold text-sm"}>
          {title}
        </h3>
        {description ? (
          <span className="truncate text-muted-foreground text-xs tabular-nums">{description}</span>
        ) : null}
        {action ? <div className="ms-auto flex items-center gap-1">{action}</div> : null}
      </div>
      {children}
    </section>
  );
}

export function HomeDetails({ children }: { readonly children: ReactNode }) {
  return <div className="flex min-w-0 flex-col gap-3 border-t py-3">{children}</div>;
}
