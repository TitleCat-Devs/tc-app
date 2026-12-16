import type { MessageId, ThreadId } from "@t3tools/contracts";
import { createContext } from "react";
import type { TeamReader } from "./readLiveThread";

interface TeamTranscript {
  readonly reader?: TeamReader;
  readonly generated?: ReadonlyMap<string, string>;
  readonly quoteSources?: {
    readonly threadId: ThreadId;
    readonly replies: ReadonlyMap<MessageId, string>;
  };
  readonly sessionId: string;
  readonly visualRevision?: string | undefined;
  readonly ready: ReadonlySet<string>;
  readonly images: ReadonlySet<string>;
  readonly author: string | null;
  readonly untimed: ReadonlySet<string>;
}

export const TeamTranscriptContext = createContext<TeamTranscript | null>(null);
