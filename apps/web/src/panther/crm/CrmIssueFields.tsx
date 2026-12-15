import { ToolbarButton } from "@ui-sdk/react/toolbar";
import { CalendarIcon, ChevronDownIcon, HourglassIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import {
  Menu,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuTrigger,
} from "../../components/ui/menu";
import { Popover, PopoverPopup, PopoverTrigger } from "../../components/ui/popover";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { useNowMinute } from "../../hooks/useNowMinute";
import { weekStartsOn } from "../../timestampFormat";
import { CompactCalendar } from "../CompactCalendar";
import type { CrmIssue } from "./crmApi";
import { localDate } from "./crmModel";
import { formatDay } from "./CrmParts";

export function PropertyMenu({
  label,
  value,
  trigger,
  options,
  disabled,
  active = false,
  toolbar = false,
  onSelect,
}: {
  readonly label: string;
  readonly value: string;
  readonly trigger: ReactNode;
  readonly options: ReadonlyArray<{ readonly value: string; readonly label: string }>;
  readonly disabled: boolean;
  readonly active?: boolean;
  readonly toolbar?: boolean;
  readonly onSelect: (value: string) => void;
}) {
  const button = (
    <Button
      size="sm"
      variant={active ? "secondary" : toolbar ? "ghost-muted" : "ghost"}
      aria-label={label}
    />
  );
  return (
    <Menu>
      <SharedTooltipTrigger
        label={label}
        disabled={disabled}
        render={
          <MenuTrigger
            disabled={disabled}
            render={toolbar ? <ToolbarButton render={button} /> : button}
          >
            {trigger}
            <ChevronDownIcon aria-hidden />
          </MenuTrigger>
        }
      />
      <MenuPopup align="start">
        <MenuRadioGroup
          value={value}
          onValueChange={(next: string) => {
            if (next !== value) onSelect(next);
          }}
        >
          {options.map((option) => (
            <MenuRadioItem key={option.value} value={option.value} closeOnClick>
              <span className="flex items-center justify-between gap-3 wrap-anywhere">
                {option.label}
                <MenuRadioItemIndicator />
              </span>
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}

function parseDay(value: string) {
  return new Date(`${value}T00:00`);
}

function useToday() {
  const nowMinute = useNowMinute();
  return localDate(0, new Date(`${nowMinute}Z`));
}

export function DueDateButton({
  dueDate,
  closed,
  disabled,
  onChange,
}: {
  readonly dueDate: string | null;
  readonly closed: boolean;
  readonly disabled: boolean;
  readonly onChange: (dueOn: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const today = useToday();
  const overdue = dueDate !== null && !closed && dueDate < today;
  const label = dueDate ? `${overdue ? "Overdue" : "Due"} ${formatDay(dueDate)}` : "Set due date";
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        disabled={disabled}
        render={<Button size="sm" variant="ghost" aria-label={dueDate ? label : undefined} />}
      >
        <CalendarIcon aria-hidden className="@max-sm/crm:hidden" />
        {overdue ? <span className="text-warning-foreground">{label}</span> : label}
      </PopoverTrigger>
      <PopoverPopup align="start" padding="compact" aria-label="Choose a due date">
        <div className="flex w-64 flex-col gap-2">
          <CompactCalendar
            mode="single"
            {...(dueDate ? { selected: parseDay(dueDate), defaultMonth: parseDay(dueDate) } : {})}
            {...(weekStartsOn === undefined ? {} : { weekStartsOn })}
            onSelect={(selected: Date | undefined) => {
              setOpen(false);
              const next = selected ? localDate(0, selected) : null;
              if (next !== dueDate) onChange(next);
            }}
          />
          {dueDate ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setOpen(false);
                onChange(null);
              }}
            >
              Clear due date
            </Button>
          ) : null}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

const DEFAULT_WAIT_DAYS = 3;
// The CRM wants a future time; a check-back day means the start of that working day.
const CHECK_BACK_HOUR = 9;

/** "Waiting on…": a reason and a check-back day; the issue leaves the queue until then. */
export function WaitingButton({
  issue,
  disabled,
  onSave,
}: {
  readonly issue: CrmIssue;
  readonly disabled: boolean;
  readonly onSave: (checkpointAt: string | null, waitingFor: string | null) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const today = useToday();
  const waiting = issue.checkpointAt ? formatDay(issue.checkpointAt) : null;
  const savedDay = () =>
    issue.checkpointAt
      ? localDate(0, new Date(issue.checkpointAt))
      : localDate(DEFAULT_WAIT_DAYS, parseDay(today));
  const [reason, setReason] = useState("");
  const [day, setDay] = useState(savedDay);

  const openWith = (next: boolean) => {
    if (next) {
      setReason(issue.waitingFor ?? "");
      setDay(savedDay());
    }
    setOpen(next);
  };

  const submit = async () => {
    if (reason.trim().length === 0) return;
    const at = parseDay(day);
    at.setHours(CHECK_BACK_HOUR);
    setOpen(false);
    await onSave(at.toISOString(), reason.trim());
  };

  return (
    <Popover open={open} onOpenChange={openWith}>
      <PopoverTrigger disabled={disabled} render={<Button size="sm" variant="outline" />}>
        <HourglassIcon />
        {waiting ? `Waiting · ${waiting}` : "Waiting on…"}
      </PopoverTrigger>
      <PopoverPopup align="end" aria-label="Wait on someone">
        <form
          className="flex w-64 flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <Label className="flex flex-col items-stretch">
            Waiting on
            <Input
              size="sm"
              autoFocus
              placeholder="A reply from the customer…"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          </Label>
          <div className="flex flex-col gap-1.5">
            <span className="font-medium text-sm">Check back</span>
            <CompactCalendar
              mode="single"
              required
              selected={parseDay(day)}
              defaultMonth={parseDay(day)}
              {...(weekStartsOn === undefined ? {} : { weekStartsOn })}
              disabled={{ before: parseDay(localDate(1, parseDay(today))) }}
              onSelect={(selected: Date) => setDay(localDate(0, selected))}
            />
          </div>
          <div className="flex items-center justify-end gap-1.5">
            {issue.checkpointAt ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setOpen(false);
                  void onSave(null, null);
                }}
              >
                Stop waiting
              </Button>
            ) : null}
            <Button type="submit" size="sm" disabled={reason.trim().length === 0}>
              {issue.checkpointAt ? "Update" : "Wait"}
            </Button>
          </div>
        </form>
      </PopoverPopup>
    </Popover>
  );
}
