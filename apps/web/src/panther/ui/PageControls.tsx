import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";

export function useCursorPage(scope = "") {
  const [history, setHistory] = useState([0]);
  const [previousScope, setPreviousScope] = useState(scope);
  if (previousScope !== scope) {
    setPreviousScope(scope);
    setHistory([0]);
  }
  const page = history.length;
  return {
    page,
    cursor: history[page - 1]!,
    controls(label: string, next: number | null | undefined) {
      const hasMore = next != null && !history.includes(next);
      const onPage = (target: number) => {
        if (target === page - 1 && page > 1) setHistory(history.slice(0, -1));
        if (target === page + 1 && hasMore) setHistory([...history, next]);
      };
      return { label, page, hasMore, onPage };
    },
  };
}

export function PageControls({
  label = "Pages",
  page,
  hasMore,
  onPage,
  showLabel,
}: {
  readonly label?: string;
  readonly page: number;
  readonly hasMore: boolean;
  readonly onPage: (page: number) => void;
  readonly showLabel?: boolean;
}) {
  if (!hasMore && page === 1) return null;
  return (
    <nav
      aria-label={label}
      className="@container/pages flex min-w-0 items-center justify-center gap-2 text-muted-foreground text-xs"
    >
      <Button
        size="sm-touch"
        variant="ghost"
        disabled={page === 1}
        onClick={() => onPage(page - 1)}
        aria-label="Previous"
      >
        <ChevronLeftIcon aria-hidden />
        <span className="@max-xs/pages:hidden">Previous</span>
      </Button>
      <span
        className="min-w-0 text-center tabular-nums text-balance wrap-anywhere"
        aria-live="polite"
      >
        {showLabel ? `${label} · ` : null}Page {page}
      </span>
      <Button
        size="sm-touch"
        variant="ghost"
        disabled={!hasMore}
        onClick={() => onPage(page + 1)}
        aria-label="Next"
      >
        <span className="@max-xs/pages:hidden">Next</span>
        <ChevronRightIcon aria-hidden />
      </Button>
    </nav>
  );
}
