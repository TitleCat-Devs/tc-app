import { describe, expect, it } from "vite-plus/test";

import type { SlackConversation } from "./slackApi";
import {
  DEFAULT_SIDEBAR_PREFS,
  applySidebarOp,
  buildSidebarSections,
  parseSidebarPrefs,
  rebaseSidebarOps,
  type BuildSidebarInput,
  type SidebarOp,
  type SlackSidebarPrefs,
} from "./slackSidebar";

const channel = (id: string, name: string): SlackConversation => ({ id, name, is_channel: true });
const dm = (id: string): SlackConversation => ({ id, is_im: true, user: `U${id}` });
const apply = (ops: ReadonlyArray<SidebarOp>, prefs: SlackSidebarPrefs = DEFAULT_SIDEBAR_PREFS) =>
  rebaseSidebarOps(prefs, ops);
const sectionIds = (prefs: SlackSidebarPrefs) => prefs.sections.map((section) => section.id);

describe("buildSidebarSections", () => {
  const conversations = [
    channel("C2", "sales"),
    channel("C1", "general"),
    channel("C3", "random"),
    dm("D1"),
    dm("D2"),
    dm("D3"),
    dm("D4"),
  ];
  const base: BuildSidebarInput = {
    conversations,
    prefs: DEFAULT_SIDEBAR_PREFS,
    name: (conversation: SlackConversation) => conversation.name ?? conversation.id,
    latest: new Map([
      ["D1", "100.000000"],
      ["D2", "300.000000"],
      ["D3", "200.000000"],
      ["C1", "50.000000"],
      ["C3", "400.000000"],
    ]),
    unread: new Set<string>(),
    currentId: null,
    unreadsOnly: false,
    showAllDms: false,
    dmLimit: 2,
  };
  const rows = (input: BuildSidebarInput) =>
    Object.fromEntries(
      buildSidebarSections(input).map((section) => [
        section.id,
        section.rows.map((item) => item.id),
      ]),
    );

  it("sorts channels by name and DMs by activity, limiting DMs until Show all", () => {
    expect(rows(base)).toEqual({ starred: [], channels: ["C1", "C3", "C2"], dms: ["D2", "D3"] });
    expect(buildSidebarSections(base).find((section) => section.id === "dms")).toMatchObject({
      total: 4,
      overflow: 2,
    });
    expect(rows({ ...base, showAllDms: true }).dms).toEqual(["D2", "D3", "D1", "D4"]);
  });

  it("files starred and custom conversations, honoring each section's sort", () => {
    const prefs = apply([
      { type: "createSection", id: "team", name: "Team" },
      { type: "moveConversation", conversation: "C2", section: "team" },
      { type: "moveConversation", conversation: "D3", section: "team" },
      { type: "moveConversation", conversation: "C1", section: "starred" },
      { type: "setSort", id: "team", sort: "recent" },
    ]);
    expect(sectionIds(prefs)).toEqual(["starred", "team", "channels", "dms"]);
    expect(rows({ ...base, prefs })).toEqual({
      starred: ["C1"],
      team: ["D3", "C2"],
      channels: ["C3"],
      dms: ["D2", "D1"],
    });
  });

  it("drops hidden rows unless open, and keeps only unread or open rows when filtering", () => {
    const prefs = apply([
      { type: "setHidden", conversation: "C3", hidden: true },
      { type: "setHidden", conversation: "D2", hidden: true },
      { type: "setCollapsed", id: "channels", collapsed: true },
    ]);
    const input = { ...base, prefs, currentId: "D2", unread: new Set(["C2", "D4"]) };
    expect(rows(input)).toEqual({ starred: [], channels: ["C2"], dms: ["D2", "D3", "D4"] });
    expect(rows({ ...input, unreadsOnly: true })).toEqual({
      starred: [],
      channels: ["C2"],
      dms: ["D2", "D4"],
    });
  });
});

describe("sidebar edits", () => {
  it("returns a deleted section's conversations to their default sections", () => {
    const filed = apply([
      { type: "createSection", id: "x", name: "X" },
      { type: "moveConversation", conversation: "C1", section: "x" },
      { type: "setCollapsed", id: "x", collapsed: true },
    ]);
    const deleted = applySidebarOp(filed, { type: "deleteSection", id: "x" });
    expect(sectionIds(deleted)).toEqual(["starred", "channels", "dms"]);
    expect(deleted.collapsed).toEqual([]);
    // Default sections can't be deleted or renamed.
    expect(applySidebarOp(deleted, { type: "deleteSection", id: "channels" })).toBe(deleted);
  });

  it("files a conversation in one section at a time and reorders sections", () => {
    const prefs = apply([
      { type: "createSection", id: "a", name: "A" },
      { type: "moveConversation", conversation: "C1", section: "a" },
      { type: "moveConversation", conversation: "C1", section: "starred" },
      { type: "moveSection", id: "dms", before: "starred" },
      { type: "moveSection", id: "a", before: null },
    ]);
    expect(prefs.starred).toEqual(["C1"]);
    expect(prefs.sections.find((section) => section.id === "a")?.items).toEqual([]);
    expect(sectionIds(prefs)).toEqual(["dms", "starred", "channels", "a"]);
  });

  it("re-applies unsaved edits onto another device's newer save", () => {
    const server = apply([
      { type: "createSection", id: "ops", name: "Ops" },
      { type: "setMuted", conversation: "C9", muted: true },
    ]);
    const pending: SidebarOp[] = [
      { type: "moveConversation", conversation: "C1", section: "ops" },
      { type: "setHidden", conversation: "D1", hidden: true },
      // Renaming a section the other device deleted is dropped, not resurrected.
      { type: "renameSection", id: "gone", name: "Gone" },
    ];
    const merged = rebaseSidebarOps(parseSidebarPrefs(JSON.parse(JSON.stringify(server))), pending);
    expect(merged.muted).toEqual(["C9"]);
    expect(merged.hidden).toEqual(["D1"]);
    expect(merged.sections.find((section) => section.id === "ops")?.items).toEqual(["C1"]);
    expect(sectionIds(merged)).toEqual(["starred", "ops", "channels", "dms"]);
  });
});

describe("parseSidebarPrefs", () => {
  it("starts fresh on unknown values and repairs partial ones", () => {
    expect(parseSidebarPrefs(null)).toBe(DEFAULT_SIDEBAR_PREFS);
    expect(parseSidebarPrefs({ version: 2, sections: [] })).toBe(DEFAULT_SIDEBAR_PREFS);
    const parsed = parseSidebarPrefs({
      version: 1,
      sections: [
        { id: "a", name: " A ", items: ["C1", "C2", 3] },
        { id: "b", name: "B", items: ["C2"] },
        { id: "c", name: "", items: [] },
        { id: "dms" },
      ],
      starred: ["C1"],
      muted: ["C5", "C5"],
      sort: { a: "recent", b: "sideways", zzz: "alpha" },
    });
    expect(sectionIds(parsed)).toEqual(["starred", "a", "b", "dms", "channels"]);
    expect(parsed.sections.map((section) => section.items)).toEqual([[], ["C2"], [], [], []]);
    expect(parsed.muted).toEqual(["C5"]);
    expect(parsed.sort).toEqual({ a: "recent" });
  });
});
