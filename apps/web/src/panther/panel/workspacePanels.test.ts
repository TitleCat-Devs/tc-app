import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts";
import { beforeEach, expect, it, vi } from "vite-plus/test";

import { useClosedViewStore } from "../../closedViewStore";
import { createMemoryStorage } from "../../lib/storage";
import {
  migratePersistedRightPanelState,
  pullRequestSurface,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "../../rightPanelStore";
import { threadDivider } from "./threadDivider";
import { workspaceBrowserRef } from "./workspaceBrowser";
import { decodePantherSurface, pantherSurface, parsePantherHref } from "./pantherSurface";
import { requestWorkSite, receiveWorkSites, workSite } from "../work-browser/workSite";

const refA = scopeThreadRef(EnvironmentId.make("env-1"), ThreadId.make("thread-A"));
const refB = scopeThreadRef(refA.environmentId, ThreadId.make("thread-B"));

it("hands only a site or login path to the active employee’s persistent browser once", () => {
  expect(workSite("https://app.privacy.com/login?token=test#test")).toBe(
    "https://app.privacy.com/login",
  );
  expect(workSite("https://app.titlecat.com/title-commitments/record/address?token=example")).toBe(
    "https://app.titlecat.com/",
  );
  for (const url of [
    "https://localhost/preview",
    "file:///tmp/x",
    "http://example.test/",
    "https://user@other.test/",
    "https://192.168.1.1/",
    "https://[::1]/",
  ]) {
    expect(workSite(url)).toBeNull();
  }
  const action = { type: "visit", url: "https://app.privacy.com/login", newTab: true } as const;
  const visit = vi.fn();
  const other = EnvironmentId.make("other");
  requestWorkSite(refA.environmentId, "first", { type: "titlecat" });
  requestWorkSite(refA.environmentId, "first", action);
  requestWorkSite(other, "first", { type: "titlecat" });
  receiveWorkSites(refA.environmentId, "second", visit)();
  receiveWorkSites(EnvironmentId.make("another"), "first", visit)();
  expect(visit).not.toHaveBeenCalled();
  const stop = receiveWorkSites(refA.environmentId, "first", visit);
  expect(visit).toHaveBeenCalledExactlyOnceWith(action);
  requestWorkSite(refA.environmentId, "first", { type: "titlecat" });
  expect(visit).toHaveBeenLastCalledWith({ type: "titlecat" });
  stop();
  receiveWorkSites(refA.environmentId, "first", visit)();
  expect(visit).toHaveBeenCalledTimes(2);
  receiveWorkSites(other, "first", visit)();
  expect(visit).toHaveBeenCalledTimes(3);
  expect(visit).toHaveBeenLastCalledWith({ type: "titlecat" });
});

it("migrates the old launcher and keeps persistent navigation out of shared panel state", () => {
  const section = "persistent-browser";
  const href = "/browser?work=1&url=https%3A%2F%2Fexample.test%2F#private";
  const surface = pantherSurface({ section, href, title: "Local tab title" });
  expect(surface).toEqual({
    id: "panther:persistent-browser",
    kind: "panther",
    section,
    href: "/browser?persistent=1",
  });
  try {
    vi.stubGlobal("window", {});
    expect(parsePantherHref(href)).toBeNull();
    expect(decodePantherSurface(surface)).toBeNull();
    vi.stubGlobal("window", { desktopBridge: { workBrowser: {} } });
    expect(parsePantherHref(href)).toEqual({ section, href: "/browser?persistent=1" });
    expect(decodePantherSurface({ ...surface, section: "work-browser", href })).toEqual(surface);
    expect(decodePantherSurface({ ...surface, href, title: "Local tab title" })).toEqual(surface);
  } finally {
    vi.unstubAllGlobals();
  }
});

beforeEach(() => {
  useClosedViewStore.setState({ entries: [] });
  useRightPanelStore.setState(useRightPanelStore.getInitialState());
});

async function reloadRightPanelStore({ migrate = false } = {}) {
  const { storage, name, version } = useRightPanelStore.persist.getOptions();
  const persisted = await storage!.getItem(name!);
  expect(persisted).not.toBeNull();
  useRightPanelStore.setState(useRightPanelStore.getInitialState());
  await storage!.setItem(name!, migrate ? { ...persisted!, version: version! - 1 } : persisted!);
  await useRightPanelStore.persist.rehydrate();
  expect(useRightPanelStore.persist.hasHydrated()).toBe(true);
}

const panel = (ref: typeof refA) =>
  selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref);
