import type { SlackConversation, SlackUser } from "./slackApi";
import {
  compareTs,
  isSlackSystemUser,
  mpimHandles,
  tsToDate,
  type ComposerToken,
} from "./slackLogic";

// Slack's API doesn't expose the user's own sidebar sections, stars, notification settings, VIPs
// or drafts, so Panther keeps its own, synced through TitleCat. Ids only where possible, to stay
// small.

export type DefaultSectionId = "starred" | "channels" | "dms" | "groups" | "apps";
export type SectionSort = "alpha" | "recent" | "priority";
/** "active" means a message in the last 30 days; "mentions" means an unread mention of you. */
export type SectionFilter = "all" | "active" | "unreads" | "mentions";
/** Slack's "Notify you about…": every post, mentions only, or muted and hidden. */
export type NotifyLevel = "all" | "mentions" | "mute";

const DEFAULT_IDS: ReadonlyArray<DefaultSectionId> = [
  "starred",
  "channels",
  "dms",
  "groups",
  "apps",
];

const DEFAULT_SECTION_LABELS: Readonly<Record<DefaultSectionId, string>> = {
  starred: "Starred",
  channels: "Channels",
  dms: "Direct messages",
  groups: "Group messages",
  apps: "Apps",
};

const DEFAULT_SORT: Readonly<Record<DefaultSectionId, SectionSort>> = {
  starred: "alpha",
  channels: "alpha",
  dms: "recent",
  groups: "recent",
  apps: "alpha",
};

const SORTS = new Set<string>(["alpha", "recent", "priority"]);
const FILTERS = new Set<string>(["all", "active", "unreads", "mentions"]);
const ACTIVE_WINDOW_MS = 30 * 86_400_000;

export const isDefaultSection = (id: string): id is DefaultSectionId =>
  (DEFAULT_IDS as ReadonlyArray<string>).includes(id);

export interface SidebarSectionPref {
  readonly id: string;
  /** Empty for the default sections, which the app labels. */
  readonly name: string;
  /** Conversations filed here; only custom sections hold any. */
  readonly items: ReadonlyArray<string>;
}

/** Unsent composer text, keyed like the composer: a conversation ID, or `<conversation>/<thread ts>`. */
export interface SidebarDraft {
  readonly text: string;
  readonly tokens: ReadonlyArray<ComposerToken>;
  /** Epoch milliseconds of the last edit. */
  readonly updatedAt: number;
}

export interface SlackSidebarPrefs {
  readonly version: 2;
  /** Every section, default ones included, in display order. */
  readonly sections: ReadonlyArray<SidebarSectionPref>;
  readonly starred: ReadonlyArray<string>;
  readonly hidden: ReadonlyArray<string>;
  readonly muted: ReadonlyArray<string>;
  /** Conversations set to "Just mentions": unread only when you're mentioned. */
  readonly mentionsOnly: ReadonlyArray<string>;
  readonly collapsed: ReadonlyArray<string>;
  readonly sort: Readonly<Record<string, SectionSort>>;
  readonly filter: Readonly<Record<string, SectionFilter>>;
  /** User IDs. */
  readonly vip: ReadonlyArray<string>;
  readonly drafts: Readonly<Record<string, SidebarDraft>>;
}

export const DEFAULT_SIDEBAR_PREFS: SlackSidebarPrefs = {
  version: 2,
  sections: DEFAULT_IDS.map((id) => ({ id, name: "", items: [] })),
  starred: [],
  hidden: [],
  muted: [],
  mentionsOnly: [],
  collapsed: [],
  sort: {},
  filter: {},
  vip: [],
  drafts: {},
};

/** Stored values are capped by the server at 64 KB of JSON. */
export const MAX_PREFS_BYTES = 64 * 1024;
export const MAX_SECTION_NAME = 80;
const MAX_DRAFT_LENGTH = 4000;
export const MAX_DRAFTS = 40;

/**
 * Edits are absolute ("set muted", "move here") rather than toggles, so after a conflicting
 * save on another device they can be re-applied to the server's value and still mean the same.
 */
