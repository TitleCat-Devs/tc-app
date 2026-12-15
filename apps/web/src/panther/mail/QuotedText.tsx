import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/react/collapsible";
import { EllipsisIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "../../components/ui/button";

export function QuotedText({ children }: { readonly children: () => ReactNode }) {
  return (
    <Collapsible>
      <CollapsibleTrigger render={<Button size="compact" variant="ghost-muted" />}>
        {({ open }) => (
          <>
            <EllipsisIcon aria-hidden />
            {open ? "Hide quoted text" : "Show quoted text"}
          </>
        )}
      </CollapsibleTrigger>
      <CollapsiblePanel className="mt-1 border-s-2 ps-3 text-muted-foreground">
        {children}
      </CollapsiblePanel>
    </Collapsible>
  );
}
