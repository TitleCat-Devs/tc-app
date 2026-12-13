import * as Schema from "effect/Schema";

export const TitlecatCloneAction = Schema.Literals(["check", "sign-in", "cancel"]);
export type TitlecatCloneAction = typeof TitlecatCloneAction.Type;
export const TitlecatCloneAccess = Schema.Literals([
  "https",
  "ssh",
  "sign-in",
  "install-git",
  "install-helper",
  "denied",
  "unavailable",
  "cancelled",
]);
export type TitlecatCloneAccess = typeof TitlecatCloneAccess.Type;