const completedDiff = { kind: "diff", turnId: RunId.make("turn-1") } as const;

it("keeps live workspace browsers separate from a thread browser with the same id", async () => {
  const store = useRightPanelStore.getState();
  const workspace = workspaceBrowserRef(refA.environmentId);
  const tabs = (owner: typeof refA) => panel(owner).surfaces.map((surface) => surface.id);
  store.openPanther(workspace, { section: "home", href: "/home" });
  store.openBrowser(refA, "same");
  store.openBrowser(workspace, "same");
  store.openBrowser(workspace, "second");
  const shared = ["panther:home", "panther:browser:same", "panther:browser:second"];
  expect(tabs(workspace)).toEqual(shared);
  expect(tabs(refA)).toEqual([...shared, "browser:same"]);
  expect(tabs(refB)).toEqual(shared);
  expect(tabs(workspaceBrowserRef(EnvironmentId.make("other")))).toEqual([]);
  store.activateSurface(refA, "browser:same");
  store.reconcileBrowserSurfaces(workspace, ["same"]);
  expect(panel(refA).activeSurfaceId).toBe("browser:same");
  expect(tabs(refB)).toEqual(["panther:home", "panther:browser:same"]);
  store.reconcileBrowserSurfaces(refA, []);
  expect(tabs(refA)).toEqual(tabs(refB));
  await reloadRightPanelStore();
  expect(tabs(refA)).toEqual(["panther:home"]);
});

it("shares one live workspace across drafts and threads without moving their tools", async () => {
  const store = useRightPanelStore.getState();
  const draft = scopeThreadRef(refA.environmentId, ThreadId.make("draft"));
  const elsewhere = scopeThreadRef(EnvironmentId.make("other"), refA.threadId);
  store.openTerminal(refA, "shell");
  store.reconcileTerminalSurfaces(refA, ["shell"], "server");
  store.openBrowser(refA, "page");
  store.openFile(refB, "src/app.ts");
  store.openPanther(draft, { section: "mail", href: "/mail" });
  store.openPanther(draft, { section: "crm", href: "/crm" });
  store.moveSurface(refA, "panther:crm", 0);
  store.updatePantherSurface(refB, "panther:mail", {
    href: "/mail?thread=new",
    title: "Customer",
  });
  store.openPanther(refA, { section: "mail", href: "/mail" }, { preserveExistingHref: true });
  store.removeThread(draft);
  await reloadRightPanelStore({ migrate: true });

  const inA = panel(refA);
  expect(inA).toBe(panel(refA));
  expect(inA.surfaces.map((surface) => surface.id)).toEqual([
    "panther:crm",
    "panther:mail",
    "terminal:shell",
    "browser:page",
  ]);
  expect(panel(refB).surfaces.map((surface) => surface.id)).toEqual([
    "panther:crm",
    "panther:mail",
    "file:src/app.ts",
  ]);
  expect(panel(refB).surfaces[1]).toBe(inA.surfaces[1]);
  expect(inA.surfaces[1]).toMatchObject({ href: "/mail?thread=new", title: "Customer" });
  expect(panel(elsewhere).surfaces).toEqual([]);

  store.openPanther(refB, { section: "mail", href: "/mail?thread=other" });
  expect(panel(refA).surfaces[1]).toEqual({
    id: "panther:mail",
    kind: "panther",
    section: "mail",
    href: "/mail?thread=other",
  });
  store.reconcileTerminalSurfaces(refA, [], "server");
  store.closeSurface(refB, "panther:mail");
  expect(panel(refA).surfaces.map((surface) => surface.id)).toEqual([
    "panther:crm",
    "browser:page",
  ]);
  store.closeAllSurfaces(refA);
  expect(panel(refB).surfaces.map((surface) => surface.id)).toEqual(["file:src/app.ts"]);
  expect(panel(draft).surfaces).toEqual([]);
});

