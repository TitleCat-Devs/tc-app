import { createContext } from "react";

interface TeamTranscript {
  readonly author: string | null;
  readonly untimed: ReadonlySet<string>;
}

export const TeamTranscriptContext = createContext<TeamTranscript | null>(null);
