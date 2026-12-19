import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { ArrowUpRightIcon, ChevronDownIcon } from "lucide-react";

import { resolveExternalWebLinkHref } from "../../components/chat/externalLinkContextMenu";
import { crmDraftRef } from "../links/itemRef";
import { workObject } from "../objects/workObject";
import { PantherLink } from "../panel/pantherRouter";
import type { getDraft } from "./crmApi";
import { CRM_LINK_CLASS, formatDay } from "./CrmParts";

const Source = Schema.Struct({ label: Schema.String, url: Schema.String });
const readSource = Schema.decodeUnknownOption(Source);
const readEvent = Schema.decodeUnknownOption(
  Schema.Struct({
    date: Schema.String,
    title: Schema.String,
    detail: Schema.optionalKey(Schema.String),
    sources: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  }),
);
const readAssessment = Schema.decodeUnknownOption(
  Schema.Struct({
    contextSummary: Schema.optionalKey(Schema.NullOr(Schema.String)),
    contextTimeline: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.Unknown))),
  }),
);

type DraftDetail = Awaited<ReturnType<typeof getDraft>>;

export function draftReviewContext({ issue, workItem }: DraftDetail) {
  const assessment = Option.getOrUndefined(readAssessment(issue?.assessmentContext));
  const workAssessment = Option.getOrUndefined(readAssessment(workItem?.assessmentContext));
  const events = (
    assessment?.contextTimeline?.length
      ? assessment.contextTimeline
      : (workAssessment?.contextTimeline ?? [])
  ).flatMap((value) => {
    const event = Option.getOrUndefined(readEvent(value));
    if (!event?.title.trim() || !formatDay(event.date)) return [];
    const sources = (event.sources ?? []).flatMap((entry) => {
      const source = Option.getOrUndefined(readSource(entry));
      const href = resolveExternalWebLinkHref(source?.url);
      return source?.label.trim() && href ? [{ label: source.label, href }] : [];
    });
    return [{ ...event, sources }];
  });
  return {
    summary:
      assessment?.contextSummary?.trim() ||
      workAssessment?.contextSummary?.trim() ||
      workItem?.reason?.trim() ||
      "",
    events: events.toSorted((a, b) => b.date.localeCompare(a.date)),
    source: resolveExternalWebLinkHref(issue?.sourceUrl),
  };
}

type ReviewContext = ReturnType<typeof draftReviewContext>;

export function crmDraftWorkObject(detail: DraftDetail, context: ReviewContext) {
  const { draft, issue, company } = detail;
  const title = draft.subject?.trim() || "Email draft";
  const ref = crmDraftRef(draft.id, title);
  return workObject({
    kind: "crm-draft",
    ref,
    title,
    body: context.summary,
    details: {
      source: "CRM draft",
      link: context.source ?? undefined,
      fields: [
        { label: "CRM draft ID", value: draft.id },
        { label: "Drafted for", value: draft.sender.email },
        ...(draft.companyId ? [{ label: "CRM company ID", value: draft.companyId }] : []),
        ...(company ? [{ label: "Company", value: company.name }] : []),
        ...(issue ? [{ label: "CRM issue", value: `${issue.identifier} (${issue.id})` }] : []),
      ],
      thread: context.events.toReversed().map((event) => ({
        author: "Timeline",
        at: event.date,
        body: [
          event.title,
          event.detail,
          ...event.sources.map(({ label, href }) => `${label}: ${href}`),
        ]
          .filter(Boolean)
          .join("\n"),
      })),
    },
  });
}

export function CrmDraftContext({
  context,
  threadId,
}: {
  readonly context: ReviewContext;
  readonly threadId: string | null | undefined;
}) {
  const { summary, events, source } = context;
  return (
    <aside className="flex min-w-0 flex-col gap-3" aria-label="Draft context">
      {summary ? (
        <section className="rounded-lg bg-muted/50 p-4">
          <h2 className="mb-2 font-semibold text-sm">Summary</h2>
          <p className="whitespace-pre-wrap wrap-anywhere text-sm">{summary}</p>
        </section>
      ) : null}
      {threadId || source ? (
        <div className="flex flex-wrap gap-x-4">
          {threadId ? (
            <PantherLink
              to="/crm/threads/$threadId"
              params={{ threadId }}
              className={CRM_LINK_CLASS}
            >
              Open email conversation
            </PantherLink>
          ) : null}
          {source ? (
            <a href={source} target="_blank" rel="noreferrer" className={CRM_LINK_CLASS}>
              Open source <ArrowUpRightIcon aria-hidden className="size-3 shrink-0" />
            </a>
          ) : null}
        </div>
      ) : null}
      {events.length ? (
        <details className="group/timeline" open>
          <summary className="mb-2 flex w-fit cursor-pointer list-none items-center gap-1.5 rounded-sm font-semibold text-sm outline-ring focus-visible:outline-2 [&::-webkit-details-marker]:hidden">
            Timeline
            <ChevronDownIcon
              aria-hidden
              className="size-4 -rotate-90 text-muted-foreground group-open/timeline:rotate-0"
            />
          </summary>
          <ol className="ms-1 border-s">
            {events.map((event) => (
              <li
                key={`${event.date}:${event.title}:${event.detail ?? ""}`}
                className="relative space-y-0.5 pb-3 ps-4 last:pb-0"
              >
                <span
                  aria-hidden
                  className="absolute start-0 top-1.5 size-1.5 -translate-x-1/2 rounded-full bg-muted-foreground"
                />
                <time dateTime={event.date} className="block text-muted-foreground text-xs">
                  {formatDay(event.date)}
                </time>
                <h3 className="wrap-anywhere font-medium text-sm">{event.title}</h3>
                {event.detail ? (
                  <p className="whitespace-pre-wrap wrap-anywhere text-muted-foreground text-sm">
                    {event.detail}
                  </p>
                ) : null}
                {event.sources.length ? (
                  <div className="flex flex-wrap gap-x-3">
                    {event.sources.map(({ label, href }) => (
                      <a
                        key={href}
                        href={href}
                        target="_blank"
                        rel="noreferrer"
                        className={CRM_LINK_CLASS}
                      >
                        {label}
                      </a>
                    ))}
                  </div>
                ) : null}
              </li>
            ))}
          </ol>
        </details>
      ) : null}
    </aside>
  );
}
