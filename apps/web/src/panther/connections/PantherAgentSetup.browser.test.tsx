import { WS_METHODS } from "@t3tools/contracts";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { StrictMode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import {
  ENVIRONMENT_ID,
  answerRpc,
  installFakeEnvironment,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { render, stubGlobal } from "../../../test/render";
import { createMemoryStorage } from "../../lib/storage";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import {
  completeTitlecatSignIn,
  requestTitlecat,
  signOutOfTitlecat,
} from "../titlecat/titlecatAdmin";
import { PantherAgentSetup } from "./PantherAgentSetup";
import { TitlecatAccount } from "./TitlecatAccount";
import { TitlecatMcpRow } from "./TitlecatMcpRow";
import { TITLECAT_MCP_URL } from "./titlecatMcp";

const primaryReady = vi.hoisted(() => Promise.withResolvers<void>());
vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer, Fx] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
      import("effect/Effect"),
    ]);
    const driver: FakeDriver = {
      ...fakeDriver,
      connect: (entry) =>
        Fx.promise(() => primaryReady.promise).pipe(Fx.andThen(fakeDriver.connect(entry))),
    };
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, driver) };
  },
);

vi.mock(import("../titlecat/titlecatAdmin"), async (original) => ({
  ...(await original()),
  requestTitlecat: vi.fn(),
}));
vi.mock(import("./titlecatMcp"), async (original) => ({
  ...(await original()),
  hasLocalAgentBootstrap: () => true,
  isLocalAgentHost: () => true,
}));

it("finishes an approved login after leaving setup, verifies before success and never reconsents after disconnect", async () => {
  using _storage = stubGlobal("localStorage", createMemoryStorage());
  using _session = stubGlobal("sessionStorage", createMemoryStorage());
  using environment = new DisposableStack();
  environment.use(installFakeEnvironment([]));
  const state = "z".repeat(22);
  const redirect = "http://127.0.0.1:41234/callback";
  const authorizationUrl = `https://app.titlecat.com/titlecat-admin/authorize?${new URLSearchParams(
    {
      response_type: "code",
      client_id: "client",
      redirect_uri: redirect,
      state,
      code_challenge: "a".repeat(43),
      code_challenge_method: "S256",
      resource: TITLECAT_MCP_URL,
      scope: "sessions:read",
    },
  )}`;
  const callbackUrl = `${redirect}?state=${state}&code=one-time-code`;
  let signedIn = false;
  const grant = Promise.withResolvers<{ connected: boolean }>();
  const revoked = Promise.withResolvers<void>();
  let disconnected = false;
  vi.mocked(requestTitlecat).mockImplementation(async (path) => {
    if (path === "/api/agent-tools/authorize") return { callbackUrl };
    if (path === "/api/agent-tools/disconnect") {
      await revoked.promise;
      disconnected = true;
    }
    return disconnected ? { connected: false } : grant.promise;
  });
  const save = vi.fn(({ patch }: { patch: Record<string, unknown> }) =>
    Effect.sync(() => {
      environment.use(installFakeEnvironment([], { settings: patch }));
      return patch;
    }),
  );
  using _save = answerRpc(WS_METHODS.serverUpdateSettings, save);
  using _servers = answerRpc(WS_METHODS.mcpGatewayServers, () =>
    Effect.succeed({
      enabled: true,
      servers: [
        {
          name: "titlecat",
          summary: TITLECAT_MCP_URL,
          signIn: signedIn ? "signed-in" : "signed-out",
        },
      ],
    }),
  );
  const start = vi.fn(() => Effect.succeed({ authorizationUrl }));
  using _start = answerRpc(WS_METHODS.mcpGatewaySignInStart, start);
  using _complete = answerRpc(WS_METHODS.mcpGatewaySignInComplete, () =>
    Effect.sync(() => {
      signedIn = true;
    }),
  );
  using _clear = answerRpc(WS_METHODS.mcpGatewaySignOut, () =>
    Effect.sync(() => {
      signedIn = false;
    }),
  );

  const view = (section: "login" | "away" | "tools") => (
    <StrictMode>
      <AppAtomRegistryProvider>
        <PantherAgentSetup />
        {section === "login" ? <TitlecatAccount setup /> : null}
        {section === "tools" ? (
          <TitlecatMcpRow mode="settings" environmentId={ENVIRONMENT_ID} label="Desktop" />
        ) : null}
      </AppAtomRegistryProvider>
    </StrictMode>
  );
  await using screen = await render(view("login"));
  const notice = screen.getByText(/Signing in also lets agents/);
  await expect.element(notice).toBeVisible();
  expect(screen.getByRole("checkbox").query()).toBeNull();
  const openExternal = vi.fn(async (_url: string) => true).mockResolvedValueOnce(false);
  using _bridge = stubGlobal("desktopBridge", {
    openExternal,
    getLocalEnvironmentEnabled: () => true,
  });
  const environmentFetch = window.fetch;
  const auth: typeof fetch = async (request, init) => {
    const url = new URL(
      request instanceof Request ? request.url : String(request),
      window.location.href,
    );
    if (url.origin === window.location.origin) return environmentFetch(request, init);
    return Response.json(
      url.pathname.endsWith("/register") ? { client_id: "desktop" } : { access_token: "test" },
    );
  };
  const signIn = async (code: string) => {
    await userEvent.click(screen.getByRole("button", { name: "Sign in with TitleCat" }));
    await expect.element(screen.getByRole("button", { name: "Reopen sign-in" })).toBeVisible();
    const state = new URL(openExternal.mock.lastCall![0]).searchParams.get("state")!;
    await screen.rerender(view("away"));
    await completeTitlecatSignIn(new URLSearchParams({ state, code }));
  };
  using _fetch = stubGlobal("fetch", auth);
  await expect.element(screen.getByText(/When this computer connects/)).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Sign in with TitleCat" }));
  await expect.element(screen.getByText(/Couldn’t start TitleCat sign-in/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Reopen sign-in" }).query()).toBeNull();
  await signIn("employee-one");
  expect(save).not.toHaveBeenCalled();
  primaryReady.resolve();
  await vi.waitFor(() => expect(signedIn).toBe(true));
  await screen.rerender(view("tools"));
  await expect.element(screen.getByText("Connecting TitleCat tools…")).toBeVisible();
  expect(screen.getByRole("button", { name: "Disconnect" }).query()).toBeNull();
  grant.resolve({ connected: true });
  await expect
    .element(screen.getByText(/Connected to your TitleCat account.*restart/))
    .toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Disconnect" }));
  await expect.element(screen.getByText("Disconnecting TitleCat tools…")).toBeVisible();
  expect(screen.getByText(/Connected to your TitleCat account/).query()).toBeNull();
  revoked.resolve();
  await expect.element(screen.getByRole("button", { name: "Sign in for agents" })).toBeEnabled();
  expect(disconnected).toBe(true);
  using _restoreFetch = stubGlobal("fetch", auth);
  await signOutOfTitlecat();
  await screen.rerender(view("login"));
  expect(notice.query()).toBeNull();
  await signIn("employee-two");
  await screen.rerender(view("tools"));
  await expect.element(screen.getByRole("button", { name: "Sign in for agents" })).toBeEnabled();
  expect(save).toHaveBeenCalledOnce();
  expect(start).toHaveBeenCalledOnce();
});
