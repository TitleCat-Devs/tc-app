import { isLoopbackHost } from "./preview.ts";
import { FORK_DEV_URL_SCHEME, FORK_SETUP_PATH, FORK_URL_SCHEME } from "./forkBrand.ts";

export function providerAuthReturnUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    const desktop =
      [`${FORK_URL_SCHEME}:`, `${FORK_DEV_URL_SCHEME}:`].includes(url.protocol) &&
      url.host === "app";
    const web =
      ["http:", "https:"].includes(url.protocol) &&
      (isLoopbackHost(url.hostname) || url.origin === "https://app.t3.codes");
    if (url.username || url.password || (!desktop && !web)) return undefined;
    // Panther: setup also hosts provider sign-in. Desktop uses hash routing.
    const setupHash = `#${FORK_SETUP_PATH}`;
    if (
      desktop &&
      url.pathname === "/" &&
      (url.hash === setupHash || url.hash === `${setupHash}#accounts`)
    ) {
      url.search = "";
      return url.toString();
    }
    if (url.pathname === FORK_SETUP_PATH) {
      url.search = "";
      if (url.hash !== "#accounts") url.hash = "";
      if (desktop) {
        url.pathname = "/";
        url.hash = setupHash + url.hash;
      }
      return url.toString();
    }
    if (
      url.pathname !== "/welcome" &&
      url.pathname !== "/settings" &&
      !url.pathname.startsWith("/settings/")
    )
      return undefined;
    for (const key of Array.from(url.searchParams.keys())) {
      if (
        url.pathname === "/welcome" ||
        !["machine", "project", "checkout", "environmentId", "instanceId"].includes(key)
      ) {
        url.searchParams.delete(key);
      }
    }
    if (url.pathname !== "/welcome" || !/^#agents:[\w-]+$/u.test(url.hash)) url.hash = "";
    return url.toString();
  } catch {
    return undefined;
  }
}
