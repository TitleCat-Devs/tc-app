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
 * Renders the current workspace section's navigation in the app sidebar, above the agent sessions,
 * so pages never need a second sidebar. It scrolls on its own so sessions stay in view.
 */
export function PantherSectionNav() {
  const pathname = useLocation({ select: (location) => location.pathname });
  const section = SECTIONS.find(({ path }) => pathname === path || pathname.startsWith(`${path}/`));
  if (!section) return null;
  return (
    <div className="mb-2 flex max-h-[45dvh] min-h-0 flex-col overflow-y-auto border-sidebar-border border-b pb-2">
      <section.Nav />
    </div>
  );
}
