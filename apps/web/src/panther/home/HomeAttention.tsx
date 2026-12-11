import {
  BotIcon,
  Building2Icon,
  CircleDotIcon,
  EllipsisIcon,
  ExternalLinkIcon,
  HourglassIcon,
  MailIcon,
  MessageSquarePlusIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import { crmIssueRef, presentRefs } from "../links/itemRef";
import { workObject } from "../objects/workObject";
import { PantherLink, usePantherNavigate, usePantherPanelHost } from "../panel/pantherRouter";
import type { AttentionItem } from "../titlecat/workspaceApi";
import {
  attentionChip,
  attentionPrompt,
  attentionSource,
  attentionTarget,
  newThreadHref,
  type AttentionGroup,
  type AttentionSource,
  type AttentionTarget,
} from "./homeLogic";

const ROWS_PER_GROUP = 6;

const SOURCE_ICONS: Record<AttentionSource, typeof MailIcon> = {
  draft: MailIcon,
  task: CircleDotIcon,
  company: Building2Icon,
  waiting: HourglassIcon,
};

export function AttentionGroups({
  groups,
  now,
}: {
  readonly groups: ReadonlyArray<AttentionGroup>;
  readonly now: Date;
}) {
  if (groups.length === 0) return <NothingNeedsYou />;
  return (
    <div className="flex flex-col gap-5">
      {groups.map((group) => (
        <div key={group.id} className="flex flex-col gap-2">
          <h4 className="flex items-center gap-1.5 text-muted-foreground text-xs">
            <PantherLink
              to="/home"
              search={{ view: group.id }}
              className="rounded-sm font-medium text-foreground outline-ring hover:underline"
            >
              {group.title}
            </PantherLink>
            <span className="tabular-nums">{group.items.length}</span>
          </h4>
          <AttentionList group={group} now={now} limit={ROWS_PER_GROUP} />
        </div>
      ))}
    </div>
  );
}

/** One group's rows; `limit` shows the first few and links to the rest. */
export function AttentionList({
  group,
  now,
  limit,
}: {
  readonly group: AttentionGroup | undefined;
  readonly now: Date;
  readonly limit?: number;
}) {
  if (group === undefined || group.items.length === 0) return <NothingNeedsYou />;
  const shown = limit === undefined ? group.items : group.items.slice(0, limit);
  return (
    <ul className="flex flex-col divide-y overflow-hidden rounded-xl border bg-card shadow-xs/5">
      {shown.map((item) => (
        <AttentionRow key={item.id} item={item} now={now} />
      ))}
      {group.items.length > shown.length ? (
        <li>
          <PantherLink
            to="/home"
            search={{ view: group.id }}
            className="flex px-4 py-2 text-muted-foreground text-xs outline-ring hover:bg-accent/40 hover:text-foreground"
          >
            Show {group.items.length - shown.length} more
          </PantherLink>
        </li>
      ) : null}
    </ul>
  );
}

function NothingNeedsYou() {
  return (
    <p className="rounded-xl border bg-card px-4 py-6 text-center text-muted-foreground text-sm">
      Nothing needs you right now.
    </p>
  );
}

// Items often carry their title again as next_action; a detail that repeats it is dropped.
function attentionDetail(item: AttentionItem) {
  const companies = item.companies?.map((company) => company.name).join(", ");
  const detail = item.waiting
    ? item.waiting_for
    : item.input_question || item.next_action || item.why_you;
  const distinct = detail?.trim().toLowerCase() === item.title.trim().toLowerCase() ? null : detail;
  return [companies, distinct].filter(Boolean).join(" · ");
}

function TargetLink({
  target,
  className,
  children,
}: {
  readonly target: AttentionTarget | null;
  readonly className: string;
  readonly children: ReactNode;
}) {
  if (target?.kind === "draft") {
    return (
      <PantherLink
        to="/crm/drafts/$draftId"
        params={{ draftId: target.draftId }}
        className={className}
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
        className={className}
      >
        {children}
      </PantherLink>
    );
  }
  return <div className={className}>{children}</div>;
}

function AttentionRow({ item, now }: { readonly item: AttentionItem; readonly now: Date }) {
  const navigate = usePantherNavigate();
  const panelHost = usePantherPanelHost();
  const Icon = SOURCE_ICONS[attentionSource(item)];
  const chip = attentionChip(item, now);
  const source = item.sources?.[0]?.url;
  const detail = attentionDetail(item);
  const target = attentionTarget(item);
  // When the row opens a draft, its issue is one menu item away.
  const issue = target?.kind === "draft" ? attentionTarget({ ...item, drafts: [] }) : null;
  const issueId = issue?.kind === "issue" ? issue.issueId : null;
  return (
    <li className="group flex items-center gap-3 pe-4 hover:bg-accent/40">
      <TargetLink
        target={target}
        className="flex min-w-0 flex-1 items-center gap-3 py-2.5 ps-4 outline-ring focus-visible:-outline-offset-2 focus-visible:outline-2"
      >
        <span className="flex size-7 shrink-0 items-center justify-center rounded-lg border bg-muted text-muted-foreground">
          <Icon className="size-3.5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium text-sm">
            {item.identifier ? (
              <span className="me-1.5 font-normal text-muted-foreground tabular-nums">
                {item.identifier}
              </span>
            ) : null}
            {item.title}
          </p>
          {detail ? <p className="truncate text-muted-foreground text-xs">{detail}</p> : null}
        </div>
      </TargetLink>
      <div className="flex shrink-0 items-center gap-1">
        {panelHost !== null ? (
          <Button
            size="xs"
            variant="ghost-muted"
            onClick={() => {
              const title = item.identifier ? `${item.identifier} ${item.title}` : item.title;
              const ref = crmIssueRef(item.id, title, {
                snippet: detail ?? undefined,
              });
              const object = workObject({
                kind: "crm-issue",
                title,
                ref,
                body: attentionPrompt(item),
                details: {
                  source: "Attention",
                  link: source,
                },
              });
              panelHost.attachToThread({ objects: [object], links: presentRefs([ref]) });
            }}
          >
            <MessageSquarePlusIcon />
            Add to thread
          </Button>
        ) : (
          <Button
            size="xs"
            variant="ghost-muted"
            onClick={() => void navigate({ href: newThreadHref(attentionPrompt(item)) })}
          >
            <BotIcon />
            Hand to agent
          </Button>
        )}
        {source || issueId ? (
          <Menu>
            <MenuTrigger
              render={<Button size="icon-xs" variant="ghost-muted" aria-label="More actions" />}
            >
              <EllipsisIcon />
            </MenuTrigger>
            <MenuPopup align="end">
              {issueId ? (
                <MenuItem render={<PantherLink to="/crm/issues/$issueId" params={{ issueId }} />}>
                  <CircleDotIcon />
                  Open issue
                </MenuItem>
              ) : null}
              {source ? (
                <MenuItem render={<a href={source} target="_blank" rel="noreferrer" />}>
                  <ExternalLinkIcon />
                  Open in TitleCat
                </MenuItem>
              ) : null}
            </MenuPopup>
          </Menu>
        ) : null}
      </div>
      {chip ? (
        <Badge variant={chip.tone} className="shrink-0">
          {chip.label}
        </Badge>
      ) : null}
    </li>
  );
}
