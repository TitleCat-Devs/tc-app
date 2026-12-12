import { CircleAlertIcon, CircleCheckIcon, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import { SettingsGroup } from "../../components/settings/SettingsGroup";
import { useSettingsSearchTarget } from "../../components/settings/settingsLayout";

export function ConnectionGroup({
  id,
  title,
  action,
  children,
}: {
  readonly id?: string;
  readonly title: string;
  readonly action?: ReactNode;
  readonly children: ReactNode;
}) {
  const target = useSettingsSearchTarget<HTMLElement>(id);
  return (
    <section ref={target} id={id} tabIndex={id ? -1 : undefined} className="min-w-0">
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-x-3">
        <h2 className="text-sm font-semibold tracking-tight">{title}</h2>
        {action}
      </div>
      <SettingsGroup className="@container/connections bg-card shadow-none">
        {children}
      </SettingsGroup>
    </section>
  );
}

export function ConnectionRow({
  icon: Icon,
  title,
  description,
  status,
  control,
}: {
  readonly icon: LucideIcon;
  readonly title: string;
  readonly description?: ReactNode;
  readonly status?: ReactNode;
  readonly control?: ReactNode;
}) {
  return (
    <div className="flex min-h-14 flex-col items-start justify-center gap-x-4 gap-y-2 px-3 py-2.5 sm:px-4 @min-[34rem]/connections:flex-row @min-[34rem]/connections:items-center">
      <div className="min-w-0 max-w-full space-y-0.5 wrap-anywhere @min-[34rem]/connections:flex-1">
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          {title}
        </h3>
        {description ? (
          <div className="text-pretty text-xs leading-normal text-muted-foreground">
            {description}
          </div>
        ) : null}
        {status ? (
          <div className="text-xs leading-normal text-muted-foreground">{status}</div>
        ) : null}
      </div>
      {control ? (
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-x-1 gap-y-2 @min-[34rem]/connections:max-w-64 @min-[34rem]/connections:justify-end pointer-coarse:gap-y-4">
          {control}
        </div>
      ) : null}
    </div>
  );
}

export function ConnectionStatus({
  tone,
  children,
}: {
  readonly tone: "ok" | "warn";
  readonly children: ReactNode;
}) {
  const Icon = tone === "ok" ? CircleCheckIcon : CircleAlertIcon;
  return (
    <span className="flex items-start gap-1.5 wrap-anywhere" role="status">
      <Icon
        className={tone === "ok" ? "size-4 shrink-0 text-success" : "size-4 shrink-0 text-warning"}
        aria-hidden
      />
      <span>{children}</span>
    </span>
  );
}
