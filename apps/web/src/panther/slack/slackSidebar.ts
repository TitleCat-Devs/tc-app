import type { SlackConversation } from "./slackApi";
import { compareTs } from "./slackLogic";

// Slack's API doesn't expose the user's own sidebar sections, stars, mutes or hidden
// conversations, so Panther keeps its own, synced through TitleCat. Ids only, to stay small.

export type DefaultSectionId = "starred" | "channels" | "dms";
export type SectionSort = "alpha" | "recent";

const DEFAULT_IDS: ReadonlyArray<DefaultSectionId> = ["starred", "channels", "dms"];

const DEFAULT_SECTION_LABELS: Readonly<Record<DefaultSectionId, string>> = {
  starred: "Starred",
  channels: "Channels",
  dms: "Direct messages",
};

const DEFAULT_SORT: Readonly<Record<DefaultSectionId, SectionSort>> = {
  starred: "alpha",
  channels: "alpha",
  dms: "recent",
};

const isDefaultSection = (id: string): id is DefaultSectionId =>
  (DEFAULT_IDS as ReadonlyArray<string>).includes(id);

export interface SidebarSectionPref {
  readonly id: string;
  /** Empty for the default sections, which the app labels. */
  readonly name: string;
  /** Conversations filed here; only custom sections hold any. */
  readonly items: ReadonlyArray<string>;
}

export interface SlackSidebarPrefs {
  readonly version: 1;
  /** Every section, default ones included, in display order. */
  readonly sections: ReadonlyArray<SidebarSectionPref>;
  readonly starred: ReadonlyArray<string>;
  readonly hidden: ReadonlyArray<string>;
  readonly muted: ReadonlyArray<string>;
  readonly collapsed: ReadonlyArray<string>;
  readonly sort: Readonly<Record<string, SectionSort>>;
}

export const DEFAULT_SIDEBAR_PREFS: SlackSidebarPrefs = {
  version: 1,
  sections: DEFAULT_IDS.map((id) => ({ id, name: "", items: [] })),
  starred: [],
  hidden: [],
  muted: [],
  collapsed: [],
  sort: {},
};

/** Stored values are capped by the server at 64 KB of JSON. */
export const MAX_PREFS_BYTES = 64 * 1024;
export const MAX_SECTION_NAME = 80;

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
  /** `section` "starred" stars it; a default section id files it back where its type belongs. */
  | { readonly type: "moveConversation"; readonly conversation: string; readonly section: string }
  | { readonly type: "setMuted"; readonly conversation: string; readonly muted: boolean }
  | { readonly type: "setHidden"; readonly conversation: string; readonly hidden: boolean };

const withId = (list: ReadonlyArray<string>, id: string, on: boolean) =>
  on ? (list.includes(id) ? list : [...list, id]) : list.filter((item) => item !== id);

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
      return {
        ...prefs,
        sections: prefs.sections.filter((section) => section.id !== op.id),
        collapsed: withId(prefs.collapsed, op.id, false),
        sort,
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
  }
}

/** Re-applies edits not yet saved onto a newer value, as after a 409 from another device's save. */
export const rebaseSidebarOps = (base: SlackSidebarPrefs, pending: ReadonlyArray<SidebarOp>) =>
  pending.reduce(applySidebarOp, base);

const stringList = (value: unknown): string[] =>
  Array.isArray(value)
    ? [...new Set(value.filter((item): item is string => typeof item === "string"))]
    : [];

/**
 * Reads a stored value, dropping anything malformed: unknown versions start fresh, the default
 * sections always exist, and a conversation is filed in one section at most (a star wins).
 */
export function parseSidebarPrefs(raw: unknown): SlackSidebarPrefs {
  if (typeof raw !== "object" || raw === null || (raw as { version?: unknown }).version !== 1) {
    return DEFAULT_SIDEBAR_PREFS;
  }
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
    if (id === "starred") sections.unshift(section);
    else sections.push(section);
  }
  const ids = new Set(sections.map((section) => section.id));
  const sort: Record<string, SectionSort> = {};
  if (typeof value.sort === "object" && value.sort !== null) {
    for (const [id, order] of Object.entries(value.sort)) {
      if (ids.has(id) && (order === "alpha" || order === "recent")) sort[id] = order;
    }
  }
  return {
    version: 1,
    sections,
    starred,
    hidden: stringList(value.hidden),
    muted: stringList(value.muted),
    collapsed: stringList(value.collapsed).filter((id) => ids.has(id)),
    sort,
  };
}