export type SidebarOp =
  | { readonly type: "createSection"; readonly id: string; readonly name: string }
  | { readonly type: "renameSection"; readonly id: string; readonly name: string }
  | { readonly type: "deleteSection"; readonly id: string }
  /** Places the section before `before`, or last when `before` is null. */
  | { readonly type: "moveSection"; readonly id: string; readonly before: string | null }
  | { readonly type: "setCollapsed"; readonly id: string; readonly collapsed: boolean }
  | { readonly type: "setSort"; readonly id: string; readonly sort: SectionSort }
  | { readonly type: "setFilter"; readonly id: string; readonly filter: SectionFilter }
  /** `section` "starred" stars it; a default section id files it back where its type belongs. */
  | { readonly type: "moveConversation"; readonly conversation: string; readonly section: string }
  | { readonly type: "setMuted"; readonly conversation: string; readonly muted: boolean }
  | { readonly type: "setHidden"; readonly conversation: string; readonly hidden: boolean }
  | { readonly type: "setNotify"; readonly conversation: string; readonly level: NotifyLevel }
  | { readonly type: "setVip"; readonly user: string; readonly vip: boolean }
  /** Empty text deletes the draft. */
  | {
      readonly type: "setDraft";
      readonly key: string;
      readonly text: string;
      readonly tokens: ReadonlyArray<ComposerToken>;
      readonly updatedAt: number;
    };

export const SIDEBAR_OP_TYPES: ReadonlySet<string> = new Set<SidebarOp["type"]>([
  "createSection",
  "renameSection",
  "deleteSection",
  "moveSection",
  "setCollapsed",
  "setSort",
  "setFilter",
  "moveConversation",
  "setMuted",
  "setHidden",
  "setNotify",
  "setVip",
  "setDraft",
]);

const withId = (list: ReadonlyArray<string>, id: string, on: boolean) =>
  on ? (list.includes(id) ? list : [...list, id]) : list.filter((item) => item !== id);

/** Keeps the newest `MAX_DRAFTS` drafts. */
function trimDrafts(drafts: Record<string, SidebarDraft>): Record<string, SidebarDraft> {
  const entries = Object.entries(drafts);
  if (entries.length <= MAX_DRAFTS) return drafts;
  return Object.fromEntries(
    entries.toSorted((a, b) => b[1].updatedAt - a[1].updatedAt).slice(0, MAX_DRAFTS),
  );
}

export function applySidebarOp(prefs: SlackSidebarPrefs, op: SidebarOp): SlackSidebarPrefs {
  const has = (id: string) => prefs.sections.some((section) => section.id === id);
  switch (op.type) {
    case "createSection": {
      const name = op.name.trim().slice(0, MAX_SECTION_NAME);
      if (has(op.id) || name === "") return prefs;
      // New sections go above Channels, where Slack puts them.
      const index = prefs.sections.findIndex((section) => section.id === "channels");
      const sections = [...prefs.sections];
      sections.splice(index < 0 ? sections.length : index, 0, { id: op.id, name, items: [] });
      return { ...prefs, sections };
    }
    case "renameSection": {
      const name = op.name.trim().slice(0, MAX_SECTION_NAME);
      if (isDefaultSection(op.id) || name === "") return prefs;
      return {
        ...prefs,
        sections: prefs.sections.map((section) =>
          section.id === op.id ? { ...section, name } : section,
        ),
      };
    }
    case "deleteSection": {
      if (isDefaultSection(op.id)) return prefs;
      const { [op.id]: _sort, ...sort } = prefs.sort;
      const { [op.id]: _filter, ...filter } = prefs.filter;
      return {
        ...prefs,
        sections: prefs.sections.filter((section) => section.id !== op.id),
        collapsed: withId(prefs.collapsed, op.id, false),
        sort,
        filter,
      };
    }
    case "moveSection": {
      const moving = prefs.sections.find((section) => section.id === op.id);
      if (moving === undefined || op.id === op.before) return prefs;
      const rest = prefs.sections.filter((section) => section.id !== op.id);
      const index = op.before === null ? -1 : rest.findIndex((section) => section.id === op.before);
      if (op.before !== null && index < 0) return prefs;
      rest.splice(index < 0 ? rest.length : index, 0, moving);
      return { ...prefs, sections: rest };
    }
    case "setCollapsed":
      return has(op.id)
        ? { ...prefs, collapsed: withId(prefs.collapsed, op.id, op.collapsed) }
        : prefs;
    case "setSort":
      return has(op.id) ? { ...prefs, sort: { ...prefs.sort, [op.id]: op.sort } } : prefs;
    case "setFilter":
      return has(op.id) ? { ...prefs, filter: { ...prefs.filter, [op.id]: op.filter } } : prefs;
    case "moveConversation": {
      if (!has(op.section)) return prefs;
      const custom = !isDefaultSection(op.section);
      return {
        ...prefs,
        starred: withId(prefs.starred, op.conversation, op.section === "starred"),
        sections: prefs.sections.map((section) => {
          const filed = section.id === op.section && custom;
          return filed === section.items.includes(op.conversation)
            ? section
            : { ...section, items: withId(section.items, op.conversation, filed) };
        }),
      };
    }
    case "setMuted":
      return { ...prefs, muted: withId(prefs.muted, op.conversation, op.muted) };
    case "setHidden":
      return { ...prefs, hidden: withId(prefs.hidden, op.conversation, op.hidden) };
    case "setNotify":
      return {
        ...prefs,
        muted: withId(prefs.muted, op.conversation, op.level === "mute"),
        hidden: withId(prefs.hidden, op.conversation, op.level === "mute"),
        mentionsOnly: withId(prefs.mentionsOnly, op.conversation, op.level === "mentions"),
      };
    case "setVip":
      return { ...prefs, vip: withId(prefs.vip, op.user, op.vip) };
    case "setDraft": {
      const text = op.text.slice(0, MAX_DRAFT_LENGTH);
      const { [op.key]: _previous, ...drafts } = prefs.drafts;
      if (text.trim() === "") return op.key in prefs.drafts ? { ...prefs, drafts } : prefs;
      const tokens = op.tokens.filter((token) => text.includes(token.label));
      return {
        ...prefs,
        drafts: trimDrafts({ ...drafts, [op.key]: { text, tokens, updatedAt: op.updatedAt } }),
      };
    }
  }
}

