import type { ReactNode } from "react";

export function HomeSection({
  title,
  description,
  action,
  children,
}: {
  readonly title: string;
  readonly description?: ReactNode;
  readonly action?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3" aria-label={title}>
      <div className="flex min-h-7 items-center gap-2">
        <h3 className="font-semibold text-sm">{title}</h3>
        {description ? (
          <span className="truncate text-muted-foreground text-xs">{description}</span>
        ) : null}
        {action ? <div className="ms-auto flex items-center gap-1">{action}</div> : null}
      </div>
      {children}
    </section>
  );
}

export function HomeCard({ children }: { readonly children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-3 rounded-xl border bg-card p-4 shadow-xs/5">
      {children}
    </div>
  );
}

export function HomeCardKicker({
  icon,
  children,
  action,
}: {
  readonly icon: ReactNode;
  readonly children: ReactNode;
  readonly action?: ReactNode;
}) {
  return (
    <div className="flex items-center gap-1.5 text-muted-foreground text-xs [&_svg]:size-3.5">
      {icon}
      <span>{children}</span>
      {action ? <div className="ms-auto">{action}</div> : null}
    </div>
  );
}
