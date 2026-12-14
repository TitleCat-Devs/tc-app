import { TITLECAT_ADMIN_HOSTNAME } from "@t3tools/shared/forkBrand";

let nextSession = 0;
const key = "panther:titlecat-auth";
const endpoint = new URL(
  import.meta.env.VITE_TITLECAT_ADMIN_URL ?? `https://${TITLECAT_ADMIN_HOSTNAME}/titlecat-admin`,
);

export function installTitlecatFixture(signedOut = false) {
  const login = JSON.stringify({
    clientId: "test",
    sessionId: `test-${++nextSession}`,
    accessToken: "fixture",
  });
  const created = !signedOut && localStorage.getItem(key) === null;
  if (created) {
    localStorage.setItem(key, login);
    window.dispatchEvent(new StorageEvent("storage", { key }));
  }
  return {
    respond(url: URL) {
      if (url.origin !== endpoint.origin || !url.pathname.startsWith(endpoint.pathname)) return;
      if (url.pathname === endpoint.pathname + "/api/connections") {
        return Response.json({
          employee: "employee@example.test",
          google: { connected: false },
          slack: { connected: false },
        });
      }
      return Response.json({}, { status: 404 });
    },
    restore() {
      if (created && localStorage.getItem(key) === login) {
        localStorage.removeItem(key);
        window.dispatchEvent(new StorageEvent("storage", { key }));
      }
    },
  };
}