/** Re-applies edits not yet saved onto a newer value, as after a 409 from another device's save. */
export const rebaseSidebarOps = (base: SlackSidebarPrefs, pending: ReadonlyArray<SidebarOp>) =>
  pending.reduce(applySidebarOp, base);

/**
 * Adds an edit to the unsaved list. A newer draft for the same composer replaces the older one,
 * so typing doesn't pile up an edit per pause.
 */
export function queueSidebarOp(pending: ReadonlyArray<SidebarOp>, op: SidebarOp): SidebarOp[] {
  if (op.type !== "setDraft") return [...pending, op];
  return [...pending.filter((item) => item.type !== "setDraft" || item.key !== op.key), op];
}

const stringList = (value: unknown): string[] =>
  Array.isArray(value)
    ? [...new Set(value.filter((item): item is string => typeof item === "string"))]
    : [];

function parseDrafts(value: unknown): Record<string, SidebarDraft> {
  if (typeof value !== "object" || value === null) return {};
  const drafts: Record<string, SidebarDraft> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== "object" || entry === null) continue;
    const { text, tokens, updatedAt } = entry as Record<string, unknown>;
    if (typeof text !== "string" || text.trim() === "" || typeof updatedAt !== "number") continue;
    drafts[key] = {
      text: text.slice(0, MAX_DRAFT_LENGTH),
      tokens: Array.isArray(tokens)
        ? tokens.filter(
            (token): token is ComposerToken =>
              typeof token === "object" &&
              token !== null &&
              typeof (token as ComposerToken).label === "string" &&
              typeof (token as ComposerToken).token === "string",
          )
        : [],
      updatedAt,
    };
  }
  return trimDrafts(drafts);
}

function parseChoices<A extends string>(
  value: unknown,
  ids: ReadonlySet<string>,
  allowed: ReadonlySet<string>,
): Record<string, A> {
  const choices: Record<string, A> = {};
  if (typeof value !== "object" || value === null) return choices;
  for (const [id, choice] of Object.entries(value)) {
    if (ids.has(id) && typeof choice === "string" && allowed.has(choice)) choices[id] = choice as A;
  }
  return choices;
}

/**
 * Reads a stored value, dropping anything malformed: unknown versions start fresh, the default
 * sections always exist, and a conversation is filed in one section at most (a star wins).
 * Version 1 values gain the Apps section and empty notification, VIP and draft settings; Group
 * messages and Apps, when missing, go after Direct messages.
 */
