import { PrimaryConnectionTarget, RelayConnectionTarget } from "@t3tools/client-runtime/connection";
import {
  EnvironmentId,
  PRIMARY_LOCAL_ENVIRONMENT_ID,
  type McpGatewayServers,
  type McpServerConfig,
} from "@t3tools/contracts";
import { beforeEach, expect, it, onTestFinished, vi } from "vite-plus/test";

import { requestTitlecat } from "../titlecat/titlecatAdmin";
import { titlecatSessionEpoch } from "../titlecat/titlecatSession";
import {
  TITLECAT_MCP_URL,
  type TitlecatGateway,
  agentToolsMessage,
  hasLocalAgentBootstrap,
  isLocalAgentHost,
  titlecatMcpPlan,
  titlecatSignIn,
} from "./titlecatMcp";

vi.mock("../titlecat/titlecatAdmin", () => ({
  requestTitlecat: vi.fn(),
  titlecatErrorStatus: () => null,
}));
vi.mock("../titlecat/titlecatSession", () => ({ titlecatSessionEpoch: vi.fn() }));

const redirect = "http://127.0.0.1:42301/callback";
const state = "a".repeat(22);
const callbackUrl = `${redirect}?code=one-time-code&state=${state}`;
const endpoint = "https://app.titlecat.com/titlecat-admin/authorize";
const authorizationUrl = `${endpoint}?${new URLSearchParams({
  response_type: "code",
  client_id: "dynamic-client",
  redirect_uri: redirect,
  state,
  code_challenge: "-".repeat(43),
  code_challenge_method: "S256",
  resource: TITLECAT_MCP_URL,
  scope: "sessions:read",
})}`;
const transport = { type: "http", url: TITLECAT_MCP_URL, headers: [] } as const;
const configured = {
  mcpGatewayEnabled: true,
  mcpServers: { titlecat: { enabled: true, transport } },
};
const fresh = titlecatMcpPlan({ mcpGatewayEnabled: false, mcpServers: {} });
const ready = titlecatMcpPlan(configured);
const signedOut: McpGatewayServers = {
  enabled: true,
  servers: [{ name: "titlecat", summary: TITLECAT_MCP_URL, signIn: "signed-out" }],
};
const signedIn: McpGatewayServers = {
  enabled: true,
  servers: [{ name: "titlecat", summary: TITLECAT_MCP_URL, signIn: "signed-in" }],
};

function setup() {
  return {
    current: vi.fn(() => true),
    save: vi.fn(async () => configured),
    servers: vi
      .fn<TitlecatGateway["servers"]>()
      .mockResolvedValueOnce(signedOut)
      .mockResolvedValue(signedIn),
    start: vi.fn(async () => authorizationUrl),
    complete: vi.fn(async () => undefined),
  } satisfies TitlecatGateway;
}

beforeEach(() => {
  vi.mocked(titlecatSessionEpoch).mockReturnValue(1);
  vi.mocked(requestTitlecat)
    .mockReset()
    .mockImplementation(async (path) =>
      path === "/api/agent-tools/authorize" ? { callbackUrl } : { connected: true },
    );
});

it("only trusts the Panther desktop primary matching both desktop-managed routes", () => {
  const local = {
    environmentId: EnvironmentId.make("local"),
    label: "Desktop",
    httpBaseUrl: "http://127.0.0.1:4040/",
    wsBaseUrl: "ws://127.0.0.1:4040/",
  };
  const location = { host: "app", protocol: "panther:", origin: "panther://app" };
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  vi.stubGlobal("window", {
    location,
    desktopBridge: {
      getLocalEnvironmentEnabled: () => true,
      getLocalEnvironmentBootstraps: () => [{ id: PRIMARY_LOCAL_ENVIRONMENT_ID, ...local }],
    },
  });
  const primary = { entry: { target: new PrimaryConnectionTarget(local) } };
  expect(hasLocalAgentBootstrap()).toBe(true);
  expect(isLocalAgentHost(null)).toBe(false);
  expect(isLocalAgentHost(primary)).toBe(true);
  expect(isLocalAgentHost({ entry: { target: new RelayConnectionTarget(local) } })).toBe(false);
  expect(
    isLocalAgentHost({
      entry: {
        target: new PrimaryConnectionTarget({ ...local, wsBaseUrl: "wss://remote.example.test/" }),
      },
    }),
  ).toBe(false);
  location.protocol = "https:";
  expect(hasLocalAgentBootstrap()).toBe(false);
  expect(isLocalAgentHost(primary)).toBe(false);
});

