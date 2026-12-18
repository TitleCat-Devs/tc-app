export const titlecatWorkspaceScope = "sessions:read workspace offline_access";

export function isRejectedTitlecatGrant(status: number, body: unknown) {
  return (
    (status === 400 || status === 401) &&
    typeof body === "object" &&
    body !== null &&
    "error" in body &&
    (body.error === "invalid_grant" ||
      body.error === "invalid_client" ||
      body.error === "unauthorized_client")
  );
}