export function parseSidebarPrefs(raw: unknown): SlackSidebarPrefs {
  const version =
    typeof raw === "object" && raw !== null ? (raw as { version?: unknown }).version : 0;
  if (version !== 1 && version !== 2) return DEFAULT_SIDEBAR_PREFS;
  const value = raw as Record<string, unknown>;
  const starred = stringList(value.starred);
  const filed = new Set(starred);
  const sections: SidebarSectionPref[] = [];
  for (const entry of Array.isArray(value.sections) ? value.sections : []) {
    if (typeof entry !== "object" || entry === null) continue;
    const { id, name, items } = entry as Record<string, unknown>;
    if (typeof id !== "string" || id === "" || sections.some((section) => section.id === id)) {
      continue;
    }
    if (isDefaultSection(id)) {
      sections.push({ id, name: "", items: [] });
      continue;
    }
    const label = typeof name === "string" ? name.trim().slice(0, MAX_SECTION_NAME) : "";
    if (label === "") continue;
    const own = stringList(items).filter((item) => !filed.has(item));
    for (const item of own) filed.add(item);
    sections.push({ id, name: label, items: own });
  }
  for (const id of DEFAULT_IDS) {
    if (sections.some((section) => section.id === id)) continue;
    const section = { id, name: "", items: [] };
    const after = id === "groups" ? ["dms"] : id === "apps" ? ["groups", "dms"] : [];
    const anchor = after
      .map((other) => sections.findIndex((item) => item.id === other))
      .find((index) => index >= 0);
    if (id === "starred") sections.unshift(section);
    else if (anchor !== undefined) sections.splice(anchor + 1, 0, section);
    else sections.push(section);
  }
  const ids = new Set(sections.map((section) => section.id));
  return {
    version: 2,
    sections,
    starred,
    hidden: stringList(value.hidden),
    muted: stringList(value.muted),
    mentionsOnly: stringList(value.mentionsOnly),
    collapsed: stringList(value.collapsed).filter((id) => ids.has(id)),
    sort: parseChoices<SectionSort>(value.sort, ids, SORTS),
    filter: parseChoices<SectionFilter>(value.filter, ids, FILTERS),
    vip: stringList(value.vip),
    drafts: parseDrafts(value.drafts),
  };
}

export const prefsBytes = (prefs: SlackSidebarPrefs) =>
  new TextEncoder().encode(JSON.stringify(prefs)).length;

const sectionSort = (prefs: SlackSidebarPrefs, id: string): SectionSort =>
  prefs.sort[id] ?? (isDefaultSection(id) ? DEFAULT_SORT[id] : "alpha");

export const sectionLabel = (prefs: SlackSidebarPrefs, id: string) =>
  isDefaultSection(id)
    ? DEFAULT_SECTION_LABELS[id]
    : (prefs.sections.find((section) => section.id === id)?.name ?? "");

/** Bots, apps and Slackbot, which Slack lists under Apps instead of Direct messages. */
const isAppUser = (id: string | undefined, users: ReadonlyMap<string, SlackUser>) => {
  if (id === undefined) return false;
  if (isSlackSystemUser(id)) return true;
  const user = users.get(id);
  return user?.is_bot === true || user?.is_app_user === true;
};

/** The IDs of direct messages with apps, for the Apps section. */
export const appConversationIds = (
  conversations: ReadonlyArray<SlackConversation>,
  users: ReadonlyMap<string, SlackUser>,
): ReadonlySet<string> =>
  new Set(
    conversations
      .filter((conversation) => conversation.is_im === true && isAppUser(conversation.user, users))
      .map((conversation) => conversation.id),
  );

/** The default section a conversation belongs to when it isn't starred or filed elsewhere. */
export const homeSection = (
  conversation: SlackConversation,
  apps: ReadonlySet<string>,
): DefaultSectionId =>
  apps.has(conversation.id)
    ? "apps"
    : conversation.is_mpim === true
      ? "groups"
      : conversation.is_im === true
        ? "dms"
        : "channels";

/** Sections listing direct messages, where Slack sorts by activity and shows the recent ones. */
const DM_SECTIONS: ReadonlySet<string> = new Set<DefaultSectionId>(["dms", "groups", "apps"]);
const LIMITED_SECTIONS: ReadonlySet<string> = new Set<DefaultSectionId>(["dms", "groups"]);

/** Which section shows `conversation`: starred, a custom section, or its default. */
export function sectionOf(
  prefs: SlackSidebarPrefs,
  conversation: SlackConversation,
  apps: ReadonlySet<string>,
): string {
  if (prefs.starred.includes(conversation.id)) return "starred";
  const custom = prefs.sections.find((section) => section.items.includes(conversation.id));
  return custom?.id ?? homeSection(conversation, apps);
}

