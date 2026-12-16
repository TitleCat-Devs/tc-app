import {
  type DesktopWebLinkReadiness,
  EnvironmentId,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { AsyncResult, type Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { act, render, stubGlobal } from "../../../test/render";
import { openUrlInPreview } from "../../browser/openFileInPreview";
import { createMemoryStorage } from "../../lib/storage";
import { completeSetup, setupDefersDesktopLinks } from "../../panther/connections/setupState";
import { workspaceBrowserRef } from "../../panther/panel/workspaceBrowser";

const state = vi.hoisted(() => ({
  projects: [] as EnvironmentProject[],
  routeParams: {} as Record<string, string>,
  standaloneBrowser: false,
  preview: vi.fn(),
  openLink: vi.fn(async () => undefined),
  navigate: vi.fn(async (): Promise<void> => undefined),
  openScratchProject: vi.fn(async () => null),
  confirm: vi.fn(async (_message: string) => true),
  connectPairing: vi.fn(async (_input: { pairingUrl: string }) => ({ _tag: "Success" })),
  localEnvironmentDisabled: false,
}));

// One connected primary environment that can read pull requests. Its project list and
// discovery flag start empty so a test can deliver links before they arrive.
vi.mock(import("@tanstack/react-router"), async (original) => ({
  ...(await original()),
  useNavigate: (() => state.navigate) as never,
  useRouter: (() => ({
    navigate: state.navigate,
    subscribe: () => () => undefined,
    state: {
      matches: [
        { params: state.routeParams, pathname: state.standaloneBrowser ? "/browser" : "/" },
      ],
      location: { state: { pantherEnvironmentId: "local" } },
    },
  })) as never,
}));
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  usePrimaryEnvironmentId: () => "local" as EnvironmentId,
  usePrimaryEnvironment: (() =>
    state.localEnvironmentDisabled
      ? null
      : {
          environmentId: "local",
          connection: { phase: "connected" },
          serverConfig: {},
        }) as never,
}));
vi.mock(import("../../localEnvironment"), () => ({
  isLocalEnvironmentDisabled: () => state.localEnvironmentDisabled,
}));
vi.mock(import("../../state/server"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  const capabilities = { pullRequests: true, threadPullRequests: true };
  return {
    ...(await original()),
    environmentServerConfigsAtom: Atom.make(
      new Map([["local", { environment: { capabilities } }]]),
    ) as never,
  };
});
vi.mock(import("../../state/shell"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  return {
    ...(await original()),
    allReachableShellsLiveAtom: Atom.make(false).pipe(Atom.keepAlive),
  };
});
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  readProjects: () => state.projects,
  readThreadShell: (ref: { threadId: string }) =>
    ref.threadId === "thread" ? ({ projectId: "effect", worktreePath: null } as never) : null,
  readProject: () => state.projects[0] ?? null,
}));
vi.mock(import("../../hooks/useScratchProject"), async (original) => ({
  ...(await original()),
  useScratchProject: (() => ({
    scratchEnvironmentId: () => "local",
    scratchWorkspaceRootFor: () => "/scratch",
    openScratchProject: state.openScratchProject,
  })) as never,
}));

vi.mock("../../state/use-atom-query-runner", () => ({
  useAtomQueryRunner: () => state.preview,
}));
vi.mock("../../browser/useOpenLink", () => ({ useOpenLink: () => state.openLink }));
vi.mock(import("../../browser/openFileInPreview"), async (original) => ({
  ...(await original()),
  openUrlInPreview: vi.fn(async () => AsyncResult.success(undefined)),
}));
vi.mock(import("../../confirmDialog"), async (original) => ({
  ...(await original()),
  requestConfirmDialog: state.confirm,
}));
vi.mock(import("../../connection/onboarding"), async (original) => ({
  ...(await original()),
  connectPairing: "connectPairing" as never,
}));
vi.mock(import("../../state/use-atom-command"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useAtomCommand: ((command: unknown, options: never) =>
      command === "connectPairing"
        ? state.connectPairing
        : actual.useAtomCommand(command as never, options)) as never,
  };
});

import { AppAtomRegistryProvider, appAtomRegistry } from "../../rpc/atomRegistry";
import { allReachableShellsLiveAtom } from "../../state/shell";
import { selectThreadDiffPanelSelection, useDiffPanelStore } from "../../diffPanelStore";
import { selectActiveRightPanel, useRightPanelStore } from "../../rightPanelStore";
import { DesktopWebLinkCoordinator } from "./DesktopWebLinkCoordinator";