export const prefsBytes = (prefs: SlackSidebarPrefs) =>
  new TextEncoder().encode(JSON.stringify(prefs)).length;

const sectionSort = (prefs: SlackSidebarPrefs, id: string): SectionSort =>
  prefs.sort[id] ?? (isDefaultSection(id) ? DEFAULT_SORT[id] : "alpha");

export const isDm = (conversation: SlackConversation) =>
  conversation.is_im === true || conversation.is_mpim === true;

/** The default section a conversation belongs to when it isn't starred or filed elsewhere. */
export const homeSection = (conversation: SlackConversation): DefaultSectionId =>
  isDm(conversation) ? "dms" : "channels";

/** Which section shows `conversation`: starred, a custom section, or its default. */
export function sectionOf(prefs: SlackSidebarPrefs, conversation: SlackConversation): string {
  if (prefs.starred.includes(conversation.id)) return "starred";
  const custom = prefs.sections.find((section) => section.items.includes(conversation.id));
  return custom?.id ?? homeSection(conversation);
}

/** A default section takes only its own kind: Channels never holds a DM, and the reverse. */
export const canFile = (conversation: SlackConversation, section: string) =>
  section === "starred" || !isDefaultSection(section) || section === homeSection(conversation);

export interface SidebarSectionView {
  readonly id: string;
  readonly custom: boolean;
  readonly label: string;
  readonly sort: SectionSort;
  readonly collapsed: boolean;
  readonly rows: ReadonlyArray<SlackConversation>;
  /** Visible conversations filed here, before collapsing, filtering or the DM limit. */
  readonly total: number;
  /** Rows held back by the recent-DM limit (not by collapsing), offered as "Show all". */
  readonly overflow: number;
}

export interface BuildSidebarInput {
  readonly conversations: ReadonlyArray<SlackConversation>;
  readonly prefs: SlackSidebarPrefs;
  readonly name: (conversation: SlackConversation) => string;
  readonly latest: ReadonlyMap<string, string>;
  /** Unread conversations, already excluding muted and hidden ones. */
  readonly unread: ReadonlySet<string>;
  readonly currentId: string | null;
  readonly unreadsOnly: boolean;
  readonly showAllDms: boolean;
  readonly dmLimit: number;
}

/**
 * The sidebar's sections in order. Hidden conversations drop out unless open. Collapsed sections
 * and "Unreads only" keep just unread and open rows; Direct messages sorted by activity shows
 * the most recent `dmLimit` until "Show all".
 */
export function buildSidebarSections(input: BuildSidebarInput): SidebarSectionView[] {
  const { prefs } = input;
  const keep = (conversation: SlackConversation) =>
    conversation.id === input.currentId || input.unread.has(conversation.id);
  const hidden = new Set(prefs.hidden);
  const bySection = new Map<string, SlackConversation[]>();
  for (const conversation of input.conversations) {
    if (hidden.has(conversation.id) && conversation.id !== input.currentId) continue;
    const id = sectionOf(prefs, conversation);
    const list = bySection.get(id);
    if (list === undefined) bySection.set(id, [conversation]);
    else list.push(conversation);
  }
  const byName = (a: SlackConversation, b: SlackConversation) =>
    input.name(a).localeCompare(input.name(b));
  const byRecent = (a: SlackConversation, b: SlackConversation) => {
    const aTs = input.latest.get(a.id);
    const bTs = input.latest.get(b.id);
    if (aTs !== undefined && bTs !== undefined && aTs !== bTs) return compareTs(bTs, aTs);
    if (aTs !== bTs) return aTs === undefined ? 1 : -1;
    return byName(a, b);
  };
  return prefs.sections.map((section) => {
    const sort = sectionSort(prefs, section.id);
    const all = (bySection.get(section.id) ?? []).toSorted(sort === "alpha" ? byName : byRecent);
    const collapsed = prefs.collapsed.includes(section.id);
    const limited =
      section.id === "dms" &&
      sort === "recent" &&
      !collapsed &&
      !input.unreadsOnly &&
      !input.showAllDms;
    const rows =
      collapsed || input.unreadsOnly
        ? all.filter(keep)
        : limited
          ? all.filter((conversation, index) => index < input.dmLimit || keep(conversation))
          : all;
    return {
      id: section.id,
      custom: !isDefaultSection(section.id),
      label: isDefaultSection(section.id) ? DEFAULT_SECTION_LABELS[section.id] : section.name,
      sort,
      collapsed,
      rows,
      total: all.length,
      overflow: limited ? all.length - rows.length : 0,
    };
  });
}
