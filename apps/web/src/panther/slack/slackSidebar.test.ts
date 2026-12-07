import { describe, expect, it } from "vite-plus/test";

import type { SlackConversation, SlackUser } from "./slackApi";
import {
  DEFAULT_SIDEBAR_PREFS,
  MAX_DRAFTS,
  activeStatus,
  appConversationIds,
  applySidebarOp,
  buildSidebarSections,
  canFile,
  channelNameFrom,
  groupDmSize,
  notifyLevel,
  parseSidebarPrefs,
  queueSidebarOp,
  rebaseSidebarOps,
  type BuildSidebarInput,
  type SidebarOp,
  type SlackSidebarPrefs,
} from "./slackSidebar";

const channel = (id: string, name: string): SlackConversation => ({ id, name, is_channel: true });
const dm = (id: string): SlackConversation => ({ id, is_im: true, user: `U${id}` });
const group = (id: string): SlackConversation => ({ id, is_mpim: true, name: `mpdm-${id}-1` });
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
    group("G1"),
    group("G2"),
    group("G3"),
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
      ["G1", "150.000000"],
      ["G2", "250.000000"],
    ]),
    empty: new Set<string>(),
    unread: new Set<string>(),
    mentioned: new Set<string>(),
    apps: new Set<string>(),
    currentId: null,
    unreadsOnly: false,
    showAll: new Set<string>(),
    dmLimit: 2,
    now: 500_000,
  };
  const rows = (input: BuildSidebarInput) =>
    Object.fromEntries(
      buildSidebarSections(input).map((section) => [
        section.id,
        section.rows.map((item) => item.id),
      ]),
    );

  it("sorts channels by name and DMs by activity, limiting each DM section until Show all", () => {
    expect(rows(base)).toEqual({
      starred: [],
      channels: ["C1", "C3", "C2"],
      dms: ["D2", "D3"],
      groups: ["G2", "G1"],
      apps: [],
    });
    expect(buildSidebarSections(base).find((section) => section.id === "dms")).toMatchObject({
      total: 4,
      overflow: 2,
      limitable: true,
    });
    const showDms = rows({ ...base, showAll: new Set(["dms"]) });
    expect(showDms.dms).toEqual(["D2", "D3", "D1", "D4"]);
    expect(showDms.groups).toEqual(["G2", "G1"]);
    expect(rows({ ...base, showAll: new Set(["groups"]) }).groups).toEqual(["G2", "G1", "G3"]);
  });

  it("files starred and custom conversations, honoring each section's sort", () => {
    const prefs = apply([
      { type: "createSection", id: "team", name: "Team" },
      { type: "moveConversation", conversation: "C2", section: "team" },
      { type: "moveConversation", conversation: "D3", section: "team" },
      { type: "moveConversation", conversation: "C1", section: "starred" },
      { type: "setSort", id: "team", sort: "recent" },
    ]);
    expect(sectionIds(prefs)).toEqual(["starred", "team", "channels", "dms", "groups", "apps"]);
    expect(rows({ ...base, prefs })).toEqual({
      starred: ["C1"],
      team: ["D3", "C2"],
      channels: ["C3"],
      dms: ["D2", "D1"],
      groups: ["G2", "G1"],
      apps: [],
    });
  });

  it("drops hidden rows unless open, and keeps only unread or open rows when filtering", () => {
    const prefs = apply([
      { type: "setHidden", conversation: "C3", hidden: true },
      { type: "setHidden", conversation: "D2", hidden: true },
      { type: "setCollapsed", id: "channels", collapsed: true },
    ]);
    const input = { ...base, prefs, currentId: "D2", unread: new Set(["C2", "D4"]) };
    expect(rows(input)).toEqual({
      starred: [],
      channels: ["C2"],
      dms: ["D2", "D3", "D4"],
      groups: ["G2", "G1"],
      apps: [],
    });
    expect(rows({ ...input, unreadsOnly: true })).toEqual({
      starred: [],
      channels: ["C2"],
      dms: ["D2", "D4"],
      groups: [],
      apps: [],
    });
  });

  it("moves direct messages with bots, apps, Slackbot and Slack into Apps", () => {
    const users = new Map<string, SlackUser>([
      ["UD1", { id: "UD1", name: "ana" }],
      ["UD2", { id: "UD2", name: "github", is_bot: true }],
      ["UD3", { id: "UD3", name: "chatgpt", is_app_user: true }],
    ]);
    const slackbot: SlackConversation = { id: "D9", is_im: true, user: "USLACKBOT" };
    const slack: SlackConversation = { id: "D8", is_im: true, user: "USLACK" };
    const all = [...conversations, slackbot, slack];
    const apps = appConversationIds(all, users);
    expect([...apps]).toEqual(["D2", "D3", "D9", "D8"]);
    const input = { ...base, conversations: all, apps, showAll: new Set(["dms"]) };
    expect(rows(input).dms).toEqual(["D1", "D4"]);
    expect(rows(input).apps).toEqual(["D2", "D3", "D8", "D9"]);
    // An app DM can be starred or filed in a custom section, never in Direct messages.
    expect(canFile(slackbot, "dms", apps)).toBe(false);
    expect(canFile(slackbot, "starred", apps)).toBe(true);
    expect(canFile(dm("D1"), "apps", apps)).toBe(false);
    expect(canFile(group("G1"), "dms", apps)).toBe(false);
    expect(canFile(group("G1"), "groups", apps)).toBe(true);
  });

  it("hides direct messages checked and found empty, unless open, unread or filed by you", () => {
    const apps = new Set(["D4"]);
    // D3 has a message; D1, D4 (an app) and G3 were checked and are empty; D2 isn't checked yet.
    const input = {
      ...base,
      apps,
      latest: new Map([["D3", "200.000000"]]),
      empty: new Set(["D1", "D3", "D4", "G3"]),
      showAll: new Set(["dms", "groups"]),
    };
    expect(rows(input)).toMatchObject({ dms: ["D3", "D2"], groups: ["G1", "G2"], apps: [] });
    expect(buildSidebarSections(input).find((section) => section.id === "dms")?.total).toBe(2);
    expect(rows({ ...input, currentId: "D1", unread: new Set(["D4"]) })).toMatchObject({
      dms: ["D3", "D1", "D2"],
      apps: ["D4"],
    });
    const prefs = apply([{ type: "moveConversation", conversation: "G3", section: "starred" }]);
    expect(rows({ ...input, prefs })).toMatchObject({ starred: ["G3"], groups: ["G1", "G2"] });
  });

  it("filters a section to active, unread or mentioned conversations, keeping the open one", () => {
    const prefs = apply([
      { type: "setFilter", id: "channels", filter: "active" },
      { type: "setFilter", id: "dms", filter: "mentions" },
    ]);
    // C3's newest message is 100 seconds before `now`; C1's is 31 days before.
    const input = {
      ...base,
      prefs,
      latest: new Map([
        ["C1", String(500_000 / 1000 - 31 * 86_400)],
        ["C3", String(500_000 / 1000 - 100)],
      ]),
      mentioned: new Set(["D3"]),
      currentId: "D4",
    };
    expect(rows(input)).toMatchObject({ channels: ["C3"], dms: ["D3", "D4"] });
    const unreads = applySidebarOp(prefs, { type: "setFilter", id: "channels", filter: "unreads" });
    expect(rows({ ...input, prefs: unreads, unread: new Set(["C2"]) }).channels).toEqual(["C2"]);
    expect(buildSidebarSections(input).find((section) => section.id === "channels")).toMatchObject({
      filter: "active",
      total: 3,
    });
  });

  it("sorts by priority: VIP direct messages, then mentions, then recency", () => {
    const prefs = apply([
      { type: "setSort", id: "dms", sort: "priority" },
      { type: "setVip", user: "UD1", vip: true },
    ]);
    const input = { ...base, prefs, mentioned: new Set(["D4"]), showAll: new Set(["dms"]) };
    expect(rows(input).dms).toEqual(["D1", "D4", "D2", "D3"]);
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
    expect(sectionIds(deleted)).toEqual(["starred", "channels", "dms", "groups", "apps"]);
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
    expect(sectionIds(prefs)).toEqual(["dms", "starred", "channels", "groups", "apps", "a"]);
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
    expect(sectionIds(merged)).toEqual(["starred", "ops", "channels", "dms", "groups", "apps"]);
  });

  it("sets notifications absolutely: mentions only, or muted and hidden", () => {
    const mentions = apply([{ type: "setNotify", conversation: "C1", level: "mentions" }]);
    expect(notifyLevel(mentions, "C1")).toBe("mentions");
    const muted = applySidebarOp(mentions, {
      type: "setNotify",
      conversation: "C1",
      level: "mute",
    });
    expect(muted).toMatchObject({ muted: ["C1"], hidden: ["C1"], mentionsOnly: [] });
    expect(notifyLevel(muted, "C1")).toBe("mute");
    const all = applySidebarOp(muted, { type: "setNotify", conversation: "C1", level: "all" });
    expect(all).toMatchObject({ muted: [], hidden: [], mentionsOnly: [] });
    // Muted from "More options" without hiding matches none of the three choices.
    expect(notifyLevel(apply([{ type: "setMuted", conversation: "C2", muted: true }]), "C2")).toBe(
      null,
    );
  });

  it("keeps one draft per composer, drops empty ones and caps how many are kept", () => {
    const draft = (key: string, text: string, updatedAt: number): SidebarOp => ({
      type: "setDraft",
      key,
      text,
      tokens: [
        { label: "@Ana", token: "<@U1>" },
        { label: "@Bo", token: "<@U2>" },
      ],
      updatedAt,
    });
    const saved = apply([draft("C1", "hi @Ana", 1), draft("C1/1.000000", "reply", 2)]);
    expect(saved.drafts.C1).toEqual({
      text: "hi @Ana",
      tokens: [{ label: "@Ana", token: "<@U1>" }],
      updatedAt: 1,
    });
    expect(applySidebarOp(saved, draft("C1", "  ", 3)).drafts).not.toHaveProperty("C1");
    const many = apply(Array.from({ length: MAX_DRAFTS + 5 }, (_, i) => draft(`C${i}`, "x", i)));
    expect(Object.keys(many.drafts)).toHaveLength(MAX_DRAFTS);
    expect(many.drafts).not.toHaveProperty("C0");
    // Typing replaces the unsaved draft for that composer instead of queueing every pause.
    const queued = [draft("C1", "a", 1), draft("C2", "b", 2), draft("C1", "ab", 3)].reduce(
      queueSidebarOp,
      [] as SidebarOp[],
    );
    expect(queued.map((op) => (op.type === "setDraft" ? op.text : op.type))).toEqual(["b", "ab"]);
  });
});

