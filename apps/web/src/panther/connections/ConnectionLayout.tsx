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
  id,
  icon: Icon,
  title,
  description,
  status,
  control,
}: {
  readonly id?: string;
  readonly icon: LucideIcon;
  readonly title: string;
  readonly description?: ReactNode;
  readonly status?: ReactNode;
  readonly control?: ReactNode;
}) {
  const target = useSettingsSearchTarget<HTMLDivElement>(id);
  return (
    <div
      id={id}
      ref={target}
      tabIndex={id ? -1 : undefined}
      className="grid min-w-0 grid-cols-[1rem_minmax(0,1fr)] items-center gap-x-2.5 gap-y-2 px-3 py-3 @sm/connections:grid-cols-[1rem_minmax(0,1fr)_auto] @sm/connections:px-4"
    >
      <Icon className="mt-0.5 size-4 self-start text-muted-foreground" aria-hidden />
      <div className="min-w-0 space-y-0.5 text-xs leading-normal text-muted-foreground wrap-anywhere">
        <h3 className="text-sm font-medium text-foreground">{title}</h3>
        {description ? <div className="text-pretty">{description}</div> : null}
        {status ? <div>{status}</div> : null}
      </div>
      {control ? (
        <div className="col-start-2 flex min-w-0 flex-wrap items-center gap-2 @sm/connections:col-start-3 @sm/connections:max-w-52 @sm/connections:justify-end @2xl/connections:max-w-72">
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
      <span className="min-w-0">{children}</span>
    </span>
  );
}
