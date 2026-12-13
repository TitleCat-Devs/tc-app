import * as Schema from "effect/Schema";
import { useLocalStorage } from "../../hooks/useLocalStorage";

export function useOnePasswordSetup(login: string | null) {
  return useLocalStorage("panther:1password-ready:" + (login ?? ""), false, Schema.Boolean);
}
