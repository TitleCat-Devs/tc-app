import { type CivilDate, dayOfWeek, formatDay, parseCivilDate } from "./calendarTime";

const WEEKDAY_CODES = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"] as const;
const WEEKDAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;
const ORDINALS = ["first", "second", "third", "fourth", "last"] as const;
const FREQUENCIES = [
  ["DAILY", "day", "Daily"],
  ["WEEKLY", "week", "Weekly"],
  ["MONTHLY", "month", "Monthly"],
  ["YEARLY", "year", "Annually"],
] as const;

export type RepeatKind =
  | "none"
  | "daily"
  | "weekly"
  | "weekdays"
  | "monthly-weekday"
  | "monthly-day"
  | "yearly"
  | "custom";

export type RepeatEnd =
  | { readonly kind: "never" }
  | { readonly kind: "until"; readonly date: CivilDate }
  | { readonly kind: "count"; readonly count: number };

export interface Repeat {
  readonly kind: RepeatKind;
  readonly end: RepeatEnd;
  /** The original rule, kept for rules the presets cannot express. */
  readonly rule: string | null;
}

export const NO_REPEAT: Repeat = { kind: "none", end: { kind: "never" }, rule: null };

/** Which occurrence of its weekday `day` is in its month: 1–4, or -1 for the last. */
function weekdayOrdinal(day: CivilDate) {
  const { day: date, month, year } = parseCivilDate(day);
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (date + 7 > daysInMonth) return -1;
  return Math.ceil(date / 7);
}

function ordinalName(ordinal: number) {
  return ordinal === -1 ? "last" : (ORDINALS[ordinal - 1] ?? `${ordinal}th`);
}

export function repeatLabel(kind: RepeatKind, start: CivilDate) {
  const weekday = WEEKDAY_NAMES[dayOfWeek(start)];
  switch (kind) {
    case "none":
      return "Does not repeat";
    case "daily":
      return "Daily";
    case "weekly":
      return `Weekly on ${weekday}`;
    case "weekdays":
      return "Every weekday (Monday to Friday)";
    case "monthly-weekday":
      return `Monthly on the ${ordinalName(weekdayOrdinal(start))} ${weekday}`;
    case "monthly-day":
      return `Monthly on day ${parseCivilDate(start).day}`;
    case "yearly":
      return `Annually on ${formatDay(start, { month: "long", day: "numeric" })}`;
    case "custom":
      return "Custom";
  }
}

function untilValue(date: CivilDate, allDay: boolean) {
  const compact = date.replaceAll("-", "");
  // Timed events need a UTC instant; the end of that day covers every occurrence on it.
  return allDay ? compact : `${compact}T235959Z`;
}

/**
 * The RRULE line for `repeat` starting on `start`, or null for one-off events. A custom rule
 * comes back unchanged so editing an event never rewrites a rule the form cannot show.
 */
export function buildRule(repeat: Repeat, start: CivilDate, allDay: boolean): string | null {
  const weekday = WEEKDAY_CODES[dayOfWeek(start)];
  let parts: string[];
  switch (repeat.kind) {
    case "none":
      return null;
    case "custom":
      return repeat.rule;
    case "daily":
      parts = ["FREQ=DAILY"];
      break;
    case "weekly":
      parts = ["FREQ=WEEKLY", `BYDAY=${weekday}`];
      break;
    case "weekdays":
      parts = ["FREQ=WEEKLY", "BYDAY=MO,TU,WE,TH,FR"];
      break;
    case "monthly-weekday":
      parts = ["FREQ=MONTHLY", `BYDAY=${weekdayOrdinal(start)}${weekday}`];
      break;
    case "monthly-day":
      parts = ["FREQ=MONTHLY", `BYMONTHDAY=${parseCivilDate(start).day}`];
      break;
    case "yearly":
      parts = ["FREQ=YEARLY"];
      break;
  }
  if (repeat.end.kind === "until") parts.push(`UNTIL=${untilValue(repeat.end.date, allDay)}`);
  if (repeat.end.kind === "count") parts.push(`COUNT=${Math.max(1, repeat.end.count)}`);
  return `RRULE:${parts.join(";")}`;
}

function ruleFields(rule: string) {
  const fields = new Map<string, string>();
  for (const part of rule.replace(/^RRULE:/i, "").split(";")) {
    const [key, value] = part.split("=");
    if (key && value !== undefined) fields.set(key.toUpperCase(), value.toUpperCase());
  }
  return fields;
}

function untilDate(value: string): CivilDate {
  return `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`;
}

