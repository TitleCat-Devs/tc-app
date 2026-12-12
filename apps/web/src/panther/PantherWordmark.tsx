import { FORK_APP_NAME } from "@t3tools/shared/forkBrand";

import { cn } from "../lib/utils";
import pantherMark from "./panther-mark-64.png";

export function PantherWordmark({ onBackdrop }: { onBackdrop: boolean }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-2 text-base font-semibold tracking-tight">
      <img alt="" className="size-5 shrink-0 rounded-md" src={pantherMark} />
      <span className={cn("truncate", onBackdrop ? "text-white" : "text-foreground")}>
        {FORK_APP_NAME}
      </span>
    </span>
  );
}
