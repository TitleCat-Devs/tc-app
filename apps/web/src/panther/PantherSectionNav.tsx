import { useLocation } from "@tanstack/react-router";

import { CalendarSectionNav } from "./calendar/CalendarSectionNav";
import { MailSectionNav } from "./mail/MailSectionNav";
import { SlackSectionNav } from "./slack/SlackSectionNav";

const SECTIONS = [
  { path: "/mail", Nav: MailSectionNav },
  { path: "/calendar", Nav: CalendarSectionNav },
  { path: "/slack", Nav: SlackSectionNav },
] as const;

/**
 * Renders the current workspace section's navigation in the app sidebar. While it renders, the
 * sibling thread list and thread search are hidden by theme.css, so the sidebar is one column of
 * navigation instead of a second sidebar inside the page.
 */
export function PantherSectionNav() {
  const pathname = useLocation({ select: (location) => location.pathname });
  const section = SECTIONS.find(({ path }) => pathname === path || pathname.startsWith(`${path}/`));
  if (!section) return null;
  return (
    <div data-panther-section-nav className="flex min-h-0 flex-1 flex-col">
      <section.Nav />
    </div>
  );
}
