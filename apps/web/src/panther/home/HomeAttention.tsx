import {
  Building2Icon,
  CircleDotIcon,
  EllipsisIcon,
  ExternalLinkIcon,
  HourglassIcon,
  MailIcon,
  MessageCircleQuestionMarkIcon,
  PlayIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { Button } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import { toastManager } from "../../components/ui/toast";
import { cn } from "../../lib/utils";
import { checkpointTask } from "../crm/crmApi";
import { reloadCrmLists } from "../crm/crmData";
import { errorMessage } from "../errorMessage";
import { crmIssueRef, presentRefs } from "../links/itemRef";
import { workObject } from "../objects/workObject";
import { PantherLink } from "../panel/pantherRouter";
import { useAddItemsToThread } from "../panel/useAddItemsToThread";
import { titlecatErrorStatus } from "../titlecat/titlecatAdmin";
import { titlecatSessionEpoch } from "../titlecat/titlecatSession";
import type { AttentionItem } from "../titlecat/workspaceApi";
import { AddToThreadButton, QueueRows } from "./HomeParts";
import { HomeSection } from "./HomeSection";
import { SupportCaseRow } from "./HomeSupport";
import type { SupportRow } from "./workApi";
import {
  attentionChip,
  attentionPrompt,
  attentionSource,
  attentionTarget,
  webLink,
  type AttentionGroup,
  type AttentionSource,
  type AttentionTarget,
} from "./homeLogic";
import { workTime } from "./workLogic";

const SOURCE_ICONS: Record<AttentionSource, typeof MailIcon> = {
  draft: MailIcon,
  task: CircleDotIcon,
  company: Building2Icon,
  waiting: HourglassIcon,
};

export function AttentionGroups({
  groups,
  now,
  compact = false,
  linkedSupport,
  onReload,
}: {
  readonly groups: ReadonlyArray<AttentionGroup>;
  readonly now: Date;
  readonly compact?: boolean;
  readonly linkedSupport?: {
    readonly byIssue: ReadonlyMap<string, ReadonlyArray<SupportRow>>;
    readonly onChanged: () => void;
  };
  readonly onReload: () => void;
}) {
  const addToThread = useAddItemsToThread();
  return groups.map((group) => (
    <HomeSection key={group.id} title={group.title} description={group.items.length}>
      <QueueRows
        items={group.items}
        limit={compact ? 5 : undefined}
        renderRow={(item) => (
          <li key={item.id} className="@container/issue">
            <AttentionRow item={item} now={now} onReload={onReload} addToThread={addToThread} />
            {linkedSupport?.byIssue.get(item.id)?.map((row) => (
              <SupportCaseRow
                key={row.id}
                item={row}
                linkedTo={item}
                now={now}
                onChanged={linkedSupport.onChanged}
              />
            ))}
          </li>
        )}
      />
    </HomeSection>
  ));
}

function attentionDetail(item: AttentionItem) {
  const companies = item.companies?.map((company) => company.name).join(", ");
  const draft = item.drafts?.[0];
  const detail = item.waiting
    ? item.waiting_for
    : [
        item.input_question,
        draft?.to && `To ${draft.to}`,
        item.next_action,
        item.context_summary,
      ].find(
        (text) => text?.trim() && text.trim().toLowerCase() !== item.title.trim().toLowerCase(),
      );
  return [companies, detail].filter(Boolean).join(" · ");
}

const rowClass =
  "flex min-w-0 flex-1 items-start gap-3 py-3 ps-3 outline-ring focus-visible:-outline-offset-2 focus-visible:outline-2 @md/issue:ps-4";

function TargetLink({
  target,
  source,
  children,
}: {
  readonly target: AttentionTarget | null;
  readonly source: string | null;
  readonly children: ReactNode;
}) {
  if (target?.kind === "draft") {
    return (
      <PantherLink
        to="/crm/drafts/$draftId"
        params={{ draftId: target.draftId }}
        data-home-row=""
        className={rowClass}
      >
        {children}
      </PantherLink>
    );
  }
  if (target?.kind === "issue") {
    return (
      <PantherLink
        to="/crm/issues/$issueId"
        params={{ issueId: target.issueId }}
        data-home-row=""
        className={rowClass}
      >
        {children}
      </PantherLink>
    );
  }
  if (source) {
    return (
      <a href={source} data-home-row="" target="_blank" rel="noreferrer" className={rowClass}>
        {children}
      </a>
    );
  }
  return <div className={rowClass}>{children}</div>;
}

function AttentionRow({
  item,
  now,
  onReload,
  addToThread,
}: {
  readonly item: AttentionItem;
  readonly now: Date;
  readonly onReload: () => void;
  readonly addToThread: ReturnType<typeof useAddItemsToThread>;
}) {
  const [saving, setSaving] = useState(false);
  const Icon =
    !item.waiting && item.input_question
      ? MessageCircleQuestionMarkIcon
      : SOURCE_ICONS[attentionSource(item)];
  const chip = attentionChip(item, now);
  const source = webLink(item.sources?.[0]?.url);
  const detail = attentionDetail(item);
  const target = attentionTarget(item);
  const issue = attentionTarget({ ...item, drafts: [] });
  const issueId = issue?.kind === "issue" ? issue.issueId : null;
  const version = item.issue_version;
  const alternateDrafts =
    item.drafts?.flatMap((draft) => {
      const link = attentionTarget({ ...item, drafts: [draft] });
      return link?.kind === "draft" && target?.kind === "draft" && link.draftId !== target.draftId
        ? [{ draftId: link.draftId, title: draft.subject || draft.to || "Review draft" }]
        : [];
    }) ?? [];
  const companyId = item.companies?.length === 1 ? item.companies[0]?.id : null;
  const canResume = Boolean(item.waiting && issueId && version != null && item.review_at);
  const hasMenu = Boolean(
    (target && source) ||
    (target?.kind === "draft" && issueId) ||
    alternateDrafts.length ||
    companyId ||
    canResume,
  );

  const resume = async () => {
    if (!issueId || version == null || saving) return;
    const epoch = titlecatSessionEpoch();
    setSaving(true);
    const error = await checkpointTask(issueId, version, {
      checkpointAt: null,
      waitingFor: null,
    }).then(
      () => null,
      (failure: unknown) => failure,
    );
    if (epoch !== titlecatSessionEpoch()) return;
    setSaving(false);
    if (error !== null) {
      toastManager.add({
        type: "error",
        title: "Couldn’t resume this task",
        description:
          titlecatErrorStatus(error) === 409
            ? "This task has changed. Check its current status before trying again."
            : errorMessage(error),
      });
    }
    reloadCrmLists();
    onReload();
  };

  const add = (newThread: boolean) => {
    const title = item.identifier ? `${item.identifier} ${item.title}` : item.title;
    const ref = issueId ? crmIssueRef(issueId, title, { snippet: detail }) : null;
    const object = workObject({
      kind: "crm-issue",
      title,
      ref,
      body: attentionPrompt(item),
      details: { source: "CRM", link: source ?? undefined },
    });
    void addToThread({ objects: [object], links: presentRefs([ref]), newThread });
  };

  return (
    <div className="flex items-center gap-1 pe-2 hover:bg-accent/40">
      <TargetLink target={target} source={source}>
        <Icon
          aria-hidden
          className="mt-0.5 hidden size-4 shrink-0 text-muted-foreground @sm/issue:block"
        />
        <div className="min-w-0 flex-1 @xl/issue:flex @xl/issue:items-center @xl/issue:gap-3">
          <div className="min-w-0 flex-1">
            <p className="line-clamp-2 font-medium text-sm text-pretty wrap-anywhere">
              {item.identifier ? (
                <span className="me-1.5 font-normal text-muted-foreground tabular-nums">
                  {item.identifier}
                </span>
              ) : null}
              {item.title}
            </p>
            {detail ? (
              <p className="mt-0.5 line-clamp-4 text-muted-foreground text-xs leading-relaxed wrap-anywhere @xl/issue:line-clamp-2">
                {detail}
              </p>
            ) : null}
          </div>
          {chip || target?.kind === "draft" ? (
            <p className="mt-1 flex flex-wrap gap-x-2 gap-y-1 text-xs @xl/issue:mt-0 @xl/issue:shrink-0 @xl/issue:flex-col @xl/issue:items-end">
              {target?.kind === "draft" ? (
                <span className="font-medium text-info-foreground">
                  {alternateDrafts.length ? `${alternateDrafts.length + 1} drafts` : "Review draft"}
                </span>
              ) : null}
              {chip ? (
                <span
                  className={cn(
                    "tabular-nums",
                    chip.tone === "error"
                      ? "font-medium text-destructive-foreground"
                      : chip.tone === "warning"
                        ? "font-medium text-warning-foreground"
                        : "text-muted-foreground",
                  )}
                >
                  {chip.label}
                </span>
              ) : null}
            </p>
          ) : null}
        </div>
      </TargetLink>
      <AddToThreadButton title={item.title} onClick={add} />
      {hasMenu ? (
        <Menu>
          <MenuTrigger
            disabled={saving}
            render={
              <Button
                size="icon-sm"
                variant="ghost-muted"
                aria-label={`More actions for ${item.title}`}
              />
            }
          >
            <EllipsisIcon />
          </MenuTrigger>
          <MenuPopup align="end">
            {canResume ? (
              <MenuItem onClick={() => void resume()}>
                <PlayIcon />
                Stop waiting
              </MenuItem>
            ) : null}
            {target?.kind === "draft" && issueId ? (
              <MenuItem render={<PantherLink to="/crm/issues/$issueId" params={{ issueId }} />}>
                <CircleDotIcon />
                Open issue
              </MenuItem>
            ) : null}
            {alternateDrafts.map(({ draftId, title }) => (
              <MenuItem
                key={draftId}
                render={<PantherLink to="/crm/drafts/$draftId" params={{ draftId }} />}
              >
                <MailIcon />
                <span className="max-w-60 truncate">{title}</span>
              </MenuItem>
            ))}
            {companyId ? (
              <MenuItem
                render={<PantherLink to="/crm/companies/$companyId" params={{ companyId }} />}
              >
                <Building2Icon />
                Open company
              </MenuItem>
            ) : null}
            {target && source ? (
              <MenuItem render={<a href={source} target="_blank" rel="noreferrer" />}>
                <ExternalLinkIcon />
                Open source
              </MenuItem>
            ) : null}
          </MenuPopup>
        </Menu>
      ) : null}
    </div>
  );
}

export function ResolvedIssues({
  items,
  now,
}: {
  readonly items: ReadonlyArray<AttentionItem>;
  readonly now: Date;
}) {
  if (items.length === 0) return null;
  return (
    <HomeSection title="Recently closed in CRM" description={items.length}>
      <QueueRows
        items={items}
        limit={5}
        renderRow={(item) => (
          <li key={item.id} className="@container/issue flex items-center pe-3 hover:bg-accent/40">
            <TargetLink
              target={attentionTarget({ ...item, drafts: [] })}
              source={webLink(item.sources?.[0]?.url)}
            >
              <div className="min-w-0 flex-1">
                <p className="line-clamp-2 font-medium text-sm wrap-anywhere">{item.title}</p>
                <p className="mt-0.5 text-muted-foreground text-xs tabular-nums">
                  {[item.identifier, item.status, workTime(item.updated_at, now)]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </div>
            </TargetLink>
          </li>
        )}
      />
    </HomeSection>
  );
}