/** A default section takes only its own kind: Channels never holds a DM, and the reverse. */
export const canFile = (
  conversation: SlackConversation,
  section: string,
  apps: ReadonlySet<string>,
) =>
  section === "starred" ||
  !isDefaultSection(section) ||
  section === homeSection(conversation, apps);

/** The radio value for "Notify you about…"; muted without hiding matches none of the three. */
export function notifyLevel(prefs: SlackSidebarPrefs, id: string): NotifyLevel | null {
  if (prefs.muted.includes(id)) return prefs.hidden.includes(id) ? "mute" : null;
  return prefs.mentionsOnly.includes(id) ? "mentions" : "all";
}

/** How many people besides you are in a group DM, from the handles in its name. */
export function groupDmSize(conversation: SlackConversation, myHandle: string | undefined) {
  const handles = mpimHandles(conversation).filter(
    (handle) => handle !== "" && handle !== myHandle,
  );
  return Math.max(1, handles.length);
}

/** A custom status still in effect: Slack keeps expired ones on the profile until it's edited. */
export function activeStatus(
  user: SlackUser | undefined,
  nowMs: number,
): { readonly emoji: string; readonly text: string; readonly expiration: number } | null {
  const profile = user?.profile;
  const emoji = profile?.status_emoji?.replace(/^:|:$/g, "") ?? "";
  const text = profile?.status_text ?? "";
  const expiration = profile?.status_expiration ?? 0;
  if (emoji === "" && text === "") return null;
  if (expiration > 0 && expiration * 1000 <= nowMs) return null;
  return { emoji, text, expiration };
}

