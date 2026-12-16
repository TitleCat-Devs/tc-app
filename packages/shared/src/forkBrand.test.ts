import { describe, expect, it } from "vite-plus/test";
import { titlecatDesktopCallbackUrl, teamThreadLink, teamThreadAppPath } from "./forkBrand.ts";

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

it("team links round trip one public ID without accepting a credential, extra route or other origin", () => {
  const part = "a".repeat(32);
  const url = teamThreadLink("thread:" + part)!;
  expect(url).toBe("https://app.titlecat.com/titlecat-admin/thread/" + part);
  expect(teamThreadAppPath(url)).toBe("/sessions?session=thread%3A" + part + "&openOriginal=1");
  expect(teamThreadAppPath("panther://app/team/" + part)).toBe(teamThreadAppPath(url));
  expect(teamThreadLink("archive:" + part)).toBeNull();
  for (const value of [
    url + "?token=bad",
    url + "#fragment",
    url + "/../",
    url.replace("app.", "other."),
    url.slice(0, -1),
    url.replace("https:", "http:"),
  ]) {
    expect(teamThreadAppPath(value)).toBeNull();
  }
});