/** Reads an event's recurrence into the form's presets, or "custom" when none fits. */
export function parseRepeat(recurrence: readonly string[] | undefined, start: CivilDate): Repeat {
  const lines = recurrence ?? [];
  const rule = lines.find((line) => line.toUpperCase().startsWith("RRULE:"));
  if (rule === undefined) return NO_REPEAT;
  const custom: Repeat = { kind: "custom", end: { kind: "never" }, rule };
  if (lines.length > 1) return custom;

  const fields = ruleFields(rule);
  const until = fields.get("UNTIL");
  const count = fields.get("COUNT");
  const end: RepeatEnd =
    until !== undefined
      ? { kind: "until", date: untilDate(until) }
      : count !== undefined
        ? { kind: "count", count: Number(count) }
        : { kind: "never" };
  const known = new Set(["FREQ", "INTERVAL", "BYDAY", "BYMONTHDAY", "UNTIL", "COUNT", "WKST"]);
  if ([...fields.keys()].some((key) => !known.has(key))) return { ...custom, end };
  if ((fields.get("INTERVAL") ?? "1") !== "1") return { ...custom, end };

  const candidates: RepeatKind[] = [
    "daily",
    "weekly",
    "weekdays",
    "monthly-weekday",
    "monthly-day",
    "yearly",
  ];
  const withoutEnd = (line: string | null) =>
    line === null
      ? ""
      : [...ruleFields(line)]
          .filter(([key]) => !["UNTIL", "COUNT", "WKST", "INTERVAL"].includes(key))
          .map(([key, value]) => `${key}=${value}`)
          .toSorted()
          .join(";");
  const target = withoutEnd(rule);
  const kind = candidates.find(
    (candidate) =>
      withoutEnd(
        buildRule({ kind: candidate, end: { kind: "never" }, rule: null }, start, false),
      ) === target,
  );
  return kind === undefined ? { ...custom, end } : { kind, end, rule: null };
}

/** Plain-English summary of an RRULE line for the event details. */
export function describeRule(recurrence: readonly string[] | undefined): string | null {
  const rule = recurrence?.find((line) => line.toUpperCase().startsWith("RRULE:"));
  if (rule === undefined) return null;
  const fields = ruleFields(rule);
  const interval = Number(fields.get("INTERVAL") ?? "1");
  const frequency = FREQUENCIES.find(([code]) => code === fields.get("FREQ"));
  if (frequency === undefined) return "Repeats";
  const [, unit, single] = frequency;
  let text = interval === 1 ? single : `Every ${interval} ${unit}s`;

  const byDay = fields.get("BYDAY");
  if (byDay !== undefined) {
    const days = byDay.split(",").map((code) => {
      const match = /^(-?\d+)?([A-Z]{2})$/.exec(code);
      const name = WEEKDAY_NAMES[WEEKDAY_CODES.indexOf((match?.[2] ?? "") as "SU")] ?? code;
      return match?.[1] ? `the ${ordinalName(Number(match[1]))} ${name}` : name;
    });
    text +=
      byDay === "MO,TU,WE,TH,FR"
        ? " on weekdays"
        : ` on ${days.length > 1 ? `${days.slice(0, -1).join(", ")} and ${days.at(-1)}` : days[0]}`;
  }
  const byMonthDay = fields.get("BYMONTHDAY");
  if (byMonthDay !== undefined) text += ` on day ${byMonthDay}`;

  const count = fields.get("COUNT");
  const until = fields.get("UNTIL");
  if (count !== undefined) text += `, ${count} times`;
  if (until !== undefined) {
    text += `, until ${formatDay(untilDate(until), { month: "short", day: "numeric", year: "numeric" })}`;
  }
  return text;
}

/**
 * Ends a series before the occurrence that starts at `occurrenceStart` (an all-day date or an
 * ISO instant), so "this and following" edits and deletes can split it there.
 */
export function endSeriesBefore(
  recurrence: readonly string[],
  occurrenceStart: { readonly date?: string; readonly dateTime?: string },
): string[] {
  let until: string;
  if (occurrenceStart.date !== undefined) {
    const { year, month, day } = parseCivilDate(occurrenceStart.date);
    const previous = new Date(Date.UTC(year, month - 1, day - 1));
    until = previous.toISOString().slice(0, 10).replaceAll("-", "");
  } else {
    const instant = new Date(Date.parse(occurrenceStart.dateTime ?? "") - 1000);
    until = `${instant.toISOString().slice(0, 19).replaceAll(/[-:]/g, "")}Z`;
  }
  return recurrence.map((line) => {
    if (!line.toUpperCase().startsWith("RRULE:")) return line;
    const parts = line
      .slice("RRULE:".length)
      .split(";")
      .filter((part) => !/^(UNTIL|COUNT)=/i.test(part));
    return `RRULE:${[...parts, `UNTIL=${until}`].join(";")}`;
  });
}