describe("parseSidebarPrefs", () => {
  it("starts fresh on unknown values and repairs partial ones", () => {
    expect(parseSidebarPrefs(null)).toBe(DEFAULT_SIDEBAR_PREFS);
    expect(parseSidebarPrefs({ version: 3, sections: [] })).toBe(DEFAULT_SIDEBAR_PREFS);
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
    expect(sectionIds(parsed)).toEqual(["starred", "a", "b", "dms", "groups", "apps", "channels"]);
    expect(parsed.sections.map((section) => section.items)).toEqual([
      [],
      ["C2"],
      [],
      [],
      [],
      [],
      [],
    ]);
    expect(parsed.muted).toEqual(["C5"]);
    expect(parsed.sort).toEqual({ a: "recent" });
  });

  it("migrates a version 1 layout to version 2 with Apps and empty Panther settings", () => {
    const v1 = {
      version: 1,
      sections: [
        { id: "starred", name: "", items: [] },
        { id: "ops", name: "Ops", items: ["C1"] },
        { id: "channels", name: "", items: [] },
        { id: "dms", name: "", items: [] },
      ],
      starred: ["D1"],
      hidden: [],
      muted: ["C2"],
      collapsed: ["ops"],
      sort: { dms: "alpha" },
    };
    const parsed = parseSidebarPrefs(v1);
    expect(parsed).toMatchObject({
      version: 2,
      starred: ["D1"],
      muted: ["C2"],
      collapsed: ["ops"],
      sort: { dms: "alpha" },
      filter: {},
      mentionsOnly: [],
      vip: [],
      drafts: {},
    });
    expect(sectionIds(parsed)).toEqual(["starred", "ops", "channels", "dms", "groups", "apps"]);
    // A saved version 2 layout from before Group messages gains it after Direct messages.
    const withApps = { ...v1, version: 2, sections: [...v1.sections, { id: "apps" }] };
    expect(sectionIds(parseSidebarPrefs(withApps))).toEqual(sectionIds(parsed));
    // A saved version 2 value reads back unchanged.
    expect(parseSidebarPrefs(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
  });

  it("drops malformed version 2 settings", () => {
    const parsed = parseSidebarPrefs({
      version: 2,
      sort: { dms: "priority", channels: "loudest" },
      filter: { channels: "mentions", dms: "everything", gone: "unreads" },
      vip: ["U1", 4, "U1"],
      drafts: {
        C1: { text: "hello", tokens: [{ label: "@a", token: "<@U1>" }, { nope: 1 }], updatedAt: 5 },
        C2: { text: "", updatedAt: 1 },
        C3: { text: "no time" },
      },
    });
    expect(parsed.sort).toEqual({ dms: "priority" });
    expect(parsed.filter).toEqual({ channels: "mentions" });
    expect(parsed.vip).toEqual(["U1"]);
    expect(parsed.drafts).toEqual({
      C1: { text: "hello", tokens: [{ label: "@a", token: "<@U1>" }], updatedAt: 5 },
    });
  });
});

describe("sidebar rows", () => {
  it("counts the other people in a group DM from its name", () => {
    expect(groupDmSize({ id: "G1", is_mpim: true, name: "mpdm-ana--bo--me-1" }, "me")).toBe(2);
    expect(groupDmSize({ id: "G2", is_mpim: true, name: "mpdm-ana--bo--cy--me-1" }, "me")).toBe(3);
  });

  it("shows a custom status only until it expires", () => {
    const user = (expiration: number): SlackUser => ({
      id: "U1",
      name: "ana",
      profile: {
        status_emoji: ":palm_tree:",
        status_text: "Vacationing",
        status_expiration: expiration,
      },
    });
    expect(activeStatus(user(0), 10_000)).toEqual({
      emoji: "palm_tree",
      text: "Vacationing",
      expiration: 0,
    });
    expect(activeStatus(user(20), 10_000)?.expiration).toBe(20);
    expect(activeStatus(user(5), 10_000)).toBeNull();
    expect(activeStatus({ id: "U2", name: "bo" }, 10_000)).toBeNull();
  });

  it("turns typed text into a valid Slack channel name", () => {
    expect(channelNameFrom("Plan Budget Q3!")).toBe("plan-budget-q3");
    expect(channelNameFrom("a".repeat(100))).toHaveLength(80);
  });
});
