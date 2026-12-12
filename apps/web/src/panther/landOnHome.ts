import { FORK_SETUP_PATH } from "@t3tools/shared/forkBrand";

import { setupNeeded } from "./connections/setupState";

/**
 * Panther opens on Home after the user finishes or skips setup. Only a fresh page load
 * of the bare root (app launch, a reload after pairing) moves
 * there; in-app navigation to `/`, such as after archiving a thread, keeps
 * T3's behavior of starting a draft. Runs before the router reads the address.
 */
export function landOnHome(isElectron: boolean) {
  const { pathname, search, hash } = window.location;
  const start = setupNeeded() ? FORK_SETUP_PATH : "/home";
  if (isElectron) {
    // Desktop routes through the hash.
    if (hash === "" || hash === "#" || hash === "#/") {
      window.history.replaceState(window.history.state, "", `${pathname}${search}#${start}`);
    }
    return;
  }
  if (pathname === "/" && search === "" && hash === "") {
    window.history.replaceState(window.history.state, "", start);
  }
}
