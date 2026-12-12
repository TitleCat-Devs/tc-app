import { SearchIcon, XIcon } from "lucide-react";
import type { Ref } from "react";

import { Button } from "../../components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../../components/ui/input-group";

export function MailSearch({
  query,
  label,
  inputRef,
  maxLength,
  onSearch,
}: {
  readonly query: string;
  readonly label: string;
  readonly inputRef: Ref<HTMLInputElement>;
  readonly maxLength?: number;
  readonly onSearch: (q: string) => void;
}) {
  return (
    <form
      role="search"
      className="min-w-0 flex-1 max-w-xl"
      onSubmit={(event) => {
        event.preventDefault();
        onSearch(new FormData(event.currentTarget).get("q")?.toString().trim() ?? "");
      }}
    >
      <InputGroup>
        <InputGroupAddon>
          <SearchIcon />
        </InputGroupAddon>
        <InputGroupInput
          key={query}
          ref={inputRef}
          name="q"
          type="search"
          defaultValue={query}
          placeholder={label}
          aria-label={label}
          maxLength={maxLength}
          onKeyDown={(event) => {
            if (event.key === "Escape") event.currentTarget.blur();
          }}
        />
        {query ? (
          <InputGroupAddon align="inline-end">
            <Button
              size="icon-xs"
              type="button"
              variant="ghost"
              aria-label="Clear search"
              onClick={() => onSearch("")}
            >
              <XIcon />
            </Button>
          </InputGroupAddon>
        ) : null}
      </InputGroup>
    </form>
  );
}
