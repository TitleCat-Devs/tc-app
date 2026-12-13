import * as Schema from "effect/Schema";

// Setup owns navigation but can still confirm a pairing link.
export const DesktopWebLinkReadiness = Schema.Union([Schema.Boolean, Schema.Literal("pairing")]);
export type DesktopWebLinkReadiness = typeof DesktopWebLinkReadiness.Type;
