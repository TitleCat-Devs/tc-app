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
import { render } from "../../../test/render";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { requestTitlecat } from "../titlecat/titlecatAdmin";
import { PantherAgentSetup } from "./PantherAgentSetup";
import { TitlecatMcpRow } from "./TitlecatMcpRow";
import { finishAgentSetupIntent, useAgentSetupIntent } from "./agentSetupIntent";
import { TITLECAT_MCP_URL } from "./titlecatMcp";

vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

vi.mock(import("../titlecat/titlecatAdmin"), async (original) => ({
  ...(await original()),
  isTitlecatSignedIn: () => true,
  requestTitlecat: vi.fn(),
}));
vi.mock(import("./titlecatMcp"), async (original) => ({
  ...(await original()),
  isLocalAgentHost: () => true,
}));
vi.mock("./agentSetupIntent", () => ({
  useAgentSetupIntent: vi.fn(),
  finishAgentSetupIntent: vi.fn(),
}));

it("finishes an approved login after leaving setup, verifies before success and never reconsents after disconnect", async () => {
  using environment = new DisposableStack();
  environment.use(installFakeEnvironment([]));
  vi.mocked(useAgentSetupIntent).mockReturnValue("approved");
  vi.mocked(finishAgentSetupIntent).mockImplementation(() => {
    vi.mocked(useAgentSetupIntent).mockReturnValue(null);
  });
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
  let disconnected = false;
  vi.mocked(requestTitlecat).mockImplementation(async (path) => {
    if (path === "/api/agent-tools/authorize") return { callbackUrl };
    if (path === "/api/agent-tools/disconnect") disconnected = true;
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

  const view = (show: boolean) => (
    <StrictMode>
      <AppAtomRegistryProvider>
        <PantherAgentSetup />
        {show ? (
          <TitlecatMcpRow mode="settings" environmentId={ENVIRONMENT_ID} label="Desktop" />
        ) : null}
      </AppAtomRegistryProvider>
    </StrictMode>
  );
  await using screen = await render(view(false));
  await vi.waitFor(() => expect(signedIn).toBe(true));
  await screen.rerender(view(true));
  await expect.element(screen.getByText("Connecting TitleCat tools…")).toBeVisible();
  expect(screen.getByRole("button", { name: "Disconnect" }).query()).toBeNull();
  grant.resolve({ connected: true });
  await expect
    .element(screen.getByText(/Connected to your TitleCat account.*restart/))
    .toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Disconnect" }));
  await expect.element(screen.getByRole("button", { name: "Sign in for agents" })).toBeEnabled();
  expect(disconnected).toBe(true);
  expect(finishAgentSetupIntent).toHaveBeenCalledOnce();
  expect(save).toHaveBeenCalledOnce();
  expect(start).toHaveBeenCalledOnce();
});
