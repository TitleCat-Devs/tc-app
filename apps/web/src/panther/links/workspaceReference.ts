import {
  TITLECAT_ADMIN_HOSTNAME,
  TITLECAT_SLACK_HOSTNAME,
  TITLECAT_SLACK_WORKSPACE_URL,
} from "@t3tools/shared/forkBrand";

import { getCompany, getIssueLinks, getPerson } from "../crm/crmApi";
import { isRecordUuid } from "../records/recordLinks";
import { fetchIdentity, fetchMessageIdentity } from "../slack/slackApi";
import { slackMessageId, tsFromParam } from "../slack/slackLogic";
import { parseSlackSearch } from "../slack/slackRoute";
import {
  isPublicSlackChannel,
  needsSlackConnection,
  readSlackDirectory,
  slackAccountSignal,
} from "../slack/slackStore";
import { titlecatErrorStatus } from "../titlecat/titlecatAdmin";
import {
  crmCompanyRef,
  crmIssueRef,
  crmPersonRef,
  slackMessageLinks,
  type ItemRef,
} from "./itemRef";

const ISSUE = /^TIT-[1-9]\d{0,11}$/i;

function slackKey(channel: string, ts: string | null, team?: string) {
  const id = slackMessageId(channel, ts);
  if (!id || (team !== undefined && !/^[TE][A-Z0-9]{1,31}$/.test(team))) return null;
  return team ? `${id}:${team}` : id;
}

// A batch of references can arrive before the full directory. Share only the workspace check.
let identityCheck: ReturnType<typeof fetchIdentity> | undefined;
function referenceIdentity() {
  if (identityCheck) return identityCheck;
  const signal = AbortSignal.any([slackAccountSignal(), AbortSignal.timeout(15_000)]);
  const request = fetchIdentity(signal);
  const clear = () => {
    if (identityCheck === request) identityCheck = undefined;
  };
  identityCheck = request;
  signal.addEventListener("abort", clear, { once: true });
  void request.catch((error: unknown) => {
    if (!needsSlackConnection(error)) clear();
  });
  return request;
}

function crmKey(kind: string, id: string) {
  if (kind === "crm-issue" && ISSUE.test(id)) return `crm-issue:${id.toUpperCase()}`;
  if (kind !== "crm-issue" && kind !== "crm-company" && kind !== "crm-person") return null;
  return isRecordUuid(id) ? `${kind}:${id.toLowerCase()}` : null;
}

