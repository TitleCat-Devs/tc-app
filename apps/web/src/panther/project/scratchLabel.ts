import { DEFAULT_LOCALE } from "../../i18n/locales";
import { getActiveLocale } from "../../i18n/messages";

/** Present ordinary threads as General without renaming T3's stored project or its translations. */
export function generalProjectTitle() {
  return getActiveLocale() === DEFAULT_LOCALE ? "General" : undefined;
}

export function scratchLabel(translated: string) {
  return translated === "No project" ? (generalProjectTitle() ?? translated) : translated;
}

export function scratchComposerHint() {
  return getActiveLocale() === DEFAULT_LOCALE ? "Ask a question or describe a task" : undefined;
}
