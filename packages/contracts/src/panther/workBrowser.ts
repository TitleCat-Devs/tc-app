import * as Schema from "effect/Schema";

const WorkExtensionName = Schema.Literals(["1Password", "TitleCat", "Granola", "Webshare"]);
export type WorkExtensionName = typeof WorkExtensionName.Type;

export const WorkBrowserAction = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("attach"),
    login: Schema.NullOr(Schema.String),
    setup: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({
    type: Schema.Literal("place"),
    bounds: Schema.NullOr(
      Schema.Struct({
        x: Schema.Number,
        y: Schema.Number,
        width: Schema.Number,
        height: Schema.Number,
      }),
    ),
  }),
  Schema.Struct({
    type: Schema.Literal("visit"),
    url: Schema.String,
    newTab: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({ type: Schema.Literal("titlecat"), url: Schema.optional(Schema.String) }),
  Schema.Struct({ type: Schema.Literals(["select", "close"]), tab: Schema.Int }),
  Schema.Struct({
    type: Schema.Literals(["extension", "retryExtension"]),
    name: WorkExtensionName,
  }),
  Schema.Struct({
    type: Schema.Literals([
      "new",
      "back",
      "forward",
      "reload",
      "detach",
      "clear",
      "useSystemProxy",
      "dismiss",
      "setup",
    ]),
  }),
]);
export type WorkBrowserAction = typeof WorkBrowserAction.Type;

export interface WorkBrowserState {
  readonly tabs: readonly { readonly id: number; readonly title: string }[];
  readonly active: number | null;
  readonly address: string;
  readonly popup: WorkExtensionName | null;
  readonly back: boolean;
  readonly forward: boolean;
  readonly loading: boolean;
  readonly extensions: readonly {
    readonly name: WorkExtensionName;
    readonly version: string | null;
    readonly icon?: string;
    readonly status: "loading" | "ready" | "missing" | "unverified" | "store-changed" | "failed";
  }[];
  readonly onePasswordReady: boolean | null;
  readonly proxy: "off" | "connecting" | "on" | "error" | "blocked";
  readonly error: string | null;
}

export interface WorkBrowserCommitment {
  readonly tab: number;
  readonly id: string;
  readonly newThread: boolean;
}

export type WorkBrowserCommandResult = boolean | "cancelled" | "stale";

const BrowserLinkContextAction = Schema.Literals([
  "open-in-preview",
  "link-to-thread",
  "unlink-from-thread",
]);
export type BrowserLinkContextAction = typeof BrowserLinkContextAction.Type;
export const WorkBrowserLinkResult = Schema.Union([
  Schema.Literals(["opened", "unavailable", "cancelled"]),
  BrowserLinkContextAction,
]);
export type WorkBrowserLinkResult = typeof WorkBrowserLinkResult.Type;

export const WorkBrowserSlackLinkRequest = Schema.Struct({
  url: Schema.String,
  action: Schema.Union([
    Schema.Struct({ type: Schema.Literal("click"), alternate: Schema.Boolean }),
    Schema.Struct({
      type: Schema.Literal("menu"),
      position: Schema.Struct({ x: Schema.Number, y: Schema.Number }),
      source: Schema.Literals(["mouse", "keyboard"]),
      contextActions: Schema.optionalKey(
        Schema.Array(BrowserLinkContextAction).check(Schema.isMaxLength(3)),
      ),
    }),
  ]),
});
export type WorkBrowserSlackLinkRequest = typeof WorkBrowserSlackLinkRequest.Type;

export interface WorkBrowserBridge {
  onLink?: (listener: (url: string, destination?: "persistent-browser") => void) => () => void;
  openExternalWebLink?: (request: WorkBrowserSlackLinkRequest) => Promise<WorkBrowserLinkResult>;
  openSlackLink?: (
    request: WorkBrowserSlackLinkRequest,
  ) => Promise<"opened" | "unavailable" | "cancelled">;
  send: (key: string, action: WorkBrowserAction) => Promise<WorkBrowserCommandResult>;
  subscribe: (
    key: string,
    onState: (state: WorkBrowserState) => void,
    focusAddress: () => void,
    onAddCommitment?: (request: WorkBrowserCommitment) => void,
  ) => () => void;
}