/** Match one whole token. Only the exact IDs survive, even when a URL contains a signature. */
export function workspaceReference(value: string): string | null {
  if (value.length > 4096 || /[\s\\\p{Cc}]/u.test(value)) return null;
  if (ISSUE.test(value)) return crmKey("crm-issue", value);

  // Only accept a bare hostname and the literal route, before URL parsing collapses dot segments.
  const url = /^(?:https:\/\/([a-z0-9.-]+))?(\/[^?#]*)(\?[^#]*)?(?:#.*)?$/i.exec(value);
  if (!url) return null;
  const host = url[1]?.toLowerCase();
  const path = url[2]!.replace(/\/$/, "");
  const query = new URLSearchParams(url[3]);
  if (host === TITLECAT_SLACK_HOSTNAME || host === "app.slack.com") {
    const message =
      host === TITLECAT_SLACK_HOSTNAME
        ? /^\/archives\/(?<channel>[^/]+)\/(?<timestamp>p\d+)$/.exec(path)?.groups
        : /^\/client\/(?<team>[^/]+)\/(?<channel>[^/]+)\/(?:thread\/\k<channel>-)?(?<timestamp>[^/]+)$/.exec(
            path,
          )?.groups;
    if (!message) return null;
    const channel = message.channel!;
    const cid = query.getAll("cid");
    if (cid.length > 1 || (cid.length === 1 && cid[0] !== channel)) return null;
    // A pasted thread_ts is only a navigation hint. Only Slack can confirm a parent.
    return slackKey(channel, tsFromParam(message.timestamp), message.team);
  }
  if (host === TITLECAT_ADMIN_HOSTNAME && path === "/internal/crm") {
    const targets = [...query].filter(
      ([key]) => key === "issue" || key === "company" || key === "person",
    );
    if (targets.length !== 1) return null;
    const [tag, id] = targets[0]!;
    return crmKey(`crm-${tag}`, id);
  }
  if (host) return null;
  if (path === "/slack") {
    const channels = query.getAll("c");
    const messages = [...query.getAll("at"), ...query.getAll("msg")];
    if (channels.length !== 1 || messages.length !== 1) return null;
    const { c, at } = parseSlackSearch({ c: channels[0], at: messages[0] });
    return c ? slackMessageId(c, tsFromParam(at)) : null;
  }
  const crm = /^\/crm\/(issues|companies|people)\/([^/]+)$/.exec(path);
  if (!crm) return null;
  const kind =
    crm[1] === "issues" ? "crm-issue" : crm[1] === "companies" ? "crm-company" : "crm-person";
  return crmKey(kind, crm[2]!);
}

async function lookup(key: string, signal: AbortSignal): Promise<ReadonlyArray<ItemRef>> {
  const [kind, id, ts, team] = key.split(":");
  if (!kind || !id) return [];
  if (kind === "slack") {
    if (!ts || slackKey(id, ts, team) !== key) return [];
    const current = AbortSignal.any([signal, slackAccountSignal()]);
    const directory = readSlackDirectory();
    const identity = directory?.verified ? directory.identity : await referenceIdentity();
    current.throwIfAborted();
    if (
      identity.url.replace(/\/?$/, "/") !== TITLECAT_SLACK_WORKSPACE_URL ||
      (team && team !== identity.team_id)
    )
      return [];
    const message = await fetchMessageIdentity(id, ts, current);
    if (!message) return [];
    return slackMessageLinks(
      id,
      ts,
      message.thread_ts,
      isPublicSlackChannel(directory, identity.team_id, id),
    );
  }
  if (crmKey(kind, id) !== key) return [];
  if (kind === "crm-issue") {
    const { issue } = await getIssueLinks(id, signal);
    if (issue.staffWide !== true || !isRecordUuid(issue.id)) return [];
    if (ISSUE.test(id) ? issue.identifier.toUpperCase() !== id : issue.id.toLowerCase() !== id)
      return [];
    const title = ISSUE.test(issue.identifier) ? issue.identifier.toUpperCase() : "CRM issue";
    const ref = crmIssueRef(issue.id.toLowerCase(), title);
    return ref ? [{ ...ref, staffWide: true }] : [];
  }
  const record =
    kind === "crm-company"
      ? (await getCompany(id, signal)).company
      : (await getPerson(id, signal)).person;
  if (record.id.toLowerCase() !== id) return [];
  const ref =
    kind === "crm-company" ? crmCompanyRef(id, "CRM company") : crmPersonRef(id, "CRM contact");
  return ref ? [{ id: ref.id, kind: ref.kind, title: ref.title }] : [];
}

export async function resolveWorkspaceReference(
  key: string,
  signal: AbortSignal,
): Promise<ReadonlyArray<ItemRef>> {
  signal.throwIfAborted();
  if (key.length > 80) return [];
  const refs = await lookup(key, signal).catch((error: unknown) => {
    const status = titlecatErrorStatus(error);
    if (status === 403 || status === 404 || needsSlackConnection(error)) return [];
    if (
      key.startsWith("slack:") &&
      status === 400 &&
      error instanceof Error &&
      /^Slack request failed: (channel_not_found|message_not_found|not_in_channel|missing_scope|no_permission)$/.test(
        error.message,
      )
    )
      return [];
    throw error;
  });
  signal.throwIfAborted();
  return refs;
}
