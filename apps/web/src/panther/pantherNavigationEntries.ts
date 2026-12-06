import { OPTIONAL_NAVIGATION_ENTRIES } from "@t3tools/client-runtime/navigation-entries";

type NavigationEntry = (typeof OPTIONAL_NAVIGATION_ENTRIES)[number];

/**
 * The optional sidebar footer links Panther offers. GitHub's "Issues" there collides with CRM
 * issues, so pull requests and issues stay out; their pages remain in the command palette.
 */
export const PANTHER_NAVIGATION_ENTRIES: ReadonlyArray<NavigationEntry> =
  OPTIONAL_NAVIGATION_ENTRIES.filter((entry) => entry !== "pullRequests" && entry !== "issues");
