import type { GranolaNoteRow } from "@t3tools/contracts";
import { SearchIcon, XIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "../../components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../../components/ui/input-group";
import { meetingTime, utcTime } from "./granola";

export function GranolaSearch({
  value,
  onChange,
  transcripts,
  children,
}: {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly transcripts: boolean;
  readonly children?: ReactNode;
}) {
  return (
    <InputGroup>
      <InputGroupAddon>
        <SearchIcon />
      </InputGroupAddon>
      <InputGroupInput
        type="search"
        aria-label={children ? "Search Granola" : "Search this transcript"}
        placeholder={
          children ? (transcripts ? "Spoken words" : "Search meetings") : "Find in transcript"
        }
        value={value}
        maxLength={transcripts ? 100 : 200}
        autoComplete="off"
        onChange={(event) => onChange(event.target.value)}
      />
      {(value || children) && (
        <InputGroupAddon align="inline-end">
          {value && (
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={children ? "Clear search text" : "Clear transcript search"}
              onClick={() => onChange("")}
            >
              <XIcon />
            </Button>
          )}
          {children}
        </InputGroupAddon>
      )}
    </InputGroup>
  );
}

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
    <div className="flex flex-col border-l-2 border-primary/30 pl-1">
      {passages.map((passage) => (
        <button
          type="button"
          className="min-h-11 cursor-pointer rounded-md px-2 py-1.5 text-left wrap-anywhere text-muted-foreground text-sm leading-5 hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          key={`${passage.start}:${passage.text}`}
          onClick={() => jump(utcTime(passage.start))}
        >
          <span className="mr-2 font-medium text-info-foreground text-xs tabular-nums">
            {passage.start ? meetingTime(passage.start) : "From start"}
          </span>
          <SearchMatch text={passage.text} term={term} />
        </button>
      ))}
    </div>
  );
}
