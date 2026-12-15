import { createInputController, Input, InputClear, InputGroup } from "@ui-sdk/react/input";
import { SearchIcon, XIcon } from "lucide-react";
import { useState, type ComponentProps, type ReactNode } from "react";

import { Button } from "../../components/ui/button";
import {
  InputGroup as Field,
  InputGroupAddon,
  InputGroupInput,
} from "../../components/ui/input-group";

type SearchFieldProps = Pick<
  ComponentProps<"input">,
  | "aria-describedby"
  | "aria-invalid"
  | "autoFocus"
  | "maxLength"
  | "name"
  | "onKeyDown"
  | "placeholder"
  | "ref"
> & {
  readonly label: string;
  readonly value: string;
  readonly onValueChange: (value: string) => void;
  readonly onClear?: () => void;
  readonly clearLabel?: string;
  readonly hasQuery?: boolean;
  readonly submitLabel?: string;
  readonly shortcut?: ReactNode;
};

export function SearchField({
  label,
  placeholder = label,
  value,
  onValueChange,
  onClear,
  clearLabel = "Clear search",
  hasQuery,
  submitLabel,
  shortcut,
  ...props
}: SearchFieldProps) {
  const [controller] = useState(createInputController);
  return (
    <InputGroup render={<Field />}>
      <InputGroupAddon>
        {submitLabel ? (
          <Button type="submit" variant="ghost-muted" size="icon-sm" aria-label={submitLabel}>
            <SearchIcon aria-hidden />
          </Button>
        ) : (
          <SearchIcon aria-hidden />
        )}
      </InputGroupAddon>
      <Input
        {...props}
        controller={controller}
        render={<InputGroupInput nativeInput />}
        type="search"
        autoComplete="off"
        spellCheck={false}
        aria-label={label}
        placeholder={placeholder}
        value={value}
        onValueChange={(next, details) => {
          onValueChange(next);
          if (details.reason === "clear-press") onClear?.();
        }}
      />
      {value || hasQuery ? (
        <InputGroupAddon align="inline-end">
          {value ? (
            <InputClear
              aria-label={clearLabel}
              render={<Button type="button" size="icon-sm" variant="ghost-muted" />}
            >
              <XIcon aria-hidden />
            </InputClear>
          ) : (
            // A submitted query can still be active after the draft was erased.
            <Button
              type="button"
              size="icon-sm"
              variant="ghost-muted"
              aria-label={clearLabel}
              onClick={() => {
                onClear?.();
                controller.focus();
              }}
            >
              <XIcon aria-hidden />
            </Button>
          )}
        </InputGroupAddon>
      ) : shortcut ? (
        <InputGroupAddon align="inline-end">{shortcut}</InputGroupAddon>
      ) : null}
    </InputGroup>
  );
}
