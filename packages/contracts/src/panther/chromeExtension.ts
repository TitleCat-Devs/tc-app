export type PantherChromeExtensionAction = "status" | "prepare" | "open";

export type PantherChromeExtensionState =
  | { readonly status: "unprepared" | "unavailable" }
  | { readonly status: "ready"; readonly directory: string; readonly version: string };