it("remembers a maximized workspace independently of per-thread tools and background updates", async () => {
  const store = useRightPanelStore.getState();
  store.openPanther(refA, { section: "crm", href: "/crm/people/1" });
  store.setMaximized(refA, true);
  expect(panel(refB).maximized).toBe(true);
  store.open(refB, "diff");
  expect(panel(refB).maximized).toBeUndefined();
  store.activateSurface(refB, "panther:crm");
  expect(panel(refB).maximized).toBe(true);
  store.close(refB);
  expect(panel(refA).isOpen).toBe(false);
  store.show(refA);
  expect(panel(refB)).toMatchObject({
    isOpen: true,
    activeSurfaceId: "panther:crm",
    maximized: true,
  });
  expect(store.openProactive(refB, completedDiff, store.getUserActionRevision(refB))).toBe(false);
  const pr = pullRequestSurface({ projectId: "project", repository: "repo", number: 42 });
  expect(store.openProactive(refB, pr, store.getUserActionRevision(refB))).toBe(false);
  store.reconcileBrowserSurfaces(refB, ["new"]);
  store.closeSurface(refB, "panther:crm");
  expect(panel(refB).maximized).toBeUndefined();
  await reloadRightPanelStore();

  store.openPanther(refA, { section: "crm", href: "/crm" });
  expect(panel(refB).maximized).toBe(true);
  store.setMaximized(refB, false);
  expect(panel(refA).maximized).toBeUndefined();
  expect(useClosedViewStore.getState().entries).toMatchObject([
    { kind: "panel-tab", surface: { id: "panther:crm", href: "/crm/people/1" } },
  ]);
});

