import { PantherPage, SignOutButton, TitlecatQueryView } from "../PantherPage";
import { fetchAttention } from "../titlecat/workspaceApi";
import { useTitlecatQuery } from "../useTitlecatQuery";

export function HomePage() {
  const attention = useTitlecatQuery("attention", (signal) => fetchAttention({}, signal));
  return (
    <PantherPage
      title="Home"
      actions={
        attention.status === "ready" ? <SignOutButton onSignedOut={attention.reload} /> : null
      }
    >
      <TitlecatQueryView
        state={attention}
        reason="Your morning brief, tasks, drafts and team activity come from TitleCat."
      >
        {(data) => (
          <ul className="mx-auto flex w-full max-w-3xl flex-col gap-2 p-6 text-sm">
            {data.items.map((item) => (
              <li key={item.id}>{item.title}</li>
            ))}
          </ul>
        )}
      </TitlecatQueryView>
    </PantherPage>
  );
}
