import type { SearchMatch } from "./slackApi";
import { messageBodies } from "./slackLogic";

// Slack search modifiers (`from:@ana`, `in:#dev`, `has:link`, `is:thread`, `after:2026-01-31`)
// live in the query text itself, so the filter controls edit that text and links keep them.

export interface SearchModifier {
  readonly token: string;
  readonly key: string;
  readonly value: string;
}

const TOKENS = /"[^"]*"?|\S+/g;
const MODIFIER = /^(-?(?:from|in|to|has|is|during|on|before|after|with)):(\S+)$/i;

export const DATE_KEYS: ReadonlyArray<string> = ["during", "on", "before", "after"];

const tokensOf = (query: string): string[] => query.match(TOKENS) ?? [];

function modifierOf(token: string): SearchModifier | null {
  const match = MODIFIER.exec(token);
  return match ? { token, key: match[1]!.toLowerCase(), value: match[2]! } : null;
}

export function searchModifiers(query: string): SearchModifier[] {
  return tokensOf(query).flatMap((token) => modifierOf(token) ?? []);
}

/** The free-text words and phrases of a query, which results highlight. */
export function searchTerms(query: string): string[] {
  return tokensOf(query).flatMap((token) => {
    if (modifierOf(token) !== null || token.startsWith("-")) return [];
    const term = token.replace(/^"|"$/g, "").replace(/\*$/, "").trim();
    return term.length > 0 ? [term] : [];
  });
}

/** Replaces every modifier under `keys` with `token`, or just removes them when it's null. */
export function withModifier(
  query: string,
  keys: ReadonlyArray<string>,
  token: string | null,
): string {
  const kept = tokensOf(query).filter((part) => {
    const modifier = modifierOf(part);
    return modifier === null || !keys.includes(modifier.key);
  });
  return [...kept, ...(token === null ? [] : [token])].join(" ");
}

export function withoutToken(query: string, token: string): string {
  return tokensOf(query)
    .filter((part) => part !== token)
    .join(" ");
}

export function toggleToken(query: string, token: string): string {
  return tokensOf(query).includes(token) ? withoutToken(query, token) : `${query} ${token}`.trim();
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Matches any search term, case-insensitively, or null when there's nothing to highlight. */
export function highlightPattern(terms: ReadonlyArray<string>): RegExp | null {
  const parts = terms
    .filter((term) => term.length > 1)
    .toSorted((a, b) => b.length - a.length)
    .map(escapeRegExp);
  return parts.length === 0 ? null : new RegExp(`(${parts.join("|")})`, "gi");
}

const SNIPPET_LINES = 3;

/**
 * A result's text as mrkdwn: its blocks and attachments when an app put the content there, and
 * file names. A long message starts at the first line that matches, so the match is visible.
 */
export function searchSnippet(match: SearchMatch, pattern: RegExp | null): string {
  const files = (match.files ?? []).flatMap((file) => {
    const name = file.title ?? file.name;
    return name ? [`:paperclip: ${name}`] : [];
  });
  const lines = [...messageBodies(match), ...files].join("\n").split("\n");
  if (pattern === null || lines.length <= SNIPPET_LINES) return lines.join("\n");
  const matcher = new RegExp(pattern.source, "i");
  const first = lines.findIndex((line) => matcher.test(line));
  // Starting inside a code block would turn its closing fence into an opening one.
  const fences = lines.slice(0, first).filter((line) => line.includes("```")).length;
  if (first < SNIPPET_LINES || fences % 2 === 1) return lines.join("\n");
  return `…\n${lines.slice(first).join("\n")}`;
}

const pad = (value: number) => String(value).padStart(2, "0");

/** A local calendar date in Slack's modifier format, `2026-01-31`. */
const searchDate = (date: Date) =>
  `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

/** Slack's date filter choices; `after:` excludes its own day. */
export function datePresets(now: Date): ReadonlyArray<{ label: string; token: string }> {
  const daysAgo = (days: number) =>
    searchDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - days));
  const monthsAgo = (months: number) =>
    searchDate(new Date(now.getFullYear(), now.getMonth() - months, now.getDate() - 1));
  return [
    { label: "Today", token: "during:today" },
    { label: "Yesterday", token: "during:yesterday" },
    { label: "Last 7 days", token: `after:${daysAgo(7)}` },
    { label: "Last 30 days", token: `after:${daysAgo(30)}` },
    { label: "Last 3 months", token: `after:${monthsAgo(3)}` },
    { label: "Last 12 months", token: `after:${monthsAgo(12)}` },
  ];
}
