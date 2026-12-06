import type { ReactNode } from "react";

export function SectionNavLabel({ children }: { readonly children: ReactNode }) {
  return (
    <h3 className="px-(--sidebar-row-content-inset) pt-1 pb-1.5 font-medium text-sidebar-muted-foreground text-xs">
      {children}
    </h3>
  );
}

export function SectionNavCount({ value }: { readonly value: number | string | null | undefined }) {
  if (!value) return null;
  return (
    <span className="shrink-0 text-sidebar-muted-foreground text-xs tabular-nums">{value}</span>
  );
}
