import { thrownErrorMessage } from "@t3tools/client-runtime/errors";

export function errorMessage(error: unknown): string {
  return thrownErrorMessage(error) ?? String(error);
}
