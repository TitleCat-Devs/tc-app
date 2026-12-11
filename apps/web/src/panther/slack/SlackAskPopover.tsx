import { BotMessageSquareIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";

import { ItemAsk } from "../ai/ItemAsk";
import { type ItemRef, presentRefs } from "../links/itemRef";
import { messageBriefItem, promptConversationLabel, slackMessageObject } from "./agentPrompt";
import type { SlackMessage } from "./slackApi";
import { useSlack } from "./slackContext";
import { messageAuthor, tsToParam } from "./slackLogic";

const DEFAULT_QUESTION = "Help me with this message.";

/** "Ask my agent" on a message: a question box that starts a session about it, linked to it. */
export function SlackAskPopover({
  channel,
  message,
  itemRef,
  onOpenChange,
}: {
  readonly channel: string;
  readonly message: SlackMessage;
  readonly itemRef: () => ItemRef | null;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const [open, setOpenState] = useState(false);
  const setOpen = (next: boolean) => {
    setOpenState(next);
    onOpenChange(next);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={<Button size="icon" variant="ghost" aria-label="Ask my agent" />}
            />
          }
        >
          <BotMessageSquareIcon />
        </TooltipTrigger>
        <TooltipPopup side="top">Ask my agent</TooltipPopup>
      </Tooltip>
      <PopoverPopup side="top" align="end" width="md">
        {open ? (
          <AskAboutMessage
            channel={channel}
            message={message}
            itemRef={itemRef}
            onStarted={() => setOpen(false)}
          />
        ) : null}
      </PopoverPopup>
    </Popover>
  );
}

function AskAboutMessage({
  channel,
  message,
  itemRef,
  onStarted,
}: {
  readonly channel: string;
  readonly message: SlackMessage;
  readonly itemRef: () => ItemRef | null;
  readonly onStarted: () => void;
}) {
  const { directory } = useSlack();
  const conversation = directory.conversationsById.get(channel);
  const reply = message.thread_ts !== undefined && message.thread_ts !== message.ts;
  const permalink = `${directory.identity.url}archives/${channel}/${tsToParam(message.ts)}${
    reply ? `?${new URLSearchParams({ thread_ts: message.thread_ts ?? "", cid: channel })}` : ""
  }`;
  const label = conversation
    ? promptConversationLabel(conversation, directory.users, directory.identity.user_id)
    : "Slack";
  const author = (entry: SlackMessage) => messageAuthor(entry, directory.users, directory.bots);
  const names = {
    user: (id: string) =>
      directory.users.get(id)?.profile?.display_name || directory.users.get(id)?.real_name,
    channel: (id: string) => directory.conversationsById.get(id)?.name,
  };
  const item = messageBriefItem({
    channel,
    conversation: label,
    message,
    permalink,
    author,
    names,
  });
  const ref = itemRef();
  return (
    <ItemAsk
      item={item}
      links={presentRefs([ref])}
      loadObjects={async () => [
        await slackMessageObject({
          channel,
          conversation: label,
          message,
          title: ref?.title ?? item.title,
          ref,
          permalink,
          author,
          names,
        }),
      ]}
      noun="message"
      initialQuestion={DEFAULT_QUESTION}
      onStarted={onStarted}
    />
  );
}
