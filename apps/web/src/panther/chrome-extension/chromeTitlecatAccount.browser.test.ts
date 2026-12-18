import { expect, it, vi } from "vite-plus/test";
import { titlecatWorkspaceScope } from "../titlecat/workspaceOAuth";
import { getChromeTitlecatAccessToken, getChromeTitlecatSession } from "./chromeTitlecatAccount";

const database = "panther:chrome-titlecat-account";
const store = "account";

async function seedExpiredSession(id: string) {
  const request = indexedDB.open(database, 1);
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    request.onupgradeneeded = () => request.result.createObjectStore(store);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(store, "readwrite");
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
      transaction.objectStore(store).put(
        {
          session: {
            id,
            clientId: "test-client",
            redirectUri: "https://panther.example/titlecat-callback",
            scope: titlecatWorkspaceScope,
            accessToken: "expired-token",
            refreshToken: "saved-refresh-token",
            expiresAt: 0,
          },
        },
        store,
      );
    });
  } finally {
    db.close();
  }
}

it("reuses the saved Chrome grant after a transient 401 and clears it after OAuth revokes it", async () => {
  const id = "test-extension-session";
  await seedExpiredSession(id);
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response("Unauthorized", { status: 401 }))
    .mockResolvedValueOnce(
      Response.json({
        access_token: "new-token",
        refresh_token: "rotated-refresh-token",
        expires_in: 3600,
        token_type: "Bearer",
        scope: titlecatWorkspaceScope,
      }),
    )
    .mockResolvedValueOnce(Response.json({ error: "invalid_grant" }, { status: 400 }));
  vi.stubGlobal("fetch", fetch);
  try {
    await expect(getChromeTitlecatAccessToken(id)).rejects.toThrow("Couldn’t exchange credentials");
    await expect(getChromeTitlecatSession()).resolves.toMatchObject({ id });
    await expect(getChromeTitlecatAccessToken(id)).resolves.toBe("new-token");
    expect(fetch.mock.calls[1]?.[1]?.body.get("refresh_token")).toBe("saved-refresh-token");
    await expect(getChromeTitlecatAccessToken(id, "new-token")).resolves.toBeNull();
    expect(fetch.mock.calls[2]?.[1]?.body.get("refresh_token")).toBe("rotated-refresh-token");
    await expect(getChromeTitlecatSession()).resolves.toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});
