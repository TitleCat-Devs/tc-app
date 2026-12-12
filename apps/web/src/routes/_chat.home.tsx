import { createFileRoute } from "@tanstack/react-router";

import { HomePage } from "../panther/home/HomePage";
import { isHomeView, type HomeView } from "../panther/home/homeLogic";
import { searchText } from "../panther/panel/searchText";

interface HomeSearch {
  readonly view?: HomeView | undefined;
  readonly q?: string | undefined;
}

export const Route = createFileRoute("/_chat/home")({
  validateSearch: (raw: Record<string, unknown>): HomeSearch => ({
    view: isHomeView(raw.view) ? raw.view : undefined,
    q: searchText(raw.q, 200),
  }),
  component: HomePage,
});
