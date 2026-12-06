import { Link, useNavigate } from "@tanstack/react-router";
import {
  BotIcon,
  Building2Icon,
  CircleDotIcon,
  ExternalLinkIcon,
  HourglassIcon,
  MailIcon,
} from "lucide-react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import type { AttentionItem } from "../titlecat/workspaceApi";
import {
  attentionChip,
  attentionPrompt,
  attentionSource,
  newThreadHref,
  type AttentionGroup,
  type AttentionSource,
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
            <Link
              to="/home"
              search={{ view: group.id }}
              className="rounded-sm font-medium text-foreground outline-ring hover:underline"
            >
              {group.title}
            </Link>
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
          <Link
            to="/home"
            search={{ view: group.id }}
            className="flex px-4 py-2 text-muted-foreground text-xs outline-ring hover:bg-accent/40 hover:text-foreground"
          >
            Show {group.items.length - shown.length} more
          </Link>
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

function attentionDetail(item: AttentionItem) {
  const companies = item.companies?.map((company) => company.name).join(", ");
  const detail = item.waiting
    ? item.waiting_for
    : item.input_question || item.next_action || item.why_you;
  return [companies, detail].filter(Boolean).join(" · ");
}

function AttentionRow({ item, now }: { readonly item: AttentionItem; readonly now: Date }) {
  const navigate = useNavigate();
  const Icon = SOURCE_ICONS[attentionSource(item)];
  const chip = attentionChip(item, now);
  const source = item.sources?.[0]?.url;
  const detail = attentionDetail(item);
  return (
    <li className="group flex items-center gap-3 px-4 py-2.5 hover:bg-accent/40">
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
      <div className="flex shrink-0 items-center gap-1 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100">
        <Button
          size="xs"
          variant="ghost-muted"
          onClick={() => void navigate({ href: newThreadHref(attentionPrompt(item)) })}
        >
          <BotIcon />
          Ask agent
        </Button>
        {source ? (
          <Button
            size="xs"
            variant="outline"
            render={<a href={source} target="_blank" rel="noreferrer" />}
          >
            Open
            <ExternalLinkIcon />
          </Button>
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
