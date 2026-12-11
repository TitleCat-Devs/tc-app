import { useState } from "react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { toastManager } from "../../components/ui/toast";
import { HomeSection } from "../home/HomeSection";
import { PantherLink } from "../panel/pantherRouter";
import { decideKitProposal, type CrmKitProposal } from "./crmApi";

import { CrmList } from "./CrmParts";
import { errorMessage } from "../errorMessage";

/**
 * Work Kit proposed, waiting for someone to accept or dismiss it. A decided proposal leaves the
 * list at once and comes back if saving fails. `companyNames` labels each row with its company,
 * for lists that span companies. Renders nothing when no proposals are left.
 */
export function KitProposalList({
  proposals,
  companyNames,
  onDecided,
}: {
  readonly proposals: ReadonlyArray<CrmKitProposal>;
  readonly companyNames?: ReadonlyMap<string, string>;
  readonly onDecided: () => void;
}) {
  const [decided, setDecided] = useState<ReadonlySet<string>>(new Set());
  const shown = proposals.filter((proposal) => !decided.has(proposal.id));
  if (shown.length === 0) return null;

  const decide = async (proposal: CrmKitProposal, decision: "accepted" | "dismissed") => {
    setDecided((current) => new Set(current).add(proposal.id));
    const error = await decideKitProposal(proposal.id, decision).then(
      () => null,
      (failure: unknown) => failure,
    );
    if (error !== null) {
      setDecided((current) => {
        const next = new Set(current);
        next.delete(proposal.id);
        return next;
      });
      toastManager.add({
        type: "error",
        title: "Couldn’t save your decision",
        description: errorMessage(error),
      });
    }
    onDecided();
  };

  return (
    <HomeSection title="Kit suggests">
      <CrmList>
        {shown.map((proposal) => {
          const company = companyNames?.get(proposal.companyId);
          return (
            <li key={proposal.id} className="flex items-start gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="flex items-center gap-1.5 text-sm">
                  <Badge variant={proposal.kind === "draft" ? "info" : "secondary"}>
                    {proposal.kind === "draft" ? "Email" : "Task"}
                  </Badge>
                  <span className="truncate font-medium">{proposal.title}</span>
                </p>
                {company ? (
                  <PantherLink
                    to="/crm/companies/$companyId"
                    params={{ companyId: proposal.companyId }}
                    className="mt-1 inline-block rounded-sm text-muted-foreground text-xs outline-ring hover:text-foreground hover:underline"
                  >
                    {company}
                  </PantherLink>
                ) : null}
                <p className="mt-1 line-clamp-3 text-muted-foreground text-xs">{proposal.body}</p>
              </div>
              <div className="flex shrink-0 gap-1">
                <Button
                  size="xs"
                  variant="ghost-muted"
                  onClick={() => void decide(proposal, "dismissed")}
                >
                  Dismiss
                </Button>
                <Button size="xs" onClick={() => void decide(proposal, "accepted")}>
                  Accept
                </Button>
              </div>
            </li>
          );
        })}
      </CrmList>
    </HomeSection>
  );
}
