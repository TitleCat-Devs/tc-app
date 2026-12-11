import { BotMessageSquareIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";

import { ItemAsk } from "../ai/ItemAsk";
import { type ItemRef, presentRefs } from "../links/itemRef";
import { messageBriefItem, promptConversationLabel } from "./agentPrompt";
import type { SlackMessage } from "./slackApi";
import { useSlack } from "./slackContext";
import { messageAuthor, tsToParam } from "./slackLogic";

const DEFAULT_QUESTION = "Help me with this message.";

/** "Ask my agent" on a message: a question box that starts a session about it, linked to it. */
export function SlackAskPopover({
  channel,
  message,
  context,
  itemRef,
  onOpenChange,
}: {
  readonly channel: string;
  readonly message: SlackMessage;
  readonly context: () => ReadonlyArray<SlackMessage>;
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
            context={context}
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
  context,
  itemRef,
  onStarted,
}: {
  readonly channel: string;
  readonly message: SlackMessage;
  readonly context: () => ReadonlyArray<SlackMessage>;
  readonly itemRef: () => ItemRef | null;
  readonly onStarted: () => void;
}) {
  const { directory } = useSlack();
  const conversation = directory.conversationsById.get(channel);
  const reply = message.thread_ts !== undefined && message.thread_ts !== message.ts;
  const permalink = `${directory.identity.url}archives/${channel}/${tsToParam(message.ts)}${
    reply ? `?${new URLSearchParams({ thread_ts: message.thread_ts ?? "", cid: channel })}` : ""
  }`;
  const item = messageBriefItem({
    channel,
    conversation: conversation
      ? promptConversationLabel(conversation, directory.users, directory.identity.user_id)
      : "Slack",
    message,
    context: context(),
    permalink,
    author: (entry) => messageAuthor(entry, directory.users, directory.bots),
    names: {
      user: (id) =>
        directory.users.get(id)?.profile?.display_name || directory.users.get(id)?.real_name,
      channel: (id) => directory.conversationsById.get(id)?.name,
    },
  });
  return (
    <ItemAsk
      item={item}
      links={presentRefs([itemRef()])}
      noun="message"
      initialQuestion={DEFAULT_QUESTION}
      onStarted={onStarted}
    />
  );
}
