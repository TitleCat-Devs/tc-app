import type { GranolaNoteRow } from "@t3tools/contracts";

import { meetingTime, utcTime } from "./granola";

export function SearchMatch({ text, term }: { readonly text: string; readonly term: string }) {
  const index = term ? text.toLowerCase().indexOf(term.toLowerCase()) : -1;
  if (index === -1) return text;
  return (
    <>
      {text.slice(0, index)}
      <mark className="rounded-xs bg-primary/15 text-foreground">
        {text.slice(index, index + term.length)}
      </mark>
      {text.slice(index + term.length)}
    </>
  );
}

export function PassageMatches({
  passages,
  term,
  jump,
}: {
  readonly passages: GranolaNoteRow["passages"];
  readonly term: string;
  readonly jump: (at: string | undefined) => void;
}) {
  return (
    <div className="flex flex-col border-s-2 border-primary/30 ps-1">
      {passages.map((passage) => (
        <button
          type="button"
          className="min-h-11 cursor-pointer rounded-md px-2 py-1.5 text-start wrap-anywhere text-muted-foreground text-sm leading-5 hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          key={`${passage.start}:${passage.text}`}
          onClick={() => jump(utcTime(passage.start))}
        >
          <span className="me-2 font-medium text-info-foreground text-xs tabular-nums">
            {passage.start ? meetingTime(passage.start) : "From start"}
          </span>
          <SearchMatch text={passage.text} term={term} />
        </button>
      ))}
    </div>
  );
}
