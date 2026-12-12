import { ChevronDownIcon } from "lucide-react";
import { useState } from "react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { toastManager } from "../../components/ui/toast";
import { errorMessage } from "../errorMessage";
import { HomeSection } from "../home/HomeSection";
import { PantherLink, usePantherNavigate } from "../panel/pantherRouter";
import { titlecatSessionEpoch } from "../titlecat/titlecatSession";
import { decideKitProposal, type CrmKitProposal } from "./crmApi";
import { ActivityDisclosure } from "./CrmHistory";
import { CrmList, formatDay } from "./CrmParts";

export function KitProposalList({
  proposals,
  showCompany,
  onDecided,
}: {
  readonly proposals: ReadonlyArray<CrmKitProposal>;
  readonly showCompany?: boolean;
  readonly onDecided: () => void;
}) {
  const [decided, setDecided] = useState<ReadonlySet<string>>(new Set());
  const shown = proposals.filter((proposal) => !decided.has(proposal.id));
  if (shown.length === 0) return null;
  return (
    <HomeSection title="Kit suggests">
      <CrmList>
        {shown.map((proposal) => (
          <Suggestion
            key={proposal.id}
            proposal={proposal}
            showCompany={!!showCompany}
            onDecided={() => {
              setDecided((current) => new Set(current).add(proposal.id));
              onDecided();
            }}
          />
        ))}
      </CrmList>
    </HomeSection>
  );
}

function Suggestion({
  proposal,
  showCompany,
  onDecided,
}: {
  readonly proposal: CrmKitProposal;
  readonly showCompany: boolean;
  readonly onDecided: () => void;
}) {
  const navigate = usePantherNavigate();
  const [pending, setPending] = useState(false);
  const draft = proposal.kind === "draft";
  const company = showCompany && proposal.companyName;
  const due = formatDay(proposal.dueOn);
  const decide = async (decision: "accepted" | "dismissed") => {
    if (pending) return;
    const epoch = titlecatSessionEpoch();
    setPending(true);
    const result = await decideKitProposal(proposal.id, decision).then(
      (response) => response,
      (error: unknown) => ({ error }),
    );
    if (epoch !== titlecatSessionEpoch()) return;
    setPending(false);
    if ("error" in result) {
      toastManager.add({
        type: "error",
        title: "Couldn’t save your decision",
        description: errorMessage(result.error),
      });
      return;
    }
    const { issueId, draftId } = result.proposal;
    if (draftId || issueId) {
      const toastId = toastManager.add({
        type: "success",
        title: draftId ? "Issue and unsent draft created" : "Issue created",
        actionProps: {
          children: draftId ? "Review draft" : "Open issue",
          onClick: () => {
            toastManager.close(toastId);
            if (epoch !== titlecatSessionEpoch()) return;
            if (draftId) void navigate({ to: "/crm/drafts/$draftId", params: { draftId } });
            else if (issueId) void navigate({ to: "/crm/issues/$issueId", params: { issueId } });
          },
        },
      });
    }
    onDecided();
  };
  return (
    <li className="min-w-0">
      <details className="group/proposal">
        <summary
          data-home-row={showCompany ? "" : undefined}
          className="flex cursor-pointer list-none items-center gap-2 px-3 py-3 outline-ring hover:bg-accent/40 focus-visible:-outline-offset-2 focus-visible:outline-2 @lg/list:px-4 [&::-webkit-details-marker]:hidden"
        >
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-baseline gap-1.5">
              <Badge variant={draft ? "info" : "secondary"}>{draft ? "Draft" : "Issue"}</Badge>
              {company ? (
                <span className="truncate text-muted-foreground text-xs">{company}</span>
              ) : null}
              {due ? <span className="text-muted-foreground text-xs">Due {due}</span> : null}
            </span>
            <span className="mt-1 block wrap-anywhere font-medium text-sm">{proposal.title}</span>
            <span className="mt-0.5 line-clamp-2 wrap-anywhere text-muted-foreground text-xs group-open/proposal:hidden">
              {proposal.body}
            </span>
          </span>
          <ChevronDownIcon
            aria-hidden
            className="size-4 shrink-0 text-muted-foreground group-open/proposal:rotate-180"
          />
        </summary>
        <div className="flex flex-col gap-3 px-3 pt-1 pb-3 @lg/list:px-4">
          <div className="flex flex-col gap-1 wrap-anywhere text-muted-foreground text-xs">
            {company ? (
              <PantherLink
                to="/crm/companies/$companyId"
                params={{ companyId: proposal.companyId }}
                className="self-start hover:text-foreground hover:underline"
              >
                Open {company}
              </PantherLink>
            ) : null}
            <p>Assigned to {proposal.assigneeEmail || "you"}</p>
            {proposal.draft ? (
              <>
                <p>To {proposal.draft.to.join(", ")}</p>
                {proposal.draft.cc.length ? <p>Cc {proposal.draft.cc.join(", ")}</p> : null}
                <p className="font-medium text-foreground">{proposal.draft.subject}</p>
              </>
            ) : null}
          </div>
          <p className="whitespace-pre-wrap wrap-anywhere text-sm leading-relaxed">
            {proposal.body}
          </p>
          {proposal.evidence?.length ? (
            <CrmList>
              {proposal.evidence.map((activityId, i) => (
                <li key={activityId}>
                  <ActivityDisclosure activityId={activityId} allowIssue={false}>
                    <span className="flex-1 text-sm">Source {i + 1}</span>
                  </ActivityDisclosure>
                </li>
              ))}
            </CrmList>
          ) : null}
          {draft ? (
            <p className="text-muted-foreground text-xs">
              This creates an issue and a draft for review. Nothing is sent.
            </p>
          ) : null}
          <div className="flex flex-wrap justify-end gap-1">
            <Button
              size="xs"
              variant="ghost-muted"
              disabled={pending}
              onClick={() => void decide("dismissed")}
            >
              Dismiss
            </Button>
            <Button size="xs" disabled={pending} onClick={() => void decide("accepted")}>
              {draft ? "Create draft" : "Create issue"}
            </Button>
          </div>
        </div>
      </details>
    </li>
  );
}
