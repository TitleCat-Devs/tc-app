import { describe, expect, it } from "vite-plus/test";
import { providerAuthReturnUrl } from "./providerAuthReturnUrl.ts";

describe("provider auth return destinations", () => {
  it.each(["panther"])("returns to %s Welcome and the selected settings instance", (scheme) => {
    expect(providerAuthReturnUrl(`${scheme}://app/welcome?code=secret#agents:machine-id`)).toBe(
      `${scheme}://app/welcome#agents:machine-id`,
    );
    expect(
      providerAuthReturnUrl(`${scheme}://app/settings/providers?instanceId=work&code=secret`),
    ).toBe(`${scheme}://app/settings/providers?instanceId=work`);
  });
  it("returns to setup without forwarding queries or arbitrary fragments", () => {
    expect(providerAuthReturnUrl("http://localhost:7001/setup?code=secret#agents:other")).toBe(
      "http://localhost:7001/setup",
    );
    expect(providerAuthReturnUrl("https://app.t3.codes/setup?machine=other#accounts")).toBe(
      "https://app.t3.codes/setup#accounts",
    );
    expect(providerAuthReturnUrl("panther://app/?code=secret#/setup#accounts")).toBe(
      "panther://app/#/setup#accounts",
    );
    expect(providerAuthReturnUrl("panther-dev://app/setup")).toBe("panther-dev://app/#/setup");
  });
  it.each([
    "t3code://attacker/welcome",
    "t3code://app/welcome/../evil",
    "https://attacker.example/welcome",
    "https://attacker.example/setup",
    "https://user@app.t3.codes/setup",
    "https://app.t3.codes/setup/other",
    "panther://app/#/setup?code=secret",
    "panther://attacker/#/setup",
  ])("rejects %s", (url) => expect(providerAuthReturnUrl(url)).toBeUndefined());
});