const discoverySettled = allReachableShellsLiveAtom as Atom.Writable<boolean>;
const environmentId = EnvironmentId.make("local");
const projectId = ProjectId.make("effect");
const project = {
  id: projectId,
  workspaceRoot: "/workspace/effect",
  environmentId,
  repositoryIdentity: {
    provider: "github",
    displayName: "Effect-TS/effect",
    canonicalKey: "github.com/effect-ts/effect",
    locator: {
      source: "git-remote",
      remoteName: "origin",
      remoteUrl: "https://github.com/Effect-TS/effect.git",
    },
  },
} as EnvironmentProject;
const pullRequestUrl = "https://github.com/Effect-TS/effect/pull/9339";
const pullRequestView = {
  to: "/pull-requests",
  search: {
    involvement: "all",
    state: "all",
    repository: "effect-ts/effect",
    number: 9339,
    selectedHost: "github.com",
    selectedProjectId: projectId,
    selectedEnvironmentId: environmentId,
  },
};

const pairingUrl = "https://vps.example.com/pair#token=ABC123";
const pairLink = `t3code://pair?pairingUrl=${encodeURIComponent(pairingUrl)}`;

function setup() {
  vi.clearAllMocks();
  state.confirm.mockResolvedValue(true);
  state.localEnvironmentDisabled = false;
  state.projects = [];
  state.routeParams = {};
  state.standaloneBrowser = false;
  state.preview
    .mockReset()
    .mockResolvedValue(AsyncResult.success({ sources: [{ kind: "commit", headRef: sha }] }));
  useDiffPanelStore.setState({ byThreadKey: {}, branchBaseRefByThreadKey: {} });
  useRightPanelStore.setState({ byThreadKey: {}, userActionRevisionByThreadKey: {} });
  appAtomRegistry.set(discoverySettled, false);
}

function desktopLinks(...urls: string[]) {
  let deliver: ((url: string) => void) | undefined;
  return {
    getClientSettings: async () => null,
    preview: {},
    webLinks: {
      onOpen: (listener: (url: string) => void) => {
        deliver = listener;
        return () => {
          deliver = undefined;
        };
      },
      setReady: vi.fn(async (ready: DesktopWebLinkReadiness) => {
        if (ready === true) for (const url of urls.splice(0)) deliver?.(url);
      }),
    },
  };
}

/** Mounts the coordinator behind a desktop bridge that hands over `urls` once the renderer is ready. */
async function mount(...urls: string[]) {
  await using stack = new AsyncDisposableStack();
  stack.use(stubGlobal("desktopBridge", desktopLinks(...urls)));
  stack.use(
    await render(
      <AppAtomRegistryProvider>
        <DesktopWebLinkCoordinator />
      </AppAtomRegistryProvider>,
    ),
  );
  return stack.move();
}

it("receives a desktop team link once setup has released navigation", async () => {
  setup();
  using _storage = stubGlobal("localStorage", createMemoryStorage());
  const part = "b".repeat(32);
  const bridge = desktopLinks("panther://app/team/" + part);
  using _bridge = stubGlobal("desktopBridge", bridge);
  const coordinator = (path: string) => (
    <AppAtomRegistryProvider>
      <DesktopWebLinkCoordinator pairingOnly={setupDefersDesktopLinks(path)} />
    </AppAtomRegistryProvider>
  );
  await using screen = await render(coordinator("/setup"));
  const ready = bridge.webLinks.setReady;
  await vi.waitFor(() => expect(ready).toHaveBeenLastCalledWith("pairing"));
  await screen.rerender(coordinator("/settings/accounts"));
  await screen.rerender(coordinator("/titlecat-callback"));
  expect(ready).not.toHaveBeenCalledWith(true);
  expect(state.navigate).not.toHaveBeenCalled();
  completeSetup();
  await screen.rerender(coordinator("/home"));
  await vi.waitFor(() =>
    expect(state.navigate).toHaveBeenCalledExactlyOnceWith({
      href: "/sessions?session=thread%3A" + part + "&openOriginal=1",
    }),
  );
});

it("opens a Panther team link as a conversation without creating a scratch project or agent", async () => {
  setup();
  const part = "b".repeat(32);
  const href = "/sessions?session=thread%3A" + part + "&openOriginal=1";
  {
    await using _coordinator = await mount("panther://app/team/" + part);
    await vi.waitFor(() => expect(state.navigate).toHaveBeenCalledExactlyOnceWith({ href }));
  }
  setup();
  state.routeParams = { environmentId: "local", threadId: "thread" };
  await using _coordinator = await mount("https://app.titlecat.com/titlecat-admin/thread/" + part);
  await vi.waitFor(() =>
    expect(JSON.stringify(useRightPanelStore.getState().byThreadKey)).toContain(href),
  );
  expect(state.navigate).not.toHaveBeenCalled();
  expect(state.openScratchProject).not.toHaveBeenCalled();
  expect(state.preview).not.toHaveBeenCalled();
});