it("restores selected and recently closed browser tabs from the prototype layout", async () => {
  const storage = createMemoryStorage();
  vi.stubGlobal("window", { desktopBridge: { workBrowser: {} }, localStorage: storage });
  vi.stubGlobal("localStorage", storage);
  try {
    const old = {
      kind: "panther",
      id: "panther:work-browser",
      section: "work-browser",
      href: "/browser?work=1",
    } as unknown as ReturnType<typeof pantherSurface>;
    const current = pantherSurface({
      section: "persistent-browser",
      href: "/browser?persistent=1",
    });
    const home = pantherSurface({ section: "home", href: "/home" });
    const open = useRightPanelStore.persist.getOptions();
    await open.storage!.setItem(open.name!, {
      version: 18,
      state: {
        byThreadKey: {
          ":panther:env-1": { isOpen: true, activeSurfaceId: old.id, surfaces: [home, old] },
        },
        threadPanelVisibilityByThreadKey: {},
        terminalObservationsByThreadKey: {},
      },
    });
    await useRightPanelStore.persist.rehydrate();
    expect(panel(refA)).toMatchObject({ activeSurfaceId: current.id, surfaces: [home, current] });
    const closed = useClosedViewStore.persist.getOptions();
    await closed.storage!.setItem(closed.name!, {
      version: 3,
      state: { entries: [{ kind: "panel-tab", id: "last", threadRef: refA, surface: old }] },
    });
    await useClosedViewStore.persist.rehydrate();
    expect(useClosedViewStore.getState().entries).toMatchObject([{ surface: current }]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("migrates one v17 snapshot per environment and retains the terminal baseline", async () => {
  const mail = { kind: "panther", id: "panther:mail", section: "mail", href: "/mail" } as const;
  const crm = { kind: "panther", id: "panther:crm", section: "crm", href: "/crm" } as const;
  const { storage, name } = useRightPanelStore.persist.getOptions();
  await storage!.setItem(name!, {
    version: 17,
    state: {
      terminalObservationsByThreadKey: {
        "env-1:thread-A": { snapshotId: "server", ids: ["shell"] },
      },
      threadPanelVisibilityByThreadKey: {},
      byThreadKey: {
        "env-1:thread-A": {
          isOpen: true,
          activeSurfaceId: mail.id,
          surfaces: [
            mail,
            crm,
            { kind: "diff", id: "diff" },
            {
              kind: "terminal",
              id: "terminal:shell",
              activeTerminalId: "shell",
              resourceId: "shell",
              terminalIds: ["shell"],
            },
          ],
        },
        "env-1:thread-B": {
          isOpen: true,
          maximized: true,
          activeSurfaceId: crm.id,
          surfaces: [{ ...crm, href: "/crm/people/1", title: "Previous employee's customer" }],
        },
        "env-2:thread-A": { isOpen: true, activeSurfaceId: mail.id, surfaces: [mail] },
      },
    },
  });
  await useRightPanelStore.persist.rehydrate();
  expect(panel(refA).surfaces.at(-1)?.id).toBe("terminal:shell");
  useRightPanelStore.getState().reconcileTerminalSurfaces(refA, [], "server");
  expect(panel(refA)).toMatchObject({
    activeSurfaceId: crm.id,
    maximized: true,
    surfaces: [crm, { kind: "diff", id: "diff" }],
  });
  expect(panel(refB).surfaces).toEqual([crm]);
  expect(panel(scopeThreadRef(EnvironmentId.make("env-2"), refA.threadId)).surfaces).toEqual([
    mail,
  ]);
});

it("restores only the same TitleCat login’s workspace and closed tabs after a restart", async () => {
  const storage = createMemoryStorage();
  const app = async (sessionId: string) => {
    const mock = Object.assign(new EventTarget(), { localStorage: storage });
    vi.stubGlobal("window", mock);
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("sessionStorage", createMemoryStorage());
    storage.setItem(
      "panther:titlecat-auth",
      JSON.stringify({ clientId: "test", accessToken: "test", sessionId }),
    );
    storage.setItem("panther:titlecat-employee", sessionId + "@example.test");
    vi.resetModules();
    const right = await import("../../rightPanelStore");
    const closed = await import("../../closedViewStore");
    const active = () =>
      right.selectThreadRightPanelState(right.useRightPanelStore.getState().byThreadKey, refA);
    const history = () => closed.useClosedViewStore.getState().entries;
    return { active, history, store: right.useRightPanelStore.getState() };
  };
  try {
    const first = await app("first");
    first.store.open(refA, "diff");
    first.store.openPanther(refA, { section: "crm", href: "/crm/people/private" });
    first.store.openPanther(refA, { section: "mail", href: "/mail?thread=private" });
    first.store.closeSurface(refA, "panther:mail");
    expect(first.history()).toHaveLength(1);
    const same = await app("first");
    expect(same.history()).toHaveLength(1);
    expect(same.active().surfaces).toMatchObject([{ href: "/crm/people/private" }, { id: "diff" }]);
    const other = await app("second");
    expect(other.active().surfaces).toMatchObject([{ id: "diff" }]);
    expect(other.history()).toEqual([]);
    expect(storage.getItem("t3code:right-panel-state:v2")).not.toContain("private");
    expect(storage.getItem("t3code:closed-views:v2")).not.toContain("private");
    other.store.openPanther(refA, { section: "crm", href: "/crm/people/other" });
    const { workspaceBrowserRef } = await import("./workspaceBrowser");
    const previous = workspaceBrowserRef(refA.environmentId);
    other.store.openBrowser(previous, "private");
    const { signOutOfTitlecat } = await import("../titlecat/titlecatAdmin");
    signOutOfTitlecat();
    expect(workspaceBrowserRef(refA.environmentId)).not.toEqual(previous);
    other.store.reconcileBrowserSurfaces(previous, ["private"]);
    other.store.openBrowser(previous, "late");
    expect(other.active().surfaces).toMatchObject([{ id: "diff" }]);
  } finally {
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});

it("keeps background tool cleanup from switching or reopening another thread’s workspace", () => {
  const store = useRightPanelStore.getState();
  store.openPanther(refB, { section: "crm", href: "/crm" });
  store.openPanther(refB, { section: "mail", href: "/mail?thread=latest" });
  store.activateSurface(refB, "panther:crm");
  store.openTerminal(refA, "shell");
  store.reconcileTerminalSurfaces(refA, ["shell"], "server");
  const workspace = panel(refB);
  expect(workspace.activeSurfaceId).toBe("panther:crm");
  store.reconcileTerminalSurfaces(refA, [], "server");
  expect(panel(refB)).toBe(workspace);
  expect(panel(refA).surfaces).toEqual(workspace.surfaces);

  store.close(refB);
  store.openBrowser(refA, "page");
  expect(panel(refB).isOpen).toBe(false);
  store.reconcileBrowserSurfaces(refA, []);
  expect(panel(refB).isOpen).toBe(false);
});

it("uses the current desktop route for v17 tabs, including a thread with no workspace tabs", () => {
  const byThreadKey = {
    "env-1:thread-A": {
      isOpen: true,
      activeSurfaceId: "diff",
      surfaces: [{ id: "diff", kind: "diff" }],
    },
    "env-1:thread-B": {
      isOpen: true,
      activeSurfaceId: "panther:crm",
      surfaces: [{ id: "panther:crm", kind: "panther", section: "crm", href: "/crm" }],
    },
  };
  vi.stubGlobal("window", {
    desktopBridge: {},
    location: { pathname: "/", hash: "#/env-1/thread-A?diff=1" },
  });
  vi.stubGlobal("localStorage", createMemoryStorage());
  try {
    const migrated = migratePersistedRightPanelState({ byThreadKey });
    expect(selectThreadRightPanelState(migrated.byThreadKey, refA)).toEqual(
      byThreadKey["env-1:thread-A"],
    );
    expect(selectThreadRightPanelState(migrated.byThreadKey, refB).surfaces).toEqual([]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("previews a full workspace at the far left and closes only on a completed drag without saving full width", () => {
  const close = vi.fn();
  const finish = vi.fn();
  const divider = threadDivider({ clientWidth: 1400 } as HTMLElement, close)!({
    edge: "left",
    bounds: { min: 360, max: 900 },
    width: 800,
    resize: (width) => width,
    finish,
  });
  expect(divider.cancelOnInterrupt).toBe(true);
  expect(divider.resize(900, 1150)).toBe(900);
  expect(divider.resize(900, 1300)).toBe(1400);
  expect(close).not.toHaveBeenCalled();
  divider.finish(divider.resize(870, 870), true);
  expect(finish).toHaveBeenLastCalledWith(870, true);
  expect(close).not.toHaveBeenCalled();
  divider.finish(divider.resize(900, 1350), true);
  expect(finish).toHaveBeenLastCalledWith(1400, false);
  expect(close).toHaveBeenCalledOnce();
});

it("retires stored record tabs while keeping the rest of the workspace", () => {
  expect(parsePantherHref("/records")).toBeNull();
  expect(
    decodePantherSurface({
      kind: "panther",
      section: "records",
      href: "/records?kind=order&id=55",
    }),
  ).toBeNull();
  expect(parsePantherHref("/calendar")?.section).toBe("calendar");
});
