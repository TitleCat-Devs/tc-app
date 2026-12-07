import { createContext, type ReactNode } from "react";

/** The search terms to mark in rendered message text, set around search results. */
export const SearchHighlightContext = createContext<RegExp | null>(null);

export function highlightText(text: string, pattern: RegExp | null): ReactNode {
  if (pattern === null) return text;
  const parts = text.split(pattern);
  if (parts.length === 1) return text;
  // split() puts the captured matches at odd indexes.
  return parts.map((part, index) =>
    index % 2 === 1 ? (
      // oxlint-disable-next-line react/no-array-index-key -- split parts never reorder
      <mark key={index} className="rounded-xs bg-warning/30 text-inherit">
        {part}
      </mark>
    ) : (
      part
    ),
  );
}