it("enables Labs and the server in one patch, exchanges only the original URLs and verifies both grants", async () => {
  const gateway = setup();
  await expect(titlecatSignIn(gateway, true).begin(fresh)).resolves.toBeNull();
  expect(gateway.save.mock.calls).toEqual([[configured]]);
  expect(requestTitlecat).toHaveBeenNthCalledWith(1, "/api/agent-tools/authorize", {
    method: "POST",
    body: { authorizationUrl },
  });
  expect(gateway.complete).toHaveBeenCalledWith(callbackUrl);
  expect(gateway.servers).toHaveBeenCalledTimes(2);
  expect(requestTitlecat).toHaveBeenNthCalledWith(2, "/api/agent-tools", {});
});

it("uses the gateway for an existing server with Labs off, without rewriting the registration", async () => {
  const gateway = setup();
  const existing = titlecatMcpPlan(
    { ...configured, mcpGatewayEnabled: false },
    { lockedSettings: ["mcpServers"] },
  );
  // SecureRandom.intBetween includes the upper endpoint unless explicitly half-open.
  const registered = authorizationUrl
    .replace("dynamic-client", "registered%2Fclient")
    .replace("42301", "60000");
  const callback = callbackUrl.replace("42301", "60000");
  gateway.start.mockResolvedValue(registered);
  vi.mocked(requestTitlecat).mockResolvedValueOnce({ callbackUrl: callback });
  gateway.servers.mockResolvedValueOnce(signedOut);
  await titlecatSignIn(gateway, true).begin(existing);
  expect(gateway.save.mock.calls).toEqual([[{ mcpGatewayEnabled: true }]]);
  expect(gateway.complete).toHaveBeenCalledWith(callback);
});

it("leaves custom headers, OAuth, endpoints and disabled managed settings untouched", async () => {
  const custom: McpServerConfig["transport"][] = [
    { ...transport, headers: [{ name: "X-Key", value: "", sensitive: true, valueRedacted: true }] },
    { ...transport, oauth: { clientId: "independent" } },
    { ...transport, url: "https://other.example.test/mcp" },
  ];
  const gateway = setup();
  const plans = [
    ...custom.map((transport) =>
      titlecatMcpPlan({
        mcpGatewayEnabled: false,
        mcpServers: { titlecat: { enabled: false, transport } },
      }),
    ),
    titlecatMcpPlan(
      { ...configured, mcpGatewayEnabled: false },
      { lockedSettings: ["mcpGatewayEnabled"] },
    ),
    titlecatMcpPlan(
      { mcpGatewayEnabled: true, mcpServers: {} },
      { lockedSettings: ["mcpServers.titlecat"] },
    ),
  ];
  for (const plan of plans)
    await expect(titlecatSignIn(gateway, true).begin(plan)).rejects.toThrow();
  expect(gateway.save).not.toHaveBeenCalled();
  expect(gateway.start).not.toHaveBeenCalled();
  expect(requestTitlecat).not.toHaveBeenCalled();
});

it("doesn't replace a separate agent sign-in or assume it belongs to this login", async () => {
  const gateway = setup();
  gateway.servers.mockReset().mockResolvedValue(signedIn);
  vi.mocked(requestTitlecat).mockResolvedValue({ connected: false });
  await expect(titlecatSignIn(gateway, true).begin(ready)).rejects.toThrow("linked");
  const labsOff = titlecatMcpPlan({ ...configured, mcpGatewayEnabled: false });
  gateway.servers.mockResolvedValueOnce({ ...signedIn, enabled: false });
  await expect(titlecatSignIn(gateway, true).begin(labsOff)).rejects.toThrow("linked");
  expect(gateway.save).not.toHaveBeenCalled();
  expect(gateway.start).not.toHaveBeenCalled();
  expect(gateway.complete).not.toHaveBeenCalled();
  expect(requestTitlecat).toHaveBeenCalledTimes(2);
});

