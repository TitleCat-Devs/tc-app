import { MessageSquareIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";

import { useTitlecatQuery } from "../useTitlecatQuery";
import { slackFileName } from "./fileProxy";
import type { SlackFile } from "./slackApi";
import { SlackAvatar } from "./SlackAvatar";
import { useSlack } from "./slackContext";
import { fetchFileShare } from "./slackFilesApi";
import { conversationName, formatFileSize, tsToDate, userLabel } from "./slackLogic";
import { SlackMrkdwn } from "./SlackMrkdwn";
import { SlackTabs } from "./SlackTabs";

type Panel = "thread" | "details";

const dateTime = (date: Date) =>
  date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

function Detail({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <dt className="font-semibold text-muted-foreground text-xs">{label}</dt>
      <dd className="text-sm">{children}</dd>
    </div>
  );
}

/**
 * Slack's Thread / Details panel beside an open file: the message that shared it, with a way into
 * its thread, and who shared the file, when, where, and its size and type.
 */
export function SlackFileContext({
  file,
  channel,
  onCloseViewer,
}: {
  readonly file: SlackFile;
  readonly channel: string;
  /** Opening the thread leaves the viewer, as in Slack. */
  readonly onCloseViewer: () => void;
}) {
  const { directory, openThread } = useSlack();
  const [panel, setPanel] = useState<Panel>("thread");
  const shared = useTitlecatQuery(`slack-file-share:${file.id}:${channel}`, (signal) =>
    fetchFileShare(file.id, channel, signal),
  );
  const conversation = directory.conversationsById.get(channel);
  const where =
    conversation === undefined
      ? null
      : conversation.is_im || conversation.is_mpim
        ? conversationName(conversation, directory.users, directory.identity.user_id)
        : `#${conversation.name ?? "channel"}`;
  const sharerId = file.user;
  const sharer = sharerId === undefined ? undefined : directory.users.get(sharerId);

  const thread = () => {
    if (shared.status === "loading") {
      return (
        <div className="grid flex-1 place-items-center py-10">
          <Spinner size="sm" tone="muted" />
        </div>
      );
    }
    const data = shared.status === "ready" ? shared.data : null;
    const { share, message } = data ?? { share: null, message: null };
    if (share === null || message === null) {
      return (
        <p className="px-4 py-6 text-muted-foreground text-sm">
          {shared.status === "error"
            ? "Couldn't load the message that shared this file."
            : "This file wasn't shared in a message here."}
        </p>
      );
    }
    const authorId = message.user ?? sharerId;
    const author = authorId === undefined ? undefined : directory.users.get(authorId);
    const authorName =
      authorId === undefined
        ? (message.username ?? message.bot_profile?.name ?? "Someone")
        : userLabel(authorId, directory.users);
    const threadTs = share.thread_ts ?? message.thread_ts ?? share.ts;
    const replies = share.reply_count ?? message.reply_count ?? 0;
    const open = () => {
      onCloseViewer();
      openThread(channel, threadTs, threadTs === share.ts ? null : share.ts);
    };
    return (
      <div className="flex flex-col gap-3 px-4 py-4">
        <div className="flex gap-2.5">
          <SlackAvatar
            name={authorName}
            image={author?.profile?.image_72 ?? message.bot_profile?.icons?.image_72}
          />
          <div className="min-w-0 flex-1">
            <p className="flex items-baseline gap-2">
              <span className="truncate font-bold text-sm">{authorName}</span>
              <span className="shrink-0 text-muted-foreground text-xs">
                {dateTime(tsToDate(message.ts))}
              </span>
            </p>
            {message.text ? <SlackMrkdwn text={message.text} className="text-sm" /> : null}
          </div>
        </div>
        <Button size="sm" variant="outline" className="self-start" onClick={open}>
          <MessageSquareIcon />
          {replies > 0
            ? `${replies} ${replies === 1 ? "reply" : "replies"}`
            : threadTs === share.ts
              ? "Reply in thread"
              : "Open thread"}
        </Button>
      </div>
    );
  };

  return (
    <aside
      aria-label="File details"
      className="flex w-88 shrink-0 flex-col border-l bg-background text-foreground max-lg:hidden"
    >
      <div className="flex h-16 shrink-0 items-end border-b px-3">
        <SlackTabs
          label="File context"
          value={panel}
          onChange={setPanel}
          tabs={[
            { value: "thread", label: "Thread" },
            { value: "details", label: "Details" },
          ]}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {panel === "thread" ? (
          thread()
        ) : (
          <dl className="flex flex-col gap-4 px-4 py-4">
            <Detail label="Shared by">
              <span className="flex items-center gap-2">
                <SlackAvatar
                  name={sharerId === undefined ? "Someone" : userLabel(sharerId, directory.users)}
                  image={sharer?.profile?.image_72}
                  size="sm"
                />
                {sharerId === undefined ? "Someone" : userLabel(sharerId, directory.users)}
              </span>
            </Detail>
            {file.created === undefined ? null : (
              <Detail label="Shared">{dateTime(new Date(file.created * 1000))}</Detail>
            )}
            {where === null ? null : <Detail label="In">{where}</Detail>}
            <Detail label="Name">
              <span className="[overflow-wrap:anywhere]">{slackFileName(file, "File")}</span>
            </Detail>
            {file.size === undefined ? null : (
              <Detail label="Size">{formatFileSize(file.size)}</Detail>
            )}
            <Detail label="Type">
              {file.pretty_type ?? file.filetype?.toUpperCase() ?? file.mimetype ?? "File"}
            </Detail>
          </dl>
        )}
      </div>
    </aside>
  );
}