it("holds a launch PR link until project discovery settles, then opens the PR view", async () => {
  setup();
  await using _coordinator = await mount(pullRequestUrl);
  expect(state.navigate).not.toHaveBeenCalled();
  expect(state.openScratchProject).not.toHaveBeenCalled();

  state.projects = [project];
  const navigated = new Promise<void>((resolve) => {
    state.navigate.mockImplementationOnce(async () => resolve());
  });
  await act(async () => {
    appAtomRegistry.set(discoverySettled, true);
    await navigated;
  });
  expect(state.navigate).toHaveBeenCalledExactlyOnceWith(pullRequestView);
  expect(state.openScratchProject).not.toHaveBeenCalled();
});

const sha = "a".repeat(40);
const threadRef = scopeThreadRef(environmentId, ThreadId.make("thread"));

it.each([["github.com", "pull/9339/commits"]])(
  "opens a %s/%s commit in the active thread's Diff pane after discovery",
  async (host, path) => {
    setup();
    state.routeParams = { environmentId: "local", threadId: "thread" };
    await using _coordinator = await mount(`https://${host}/Effect-TS/effect/${path}/${sha}`);
    expect(state.preview).not.toHaveBeenCalled();

    state.projects = [
      {
        ...project,
        repositoryIdentity: {
          ...project.repositoryIdentity,
          canonicalKey: `${host}/effect-ts/effect`,
          locator: {
            ...project.repositoryIdentity?.locator,
            remoteUrl: `https://${host}/Effect-TS/effect.git`,
          },
        },
      } as EnvironmentProject,
    ];
    await act(async () => appAtomRegistry.set(discoverySettled, true));
    await vi.waitFor(() => {
      expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, threadRef)).toBe(
        "diff",
      );
    });
    expect(selectThreadDiffPanelSelection(useDiffPanelStore.getState(), threadRef)).toMatchObject({
      kind: "commit",
      sha,
    });
    expect(state.preview).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      input: expect.objectContaining({ cwd: "/workspace/effect", commitSha: sha }),
    });
    expect(state.navigate).not.toHaveBeenCalled();
    expect(state.openLink).not.toHaveBeenCalled();
  },
);

it("keeps OS links with the visible browser owner when switching between workspace and thread", async () => {
  const workspace = workspaceBrowserRef(environmentId);
  const url = "https://example.com/docs";
  for (const mode of ["standalone", "split", "thread"]) {
    setup();
    state.standaloneBrowser = mode === "standalone";
    if (!state.standaloneBrowser)
      state.routeParams = { environmentId, threadId: threadRef.threadId };
    const store = useRightPanelStore.getState();
    store.openBrowser(threadRef, "same-id");
    store.openBrowser(workspace, "same-id");
    if (mode === "thread") store.activateSurface(threadRef, "browser:same-id");
    await using _coordinator = await mount(url);
    await vi.waitFor(() =>
      expect(openUrlInPreview).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ url, threadRef: mode === "thread" ? threadRef : workspace }),
      ),
    );
    expect(state.openScratchProject).not.toHaveBeenCalled();
  }
});

it("starts a webpage's browser thread on the backend of the thread on screen", async () => {
  setup();
  state.routeParams = { environmentId: "vps", threadId: "remote-thread" };
  await using _coordinator = await mount("https://example.com/docs");
  await vi.waitFor(() => expect(state.openScratchProject).toHaveBeenCalled());
  expect(state.openScratchProject).toHaveBeenCalledExactlyOnceWith("vps", expect.any(String));
});

it("adds the backend from a pairing link after the user confirms its host", async () => {
  setup();
  await using _coordinator = await mount(pairLink);
  await vi.waitFor(() =>
    expect(state.connectPairing).toHaveBeenCalledExactlyOnceWith({ pairingUrl }),
  );
  expect(state.confirm).toHaveBeenCalledExactlyOnceWith(
    "Add the backend at https://vps.example.com?",
  );
  expect(state.navigate).not.toHaveBeenCalled();
});

it("does not spend the pairing token when the user declines", async () => {
  setup();
  const otherPairingUrl = "https://other.example.com/pair#token=XYZ789";
  state.confirm.mockResolvedValueOnce(false);
  await using _coordinator = await mount(
    pairLink,
    `t3code://pair?pairingUrl=${encodeURIComponent(otherPairingUrl)}`,
  );
  await vi.waitFor(() => expect(state.connectPairing).toHaveBeenCalled());
  expect(state.confirm).toHaveBeenCalledTimes(2);
  expect(state.connectPairing).toHaveBeenCalledExactlyOnceWith({ pairingUrl: otherPairingUrl });
});
