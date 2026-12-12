import { createContext } from "react";

interface TeamTranscript {
  readonly sessionId: string;
  readonly ready: ReadonlySet<string>;
  readonly images: ReadonlySet<string>;
  readonly author: string | null;
  readonly untimed: ReadonlySet<string>;
}

export const TeamTranscriptContext = createContext<TeamTranscript | null>(null);
