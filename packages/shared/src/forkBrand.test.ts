import { describe, expect, it } from "vite-plus/test";
import { titlecatDesktopCallbackUrl } from "./forkBrand.ts";

describe("titlecatDesktopCallbackUrl", () => {
  it("moves the TitleCat callback behind the desktop renderer's hash route", () => {
    expect(
      titlecatDesktopCallbackUrl("panther://app/titlecat-callback?code=abc&state=xyz", false),
    ).toBe("panther://app/#/titlecat-callback?code=abc&state=xyz");
    expect(titlecatDesktopCallbackUrl("panther-dev://app/titlecat-callback?code=a", true)).toBe(
      "panther-dev://app/#/titlecat-callback?code=a",
    );
  });

  it.each([
    ["the other build's scheme", "panther-dev://app/titlecat-callback?code=a", false],
    ["another host", "panther://evil/titlecat-callback?code=a", false],
    ["another path", "panther://app/settings?code=a", false],
    ["credentials", "panther://user:pass@app/titlecat-callback?code=a", false],
    ["a web URL", "https://app.titlecat.com/titlecat-callback?code=a", false],
    ["garbage", "not a url", false],
  ])("ignores %s", (_label, value, development) => {
    expect(titlecatDesktopCallbackUrl(value, development)).toBeNull();
  });
});
