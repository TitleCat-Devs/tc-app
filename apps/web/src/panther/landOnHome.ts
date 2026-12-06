/**
 * Panther opens on Home. Only a fresh page load of the bare root (app launch, a reload after
 * pairing) moves to /home; in-app navigation to `/`, such as after archiving a thread, keeps
 * T3's behavior of starting a draft. Runs before the router reads the address.
 */
export function landOnHome(isElectron: boolean) {
  const { pathname, search, hash } = window.location;
  if (isElectron) {
    // Desktop routes through the hash.
    if (hash === "" || hash === "#" || hash === "#/") {
      window.history.replaceState(window.history.state, "", `${pathname}${search}#/home`);
    }
    return;
  }
  if (pathname === "/" && search === "" && hash === "") {
    window.history.replaceState(window.history.state, "", "/home");
  }
}
