import type { ReactNode } from "react";

import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";

interface SelectOption<V extends string> {
  readonly value: V;
  readonly label: ReactNode;
}

/** A small Select over string values, for the calendar form's many short choices. */
export function CalendarSelect<V extends string>({
  value,
  options,
  onChange,
  label,
  className,
}: {
  readonly value: V;
  readonly options: readonly SelectOption<V>[];
  readonly onChange: (value: V) => void;
  readonly label: string;
  readonly className?: string;
}) {
  return (
    <Select
      modal={false}
      value={value}
      items={options}
      onValueChange={(next) => {
        if (next !== null) onChange(next as V);
      }}
    >
      <SelectTrigger size="sm" className={className} aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectPopup align="start" alignItemWithTrigger={false}>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}
