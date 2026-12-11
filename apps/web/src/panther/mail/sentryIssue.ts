// Sentry alert emails name their issue in links such as https://acme.sentry.io/issues/123/ or
// https://sentry.io/organizations/acme/issues/123/; the numeric group id is the shared item id.

export interface SentryIssue {
  readonly groupId: string;
  readonly title: string;
  /** The issue's page, without the email's tracking query. */
  readonly url: string;
  /** The project's slug, when the email shows it. */
  readonly project: string | null;
}

const ISSUE_LINK =
  /https?:\/\/(?:[a-z0-9-]+\.)?sentry\.io\/(?:organizations\/[a-z0-9_-]+\/)?issues\/(\d+)/gi;
// Alert rule and project settings links carry the project's slug.
const PROJECT_LINK =
  /https?:\/\/(?:[a-z0-9-]+\.)?sentry\.io\/(?:(?:organizations\/[a-z0-9_-]+\/)?alerts\/rules|settings\/(?:[a-z0-9_-]+\/)?projects)\/([a-z0-9_-]+)\//i;
const SENTRY_SENDER = /@(?:[a-z0-9-]+\.)*(?:sentry\.io|getsentry\.com)$/i;
const SENTRY_PREFIX = /^\s*\[sentry\]\s*/i;
// "ACME-API-3F - TypeError: …": the short id is the project slug in capitals and a suffix.
const SHORT_ID_PREFIX = /^([A-Z][A-Z0-9_-]*)-[A-Z0-9]+\s+-\s+/;

export function isSentryMail(mail: {
  readonly from: string | null | undefined;
  readonly labels: ReadonlyArray<string>;
}): boolean {
  return (
    SENTRY_SENDER.test(mail.from?.trim() ?? "") ||
    mail.labels.some((label) => label.trim().toLowerCase() === "sentry")
  );
}

/**
 * The single Sentry issue an alert email is about; null when the bodies link to none, or to
 * several (a digest, which isn't one item).
 */
export function sentryIssueFromMail(mail: {
  readonly subject: string;
  readonly bodies: ReadonlyArray<string>;
}): SentryIssue | null {
  const issues = new Map<string, string>();
  for (const body of mail.bodies) {
    for (const match of body.matchAll(ISSUE_LINK)) {
      const groupId = match[1]!;
      if (!issues.has(groupId)) issues.set(groupId, `${match[0]}/`);
    }
  }
  const [only, ...others] = issues;
  if (only === undefined || others.length > 0) return null;
  const [groupId, url] = only;

  const subject = mail.subject.replace(SENTRY_PREFIX, "");
  const shortId = SHORT_ID_PREFIX.exec(subject);
  const projectLink = mail.bodies.map((body) => PROJECT_LINK.exec(body)).find(Boolean);
  const project = projectLink?.[1]?.toLowerCase() ?? shortId?.[1]?.toLowerCase() ?? null;
  const title = (shortId ? subject.slice(shortId[0].length) : subject).trim();
  return { groupId, title: title || `Sentry issue ${groupId}`, url, project };
}
