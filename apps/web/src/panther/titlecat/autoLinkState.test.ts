import type { EnvironmentCloudLinkStateResult } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { autoLinkAction, autoLinkAttempt } from "./autoLinkState";

const owner = { accountId: "titlecat:123", relayUrl: "https://panther.example.test" };
const fresh: EnvironmentCloudLinkStateResult = {
  linkableHere: true,
  linked: false,
  cloudUserId: null,
  relayUrl: null,
  relayIssuer: null,
  publishAgentActivity: false,
};
const linked: EnvironmentCloudLinkStateResult = {
  ...fresh,
  linked: true,
  cloudUserId: owner.accountId,
  relayUrl: owner.relayUrl,
  relayIssuer: owner.relayUrl,
  managedTunnelActive: false,
};
const pending = autoLinkAttempt(owner);

it("enrolls a fresh local host, then honors its observed link being removed", () => {
  expect(autoLinkAction(fresh, { ...owner, marker: null })).toBe("link");
  expect(autoLinkAction(linked, { ...owner, marker: null })).toBe("remember");
  expect(autoLinkAction(fresh, { ...owner, marker: "observed" })).toBe("skip");
  expect(autoLinkAction({ ...fresh, linkableHere: false }, { ...owner, marker: null })).toBe(
    "skip",
  );
});

it("retries its own incomplete link and preserves an existing tunnel, other owners, and revocations", () => {
  expect(autoLinkAction(linked, { ...owner, marker: pending })).toBe("link");
  const protectedLinks = [
    { ...linked, managedTunnelActive: true },
    { ...linked, linkRevoked: true },
    { ...linked, cloudUserId: "titlecat:456" },
    { ...linked, relayUrl: "https://other.example.test" },
  ];
  for (const host of protectedLinks) {
    expect(autoLinkAction(host, { ...owner, marker: pending })).toBe("remember");
  }
  expect(autoLinkAction(fresh, { ...owner, accountId: "titlecat:456", marker: pending })).toBe(
    "skip",
  );
});
