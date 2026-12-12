import { useState, type ReactNode } from "react";

import { Button } from "../../components/ui/button";
import { Spinner } from "../../components/ui/spinner";
import { useTitlecatQuery, type TitlecatQueryState } from "../useTitlecatQuery";
import { granolaMessage } from "./granola";

export function GranolaQuery<T>({
  load,
  children,
}: {
  readonly load: (signal: AbortSignal) => Promise<T>;
  readonly children: (value: T, reload: () => void) => ReactNode;
}) {
  const state = useTitlecatQuery("granola", load);
  if (state.status === "ready") return children(state.data, state.reload);
  return <GranolaStatus state={state} />;
}

export function GranolaStatus({
  state,
}: {
  readonly state: TitlecatQueryState<unknown> & { readonly reload: () => void };
}) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 p-4 text-center text-muted-foreground text-sm">
      {state.status === "error" ? (
        <>
          <p role="alert">{state.message}</p>
          <Button size="sm" variant="outline" onClick={state.reload}>
            Retry
          </Button>
        </>
      ) : (
        <Spinner />
      )}
    </div>
  );
}

interface Page {
  readonly cursor: string | null;
}

interface PagedProps<T extends Page> {
  readonly load: (cursor?: string, signal?: AbortSignal) => Promise<T>;
  readonly children: (pages: readonly T[], more: ReactNode) => ReactNode;
}

function PageList<T extends Page>({
  first,
  restart,
  load,
  children,
}: PagedProps<T> & { readonly first: T; readonly restart: () => void }) {
  const [pages, setPages] = useState([first]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const expired = error instanceof Error && error.cause === "expired";
  const cursor = pages.at(-1)?.cursor;
  const more = () => {
    if (busy || !cursor) return;
    setBusy(true);
    setError(undefined);
    void load(cursor).then(
      (page) => {
        setPages((current) => [...current, page]);
        setBusy(false);
      },
      (reason: unknown) => {
        setError(reason);
        setBusy(false);
      },
    );
  };
  return children(
    pages,
    cursor ? (
      <div className="flex flex-col items-center gap-1 py-2">
        {error !== undefined && (
          <p role="alert" className="px-2 text-center text-muted-foreground text-xs">
            {granolaMessage(error)}
          </p>
        )}
        <Button size="sm" variant="ghost" disabled={busy} onClick={expired ? restart : more}>
          {busy && <Spinner />}
          {expired ? "Refresh" : error ? "Try again" : "Load more"}
        </Button>
      </div>
    ) : null,
  );
}

export function GranolaPages<T extends Page>(props: PagedProps<T>) {
  return (
    <GranolaQuery load={(signal) => props.load(undefined, signal)}>
      {(first, restart) => <PageList first={first} restart={restart} {...props} />}
    </GranolaQuery>
  );
}