it("sends no authorization until the issuer, resource, loopback, scope, state and PKCE match T3", async () => {
  const gateway = setup();
  gateway.servers.mockReset().mockResolvedValue(signedOut);
  const changed = (key: string, value: string) => {
    const url = new URL(authorizationUrl);
    url.searchParams.set(key, value);
    return url.href;
  };
  for (const url of [
    authorizationUrl.replace("https://", "https://user@"),
    authorizationUrl.replace("app.titlecat.com", "other.example.test"),
    authorizationUrl.replace("/authorize?", "/other?"),
    changed("redirect_uri", "https://example.test/callback"),
    changed("resource", "https://example.test/mcp"),
    changed("scope", "workspace"),
    changed("code_challenge_method", "plain"),
    changed("code_challenge", ""),
    changed("state", ""),
    `${authorizationUrl}&resource=duplicate`,
  ]) {
    gateway.start.mockResolvedValue(url);
    await expect(titlecatSignIn(gateway, true).begin(ready)).rejects.toThrow();
  }
  expect(requestTitlecat).not.toHaveBeenCalled();
  expect(gateway.complete).not.toHaveBeenCalled();
});

it("only hands T3 a code for the exact redirect and state, with no error or duplicate parameters", async () => {
  const gateway = setup();
  gateway.servers.mockReset().mockResolvedValue(signedOut);
  for (const invalid of [
    callbackUrl.replace("42301", "42302"),
    callbackUrl.replace("/callback?", "/callback/other?"),
    callbackUrl.replace("127.", "user@127."),
    callbackUrl.replace(state, "changed"),
    callbackUrl.replace("one-time-code", ""),
    `${callbackUrl}&state=duplicate`,
    `${callbackUrl}&error=denied`,
  ]) {
    vi.mocked(requestTitlecat).mockResolvedValue({ callbackUrl: invalid });
    await expect(titlecatSignIn(gateway, true).begin(ready)).rejects.toThrow();
  }
  expect(gateway.complete).not.toHaveBeenCalled();
});

it("stops a late authorization after a workspace switch or a change of environment", async () => {
  const gateway = setup();
  vi.mocked(requestTitlecat).mockImplementationOnce(async () => {
    vi.mocked(titlecatSessionEpoch).mockReturnValue(2);
    return { callbackUrl };
  });
  await expect(titlecatSignIn(gateway, true).begin(ready)).rejects.toThrow("changed");
  expect(gateway.complete).not.toHaveBeenCalled();
  gateway.servers.mockImplementationOnce(async () => {
    gateway.current.mockReturnValue(false);
    return signedOut;
  });
  await expect(titlecatSignIn(gateway, true).begin(ready)).rejects.toThrow("changed");
  expect(gateway.start).toHaveBeenCalledOnce();
  expect(requestTitlecat).toHaveBeenCalledOnce();
});

it("doesn't report success on a withdrawn grant, unavailable gateway, or rejected exchange", async () => {
  const gateway = setup();
  vi.mocked(requestTitlecat)
    .mockResolvedValueOnce({ callbackUrl })
    .mockResolvedValueOnce({ connected: false });
  await expect(titlecatSignIn(gateway, true).begin(ready)).rejects.toThrow("verify");
  gateway.servers
    .mockResolvedValueOnce(signedOut)
    .mockResolvedValueOnce({ ...signedIn, enabled: false });
  await expect(titlecatSignIn(gateway, true).begin(ready)).rejects.toThrow("confirm");
  gateway.servers.mockResolvedValueOnce(signedOut);
  gateway.complete.mockRejectedValueOnce(new Error(callbackUrl));
  const result = await titlecatSignIn(gateway, true).begin(ready).catch(agentToolsMessage);
  expect(result).toContain("Couldn't connect");
  expect(result).not.toContain("one-time-code");
});

it("keeps web and remote OAuth manual, with both settings enabled and verification after paste-back", async () => {
  const gateway = setup();
  const signIn = titlecatSignIn(gateway, false);
  await expect(signIn.begin(fresh)).resolves.toBe(authorizationUrl);
  expect(gateway.save.mock.calls).toEqual([[configured]]);
  expect(gateway.complete).not.toHaveBeenCalled();
  gateway.servers.mockResolvedValueOnce(signedOut);
  await expect(signIn.complete(callbackUrl)).rejects.toThrow("confirm");
  expect(requestTitlecat).not.toHaveBeenCalled();
});
