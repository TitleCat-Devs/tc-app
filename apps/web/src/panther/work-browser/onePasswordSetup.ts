import * as Schema from "effect/Schema";
import { useLocalStorage } from "../../hooks/useLocalStorage";

export function useOnePasswordSetup(profile: string | null) {
  return useLocalStorage("panther:1password-ready:" + (profile ?? ""), false, Schema.Boolean);
}
