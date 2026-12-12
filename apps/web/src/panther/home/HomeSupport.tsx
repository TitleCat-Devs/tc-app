import {
  Building2Icon,
  CircleAlertIcon,
  CircleDotIcon,
  EllipsisIcon,
  HeadphonesIcon,
  UserPlusIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { Button } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../components/ui/menu";
import { Spinner } from "../../components/ui/spinner";
import { toastManager } from "../../components/ui/toast";
import { cn } from "../../lib/utils";
import { errorMessage } from "../errorMessage";
import { PantherLink, type PantherLinkProps } from "../panel/pantherRouter";
import { SessionPerson } from "../team-sessions/SessionParts";
import { titlecatErrorStatus } from "../titlecat/titlecatAdmin";
import { titlecatSessionEpoch } from "../titlecat/titlecatSession";
import type { AttentionItem } from "../titlecat/workspaceApi";
import { PageControls, QueueRows } from "./HomeParts";
import { HomeSection } from "./HomeSection";
import {
  reloadWork,
  updateSupport,
  type SupportAction,
  type SupportRow,
  type WorkView,
} from "./workApi";
import {
  caseSummary,
  hasDeliveryIssue,
  kitPauseReason,
  supportActionLabel,
  supportActions,
} from "./workLogic";

function CaseTarget({
  target,
  linked,
  children,
}: {
  readonly target: PantherLinkProps | null;
  readonly linked: boolean;
  readonly children: ReactNode;
}) {
  const className = cn(
    "flex min-w-0 flex-1 gap-3 outline-ring focus-visible:-outline-offset-2 focus-visible:outline-2 @xs/home:gap-2.5 @xs/home:rounded-md",
    linked
      ? "min-h-11 items-center py-2 ps-2"
      : "items-start py-3 ps-3 @md/list:ps-4 @xs/home:min-h-14 @xs/home:items-center @xs/home:py-2.5 @xs/home:ps-1",
  );
  if (!target) return <div className={className}>{children}</div>;
  return (
    <PantherLink {...target} data-home-row={linked ? undefined : ""} className={className}>
      {children}
    </PantherLink>
  );
}

export function SupportCaseRow({
  item,
  now,
  onChanged,
  linkedTo,
  detail,
  showActivity = false,
}: {
  readonly item: SupportRow;
  readonly now: Date;
  readonly onChanged?: () => void;
  readonly linkedTo?: Pick<AttentionItem, "id" | "title" | "companies">;
  readonly detail?: ReactNode;
  readonly showActivity?: boolean;
}) {
  const [saving, setSaving] = useState(false);
  const summary = caseSummary(item, now);
  const deliveryIssue = hasDeliveryIssue(item);
  const pause = kitPauseReason(item);
  const Icon = deliveryIssue ? CircleAlertIcon : HeadphonesIcon;
  const actions = supportActions(item);
  const menu = actions.filter((action) => action !== "claim");
  const subject = item.subject.trim() || "(No subject)";
  const mail = item.hasSupportThread !== false && Boolean(item.threadId);
  const issue = !mail && !linkedTo && item.issueIds?.length === 1 ? item.issueIds[0] : null;
  const company = !mail && !linkedTo && !issue ? item.companyId : null;
  const target = mail
    ? { to: "/mail", search: { mailbox: "support", thread: item.threadId } }
    : issue
      ? { to: "/crm/issues/$issueId", params: { issueId: issue } }
      : company
        ? { to: "/crm/companies/$companyId", params: { companyId: company } }
        : null;
  const issues = item.issueIds?.filter((id) => id !== linkedTo?.id && id !== issue) ?? [];
  const companyId =
    company || (linkedTo?.companies?.length === 1 && linkedTo.companies[0]?.id === item.companyId)
      ? null
      : item.companyId;
  const Row = linkedTo ? "div" : "li";

  const change = async (action: SupportAction) => {
    if (saving || !actions.includes(action)) return;
    const epoch = titlecatSessionEpoch();
    setSaving(true);
    const error = await updateSupport(item, action).then(
      () => null,
      (failure: unknown) => failure,
    );
    if (epoch !== titlecatSessionEpoch()) return;
    setSaving(false);
    if (error !== null) {
      const conflict = titlecatErrorStatus(error) === 409;
      toastManager.add({
        type: "error",
        title: conflict ? "This case has changed" : "Couldn’t update the case",
        description: conflict
          ? "Review the latest status and owner before trying again."
          : errorMessage(error),
      });
      // A network failure may have happened after the update. Read again before another action.
      reloadWork();
    }
    onChanged?.();
  };

  return (
    <Row
      className={cn(
        "@container/case flex items-center gap-1 pe-2 @xs/home:pe-0 @xs/home:transition-[background-color]",
        target && "hover:bg-accent/40 @xs/home:hover:bg-accent/60",
        linkedTo && "ms-7 mb-2 rounded-md bg-muted/60",
      )}
      aria-busy={saving}
    >
      <CaseTarget target={target} linked={Boolean(linkedTo)}>
        <Icon
          aria-hidden
          className={cn(
            "hidden size-4 shrink-0 @sm/case:block @xs/home:block",
            !linkedTo && "mt-0.5 @xs/home:mt-0",
            deliveryIssue ? "text-destructive-foreground" : "text-muted-foreground",
          )}
        />
        <div className="min-w-0 flex-1">
          {!linkedTo ? (
            <p className="mb-0.5 line-clamp-2 font-medium text-sm text-pretty wrap-anywhere">
              {subject}
            </p>
          ) : null}
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-muted-foreground text-xs">
            {linkedTo ? (
              <span className="line-clamp-2 max-w-full font-medium text-foreground wrap-anywhere">
                {subject === linkedTo.title.trim() ? "Support case" : `Support · ${subject}`}
              </span>
            ) : null}
            <span
              className={cn(
                deliveryIssue && "font-medium text-destructive-foreground",
                !deliveryIssue && item.awaitingTriageSince && "text-info-foreground",
              )}
            >
              {summary.status}
            </span>
            {!item.mine && item.ownerId?.includes("@") ? (
              <SessionPerson email={item.ownerId} />
            ) : (
              <span className="max-w-full truncate">{summary.owner}</span>
            )}
            {!mail ? (
              <span>
                {issue ? "Open CRM issue" : company ? "Open company" : "No support email"}
              </span>
            ) : null}
            {summary.check ? (
              <span
                className={cn(
                  "tabular-nums",
                  summary.overdue && "font-medium text-warning-foreground",
                )}
              >
                {summary.check}
              </span>
            ) : null}
            {summary.updated ? (
              <time
                className="tabular-nums"
                dateTime={item.updatedAt}
                aria-label={new Date(item.updatedAt).toLocaleString()}
              >
                {summary.updated}
              </time>
            ) : null}
          </div>
          {pause ? (
            <p className="mt-1 text-warning-foreground text-xs leading-relaxed wrap-anywhere">
              {pause}
            </p>
          ) : detail || (showActivity && summary.lastAction) ? (
            <p className="mt-1 text-muted-foreground text-xs">{detail ?? summary.lastAction}</p>
          ) : null}
        </div>
      </CaseTarget>
      {saving ? <Spinner size="sm" /> : null}
      {actions.includes("claim") ? (
        <Button
          size="compact"
          variant="outline"
          disabled={saving}
          aria-label={`Claim ${subject}`}
          onClick={() => void change("claim")}
        >
          <UserPlusIcon aria-hidden />
          Claim
        </Button>
      ) : null}
      {menu.length > 0 || companyId || issues.length ? (
        <Menu>
          <MenuTrigger
            disabled={saving}
            render={
              <Button
                size="icon"
                variant="ghost-muted"
                aria-label={`Case actions for ${subject}`}
              />
            }
          >
            <EllipsisIcon />
          </MenuTrigger>
          <MenuPopup align="end">
            {companyId ? (
              <MenuItem
                render={<PantherLink to="/crm/companies/$companyId" params={{ companyId }} />}
              >
                <Building2Icon />
                Open company
              </MenuItem>
            ) : null}
            {issues.map((id, index) => (
              <MenuItem
                key={id}
                render={<PantherLink to="/crm/issues/$issueId" params={{ issueId: id }} />}
              >
                <CircleDotIcon />
                {issues.length === 1 ? "Open linked issue" : `Open linked issue ${index + 1}`}
              </MenuItem>
            ))}
            {(companyId || issues.length > 0) && menu.length > 0 ? <MenuSeparator /> : null}
            {menu.map((action) => (
              <MenuItem key={action} onClick={() => void change(action)}>
                {supportActionLabel(item, action)}
              </MenuItem>
            ))}
          </MenuPopup>
        </Menu>
      ) : null}
    </Row>
  );
}

const QUEUE_NAMES = {
  waiting: "Support follow-ups",
  activity: "Recent support changes",
};

export function SupportCases({
  view,
  items,
  page,
  hasMore,
  hasLinked,
  now,
  onPage,
  onReload,
}: {
  readonly view: Exclude<WorkView, "attention">;
  readonly items: ReadonlyArray<SupportRow>;
  readonly page: number;
  readonly hasMore: boolean;
  readonly hasLinked?: boolean;
  readonly now: Date;
  readonly onPage: (page: number) => void;
  readonly onReload: () => void;
}) {
  if (items.length === 0 && (hasLinked || (!hasMore && page === 1))) {
    return <PageControls label="Support" page={page} hasMore={hasMore} onPage={onPage} />;
  }
  return (
    <HomeSection
      title={QUEUE_NAMES[view]}
      description={items.length > 0 ? items.length : undefined}
      action={
        <Button
          size="xs"
          variant="ghost-muted"
          render={<PantherLink to="/mail" search={{ mailbox: "support" }} />}
        >
          Support inbox
        </Button>
      }
    >
      {items.length > 0 ? (
        <QueueRows
          items={items}
          renderRow={(item) => (
            <SupportCaseRow
              key={item.id}
              item={item}
              now={now}
              showActivity={view === "activity"}
              onChanged={onReload}
            />
          )}
        />
      ) : (
        <p className="text-muted-foreground text-sm">No matching cases on this page.</p>
      )}
      <PageControls label="Support" page={page} hasMore={hasMore} onPage={onPage} />
    </HomeSection>
  );
}
