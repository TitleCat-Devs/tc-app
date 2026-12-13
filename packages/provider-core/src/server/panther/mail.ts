import type {
  ModelSelection,
  PantherMailSuggestion,
  TextGenerationError,
} from "@t3tools/contracts";
import type * as Effect from "effect/Effect";

export type MailWriter = (request: {
  readonly operation: "generateMail";
  readonly prompt: string;
  readonly modelSelection: ModelSelection;
  readonly cwd: string;
  readonly outputSchema: typeof PantherMailSuggestion;
}) => Effect.Effect<typeof PantherMailSuggestion.Type, TextGenerationError>;