/** "Until 5:00 PM" today, otherwise "Until Tue, December 8, 11:00 AM", as Slack's status card. */
export function statusUntilLabel(expiration: number, now: Date): string | null {
  if (expiration <= 0) return null;
  const date = new Date(expiration * 1000);
  const time = date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  if (date.toDateString() === now.toDateString()) return `Until ${time}`;
  const day = date.toLocaleDateString(undefined, {
    weekday: "short",
    month: "long",
    day: "numeric",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
  return `Until ${day}, ${time}`;
}

export interface SidebarSectionView {
  readonly id: string;
  readonly custom: boolean;
  readonly label: string;
  readonly sort: SectionSort;
  readonly filter: SectionFilter;
  readonly collapsed: boolean;
  readonly rows: ReadonlyArray<SlackConversation>;
  /** Every visible conversation filed here, sorted, before collapsing, filtering or the DM limit. */
  readonly all: ReadonlyArray<SlackConversation>;
  readonly total: number;
  /** Rows held back by the recent-DM limit (not by collapsing), offered as "Show all". */
  readonly overflow: number;
  /** Whether the recent-DM limit applies, so the section offers "Show all" / "Show fewer". */
  readonly limitable: boolean;
}

export interface BuildSidebarInput {
  readonly conversations: ReadonlyArray<SlackConversation>;
  readonly prefs: SlackSidebarPrefs;
  readonly name: (conversation: SlackConversation) => string;
  readonly latest: ReadonlyMap<string, string>;
  /** Conversations whose history was checked and held no messages. */
  readonly empty: ReadonlySet<string>;
  /** Unread conversations, already excluding muted and hidden ones. */
  readonly unread: ReadonlySet<string>;
  /** Conversations with an unread mention of you. */
  readonly mentioned: ReadonlySet<string>;
  /** Direct messages with apps, which go to the Apps section. */
  readonly apps: ReadonlySet<string>;
  readonly currentId: string | null;
  readonly unreadsOnly: boolean;
  /** Sections whose recent-DM limit is lifted with "Show all". */
  readonly showAll: ReadonlySet<string>;
  readonly dmLimit: number;
  /** Epoch milliseconds, for the "Active only" filter. */
  readonly now: number;
}

/**
 * The sidebar's sections in order. Hidden conversations drop out unless open, and so do direct
 * messages in their default section that were checked and hold no messages, unless open or
 * unread. A section's filter, collapsing and "Unreads only" keep the open row; Direct messages
 * and Group messages sorted by activity show the most recent `dmLimit` until "Show all".
 */
export function buildSidebarSections(input: BuildSidebarInput): SidebarSectionView[] {
  const { prefs } = input;
  const isOpen = (conversation: SlackConversation) => conversation.id === input.currentId;
  const keep = (conversation: SlackConversation) =>
    isOpen(conversation) || input.unread.has(conversation.id);
  const hidden = new Set(prefs.hidden);
  const vip = new Set(prefs.vip);
  const bySection = new Map<string, SlackConversation[]>();
  for (const conversation of input.conversations) {
    if (hidden.has(conversation.id) && !isOpen(conversation)) continue;
    const id = sectionOf(prefs, conversation, input.apps);
    const neverMessaged = input.empty.has(conversation.id) && !input.latest.has(conversation.id);
    if (DM_SECTIONS.has(id) && neverMessaged && !keep(conversation)) continue;
    const list = bySection.get(id);
    if (list === undefined) bySection.set(id, [conversation]);
    else list.push(conversation);
  }
  const activeSince = input.now - ACTIVE_WINDOW_MS;
  const passes = (filter: SectionFilter, conversation: SlackConversation) => {
    if (filter === "all" || isOpen(conversation)) return true;
    if (filter === "unreads") return input.unread.has(conversation.id);
    if (filter === "mentions") return input.mentioned.has(conversation.id);
    const latest = input.latest.get(conversation.id);
    return latest !== undefined && tsToDate(latest).getTime() >= activeSince;
  };
  const byName = (a: SlackConversation, b: SlackConversation) =>
    input.name(a).localeCompare(input.name(b));
  const byRecent = (a: SlackConversation, b: SlackConversation) => {
    const aTs = input.latest.get(a.id);
    const bTs = input.latest.get(b.id);
    if (aTs !== undefined && bTs !== undefined && aTs !== bTs) return compareTs(bTs, aTs);
    if (aTs !== bTs) return aTs === undefined ? 1 : -1;
    return byName(a, b);
  };
  const priority = (conversation: SlackConversation) =>
    (conversation.is_im === true && vip.has(conversation.user ?? "") ? 2 : 0) +
    (input.mentioned.has(conversation.id) ? 1 : 0);
  const byPriority = (a: SlackConversation, b: SlackConversation) =>
    priority(b) - priority(a) || byRecent(a, b);
  const comparators = { alpha: byName, recent: byRecent, priority: byPriority } as const;
  return prefs.sections.map((section) => {
    const sort = sectionSort(prefs, section.id);
    const filter = prefs.filter[section.id] ?? "all";
    const all = (bySection.get(section.id) ?? []).toSorted(comparators[sort]);
    const filtered = all.filter((conversation) => passes(filter, conversation));
    const collapsed = prefs.collapsed.includes(section.id);
    const limitable =
      LIMITED_SECTIONS.has(section.id) && sort !== "alpha" && all.length > input.dmLimit;
    const limited =
      limitable &&
      filter === "all" &&
      !collapsed &&
      !input.unreadsOnly &&
      !input.showAll.has(section.id);
    const rows =
      collapsed || input.unreadsOnly
        ? filtered.filter(keep)
        : limited
          ? filtered.filter((conversation, index) => index < input.dmLimit || keep(conversation))
          : filtered;
    return {
      id: section.id,
      custom: !isDefaultSection(section.id),
      label: isDefaultSection(section.id) ? DEFAULT_SECTION_LABELS[section.id] : section.name,
      sort,
      filter,
      collapsed,
      rows,
      all,
      total: all.length,
      overflow: limited ? filtered.length - rows.length : 0,
      limitable,
    };
  });
}

/** Saved drafts, newest first, for the Drafts tab. */
export const draftList = (prefs: SlackSidebarPrefs) =>
  Object.entries(prefs.drafts)
    .map(([key, draft]) => ({ key, ...draft }))
    .toSorted((a, b) => b.updatedAt - a.updatedAt);

/** Splits a composer key into its conversation and, for a thread reply, the parent message. */
export function draftTarget(key: string): {
  readonly channel: string;
  readonly threadTs: string | null;
} {
  const slash = key.indexOf("/");
  return slash < 0
    ? { channel: key, threadTs: null }
    : { channel: key.slice(0, slash), threadTs: key.slice(slash + 1) };
}

export const MAX_CHANNEL_NAME = 80;

/** Slack's channel-name rules: lowercase letters, numbers, hyphens and underscores, as typed. */
export const channelNameFrom = (text: string) =>
  text
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9_-]/g, "")
    .slice(0, MAX_CHANNEL_NAME);
